import AsyncStorage from '@react-native-async-storage/async-storage';

export const PLAYLISTS_KEY = 'tonedrop:playlists:v1';
export const RECENTLY_PLAYED_KEY = 'tonedrop:recently-played:v1';
export const PLAYBACK_STATE_KEY = 'tonedrop:audio-queue:v1';
const MAX_RECENTLY_PLAYED = 40;
const VALID_REPEAT_MODES = new Set(['off', 'all', 'one']);

export const DEFAULT_PLAYBACK_STATE = {
  queue: [],
  currentIndex: -1,
  shuffle: false,
  repeatMode: 'off',
  positionMs: 0,
  activePlaylistId: null,
  updatedAt: 0,
};

export function sanitizeTrackSnapshot(track) {
  if (!track || !track.id) return null;
  return {
    id: String(track.id),
    title: String(track.title || 'Untitled Track'),
    author: track.author ? String(track.author) : '',
    thumbnail: track.thumbnail ? String(track.thumbnail) : null,
    localUri: track.localUri ? String(track.localUri) : null,
    remoteUrl: track.remoteUrl ? String(track.remoteUrl) : null,
    url: track.url ? String(track.url) : null,
    ext: track.ext || 'mp3',
    quality: track.quality ? String(track.quality) : '128k',
    sizeBytes: Number.isFinite(track.sizeBytes) ? track.sizeBytes : null,
    durationMs: Number.isFinite(track.durationMs) ? track.durationMs : 0,
    at: Number.isFinite(track.at) ? track.at : Date.now(),
    playedAt: Number.isFinite(track.playedAt) ? track.playedAt : undefined,
  };
}

function normalizePlaylist(raw) {
  if (!raw || typeof raw !== 'object' || !raw.id) return null;
  const uniqueIds = [];
  const seen = new Set();
  for (const tid of Array.isArray(raw.trackIds) ? raw.trackIds : []) {
    if (!tid) continue;
    const key = String(tid);
    if (!seen.has(key)) {
      seen.add(key);
      uniqueIds.push(key);
    }
  }
  return {
    id: String(raw.id),
    name: String(raw.name || 'Untitled Playlist').trim() || 'Untitled Playlist',
    description: raw.description ? String(raw.description).trim() : '',
    trackIds: uniqueIds,
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : Date.now(),
  };
}

export function makePlaylist({ name, description = '', trackIds = [] } = {}) {
  const now = Date.now();
  const normalized = normalizePlaylist({
    id: `pl-${now}-${Math.random().toString(36).slice(2, 7)}`,
    name: (name || '').trim() || 'My Playlist',
    description,
    trackIds,
    createdAt: now,
    updatedAt: now,
  });
  return normalized;
}

export async function loadPlaylists() {
  try {
    const raw = await AsyncStorage.getItem(PLAYLISTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizePlaylist).filter(Boolean);
  } catch {
    return [];
  }
}

export async function savePlaylists(playlists) {
  const normalized = (Array.isArray(playlists) ? playlists : [])
    .map(normalizePlaylist)
    .filter(Boolean);
  await AsyncStorage.setItem(PLAYLISTS_KEY, JSON.stringify(normalized));
  return normalized;
}

export function insertPlaylist(playlists, playlist) {
  const clean = normalizePlaylist(playlist);
  if (!clean) return Array.isArray(playlists) ? playlists : [];
  return [clean, ...(Array.isArray(playlists) ? playlists.filter((p) => p?.id !== clean.id) : [])];
}

export function renamePlaylist(playlists, playlistId, { name, description } = {}) {
  const nextName = typeof name === 'string' ? name.trim() : '';
  return (Array.isArray(playlists) ? playlists : []).map((pl) => {
    if (pl?.id !== playlistId) return pl;
    return {
      ...pl,
      name: nextName || pl.name,
      description: typeof description === 'string' ? description.trim() : pl.description || '',
      updatedAt: Date.now(),
    };
  });
}

export function deletePlaylist(playlists, playlistId) {
  return (Array.isArray(playlists) ? playlists : []).filter((pl) => pl?.id !== playlistId);
}

export function addTracksToPlaylist(playlists, playlistId, trackIds = []) {
  const additions = (Array.isArray(trackIds) ? trackIds : [trackIds])
    .filter(Boolean)
    .map((id) => String(id));
  if (additions.length === 0) return Array.isArray(playlists) ? playlists : [];

  return (Array.isArray(playlists) ? playlists : []).map((pl) => {
    if (pl?.id !== playlistId) return pl;
    const seen = new Set(pl.trackIds || []);
    const merged = [...(pl.trackIds || [])];
    let changed = false;
    for (const id of additions) {
      if (!seen.has(id)) {
        seen.add(id);
        merged.push(id);
        changed = true;
      }
    }
    if (!changed) return pl;
    return { ...pl, trackIds: merged, updatedAt: Date.now() };
  });
}

export function removeTrackFromPlaylist(playlists, playlistId, trackId) {
  const target = String(trackId || '');
  return (Array.isArray(playlists) ? playlists : []).map((pl) => {
    if (pl?.id !== playlistId) return pl;
    const nextIds = (pl.trackIds || []).filter((id) => id !== target);
    if (nextIds.length === (pl.trackIds || []).length) return pl;
    return { ...pl, trackIds: nextIds, updatedAt: Date.now() };
  });
}

export function reorderPlaylistTracks(playlists, playlistId, fromIndex, toIndex) {
  return (Array.isArray(playlists) ? playlists : []).map((pl) => {
    if (pl?.id !== playlistId) return pl;
    const ids = [...(pl.trackIds || [])];
    if (
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= ids.length ||
      toIndex >= ids.length ||
      fromIndex === toIndex
    ) {
      return pl;
    }
    const [moved] = ids.splice(fromIndex, 1);
    ids.splice(toIndex, 0, moved);
    return { ...pl, trackIds: ids, updatedAt: Date.now() };
  });
}

export function removeTrackFromAllPlaylists(playlists, trackId) {
  const target = String(trackId || '');
  return (Array.isArray(playlists) ? playlists : []).map((pl) => {
    const nextIds = (pl?.trackIds || []).filter((id) => id !== target);
    if (nextIds.length === (pl?.trackIds || []).length) return pl;
    return { ...pl, trackIds: nextIds, updatedAt: Date.now() };
  });
}

export function resolvePlaylistTracks(playlist, audioLibrary = []) {
  if (!playlist || !Array.isArray(playlist.trackIds)) return [];
  const byId = new Map();
  for (const item of Array.isArray(audioLibrary) ? audioLibrary : []) {
    if (item?.id) byId.set(String(item.id), item);
  }
  return playlist.trackIds.map((id) => byId.get(String(id))).filter(Boolean);
}

export async function loadRecentlyPlayed() {
  try {
    const raw = await AsyncStorage.getItem(RECENTLY_PLAYED_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(sanitizeTrackSnapshot).filter(Boolean);
  } catch {
    return [];
  }
}

export async function saveRecentlyPlayed(entries) {
  const clean = (Array.isArray(entries) ? entries : [])
    .map(sanitizeTrackSnapshot)
    .filter(Boolean)
    .slice(0, MAX_RECENTLY_PLAYED);
  await AsyncStorage.setItem(RECENTLY_PLAYED_KEY, JSON.stringify(clean));
  return clean;
}

export function pushRecentlyPlayed(entries, track) {
  const snapshot = sanitizeTrackSnapshot(track);
  if (!snapshot) return Array.isArray(entries) ? entries : [];
  const entry = { ...snapshot, playedAt: Date.now() };
  const filtered = (Array.isArray(entries) ? entries : []).filter(
    (item) => item?.id !== entry.id
  );
  return [entry, ...filtered].slice(0, MAX_RECENTLY_PLAYED);
}

export function removeFromRecentlyPlayed(entries, trackId) {
  return (Array.isArray(entries) ? entries : []).filter((item) => item?.id !== trackId);
}

export function resolveRecentlyPlayed(entries, audioLibrary = []) {
  const byId = new Map();
  for (const item of Array.isArray(audioLibrary) ? audioLibrary : []) {
    if (item?.id) byId.set(String(item.id), item);
  }
  return (Array.isArray(entries) ? entries : []).map((entry) => {
    const live = byId.get(String(entry.id));
    if (!live) return entry;
    return {
      ...entry,
      ...live,
      playedAt: entry.playedAt,
      durationMs: live.durationMs || entry.durationMs || 0,
    };
  });
}

export async function loadPlaybackState() {
  try {
    const raw = await AsyncStorage.getItem(PLAYBACK_STATE_KEY);
    if (!raw) return { ...DEFAULT_PLAYBACK_STATE };
    const parsed = JSON.parse(raw);
    const queue = (Array.isArray(parsed?.queue) ? parsed.queue : [])
      .map(sanitizeTrackSnapshot)
      .filter(Boolean);
    const rawIndex = Number.isInteger(parsed?.currentIndex) ? parsed.currentIndex : -1;
    const currentIndex =
      queue.length === 0 ? -1 : Math.max(0, Math.min(rawIndex, queue.length - 1));
    const repeatMode = VALID_REPEAT_MODES.has(parsed?.repeatMode)
      ? parsed.repeatMode
      : 'off';
    return {
      queue,
      currentIndex,
      shuffle: Boolean(parsed?.shuffle),
      repeatMode,
      positionMs:
        Number.isFinite(parsed?.positionMs) && parsed.positionMs > 0
          ? Math.round(parsed.positionMs)
          : 0,
      activePlaylistId: parsed?.activePlaylistId ? String(parsed.activePlaylistId) : null,
      updatedAt: Number.isFinite(parsed?.updatedAt) ? parsed.updatedAt : 0,
    };
  } catch {
    return { ...DEFAULT_PLAYBACK_STATE };
  }
}

export async function savePlaybackState(state) {
  const queue = (Array.isArray(state?.queue) ? state.queue : [])
    .map(sanitizeTrackSnapshot)
    .filter(Boolean);
  const currentIndex =
    queue.length === 0
      ? -1
      : Math.max(0, Math.min(Number.isInteger(state?.currentIndex) ? state.currentIndex : 0, queue.length - 1));
  const payload = {
    queue,
    currentIndex,
    shuffle: Boolean(state?.shuffle),
    repeatMode: VALID_REPEAT_MODES.has(state?.repeatMode) ? state.repeatMode : 'off',
    positionMs:
      Number.isFinite(state?.positionMs) && state.positionMs > 0
        ? Math.round(state.positionMs)
        : 0,
    activePlaylistId: state?.activePlaylistId ? String(state.activePlaylistId) : null,
    updatedAt: Date.now(),
  };
  await AsyncStorage.setItem(PLAYBACK_STATE_KEY, JSON.stringify(payload));
  return payload;
}

export function reconcileQueueWithLibrary(queue = [], audioLibrary = []) {
  const byId = new Map();
  for (const item of Array.isArray(audioLibrary) ? audioLibrary : []) {
    if (item?.id) byId.set(String(item.id), item);
  }
  return (Array.isArray(queue) ? queue : []).map((track) => {
    const live = byId.get(String(track?.id));
    if (!live) return track;
    return {
      ...track,
      ...live,
      durationMs: live.durationMs || track.durationMs || 0,
    };
  });
}

export function reorderQueue(queue = [], currentIndex = -1, fromIndex, toIndex) {
  const next = [...queue];
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= next.length ||
    toIndex >= next.length ||
    fromIndex === toIndex
  ) {
    return { queue: next, currentIndex };
  }
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);

  let nextIdx = currentIndex;
  if (currentIndex === fromIndex) {
    nextIdx = toIndex;
  } else if (fromIndex < currentIndex && toIndex >= currentIndex) {
    nextIdx = currentIndex - 1;
  } else if (fromIndex > currentIndex && toIndex <= currentIndex) {
    nextIdx = currentIndex + 1;
  }
  return { queue: next, currentIndex: nextIdx };
}

export function removeFromQueue(queue = [], currentIndex = -1, removeIndex) {
  if (removeIndex < 0 || removeIndex >= queue.length) {
    return { queue: [...queue], currentIndex, removedCurrent: false };
  }
  const next = queue.filter((_, idx) => idx !== removeIndex);
  if (next.length === 0) {
    return { queue: [], currentIndex: -1, removedCurrent: removeIndex === currentIndex };
  }
  if (removeIndex === currentIndex) {
    return {
      queue: next,
      currentIndex: Math.min(removeIndex, next.length - 1),
      removedCurrent: true,
    };
  }
  if (removeIndex < currentIndex) {
    return { queue: next, currentIndex: currentIndex - 1, removedCurrent: false };
  }
  return { queue: next, currentIndex, removedCurrent: false };
}

export function insertNextInQueue(queue = [], currentIndex = -1, track) {
  const clean = sanitizeTrackSnapshot(track);
  if (!clean) return { queue: [...queue], currentIndex };
  const existingIdx = queue.findIndex((t) => t?.id === clean.id);
  if (existingIdx === currentIndex && currentIndex >= 0) {
    return { queue: [...queue], currentIndex };
  }

  let working = [...queue];
  let adjCurrent = currentIndex;
  if (existingIdx !== -1) {
    working.splice(existingIdx, 1);
    if (existingIdx < adjCurrent) {
      adjCurrent -= 1;
    }
  }
  const insertAt = adjCurrent >= 0 ? Math.min(working.length, adjCurrent + 1) : 0;
  working.splice(insertAt, 0, clean);
  return {
    queue: working,
    currentIndex: adjCurrent >= 0 ? adjCurrent : 0,
  };
}

export function appendToQueue(queue = [], currentIndex = -1, track) {
  const clean = sanitizeTrackSnapshot(track);
  if (!clean) return { queue: [...queue], currentIndex };
  const existingIdx = queue.findIndex((t) => t?.id === clean.id);
  if (existingIdx !== -1) {
    return {
      queue: queue.map((item, idx) => (idx === existingIdx ? { ...item, ...clean } : item)),
      currentIndex: currentIndex >= 0 ? currentIndex : 0,
    };
  }
  return {
    queue: [...queue, clean],
    currentIndex: currentIndex >= 0 ? currentIndex : 0,
  };
}

export function buildShuffledQueue(queue = [], currentIndex = -1) {
  if (!Array.isArray(queue) || queue.length <= 1) {
    return { queue: [...(queue || [])], currentIndex: queue?.length ? 0 : -1 };
  }
  const hasCurrent = currentIndex >= 0 && currentIndex < queue.length;
  const anchor = hasCurrent ? queue[currentIndex] : null;
  const rest = hasCurrent ? queue.filter((_, i) => i !== currentIndex) : [...queue];
  for (let i = rest.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return {
    queue: anchor ? [anchor, ...rest] : rest,
    currentIndex: 0,
  };
}

export function getNextIndex(queueLength, currentIndex, { repeatMode = 'off' } = {}) {
  if (!queueLength || queueLength <= 0) return -1;
  if (currentIndex < 0) return 0;
  if (currentIndex + 1 < queueLength) return currentIndex + 1;
  return repeatMode === 'all' ? 0 : -1;
}

export function getPrevIndex(queueLength, currentIndex, { repeatMode = 'off' } = {}) {
  if (!queueLength || queueLength <= 0) return -1;
  if (currentIndex < 0) return 0;
  if (currentIndex > 0) return currentIndex - 1;
  return repeatMode === 'all' ? queueLength - 1 : 0;
}
