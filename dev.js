import { spawn, execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';

const PRODUCTION_SERVER_URL = 'https://tonedrop-server.onrender.com';

function detectLanIp() {
  try {
    const nets = os.networkInterfaces();
    for (const entries of Object.values(nets)) {
      for (const net of entries || []) {
        if (net && net.family === 'IPv4' && !net.internal && /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(net.address)) {
          return net.address;
        }
      }
    }
  } catch {}
  return null;
}
const currentLanIp = detectLanIp();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rawArgs = process.argv.slice(2);
const isLan = rawArgs.includes('--lan') || rawArgs.includes('--no-tunnel');
const isTunnel = !isLan; // Default to tunnel mode for reliable remote/mobile device connectivity!
const isWeb = rawArgs.includes('--web') || rawArgs.includes('web');
const isAndroid = rawArgs.includes('--android') || rawArgs.includes('android');
const tunnelIndex = rawArgs.findIndex((arg) => arg === '--tunnel' || arg === 'tunnel');
const tunnelProvider = tunnelIndex !== -1 ? rawArgs[tunnelIndex + 1] : 'ngrok';

const expoCli = path.join(__dirname, 'client', 'node_modules', 'expo', 'bin', 'cli');
const ltCli = path.join(__dirname, 'node_modules', 'localtunnel', 'bin', 'lt.js');

// ── Check available tunnel binaries ──────────────────────────────────────────
function resolveCloudflared() {
  const candidates = [
    'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
    'C:\\Program Files\\cloudflared\\cloudflared.exe',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return 'cloudflared';
}

const cloudflaredPath = resolveCloudflared();
const hasCloudflared = fs.existsSync(cloudflaredPath);

// ── Force cleanup stale processes holding port 3000 or 8081 ───────────────────
if (process.platform === 'win32') {
  try {
    const lines = execSync('netstat -ano | findstr :3000', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const pids = [...new Set(lines.split('\n').map((l) => l.trim().split(/\s+/).pop()).filter((p) => /^\d+$/.test(p) && p !== '0'))];
    for (const pid of pids) {
      try {
        execSync(`taskkill /F /PID ${pid}`, { stdio: 'ignore' });
      } catch {}
    }
  } catch {}
}

console.log('\x1b[36m%s\x1b[0m', `⚡ [1/${isTunnel ? '3' : '2'}] Launching Tonedrop backend server (Port 3000)...`);

// Start the backend server
const server = spawn(process.execPath, ['server/index.js'], {
  cwd: __dirname,
  stdio: ['ignore', 'inherit', 'inherit'],
  windowsHide: true,
});

let tunnelProcess = null;
let client = null;
let startupTimer;
let heartbeatTimer = null;
let stopping = false;
let activeTunnelUrl = null;
let consecutiveFails = 0;

function cleanup(code) {
  if (stopping) return;
  stopping = true;
  clearTimeout(startupTimer);
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  client?.kill();
  tunnelProcess?.kill();
  server.kill();
  try {
    fs.writeFileSync(
      path.join(__dirname, 'client', 'active-tunnel.json'),
      JSON.stringify({ url: PRODUCTION_SERVER_URL }, null, 2) + '\n'
    );
  } catch {}
  process.exitCode = code;
}

function reportChildError(name, error) {
  console.error(`${name}: ${error.message}`);
  cleanup(1);
}

process.on('SIGINT', () => cleanup(130));
process.on('SIGTERM', () => cleanup(143));
server.on('error', (error) => reportChildError('Backend server', error));
server.on('exit', (code) => cleanup(code || 1));

function ensureNgrokTimeoutPatched() {
  try {
    const asyncNgrokPath = path.join(
      __dirname,
      'client',
      'node_modules',
      'expo',
      'node_modules',
      '@expo',
      'cli',
      'build',
      'src',
      'start',
      'server',
      'AsyncNgrok.js'
    );
    if (fs.existsSync(asyncNgrokPath)) {
      const content = fs.readFileSync(asyncNgrokPath, 'utf8');
      if (content.includes('TUNNEL_TIMEOUT = 10 * 1000')) {
        fs.writeFileSync(
          asyncNgrokPath,
          content.replace('TUNNEL_TIMEOUT = 10 * 1000', 'TUNNEL_TIMEOUT = 90 * 1000'),
          'utf8'
        );
      }
    }
  } catch {}
}

function startExpo() {
  if (client || stopping) return;
  clearTimeout(startupTimer);
  ensureNgrokTimeoutPatched();

  const expoArgs = ['start'];
  if (isTunnel) {
    const provider = tunnelProvider === 'expo' ? 'expo' : 'ngrok';
    expoArgs.push('--tunnel', provider);
  }
  if (isWeb) expoArgs.push('--web');
  if (isAndroid) expoArgs.push('--android');

  console.log(
    '\x1b[35m%s\x1b[0m',
    `📱 [${isTunnel ? '3/3' : '2/2'}] Launching Expo React Native (${isTunnel ? 'Tunnel Mode / Mobile Data' : 'LAN Mode'})...`
  );

  client = spawn(process.execPath, [expoCli, ...expoArgs], {
    cwd: path.join(__dirname, 'client'),
    stdio: 'inherit',
  });

  client.on('error', (error) => reportChildError('Expo', error));
  client.on('exit', (code) => cleanup(code ?? 1));
}

// ── Continuous Tunnel Keep-Alive (Prevents College Wi-Fi / NAT Idle Timeouts) ──
function startHeartbeat(url) {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  activeTunnelUrl = url;
  consecutiveFails = 0;

  heartbeatTimer = setInterval(async () => {
    if (!activeTunnelUrl || stopping) return;
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 6000);
      const res = await fetch(`${activeTunnelUrl}/health`, {
        signal: controller.signal,
        headers: { 'Bypass-Tunnel-Reminder': 'true' },
      });
      clearTimeout(t);
      if (res.ok) {
        consecutiveFails = 0;
      } else {
        consecutiveFails++;
      }
    } catch {
      consecutiveFails++;
    }

    if (consecutiveFails >= 3) {
      console.log('\x1b[33m%s\x1b[0m', '⚠️  Tunnel idle timeout detected on network. Auto-reconnecting tunnel...');
      consecutiveFails = 0;
      restartTunnel();
    }
  }, 22000);
}

function saveActiveUrl(url) {
  try {
    const payload = { url: url || PRODUCTION_SERVER_URL };
    if (currentLanIp) payload.lanIp = currentLanIp;
    fs.writeFileSync(
      path.join(__dirname, 'client', 'active-tunnel.json'),
      JSON.stringify(payload, null, 2) + '\n'
    );
  } catch {}
}

let usingCloudflare = false;

function launchCloudflareTunnel(onSuccess, onFail) {
  usingCloudflare = true;
  console.log('\x1b[33m%s\x1b[0m', '🌐 [2/3] Establishing Cloudflare Tunnel (Enterprise Edge, Zero Dropped Connections)...');

  try {
    tunnelProcess = spawn(cloudflaredPath, ['tunnel', '--protocol', 'http2', '--url', 'http://127.0.0.1:3000'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch {
    return onFail();
  }

  let detected = false;
  let combined = '';

  const checkOutput = (data) => {
    if (detected || stopping) return;
    const chunk = data.toString();
    combined += chunk;

    if (combined.includes('failed to request quick Tunnel') || combined.includes('no such host')) {
      if (!detected) {
        detected = true;
        tunnelProcess?.kill();
        console.log('\x1b[90m%s\x1b[0m', '   Cloudflare quick tunnel unavailable on this network, switching to LocalTunnel...');
        return onFail();
      }
    }

    const match = combined.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);
    if (match) {
      detected = true;
      const url = match[0].trim();
      console.log('\x1b[32m%s\x1b[0m', `\n✅ Cloudflare Public Tunnel: ${url}`);
      console.log('\x1b[90m%s\x1b[0m', `   (High-Speed, Always Online, Auto-Reconnecting)\n`);
      saveActiveUrl(url);
      startHeartbeat(url);
      onSuccess();
    }
  };

  tunnelProcess.stdout.on('data', checkOutput);
  tunnelProcess.stderr.on('data', checkOutput);

  tunnelProcess.on('error', () => {
    if (!detected) {
      detected = true;
      onFail();
    }
  });

  tunnelProcess.on('exit', () => {
    if (!detected) {
      detected = true;
      onFail();
    } else if (!stopping) {
      console.log('\x1b[33m%s\x1b[0m', '🔄 Reconnecting Cloudflare tunnel...');
      setTimeout(() => launchCloudflareTunnel(() => {}, () => launchLocalTunnel(() => {})), 2000);
    }
  });

  // Fast 5s timeout: if cloudflared doesn't connect in 5s, switch to localtunnel immediately
  setTimeout(() => {
    if (!detected && !stopping) {
      detected = true;
      console.log('\x1b[90m%s\x1b[0m', '   Switching to LocalTunnel fallback...');
      tunnelProcess?.kill();
      onFail();
    }
  }, 5000);
}

function launchLocalTunnel(onSuccess) {
  usingCloudflare = false;
  console.log('\x1b[33m%s\x1b[0m', '🌐 [2/3] Establishing Supervised LocalTunnel (Auto-Reconnect Supervisor Active)...');

  const spawnArgs = fs.existsSync(ltCli)
    ? [process.execPath, [ltCli, '--port', '3000']]
    : [process.platform === 'win32' ? 'npx.cmd' : 'npx', ['localtunnel', '--port', '3000']];

  try {
    tunnelProcess = spawn(spawnArgs[0], spawnArgs[1], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch (err) {
    console.error('LocalTunnel spawn error:', err.message);
    return onSuccess();
  }

  let detected = false;
  let output = '';

  const checkOutput = (chunk) => {
    if (detected || stopping) return;
    output += chunk.toString();
    const match = output.match(/https:\/\/[^\s]+/);
    if (match) {
      detected = true;
      const url = match[0].trim();
      console.log('\x1b[32m%s\x1b[0m', `\n✅ LocalTunnel Active: ${url}`);
      console.log('\x1b[90m%s\x1b[0m', `   (Tonedrop will automatically connect to this public tunnel)\n`);
      saveActiveUrl(url);
      startHeartbeat(url);
      onSuccess();
    }
  };

  tunnelProcess.stdout.on('data', checkOutput);
  tunnelProcess.stderr.on('data', checkOutput);

  tunnelProcess.on('error', (err) => {
    console.error(`LocalTunnel error: ${err.message}`);
    if (!detected) onSuccess();
  });

  tunnelProcess.on('exit', () => {
    if (!stopping) {
      console.log('\x1b[33m%s\x1b[0m', '🔄 LocalTunnel disconnected. Auto-reconnecting in 2 seconds...');
      setTimeout(() => launchLocalTunnel(() => {}), 2000);
    }
  });
}

function restartTunnel() {
  tunnelProcess?.kill();
  if (hasCloudflared && usingCloudflare) {
    launchCloudflareTunnel(() => {}, () => launchLocalTunnel(() => {}));
  } else {
    launchLocalTunnel(() => {});
  }
}

if (isTunnel) {
  if (hasCloudflared) {
    launchCloudflareTunnel(
      () => startExpo(),
      () => launchLocalTunnel(() => startExpo())
    );
  } else {
    launchLocalTunnel(() => startExpo());
  }

  // Safety fallback: if no tunnel output after 12s, launch Expo anyway
  startupTimer = setTimeout(startExpo, 12000);
} else {
  saveActiveUrl(null);
  startupTimer = setTimeout(startExpo, 800);
}
