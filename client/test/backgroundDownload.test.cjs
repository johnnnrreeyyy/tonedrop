const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { transformSync } = require('@babel/core');

function loadModule(relPath, mocks) {
  const file = path.join(__dirname, '..', relPath);
  const { code } = transformSync(readFileSync(file, 'utf8'), {
    babelrc: false,
    configFile: false,
    presets: [require.resolve('babel-preset-expo')],
    filename: file,
  });
  const mod = { exports: {} };
  new Function('require', 'exports', 'module', code)((id) => {
    if (id.startsWith('@babel/runtime/')) return require(id);
    assert.ok(Object.hasOwn(mocks, id), `Unexpected import ${id}`);
    return mocks[id];
  }, mod.exports, mod);
  return mod.exports;
}

test('downloadProgress computes real percentage, speed, and ETA only from actual transferred bytes', () => {
  const noop = () => null;
  const { downloadProgress } = loadModule('src/DownloadManagerModal.js', {
    'react-native': { FlatList: noop, Image: noop, Modal: noop, Pressable: noop, StyleSheet: { create: (s) => s }, Text: noop, View: noop },
    'react-native-safe-area-context': { SafeAreaView: noop },
    'react/jsx-runtime': { jsx: noop, jsxs: noop, Fragment: noop },
  });

  const active = downloadProgress({
    status: 'downloading',
    bytes: 18_600_000,
    totalBytes: 25_000_000,
    speed: 2_400_000,
  });
  assert.equal(active.percent, 74);
  assert.match(active.stats, /17\.7 MB \/ 23\.8 MB/);
  assert.match(active.stats, /2\.3 MB\/s/);
  assert.match(active.stats, /3s left/);

  const unknownTotal = downloadProgress({
    status: 'downloading',
    bytes: 524_288,
    totalBytes: 0,
    speed: 131_072,
  });
  assert.equal(unknownTotal.percent, null);
  assert.match(unknownTotal.stats, /512\.0 KB downloaded/);
  assert.match(unknownTotal.stats, /128\.0 KB\/s/);

  const preparing = downloadProgress({
    status: 'converting',
    bytes: 0,
    totalBytes: 0,
    speed: 0,
  });
  assert.equal(preparing.percent, null);
  assert.equal(preparing.stats, '');
});

test('parseDownloadLink and nativeDownloadHistoryEntry route notifications to manager or media players', () => {
  const { parseDownloadLink, nativeDownloadHistoryEntry } = loadModule('src/nativeDownloads.js', {
    expo: { requireOptionalNativeModule: () => null },
    'react-native': { Platform: { OS: 'android', Version: 35 } },
  });

  assert.deepEqual(parseDownloadLink('tonedrop://downloads'), { id: null });
  const jobId = '12345678-1234-1234-1234-1234567890ab';
  assert.deepEqual(parseDownloadLink(`tonedrop://downloads/${jobId}`), { id: jobId });
  assert.equal(parseDownloadLink('https://example.com/other'), null);

  const entry = nativeDownloadHistoryEntry({
    id: jobId,
    serverId: jobId,
    apiBase: 'https://api.example.com',
    title: 'Sample Track',
    ext: 'mp3',
    quality: '320k',
    url: 'https://www.youtube.com/watch?v=abc',
    platform: 'YouTube',
    localUri: 'file:///data/sample.mp3',
    totalBytes: 4096000,
    finishedAt: 1796206000000,
  });
  assert.equal(entry.id, jobId);
  assert.equal(entry.ext, 'mp3');
  assert.equal(entry.remoteUrl, `https://api.example.com/api/file/${jobId}`);
  assert.equal(entry.localUri, 'file:///data/sample.mp3');
});

test('removing or clearing items from Recent Drops keeps them in Media Library', async () => {
  const store = new Map();
  const historyMod = loadModule('src/history.js', {
    '@react-native-async-storage/async-storage': {
      getItem: async (k) => store.get(k) ?? null,
      setItem: async (k, v) => store.set(k, v),
      removeItem: async (k) => store.delete(k),
    },
  });

  await historyMod.addHistory({ id: 'a1', title: 'Song 1', ext: 'mp3', at: 1 });
  await historyMod.addHistory({ id: 'v1', title: 'Video 1', ext: 'mp4', at: 2 });

  const afterHide = await historyMod.hideRecentHistoryItem('v1');
  assert.equal(afterHide.length, 2);
  assert.deepEqual(afterHide.filter((i) => !i.hiddenFromRecent).map((i) => i.id), ['a1']);

  const afterClearRecent = await historyMod.clearRecentHistory();
  assert.equal(afterClearRecent.length, 2);
  assert.equal(afterClearRecent.filter((i) => !i.hiddenFromRecent).length, 0);

  // Explicit delete from Media Library removes it completely.
  const afterLibraryDelete = await historyMod.removeHistoryItem('a1');
  assert.deepEqual(afterLibraryDelete.map((i) => i.id), ['v1']);
});
