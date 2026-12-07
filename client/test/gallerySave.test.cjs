const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { transformSync } = require('@babel/core');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/n1sAAAAASUVORK5CYII=', 'base64');
const source = 'file:///cache/slide.png';

function loadSource(name, modules) {
  const file = path.join(__dirname, '..', 'src', `${name}.js`);
  const { code } = transformSync(readFileSync(file, 'utf8'), {
    babelrc: false,
    configFile: false,
    plugins: [require.resolve('@babel/plugin-transform-modules-commonjs')],
  });
  const module = { exports: {} };
  new Function('require', 'exports', 'module', code)((id) => {
    assert.ok(Object.hasOwn(modules, id), `Unexpected import ${id}`);
    const dependency = modules[id];
    if (dependency instanceof Error) throw dependency;
    return dependency;
  }, module.exports, module);
  return module.exports;
}

function fixture({ sdk = 35, os = 'android', modern, legacy = {}, nativeFileSystem = {}, storageAccessFramework, files = new Map(), stored = new Map() } = {}) {
  const fileSystem = {
    cacheDirectory: 'file:///cache/',
    documentDirectory: 'file:///documents/',
    EncodingType: { Base64: 'base64' },
    StorageAccessFramework: storageAccessFramework,
    getInfoAsync: async (uri) => ({ exists: files.has(uri), size: files.get(uri)?.length }),
    makeDirectoryAsync: async () => {},
    copyAsync: async ({ from, to }) => files.set(to, Buffer.from(files.get(from))),
    deleteAsync: async (uri) => files.delete(uri),
    readAsStringAsync: async (uri, { position = 0, length, encoding }) =>
      files.get(uri).subarray(position, length === undefined ? undefined : position + length).toString(encoding),
  };
  const imports = {
    'react-native': { Platform: { OS: os, Version: sdk } },
    'expo-file-system/legacy': fileSystem,
    'expo-file-system': nativeFileSystem,
    'expo-media-library': modern ?? { Asset: { create: async () => ({ id: 'gallery-item' }) } },
    'expo-media-library/legacy': {
      getPermissionsAsync: async () => assert.fail('Unexpected legacy permissions check'),
      requestPermissionsAsync: async () => assert.fail('Unexpected legacy permission request'),
      saveToLibraryAsync: async () => assert.fail('Unexpected legacy write'),
      ...legacy,
    },
    '@react-native-async-storage/async-storage': {
      getItem: async (key) => stored.get(key),
      getAllKeys: async () => [...stored.keys()],
      multiGet: async (keys) => keys.map((key) => [key, stored.get(key)]),
      setItem: async (key, value) => stored.set(key, value),
      removeItem: async (key) => stored.delete(key),
    },
    'expo-sharing': {
      isAvailableAsync: async () => assert.fail('Unexpected share fallback for gallery media'),
    },
    '../config': { getApiUrl: async () => assert.fail('Gallery saves must not make a network request') },
    './backgroundDownload': {
      loadActiveDownload: async () => stored.get('active-download'),
      saveActiveDownload: async (job) => stored.set('active-download', job),
    },
    './imageMedia': loadSource('imageMedia', {}),
  };
  const gallery = loadSource('gallerySave', imports);
  const download = loadSource('download', { ...imports, './gallerySave': gallery });
  return { files, stored, ...gallery, ...download };
}

test('Android 11 and newer add images and videos without a MediaLibrary permission call', async () => {
  const checked = ['getPermissionsAsync', 'requestPermissionsAsync'];
  for (const sdk of [30, 32, 33, 35]) {
    const inserted = [];
    const forbidden = Object.fromEntries(checked.map((name) => [name, () => assert.fail(name)]));
    const app = fixture({ sdk, modern: {
      ...forbidden,
      Asset: { create: async (uri) => { inserted.push(uri); return { id: uri }; } },
    } });
    await app.writeToGallery('file:///documents/picture.png');
    await app.writeToGallery('file:///documents/video.mp4');
    assert.deepEqual(inserted, ['file:///documents/picture.png', 'file:///documents/video.mp4']);
  }
});

test('older Android requests write-only access with an empty granular list', async () => {
  const calls = [];
  const app = fixture({ sdk: 29, legacy: {
    getPermissionsAsync: async (...args) => { calls.push(args); return { granted: false, canAskAgain: true }; },
    requestPermissionsAsync: async (...args) => { calls.push(args); return { granted: true }; },
    saveToLibraryAsync: async (uri) => calls.push(uri),
  } });
  await app.writeToGallery(source);
  assert.deepEqual(calls, [[true, []], [true, []], source]);
});

test('missing modern MediaLibrary in Expo Go uses the permissionless legacy writer on API 33+', async () => {
  const modern = new Error("Cannot find native module 'ExpoMediaLibraryNext'");
  const inserted = [];
  const app = fixture({ sdk: 33, modern, legacy: { saveToLibraryAsync: async (uri) => inserted.push(uri) } });
  await app.writeToGallery(source);
  assert.deepEqual(inserted, [source]);

  const older = fixture({ sdk: 32, modern });
  await assert.rejects(older.writeToGallery(source), /SDK 58-compatible/);
});

test('denied gallery writes preserve verified local files for a retry after restart', async () => {
  const app = fixture({ modern: { Asset: {
    create: async () => { throw new Error("Call to function 'ExpoMediaLibrary.getPermissionsAsync' has been rejected in Expo Go"); },
  } } });
  app.files.set(source, png);
  const stage = (entry) => app.keepPendingGallerySave({ ...entry, id: 'photo-2', at: 1 });
  await assert.rejects(app.saveFile(source, 'Photo 2', 'png', { galleryOnly: true, onGalleryReady: stage }), (err) => {
    assert.equal(err.gallerySaveFailed, true);
    assert.match(err.message, /Update Expo Go/);
    assert.doesNotMatch(err.message, /getPermissionsAsync/);
    return true;
  });
  assert.equal(app.files.has(source), false);

  const restarted = fixture({ files: app.files, stored: app.stored });
  const [pending] = await restarted.loadPendingGallerySaves();
  assert.ok(pending.localUri.startsWith('file:///documents/'));
  assert.deepEqual(restarted.files.get(pending.localUri), png);
  const saved = await restarted.saveFile(pending.localUri, pending.title, pending.ext, { galleryOnly: true });
  assert.equal(saved.type, 'medialibrary');
  assert.equal(saved.localUri, pending.localUri);
  await restarted.removePendingGallerySave(pending.id);
  assert.deepEqual(await restarted.loadPendingGallerySaves(), []);
});

test('iOS adds media using add-only permission and does not write after denial', async () => {
  const asked = [];
  const app = fixture({ os: 'ios', modern: {
    getPermissionsAsync: async (...args) => { asked.push(args); return { granted: false, canAskAgain: true }; },
    requestPermissionsAsync: async (...args) => { asked.push(args); return { granted: false }; },
    Asset: { create: async () => assert.fail('Gallery was written after denial') },
  } });
  await assert.rejects(app.writeToGallery(source), /write permission was denied/);
  assert.deepEqual(asked, [[true], [true]]);
});

test('iOS uses a native background file task and restores a verified completed transfer from disk', async () => {
  const files = new Map();
  const calls = [];
  let releases = 0;
  class File {
    constructor(uri) { this.uri = uri; }
    static createDownloadTask(url, dest, options) {
      calls.push([url, options.sessionType]);
      return {
        state: 'completed',
        downloadAsync: async () => {
          files.set(dest.uri, png);
          options.onProgress({ bytesWritten: png.length, totalBytes: png.length });
          return dest;
        },
        release: () => { releases++; },
      };
    }
  }
  const app = fixture({ os: 'ios', files, nativeFileSystem: { File } });
  const info = { id: 'file-id', title: 'Photo', ext: 'png', fileSize: png.length, apiBase: 'https://backend.example' };
  const progress = [];
  const uri = await app.downloadToDevice(info, (fraction) => progress.push(fraction));
  assert.deepEqual(calls, [['https://backend.example/api/file/file-id', 'background']]);
  assert.deepEqual(progress, [1]);
  assert.equal(releases, 1);
  assert.match(uri, /tonedrop-transfers/);
  const recovered = await app.resumeBackgroundDownload(app.stored.get('active-download'));
  assert.equal(recovered.uri, uri);
  assert.equal(calls.length, 1);
});

test('Android saves TikTok images and videos with spaces, emojis, and Unicode titles using ASCII-safe filenames', async () => {
  const created = [];
  const app = fixture({
    sdk: 35,
    modern: {
      Asset: {
        create: async (uri) => {
          created.push(uri);
          assert.ok(app.files.has(uri), `Missing source file ${uri}`);
          return { id: `asset:${uri}` };
        },
      },
    },
  });

  const jpeg = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.alloc(20, 1),
    Buffer.from([0xff, 0xd9]),
  ]);
  const mp4 = Buffer.concat([
    Buffer.from('\x00\x00\x00\x18ftypmp42', 'latin1'),
    Buffer.alloc(1024, 2),
  ]);

  app.files.set('file:///cache/tt-photo.jpg', jpeg);
  app.files.set('file:///cache/tt-video.mp4', mp4);

  const photo = await app.saveFile(
    'file:///cache/tt-photo.jpg',
    'Philipines Style🇵🇭😂#Southstreet #raider150fi #thailand🇹🇭 (Photo 1)',
    'jpg',
    { galleryOnly: true }
  );
  const video = await app.saveFile(
    'file:///cache/tt-video.mp4',
    'ภาษาไทย 🎬 #fyp Viral Video!',
    'mp4'
  );

  assert.equal(photo.type, 'medialibrary');
  assert.equal(video.type, 'medialibrary');
  assert.equal(created.length, 2);
  for (const uri of created) {
    const fileName = uri.slice(uri.lastIndexOf('/') + 1);
    assert.match(fileName, /^[A-Za-z0-9_-]+\.(?:jpg|mp4)$/);
  }
});

test('Android retries pending gallery saves whose existing localUri contains spaces or Unicode', async () => {
  const legacySaved = [];
  const app = fixture({
    sdk: 35,
    modern: new Error("Cannot find native module 'ExpoMediaLibraryNext'"),
    legacy: {
      saveToLibraryAsync: async (uri) => {
        legacySaved.push(uri);
        assert.ok(app.files.has(uri), `Missing staged file ${uri}`);
      },
    },
  });

  const legacyPendingUri = 'file:///documents/tonedrop-images/Philipines Style thailand Photo 1-abc.jpg';
  app.files.set(legacyPendingUri, Buffer.from('staged-image'));

  await app.writeToGallery(legacyPendingUri);

  assert.equal(legacySaved.length, 1);
  const stagedUri = legacySaved[0];
  assert.notEqual(stagedUri, legacyPendingUri);
  const stagedName = stagedUri.slice(stagedUri.lastIndexOf('/') + 1);
  assert.match(stagedName, /^[A-Za-z0-9_-]+\.jpg$/);
  assert.equal(app.files.has(stagedUri), false);
  assert.equal(app.files.has(legacyPendingUri), true);
});

test('Android MP4 videos save once to gallery without writing a duplicate StorageAccessFramework copy', async () => {
  const createdAssets = [];
  const safWrites = [];
  const stored = new Map([['@tonedrop_saf_download_dir_uri', 'content://com.android.externalstorage/tree/primary%3ADownload']]);
  const app = fixture({
    sdk: 35,
    stored,
    storageAccessFramework: {
      createFileAsync: async (...args) => { safWrites.push(args); return 'content://saf/dup.mp4'; },
      writeAsStringAsync: async (...args) => { safWrites.push(args); },
    },
    modern: {
      Asset: {
        create: async (uri) => {
          createdAssets.push(uri);
          return { id: `asset:${uri}` };
        },
      },
    },
  });

  const mp4 = Buffer.concat([Buffer.from('\x00\x00\x00\x18ftypmp42', 'latin1'), Buffer.alloc(1024, 3)]);
  app.files.set('file:///cache/clip.mp4', mp4);

  const saved = await app.saveFile('file:///cache/clip.mp4', 'TikTok Video', 'mp4');
  assert.equal(saved.type, 'medialibrary');
  assert.equal(createdAssets.length, 1);
  assert.equal(safWrites.length, 0);
});
