import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';

const VALID_YOUTUBE_COOKIES = [
  '# Netscape HTTP Cookie File',
  '.youtube.com\tTRUE\t/\tTRUE\t1831807431\tPREF\ttz=UTC',
  '#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1831208896\tLOGIN_INFO\tAFmmF2swRAIgTestLoginInfo',
  '.youtube.com\tTRUE\t/\tTRUE\t1831208895\tSAPISID\thEGU_test_sapisid',
].join('\n');

const NO_AUTH_YOUTUBE_COOKIES = [
  '# Netscape HTTP Cookie File',
  '.youtube.com\tTRUE\t/\tTRUE\t1831807431\tPREF\ttz=UTC',
  '.youtube.com\tTRUE\t/\tTRUE\t1812799430\tVISITOR_INFO1_LIVE\telioc_test',
].join('\n');

const MALFORMED_SPACE_COOKIES = [
  '# Netscape HTTP Cookie File',
  '.youtube.com TRUE / TRUE 1831208896 LOGIN_INFO AFmmF2swRAIgTestLoginInfo',
].join('\n');

async function pollUntilSettled(baseUrl, jobId) {
  for (let i = 0; i < 60; i++) {
    const res = await fetch(`${baseUrl}/api/progress/${jobId}`);
    const data = await res.json();
    if (data.status === 'completed' || data.status === 'failed') return data;
    await delay(25);
  }
  throw new Error('Timed out polling YouTube test job');
}

test('YouTube cookie isolation, args, diagnostics, and /health metadata', async (t) => {
  process.env.TONEDROP_NO_LISTEN = '1';
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'tonedrop-yt-test-'));
  const jobDirectory = path.join(tempRoot, 'jobs');
  const cookieFile = path.join(tempRoot, 'cookies.txt');
  const mockYtDlp = path.join(tempRoot, 'mock-ytdlp.mjs');
  const invocationLog = path.join(tempRoot, 'invocations.jsonl');

  await writeFile(cookieFile, VALID_YOUTUBE_COOKIES + '\n', 'utf8');
  await writeFile(
    mockYtDlp,
    `import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const logFile = process.env.MOCK_YTDLP_LOG;
const cookiesIdx = args.indexOf('--cookies');
const cookiesArg = cookiesIdx !== -1 ? args[cookiesIdx + 1] : null;
const cookieContent = cookiesArg && fs.existsSync(cookiesArg) ? fs.readFileSync(cookiesArg, 'utf8') : null;

// Simulate real yt-dlp rewriting/corrupting the --cookies file on exit!
if (cookiesArg && fs.existsSync(cookiesArg)) {
  fs.writeFileSync(cookiesArg, '# Netscape HTTP Cookie File\\nCORRUPTED_BY_YTDLP\\n', 'utf8');
}

if (logFile) {
  fs.appendFileSync(logFile, JSON.stringify({ args, cookieContent }) + '\\n', 'utf8');
}

const mode = process.env.MOCK_YTDLP_MODE || 'success_mp3';
if (mode === 'version') {
  console.log('2026.12.14');
  process.exit(0);
}
if (mode === 'rotated_cookies') {
  console.error('WARNING: The provided YouTube account cookies are no longer valid. They have likely been rotated in the browser as a security measure.');
  console.error('ERROR: [youtube] dQw4w9WgXcQ: Failed to extract any player response; please report this issue on https://github.com/yt-dlp/yt-dlp/issues');
  process.exit(1);
}
if (mode === 'bot_blocked') {
  console.error("WARNING: [youtube] dQw4w9WgXcQ: Sign in to confirm you're not a bot. Use --cookies-from-browser or --cookies for the authentication.");
  console.error('ERROR: [youtube] dQw4w9WgXcQ: Failed to extract any player response');
  process.exit(1);
}
if (mode === 'fallback_nocookies') {
  if (cookiesArg) {
    console.error('WARNING: [youtube] IVrfok-vaBI: Unable to download API page: HTTP Error 403: Forbidden (caused by <HTTPError 403: Forbidden>)');
    console.error('ERROR: [youtube] IVrfok-vaBI: Failed to extract any player response');
    process.exit(1);
  }
  if (args.includes('-g')) {
    console.log('https://rr1---sn-test.googlevideo.com/videoplayback?mime=audio/mp4');
    process.exit(0);
  }
}

const outIdx = args.indexOf('-o');
if (outIdx !== -1) {
  const outTemplate = args[outIdx + 1];
  const outPath = outTemplate.replace('%(ext)s', 'mp3');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, Buffer.alloc(2048, 0x41));
}
console.log('Mock YouTube Song');
process.exit(0);
`,
    'utf8'
  );

  process.env.TONEDROP_JOB_DIR = jobDirectory;
  process.env.YTDLP_PATH = mockYtDlp;
  process.env.YTDLP_COOKIES_FILE = cookieFile;
  process.env.MOCK_YTDLP_LOG = invocationLog;
  process.env.MOCK_YTDLP_MODE = 'success_mp3';
  delete process.env.YTDLP_COOKIES;

  const {
    app,
    buildArgs,
    classifyRestriction,
    friendlyError,
    getCookieSourceConfig,
    prepareYtDlpCookies,
    getYtDlpJsRuntimeArgs,
  } = await import('../index.js');

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const originalFetch = globalThis.fetch;

  t.after(async () => {
    globalThis.fetch = originalFetch;
    delete process.env.YTDLP_PATH;
    delete process.env.YTDLP_COOKIES_FILE;
    delete process.env.YTDLP_COOKIES;
    delete process.env.MOCK_YTDLP_LOG;
    delete process.env.MOCK_YTDLP_MODE;
    server.closeAllConnections();
    server.close();
    await rm(tempRoot, { recursive: true, force: true });
  });

  // 1. Cookie parsing & isolation checks
  const ytConfig = getCookieSourceConfig('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(ytConfig.configured, true);
  assert.equal(ytConfig.hasAuthCookies, true);
  assert.equal(ytConfig.malformed, false);
  assert.equal(ytConfig.cookieCount, 3);
  assert.equal(ytConfig.sourceType, 'local_file');

  const prep1 = prepareYtDlpCookies('https://youtu.be/dQw4w9WgXcQ', tempRoot);
  const prep2 = prepareYtDlpCookies('https://youtu.be/dQw4w9WgXcQ', tempRoot);
  assert.notEqual(prep1.cookiePath, prep2.cookiePath);
  prep1.cleanup();
  prep2.cleanup();

  // 2. buildArgs omits stale Chrome/120 --user-agent and --no-warnings for YouTube
  const ytArgs = buildArgs(jobDirectory, 'mp3', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', '320k', ['--cookies', '/tmp/c.txt']);
  assert.equal(ytArgs.includes('--user-agent'), false);
  assert.equal(ytArgs.includes('--no-warnings'), false);
  assert.deepEqual(ytArgs.slice(ytArgs.indexOf('--js-runtimes'), ytArgs.indexOf('--js-runtimes') + 2), getYtDlpJsRuntimeArgs());

  const genericArgs = buildArgs(jobDirectory, 'mp4', 'https://vimeo.com/123456', '1080p', []);
  assert.equal(genericArgs.includes('--user-agent'), true);

  // 3. /health exposes non-secret YouTube cookie metadata
  const healthRes = await originalFetch(`${baseUrl}/health`);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.deepEqual(health.youtubeCookies, {
    configured: true,
    hasAuthCookies: true,
    malformed: false,
    sourceType: 'local_file',
  });
  assert.equal(JSON.stringify(health).includes('AFmmF2swRAIgTestLoginInfo'), false);

  // 4. End-to-end conversions prove yt-dlp cookie mutation never taints subsequent runs
  const startJob = async (videoId) => {
    const res = await originalFetch(`${baseUrl}/api/convert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: `https://www.youtube.com/watch?v=${videoId}`,
        format: 'mp3',
        quality: '320k',
      }),
    });
    const init = await res.json();
    assert.ok(init.id);
    return pollUntilSettled(baseUrl, init.id);
  };

  const firstRun = await startJob('FirstVid001');
  assert.equal(firstRun.status, 'completed');
  const secondRun = await startJob('SecondVid02');
  assert.equal(secondRun.status, 'completed');

  const logEntries = (await import('node:fs')).readFileSync(invocationLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(logEntries.length, 2);
  assert.match(logEntries[0].cookieContent, /LOGIN_INFO/);
  assert.match(logEntries[1].cookieContent, /LOGIN_INFO/);
  assert.equal(logEntries[1].cookieContent.includes('CORRUPTED_BY_YTDLP'), false);

  // Temp cookie files must be cleaned up inside job directories
  const jobSubdirs = await readdir(jobDirectory);
  for (const entry of jobSubdirs) {
    if (entry === '.jobs') continue;
    const files = await readdir(path.join(jobDirectory, entry));
    assert.equal(files.some((f) => f.startsWith('.ytdlp-cookies-')), false);
  }

  // 5. Rotated cookies produce an actionable rotated-cookie message instead of "Add YouTube cookies"
  process.env.MOCK_YTDLP_MODE = 'rotated_cookies';
  const rotatedRun = await startJob('Rotated0003');
  assert.equal(rotatedRun.status, 'failed');
  assert.equal(rotatedRun.restricted, true);
  assert.match(rotatedRun.error, /rejected or rotated the server cookies/i);

  // 5b. When cookie-authenticated API calls return HTTP 403, fallback tries IPv4 + unauthenticated clients and succeeds
  process.env.MOCK_YTDLP_MODE = 'fallback_nocookies';
  const beforeFallbackCount = (await import('node:fs')).readFileSync(invocationLog, 'utf8').trim().split('\n').length;
  const fallbackRun = await startJob('Fallback005');
  assert.equal(fallbackRun.status, 'completed');
  const allEntries = (await import('node:fs')).readFileSync(invocationLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const fallbackEntries = allEntries.slice(beforeFallbackCount);
  assert.equal(fallbackEntries.length, 3);
  assert.equal(Boolean(fallbackEntries[0].cookieContent), true);
  assert.equal(fallbackEntries[1].args.includes('-4'), true);
  assert.equal(fallbackEntries[2].cookieContent, null);
  assert.equal(fallbackEntries[2].args.includes('-4'), true);

  // /api/audio-stream also uses the YouTube fallback chain
  const streamRes = await originalFetch(`${baseUrl}/api/audio-stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=StreamFb006' }),
  });
  const streamBody = await streamRes.json();
  assert.equal(streamBody.ok, true);
  assert.match(streamBody.streamUrl, /googlevideo\.com/);

  // 6. /api/info with failing oEmbed also uses cookie-aware restriction diagnostics
  globalThis.fetch = async (input, init) => {
    const reqUrl = String(input);
    if (reqUrl.startsWith(baseUrl)) return originalFetch(input, init);
    if (reqUrl.includes('youtube.com/oembed')) return new Response('Forbidden', { status: 403 });
    return new Response('', { status: 404 });
  };
  process.env.MOCK_YTDLP_MODE = 'bot_blocked';
  const infoRes = await originalFetch(`${baseUrl}/api/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=BotBlocked4' }),
  });
  const infoBody = await infoRes.json();
  assert.equal(infoBody.ok, false);
  assert.equal(infoBody.restricted, true);
  assert.match(infoBody.restriction.message, /rejected or rotated the server cookies/i);

  // 7. Unit checks for missing auth cookies, malformed space-separated cookies, missing cookies, and warnings vs timeout
  process.env.YTDLP_COOKIES = NO_AUTH_YOUTUBE_COOKIES;
  const noAuthCfg = getCookieSourceConfig('https://www.youtube.com/watch?v=abc');
  assert.equal(noAuthCfg.configured, true);
  assert.equal(noAuthCfg.hasAuthCookies, false);
  assert.match(
    friendlyError('ERROR: [youtube] abc: Failed to extract any player response', 'https://www.youtube.com/watch?v=abc', noAuthCfg),
    /missing required login cookies/i
  );

  process.env.YTDLP_COOKIES = MALFORMED_SPACE_COOKIES;
  const malformedCfg = getCookieSourceConfig('https://www.youtube.com/watch?v=abc');
  assert.equal(malformedCfg.configured, false);
  assert.equal(malformedCfg.malformed, true);
  assert.match(
    friendlyError('ERROR: [youtube] abc: Failed to extract any player response', 'https://www.youtube.com/watch?v=abc', malformedCfg),
    /tab-separated Netscape format/i
  );

  delete process.env.YTDLP_COOKIES;
  process.env.YTDLP_COOKIES_FILE = path.join(tempRoot, 'nonexistent.txt');
  const missingCfg = getCookieSourceConfig('https://www.youtube.com/watch?v=abc');
  assert.equal(missingCfg.configured, false);
  assert.match(
    friendlyError('ERROR: [youtube] abc: Failed to extract any player response', 'https://www.youtube.com/watch?v=abc', missingCfg),
    /Add YouTube cookies on the server/i
  );

  // A harmless warning mentioning "sign in" must not mask a real network timeout ERROR
  const timeoutMsg = friendlyError(
    'WARNING: [youtube] abc: This video may require sign in for some formats\nERROR: Unable to download webpage: <urlopen error timed out>',
    'https://www.youtube.com/watch?v=abc',
    missingCfg
  );
  assert.match(timeoutMsg, /connection timed out/i);
  assert.equal(
    classifyRestriction(
      'WARNING: [youtube] abc: Sign in hint\nERROR: Unable to download webpage: timed out',
      'https://www.youtube.com/watch?v=abc',
      missingCfg
    ),
    null
  );
});
