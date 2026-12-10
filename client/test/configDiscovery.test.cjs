const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { transformSync } = require('@babel/core');

function loadConfig({ platform = 'android', savedUrl = null, activeTunnel = { url: 'https://tonedrop-server.onrender.com' } } = {}) {
  const file = path.join(__dirname, '..', 'config.js');
  const { code } = transformSync(readFileSync(file, 'utf8'), {
    babelrc: false,
    configFile: false,
    presets: [require.resolve('babel-preset-expo')],
    filename: file,
  });

  const store = new Map();
  if (savedUrl) store.set('tonedrop:custom_api_url', savedUrl);

  const mocks = {
    'react-native': { Platform: { OS: platform } },
    '@react-native-async-storage/async-storage': {
      getItem: async (k) => store.get(k) ?? null,
      setItem: async (k, v) => store.set(k, v),
      removeItem: async (k) => store.delete(k),
    },
    './active-tunnel.json': activeTunnel,
  };

  const mod = { exports: {} };
  new Function('require', 'exports', 'module', code)((id) => {
    if (id.startsWith('@babel/runtime/')) return require(id);
    assert.ok(Object.hasOwn(mocks, id), `Unexpected import ${id}`);
    return mocks[id];
  }, mod.exports, mod);
  return mod.exports;
}

test('config auto-discovery works across Wi-Fi LAN and mobile data Render fallback', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  // Case 1: On Wi-Fi with local server running, LAN responds fast without waiting for Render
  let mode = 'wifi';
  globalThis.fetch = async (url, init) => {
    if (mode === 'wifi' && url.startsWith('http://10.0.9.36:3000')) {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    if (mode === 'mobile-data' && url.startsWith('https://tonedrop-server.onrender.com')) {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    if (init?.signal?.aborted) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      throw err;
    }
    throw new Error('Network unreachable');
  };

  const cfg = loadConfig({ savedUrl: 'http://10.0.9.36:3000' });
  const wifiRes = await cfg.discoverHealthyApiUrl({ forceRefresh: true });
  assert.deepEqual(wifiRes, { url: 'http://10.0.9.36:3000', ok: true });
  assert.equal(await cfg.getApiUrl(), 'http://10.0.9.36:3000');

  // Case 2: User switches to mobile data — LAN fails, Render succeeds automatically even with saved LAN IP
  mode = 'mobile-data';
  const mobileRes = await cfg.discoverHealthyApiUrl({ forceRefresh: true });
  assert.deepEqual(mobileRes, { url: 'https://tonedrop-server.onrender.com', ok: true });
  assert.equal(await cfg.getApiUrl(), 'https://tonedrop-server.onrender.com');
});

test('config falls back to production Render URL when active-tunnel.json is null or dead tunnel', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  globalThis.fetch = async (url) => {
    if (url.startsWith('https://tonedrop-server.onrender.com')) {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    throw new Error('ECONNREFUSED');
  };

  const cfg = loadConfig({ activeTunnel: { url: 'https://dead-tunnel.trycloudflare.com' } });
  const res = await cfg.discoverHealthyApiUrl({ forceRefresh: true });
  assert.deepEqual(res, { url: 'https://tonedrop-server.onrender.com', ok: true });
});
