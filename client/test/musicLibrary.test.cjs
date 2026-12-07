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

function createMemoryStorage() {
  const store = new Map();
  return {
    async getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    async setItem(k, v) {
      store.set(k, String(v));
    },
    async removeItem(k) {
      store.delete(k);
    },
  };
}

test('playlist CRUD and AsyncStorage persistence preserve track order and prevent duplicates', async () => {
  const storage = createMemoryStorage();
  const ml = loadModule('src/musicLibrary.js', {
    '@react-native-async-storage/async-storage': storage,
  });

  const pl = ml.makePlaylist({ name: 'Late Night Drive', trackIds: ['t1', 't2', 't1'] });
  assert.deepEqual(pl.trackIds, ['t1', 't2']);

  let lists = ml.insertPlaylist([], pl);
  lists = ml.addTracksToPlaylist(lists, pl.id, ['t2', 't3', 't4']);
  assert.deepEqual(lists[0].trackIds, ['t1', 't2', 't3', 't4']);

  lists = ml.reorderPlaylistTracks(lists, pl.id, 3, 1);
  assert.deepEqual(lists[0].trackIds, ['t1', 't4', 't2', 't3']);

  lists = ml.renamePlaylist(lists, pl.id, { name: 'Gym Mix' });
  assert.equal(lists[0].name, 'Gym Mix');

  lists = ml.removeTrackFromPlaylist(lists, pl.id, 't4');
  assert.deepEqual(lists[0].trackIds, ['t1', 't2', 't3']);

  await ml.savePlaylists(lists);
  const reloaded = await ml.loadPlaylists();
  assert.equal(reloaded.length, 1);
  assert.equal(reloaded[0].name, 'Gym Mix');
  assert.deepEqual(reloaded[0].trackIds, ['t1', 't2', 't3']);

  const resolved = ml.resolvePlaylistTracks(reloaded[0], [
    { id: 't2', title: 'Two' },
    { id: 't1', title: 'One' },
  ]);
  assert.deepEqual(
    resolved.map((t) => t.id),
    ['t1', 't2']
  );

  const afterDelete = ml.deletePlaylist(reloaded, pl.id);
  assert.equal(afterDelete.length, 0);
});

test('recently played history deduplicates and resolves live local URIs', async () => {
  const storage = createMemoryStorage();
  const ml = loadModule('src/musicLibrary.js', {
    '@react-native-async-storage/async-storage': storage,
  });

  let recent = ml.pushRecentlyPlayed([], { id: 'a1', title: 'Track A' });
  recent = ml.pushRecentlyPlayed(recent, { id: 'a2', title: 'Track B' });
  recent = ml.pushRecentlyPlayed(recent, { id: 'a1', title: 'Track A Updated' });
  assert.deepEqual(
    recent.map((r) => r.id),
    ['a1', 'a2']
  );

  await ml.saveRecentlyPlayed(recent);
  const reloaded = await ml.loadRecentlyPlayed();
  const resolved = ml.resolveRecentlyPlayed(reloaded, [
    { id: 'a1', title: 'Track A', localUri: 'file:///music/a1.mp3', durationMs: 185000 },
  ]);
  assert.equal(resolved[0].localUri, 'file:///music/a1.mp3');
  assert.equal(resolved[0].durationMs, 185000);
});

test('playing queue operations, shuffle anchoring, repeat navigation, and state restore', async () => {
  const storage = createMemoryStorage();
  const ml = loadModule('src/musicLibrary.js', {
    '@react-native-async-storage/async-storage': storage,
  });

  const tracks = [
    { id: '1', title: 'One', localUri: 'file:///1.mp3' },
    { id: '2', title: 'Two', localUri: 'file:///2.mp3' },
    { id: '3', title: 'Three', localUri: 'file:///3.mp3' },
  ];

  const inserted = ml.insertNextInQueue(tracks, 0, { id: '4', title: 'Four', localUri: 'file:///4.mp3' });
  assert.deepEqual(
    inserted.queue.map((t) => t.id),
    ['1', '4', '2', '3']
  );
  assert.equal(inserted.currentIndex, 0);

  const moved = ml.reorderQueue(inserted.queue, 1, 3, 0);
  assert.deepEqual(
    moved.queue.map((t) => t.id),
    ['3', '1', '4', '2']
  );
  assert.equal(moved.currentIndex, 2);

  const removed = ml.removeFromQueue(moved.queue, 2, 1);
  assert.deepEqual(
    removed.queue.map((t) => t.id),
    ['3', '4', '2']
  );
  assert.equal(removed.currentIndex, 1);
  assert.equal(removed.removedCurrent, false);

  const shuffled = ml.buildShuffledQueue(tracks, 1);
  assert.equal(shuffled.queue[0].id, '2');
  assert.equal(shuffled.currentIndex, 0);
  assert.equal(shuffled.queue.length, 3);

  assert.equal(ml.getNextIndex(3, 2, { repeatMode: 'off' }), -1);
  assert.equal(ml.getNextIndex(3, 2, { repeatMode: 'all' }), 0);
  assert.equal(ml.getPrevIndex(3, 0, { repeatMode: 'off' }), 0);
  assert.equal(ml.getPrevIndex(3, 0, { repeatMode: 'all' }), 2);

  await ml.savePlaybackState({
    queue: tracks,
    currentIndex: 1,
    shuffle: true,
    repeatMode: 'all',
    positionMs: 42000,
    activePlaylistId: 'pl-1',
  });
  const restored = await ml.loadPlaybackState();
  assert.equal(restored.queue.length, 3);
  assert.equal(restored.currentIndex, 1);
  assert.equal(restored.shuffle, true);
  assert.equal(restored.repeatMode, 'all');
  assert.equal(restored.positionMs, 42000);
  assert.equal(restored.activePlaylistId, 'pl-1');
});

test('lock-screen metadata & native audio session helpers match expo-audio requirements', () => {
  const storage = createMemoryStorage();
  const ml = loadModule('src/musicLibrary.js', {
    '@react-native-async-storage/async-storage': storage,
  });

  const noop = () => {};
  const loadAudioHook = ({ os = 'android', inExpoGo = false } = {}) =>
    loadModule('src/useAudioPlayer.js', {
      react: {
        useCallback: (fn) => fn,
        useEffect: noop,
        useRef: (v) => ({ current: v }),
        useState: (v) => [v, noop],
      },
      'react-native': { AppState: { addEventListener: () => ({ remove: noop }) }, Platform: { OS: os } },
      expo: { isRunningInExpoGo: () => inExpoGo },
      'expo-audio': { createAudioPlaylist: noop, setAudioModeAsync: async () => {} },
      'expo-file-system/legacy': { getInfoAsync: async () => ({ exists: true }) },
      './musicLibrary': ml,
    });

  const audioMod = loadAudioHook({ os: 'android', inExpoGo: false });
  assert.equal(audioMod.canUseNativeLockScreen(), true);
  assert.equal(loadAudioHook({ os: 'android', inExpoGo: true }).canUseNativeLockScreen(), false);
  assert.equal(loadAudioHook({ os: 'ios', inExpoGo: true }).canUseNativeLockScreen(), true);
  assert.equal(loadAudioHook({ os: 'web', inExpoGo: false }).canUseNativeLockScreen(), false);

  assert.equal(audioMod.repeatModeToNativeLoop('off'), 'none');
  assert.equal(audioMod.repeatModeToNativeLoop('all'), 'all');
  assert.equal(audioMod.repeatModeToNativeLoop('one'), 'single');

  assert.equal(audioMod.LOCK_SCREEN_OPTIONS.showNextTrack, true);
  assert.equal(audioMod.LOCK_SCREEN_OPTIONS.showPreviousTrack, true);

  const metaOffline = audioMod.buildLockScreenMetadata({
    title: 'American Dream',
    author: 'TM Lirik',
    quality: '320k',
    localUri: 'file:///data/tonedrop/song.mp3',
    thumbnail: 'https://cdn.example.com/art.jpg',
  });
  assert.equal(metaOffline.title, 'American Dream');
  assert.equal(metaOffline.artist, 'TM Lirik');
  assert.equal(metaOffline.albumTitle, 'MP3 · 320K · Downloaded music');
  assert.equal(metaOffline.artworkUrl, 'https://cdn.example.com/art.jpg');

  const metaBadThumb = audioMod.buildLockScreenMetadata({
    title: 'Stream Song',
    remoteUrl: 'https://cdn.example.com/song.mp3',
    thumbnail: 'invalid-local-path.png',
  });
  assert.equal(metaBadThumb.albumTitle, 'MP3 · MP3 · Streaming');
  assert.equal(metaBadThumb.artworkUrl, undefined);

  const hookSource = readFileSync(path.join(__dirname, '..', 'src', 'useAudioPlayer.js'), 'utf8');
  assert.match(hookSource, /interruptionMode:\s*'doNotMixPersistent'/);
  assert.match(hookSource, /shouldPlayInBackground:\s*true/);
  assert.match(hookSource, /setActiveForLockScreen\(/);
  assert.match(hookSource, /updateLockScreenMetadata\(/);
});
