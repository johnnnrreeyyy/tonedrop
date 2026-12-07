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

test('fetchVideoInfo forwards AbortSignal and returns aborted marker on consecutive link paste', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  let sawSignal = null;
  globalThis.fetch = async (_url, init) => {
    sawSignal = init?.signal;
    if (sawSignal?.aborted) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      throw err;
    }
    return new Response(JSON.stringify({ ok: true, title: 'FB Photo', images: ['https://scontent.fbcdn.net/a.jpg'] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const dl = loadModule('src/download.js', {
    '@react-native-async-storage/async-storage': {},
    'expo-file-system/legacy': {},
    'expo-file-system': { DownloadTask: {}, File: {} },
    'expo-sharing': {},
    'react-native': { Platform: { OS: 'android' } },
    '../config': { getApiUrl: async () => 'http://127.0.0.1:3000' },
    './backgroundDownload': { loadActiveDownload: async () => null, saveActiveDownload: async () => {} },
    './imageMedia': {
      getWebUrl: (v) => v,
      hasImageSignature: () => true,
      IMAGE_MIME_TYPES: { jpg: 'image/jpeg' },
      isImageExtension: () => true,
    },
    './gallerySave': { formatGallerySaveError: (e) => e?.message, writeToGallery: async () => {} },
  });

  const controller = new AbortController();
  controller.abort();
  const abortedResult = await dl.fetchVideoInfo('https://www.facebook.com/posts/1', { signal: controller.signal });
  assert.equal(sawSignal, controller.signal);
  assert.deepEqual(abortedResult, { aborted: true });

  const okResult = await dl.fetchVideoInfo('https://www.facebook.com/posts/2');
  assert.equal(okResult.ok, true);
  assert.equal(okResult.images.length, 1);
});

test('App.js clears carousel state, aborts stale requests, and never fabricates Facebook fallback previews', () => {
  const appSource = readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8');

  // Aborts previous analyze request when pasting a new link
  assert.match(appSource, /analyzeAbortRef\.current\.abort\(\)/);
  assert.match(appSource, /if \(requestId !== analyzeRequestRef\.current \|\| meta\?\.aborted\) return;/);

  // Resets previous preview, selection, and carousel scroll state on URL change
  assert.match(appSource, /setPreviewMeta\(null\)/);
  assert.match(appSource, /setPreviewImageIndex\(null\)/);
  assert.match(appSource, /resetCarouselSelection\(\)/);
  assert.match(appSource, /carouselRef\.current\?\.scrollToOffset/);

  // Carousel activates only for >1 images on Facebook (1 image uses single-image preview)
  assert.match(appSource, /\(previewMeta\.images\?\.length > 1 \|\| \(tikTokLink && previewMeta\.images\?\.length === 1\)\)/);
  assert.match(appSource, /carouselDotsRow:\s*\{[^}]*flexWrap:\s*'wrap'/s);

  // Facebook and Instagram failures show error rather than fabricating a fake preview
  assert.match(appSource, /if \(facebook && \(!meta \|\| !meta\.ok\)\)/);
  assert.match(appSource, /if \(instagram && \(!meta \|\| !meta\.ok\)\)/);
  assert.doesNotMatch(appSource, /platform\?\.id === 'facebook' \|\| platform\?\.id === 'instagram'/);

  // Thumbnail strip uses virtualized FlatList and mixed-media posts allow switching back to Photos
  assert.match(appSource, /ref=\{thumbStripRef\}/);
  assert.match(appSource, /previewMeta\.partial && previewMeta\.partialMessage/);
  assert.match(appSource, /previewMeta\.isImage && \(previewMeta\.images\?\.length \|\| 0\) > 0/);
});
