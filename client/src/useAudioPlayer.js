import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { isRunningInExpoGo } from 'expo';
import { createAudioPlaylist, setAudioModeAsync } from 'expo-audio';
import * as FileSystem from 'expo-file-system/legacy';
import {
  addTracksToPlaylist,
  appendToQueue,
  buildShuffledQueue,
  deletePlaylist,
  getNextIndex,
  getPrevIndex,
  insertNextInQueue,
  insertPlaylist,
  loadPlaybackState,
  loadPlaylists,
  loadRecentlyPlayed,
  makePlaylist,
  pushRecentlyPlayed,
  reconcileQueueWithLibrary,
  removeFromQueue,
  removeFromRecentlyPlayed,
  removeTrackFromAllPlaylists,
  removeTrackFromPlaylist,
  renamePlaylist,
  reorderPlaylistTracks,
  reorderQueue,
  resolvePlaylistTracks,
  resolveRecentlyPlayed,
  savePlaybackState,
  savePlaylists,
  saveRecentlyPlayed,
} from './musicLibrary';

export const LOCK_SCREEN_OPTIONS = {
  showNextTrack: true,
  showPreviousTrack: true,
  showSeekForward: false,
  showSeekBackward: false,
  seekForwardIntervalSeconds: 10,
  seekBackwardIntervalSeconds: 10,
};

// Expo Go on Android lacks the AudioControlsService manifest entry added by the expo-audio config plugin.
export function canUseNativeLockScreen() {
  if (Platform.OS === 'web') return false;
  if (Platform.OS === 'android' && typeof isRunningInExpoGo === 'function' && isRunningInExpoGo()) {
    return false;
  }
  return true;
}

function updatePlaylistLockScreenMetadata(playlist, track) {
  if (!playlist || !track || !canUseNativeLockScreen()) return;
  try {
    playlist.updateLockScreenMetadata(buildLockScreenMetadata(track));
  } catch {}
}

export function formatPlaybackTime(ms) {
  if (!ms || !Number.isFinite(ms) || ms < 0) return '0:00';
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

export function repeatModeToNativeLoop(repeatMode) {
  if (repeatMode === 'one') return 'single';
  if (repeatMode === 'all') return 'all';
  return 'none';
}

export function isValidArtworkUrl(url) {
  if (!url || typeof url !== 'string') return false;
  return /^(https?:\/\/|file:\/\/)/i.test(url.trim());
}

export function buildLockScreenMetadata(track) {
  if (!track) {
    return {
      title: 'Tonedrop Audio',
      artist: 'Tonedrop',
      albumTitle: 'MP3 · Downloaded music',
    };
  }
  const isOffline = Boolean(
    track.localUri &&
      (String(track.localUri).startsWith('file://') ||
        String(track.localUri).startsWith('content://'))
  );
  const qualityTag = track.quality ? String(track.quality).toUpperCase() : 'MP3';
  const subParts = ['MP3', qualityTag, isOffline ? 'Downloaded music' : 'Streaming'];
  const meta = {
    title: track.title || 'Tonedrop Audio',
    artist: track.author || 'Tonedrop',
    albumTitle: subParts.join(' · '),
  };
  if (isValidArtworkUrl(track.thumbnail)) {
    meta.artworkUrl = String(track.thumbnail).trim();
  }
  return meta;
}

async function configureNativeAudioSession() {
  if (Platform.OS === 'web') return;
  try {
    await setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: 'doNotMixPersistent',
    });
  } catch {
    await setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: 'doNotMix',
    }).catch(() => {});
  }
}

function getPlayableUri(track) {
  return track?.localUri || track?.remoteUrl || null;
}

function rebuildNativeQueueKeepingCurrent(
  playlist,
  nativeCurrentIndex,
  newQueue,
  newCurrentQueueIndex
) {
  if (!playlist || nativeCurrentIndex < 0) return null;
  const total = playlist.trackCount || 0;
  // Remove everything after current native index downward
  for (let i = total - 1; i > nativeCurrentIndex; i -= 1) {
    playlist.remove(i);
  }
  // Remove everything before current native index downward so current becomes index 0
  for (let i = nativeCurrentIndex - 1; i >= 0; i -= 1) {
    playlist.remove(i);
  }

  const nextNativeToQueueIdx = [];
  const beforeTracks = newQueue.slice(0, newCurrentQueueIndex);
  let insertedBefore = 0;
  for (let qIdx = 0; qIdx < beforeTracks.length; qIdx += 1) {
    const uri = getPlayableUri(beforeTracks[qIdx]);
    if (!uri) continue;
    playlist.insert({ uri, name: beforeTracks[qIdx].title || 'Track' }, insertedBefore);
    nextNativeToQueueIdx.push(qIdx);
    insertedBefore += 1;
  }

  nextNativeToQueueIdx.push(newCurrentQueueIndex);

  for (let qIdx = newCurrentQueueIndex + 1; qIdx < newQueue.length; qIdx += 1) {
    const uri = getPlayableUri(newQueue[qIdx]);
    if (!uri) continue;
    playlist.add({ uri, name: newQueue[qIdx].title || 'Track' });
    nextNativeToQueueIdx.push(qIdx);
  }
  return nextNativeToQueueIdx;
}

export function useAudioPlayer({ onTrackEnded, onTrackChanged } = {}) {
  const [currentTrack, setCurrentTrack] = useState(null);
  const [queue, setQueue] = useState([]);
  const [currentIndex, setCurrentIndex] = useState(-1);
  const [activePlaylistId, setActivePlaylistId] = useState(null);
  const [playlists, setPlaylists] = useState([]);
  const [recentlyPlayed, setRecentlyPlayed] = useState([]);
  const [queueRestored, setQueueRestored] = useState(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [positionMs, setPositionMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [audioError, setAudioError] = useState('');
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState('off'); // 'off' | 'all' | 'one'

  const onTrackEndedRef = useRef(onTrackEnded);
  onTrackEndedRef.current = onTrackEnded;
  const onTrackChangedRef = useRef(onTrackChanged);
  onTrackChangedRef.current = onTrackChanged;

  const repeatModeRef = useRef(repeatMode);
  repeatModeRef.current = repeatMode;
  const shuffleRef = useRef(shuffle);
  shuffleRef.current = shuffle;
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const originalQueueRef = useRef([]);
  const currentIndexRef = useRef(currentIndex);
  currentIndexRef.current = currentIndex;
  const currentTrackRef = useRef(currentTrack);
  currentTrackRef.current = currentTrack;
  const positionMsRef = useRef(positionMs);
  positionMsRef.current = positionMs;
  const activePlaylistIdRef = useRef(activePlaylistId);
  activePlaylistIdRef.current = activePlaylistId;
  const playlistsRef = useRef(playlists);
  playlistsRef.current = playlists;
  const recentlyPlayedRef = useRef(recentlyPlayed);
  recentlyPlayedRef.current = recentlyPlayed;

  const nativePlaylistRef = useRef(null);
  const nativeStatusSubRef = useRef(null);
  const nativeTrackSubRef = useRef(null);
  const nativePollRef = useRef(null);
  const nativeToQueueIdxRef = useRef([]);
  const currentNativeIdxRef = useRef(0);
  const webAudioRef = useRef(null);
  const loadSeqRef = useRef(0);
  const lastSavedPosAtRef = useRef(0);

  const persistStateNow = useCallback((overrides = {}) => {
    const payload = {
      queue: overrides.queue !== undefined ? overrides.queue : queueRef.current,
      currentIndex:
        overrides.currentIndex !== undefined ? overrides.currentIndex : currentIndexRef.current,
      shuffle: overrides.shuffle !== undefined ? overrides.shuffle : shuffleRef.current,
      repeatMode:
        overrides.repeatMode !== undefined ? overrides.repeatMode : repeatModeRef.current,
      positionMs:
        overrides.positionMs !== undefined ? overrides.positionMs : positionMsRef.current,
      activePlaylistId:
        overrides.activePlaylistId !== undefined
          ? overrides.activePlaylistId
          : activePlaylistIdRef.current,
    };
    savePlaybackState(payload).catch(() => {});
  }, []);

  const recordPlayed = useCallback((track) => {
    if (!track?.id) return;
    const next = pushRecentlyPlayed(recentlyPlayedRef.current, track);
    recentlyPlayedRef.current = next;
    setRecentlyPlayed(next);
    saveRecentlyPlayed(next).catch(() => {});
  }, []);

  const updateWebMediaSession = useCallback((track, playing, posMs, durMs) => {
    if (Platform.OS !== 'web' || typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }
    try {
      const meta = buildLockScreenMetadata(track);
      if (typeof window !== 'undefined' && typeof window.MediaMetadata === 'function') {
        navigator.mediaSession.metadata = new window.MediaMetadata({
          title: meta.title,
          artist: meta.artist,
          album: meta.albumTitle,
          artwork: meta.artworkUrl ? [{ src: meta.artworkUrl }] : [],
        });
      }
      navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
      if (
        typeof navigator.mediaSession.setPositionState === 'function' &&
        durMs > 0
      ) {
        navigator.mediaSession.setPositionState({
          duration: durMs / 1000,
          playbackRate: 1,
          position: Math.min(durMs / 1000, Math.max(0, (posMs || 0) / 1000)),
        });
      }
    } catch {}
  }, []);

  const unloadCurrent = useCallback(async ({ clearNotification = true } = {}) => {
    if (Platform.OS === 'web') {
      const el = webAudioRef.current;
      if (el) {
        try {
          el.pause();
          el.onloadedmetadata = null;
          el.ontimeupdate = null;
          el.onended = null;
          el.onerror = null;
          el.src = '';
        } catch {}
        webAudioRef.current = null;
      }
      return;
    }

    if (nativePollRef.current) {
      clearInterval(nativePollRef.current);
      nativePollRef.current = null;
    }

    if (nativeStatusSubRef.current) {
      try {
        nativeStatusSubRef.current.remove();
      } catch {}
      nativeStatusSubRef.current = null;
    }

    if (nativeTrackSubRef.current) {
      try {
        nativeTrackSubRef.current.remove();
      } catch {}
      nativeTrackSubRef.current = null;
    }

    const playlist = nativePlaylistRef.current;
    if (playlist) {
      nativePlaylistRef.current = null;
      if (clearNotification && canUseNativeLockScreen()) {
        try {
          playlist.clearLockScreenControls();
        } catch {}
      }
      try {
        playlist.pause();
      } catch {}
      try {
        playlist.destroy();
      } catch {}
    }
  }, []);

  // Configure native audio session and restore persisted playlists, recent, and queue once
  useEffect(() => {
    let alive = true;
    configureNativeAudioSession();

    (async () => {
      const [loadedPlaylists, loadedRecent, restoredQueue] = await Promise.all([
        loadPlaylists(),
        loadRecentlyPlayed(),
        loadPlaybackState(),
      ]);
      if (!alive) return;

      playlistsRef.current = loadedPlaylists;
      setPlaylists(loadedPlaylists);
      recentlyPlayedRef.current = loadedRecent;
      setRecentlyPlayed(loadedRecent);

      if (restoredQueue.queue.length > 0 && restoredQueue.currentIndex >= 0) {
        const track = restoredQueue.queue[restoredQueue.currentIndex] || restoredQueue.queue[0];
        queueRef.current = restoredQueue.queue;
        originalQueueRef.current = restoredQueue.queue;
        currentIndexRef.current = restoredQueue.currentIndex;
        currentTrackRef.current = track;
        shuffleRef.current = restoredQueue.shuffle;
        repeatModeRef.current = restoredQueue.repeatMode;
        activePlaylistIdRef.current = restoredQueue.activePlaylistId;
        positionMsRef.current = restoredQueue.positionMs || 0;

        setQueue(restoredQueue.queue);
        setCurrentIndex(restoredQueue.currentIndex);
        setCurrentTrack(track);
        setShuffle(restoredQueue.shuffle);
        setRepeatMode(restoredQueue.repeatMode);
        setActivePlaylistId(restoredQueue.activePlaylistId);
        setPositionMs(restoredQueue.positionMs || 0);
        setDurationMs(track?.durationMs || 0);
      }
      setQueueRestored(true);
    })();

    return () => {
      alive = false;
      persistStateNow();
      unloadCurrent();
    };
  }, [persistStateNow, unloadCurrent]);

  // Keep state saved when backgrounded and synced immediately when returning to foreground
  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'background' || nextState === 'inactive') {
        persistStateNow();
      } else if (nextState === 'active' && Platform.OS !== 'web') {
        const playlist = nativePlaylistRef.current;
        if (playlist) {
          try {
            const st = playlist.currentStatus;
            if (st) {
              setIsPlaying(Boolean(st.playing));
              if (Number.isFinite(st.currentTime) && st.currentTime >= 0) {
                setPositionMs(Math.round(st.currentTime * 1000));
              }
              if (Number.isFinite(st.duration) && st.duration > 0) {
                setDurationMs(Math.round(st.duration * 1000));
              }
              const nativeIdx = st.currentIndex;
              if (
                Number.isInteger(nativeIdx) &&
                nativeIdx !== currentNativeIdxRef.current &&
                nativeIdx >= 0 &&
                nativeIdx < nativeToQueueIdxRef.current.length
              ) {
                const qIdx = nativeToQueueIdxRef.current[nativeIdx];
                const qTrack = queueRef.current[qIdx];
                if (qTrack) {
                  currentNativeIdxRef.current = nativeIdx;
                  currentIndexRef.current = qIdx;
                  currentTrackRef.current = qTrack;
                  setCurrentIndex(qIdx);
                  setCurrentTrack(qTrack);
                  updatePlaylistLockScreenMetadata(playlist, qTrack);
                }
              }
            }
          } catch {}
        }
      }
    });
    return () => sub.remove();
  }, [persistStateNow]);

  const setLoadingTrack = useCallback((track) => {
    setCurrentTrack(track);
    currentTrackRef.current = track;
    setIsLoading(true);
    setAudioError('');
    setAutoplayBlocked(false);
    setPositionMs(0);
    setDurationMs(track?.durationMs || 0);
  }, []);

  const setTrackError = useCallback((msg) => {
    setIsLoading(false);
    setIsPlaying(false);
    setAudioError(msg || 'Could not play audio.');
  }, []);

  const clearTrackError = useCallback(() => {
    setAudioError('');
  }, []);

  const applyQueueState = useCallback(
    (nextQueue, nextIndex, nextPlaylistId = activePlaylistIdRef.current) => {
      queueRef.current = nextQueue;
      currentIndexRef.current = nextIndex;
      activePlaylistIdRef.current = nextPlaylistId;
      setQueue(nextQueue);
      setCurrentIndex(nextIndex);
      setActivePlaylistId(nextPlaylistId);
      const nextTrack = nextIndex >= 0 && nextIndex < nextQueue.length ? nextQueue[nextIndex] : null;
      if (nextTrack) {
        currentTrackRef.current = nextTrack;
        setCurrentTrack(nextTrack);
      }
      persistStateNow({
        queue: nextQueue,
        currentIndex: nextIndex,
        activePlaylistId: nextPlaylistId,
      });
    },
    [persistStateNow]
  );

  const loadWebAudioAtIndex = useCallback(
    async (
      workingQueue,
      targetIndex,
      { autoPlay = true, startPositionMs = 0, seq = loadSeqRef.current } = {}
    ) => {
      const track = workingQueue[targetIndex];
      if (!track) return false;
      const sourceUri = getPlayableUri(track);
      if (!sourceUri) {
        setIsLoading(false);
        setAudioError('Audio file is unavailable for playback.');
        return false;
      }

      if (typeof window === 'undefined' || typeof window.Audio === 'undefined') {
        setIsLoading(false);
        setAudioError('Audio playback is not supported in this browser.');
        return false;
      }

      const prevEl = webAudioRef.current;
      if (prevEl) {
        try {
          prevEl.pause();
          prevEl.onloadedmetadata = null;
          prevEl.ontimeupdate = null;
          prevEl.onended = null;
          prevEl.onerror = null;
          prevEl.src = '';
        } catch {}
      }

      const audioEl = new window.Audio(sourceUri);
      audioEl.preload = 'metadata';
      webAudioRef.current = audioEl;

      currentIndexRef.current = targetIndex;
      currentTrackRef.current = track;
      setCurrentIndex(targetIndex);
      setCurrentTrack(track);
      setPositionMs(startPositionMs || 0);
      setDurationMs(track.durationMs || 0);

      audioEl.onloadedmetadata = () => {
        if (seq !== loadSeqRef.current) return;
        const durMs =
          Number.isFinite(audioEl.duration) && audioEl.duration > 0
            ? Math.round(audioEl.duration * 1000)
            : track.durationMs || 0;
        if (durMs > 0) setDurationMs(durMs);
        if (startPositionMs > 0 && durMs > startPositionMs) {
          audioEl.currentTime = startPositionMs / 1000;
        }
        setIsLoading(false);
        updateWebMediaSession(track, !audioEl.paused, startPositionMs, durMs);
      };

      audioEl.ontimeupdate = () => {
        if (seq !== loadSeqRef.current) return;
        const pos = Math.round((audioEl.currentTime || 0) * 1000);
        const dur =
          Number.isFinite(audioEl.duration) && audioEl.duration > 0
            ? Math.round(audioEl.duration * 1000)
            : durationMs;
        positionMsRef.current = pos;
        setPositionMs(pos);
        if (dur > 0) setDurationMs(dur);
        updateWebMediaSession(track, !audioEl.paused, pos, dur);
        if (Date.now() - lastSavedPosAtRef.current > 5000) {
          lastSavedPosAtRef.current = Date.now();
          persistStateNow({ positionMs: pos });
        }
      };

      audioEl.onended = () => {
        if (seq !== loadSeqRef.current) return;
        if (repeatModeRef.current === 'one') {
          audioEl.currentTime = 0;
          audioEl.play().catch(() => setIsPlaying(false));
          return;
        }
        const q = queueRef.current;
        const nextIdx = getNextIndex(q.length, currentIndexRef.current, {
          repeatMode: repeatModeRef.current,
        });
        if (nextIdx !== -1 && q[nextIdx]) {
          loadWebAudioAtIndex(q, nextIdx, { autoPlay: true, seq });
          return;
        }
        setIsPlaying(false);
        setPositionMs(0);
        if (onTrackEndedRef.current) {
          onTrackEndedRef.current({
            shuffle: shuffleRef.current,
            repeatMode: repeatModeRef.current,
          });
        }
      };

      audioEl.onerror = () => {
        if (seq !== loadSeqRef.current) return;
        setIsLoading(false);
        setIsPlaying(false);
        setAudioError('Could not load audio file.');
      };

      recordPlayed(track);
      persistStateNow({ currentIndex: targetIndex, positionMs: startPositionMs || 0 });

      if (autoPlay) {
        try {
          await audioEl.play();
          if (seq === loadSeqRef.current) {
            setIsPlaying(true);
            setIsLoading(false);
            setAutoplayBlocked(false);
            updateWebMediaSession(track, true, startPositionMs, track.durationMs || 0);
          }
        } catch (err) {
          if (seq === loadSeqRef.current) {
            setIsLoading(false);
            setIsPlaying(false);
            setAutoplayBlocked(true);
            if (err?.name !== 'NotAllowedError') {
              setAudioError('Tap ▶ to play audio.');
            }
          }
        }
      } else {
        setIsLoading(false);
      }
      return true;
    },
    [durationMs, persistStateNow, recordPlayed, updateWebMediaSession]
  );

  const playQueue = useCallback(
    async (
      tracks,
      startIndex = 0,
      { autoPlay = true, shuffleOverride, activePlaylistId: nextPlaylistId = null, startPositionMs = 0 } = {}
    ) => {
      const sanitizedList = (Array.isArray(tracks) ? tracks : []).filter(Boolean);
      if (sanitizedList.length === 0) {
        setAudioError('No tracks available in queue.');
        return false;
      }

      const safeStart = Math.max(0, Math.min(startIndex, sanitizedList.length - 1));
      const nextShuffle =
        typeof shuffleOverride === 'boolean' ? shuffleOverride : shuffleRef.current;

      originalQueueRef.current = sanitizedList;
      let effectiveQueue = sanitizedList;
      let effectiveIndex = safeStart;

      if (nextShuffle && sanitizedList.length > 1) {
        const shuffled = buildShuffledQueue(sanitizedList, safeStart);
        effectiveQueue = shuffled.queue;
        effectiveIndex = shuffled.currentIndex;
      }

      if (typeof shuffleOverride === 'boolean' && shuffleOverride !== shuffleRef.current) {
        shuffleRef.current = shuffleOverride;
        setShuffle(shuffleOverride);
      }

      const targetTrack = effectiveQueue[effectiveIndex];
      if (!targetTrack) return false;

      const seq = ++loadSeqRef.current;
      setIsLoading(true);
      setAudioError('');
      setAutoplayBlocked(false);
      setPositionMs(startPositionMs || 0);
      setDurationMs(targetTrack.durationMs || 0);

      applyQueueState(effectiveQueue, effectiveIndex, nextPlaylistId);

      if (Platform.OS === 'web') {
        await unloadCurrent();
        if (seq !== loadSeqRef.current) return false;
        return loadWebAudioAtIndex(effectiveQueue, effectiveIndex, {
          autoPlay,
          startPositionMs,
          seq,
        });
      }

      // Native (Android Media3 MediaSessionService + ExoPlayer AudioPlaylist / iOS AVQueuePlayer)
      try {
        await configureNativeAudioSession();
        if (seq !== loadSeqRef.current) return false;

        // Verify local files exist on device so missing files don't break ExoPlayer playlist
        const verifiedTracks = [];
        const verifiedToQueueIdx = [];
        for (let i = 0; i < effectiveQueue.length; i += 1) {
          const item = effectiveQueue[i];
          const uri = getPlayableUri(item);
          if (!uri) continue;
          if (uri.startsWith('file://')) {
            const info = await FileSystem.getInfoAsync(uri).catch(() => ({ exists: false }));
            if (!info?.exists) continue;
          }
          verifiedTracks.push(item);
          verifiedToQueueIdx.push(i);
        }

        if (seq !== loadSeqRef.current) return false;

        const targetNativeIdx = verifiedToQueueIdx.indexOf(effectiveIndex);
        if (targetNativeIdx === -1) {
          setIsLoading(false);
          setIsPlaying(false);
          setAudioError('Audio file not found locally on device.');
          return false;
        }

        await unloadCurrent();
        if (seq !== loadSeqRef.current) return false;

        const sources = verifiedTracks.map((t) => ({
          uri: getPlayableUri(t),
          name: t.title || 'Tonedrop Track',
        }));

        const playlist = createAudioPlaylist({
          sources,
          updateInterval: 250,
          loop: repeatModeToNativeLoop(repeatModeRef.current),
        });

        if (seq !== loadSeqRef.current) {
          try {
            playlist.destroy();
          } catch {}
          return false;
        }

        nativePlaylistRef.current = playlist;
        nativeToQueueIdxRef.current = verifiedToQueueIdx;
        currentNativeIdxRef.current = targetNativeIdx;

        if (targetNativeIdx > 0) {
          playlist.skipTo(targetNativeIdx);
        }

        if (startPositionMs > 0) {
          playlist.seekTo(startPositionMs / 1000).catch(() => {});
        }

        if (canUseNativeLockScreen()) {
          playlist.setActiveForLockScreen(
            true,
            buildLockScreenMetadata(targetTrack),
            LOCK_SCREEN_OPTIONS
          );
        }

        const syncTrackByNativeIndex = (nativeIdx) => {
          if (!Number.isInteger(nativeIdx) || nativeIdx < 0) return;
          if (nativeIdx >= nativeToQueueIdxRef.current.length) return;
          if (nativeIdx === currentNativeIdxRef.current) return;

          currentNativeIdxRef.current = nativeIdx;
          const qIdx = nativeToQueueIdxRef.current[nativeIdx];
          const nextTrack = queueRef.current[qIdx];
          if (!nextTrack) return;

          currentIndexRef.current = qIdx;
          currentTrackRef.current = nextTrack;
          setCurrentIndex(qIdx);
          setCurrentTrack(nextTrack);
          setPositionMs(0);
          positionMsRef.current = 0;
          setDurationMs(nextTrack.durationMs || 0);
          setAudioError('');

          updatePlaylistLockScreenMetadata(playlist, nextTrack);
          recordPlayed(nextTrack);
          persistStateNow({ currentIndex: qIdx, positionMs: 0 });
          if (onTrackChangedRef.current) {
            onTrackChangedRef.current(nextTrack, qIdx);
          }
        };

        const syncPlaylistStatus = (st) => {
          if (seq !== loadSeqRef.current) return;
          const nativeIdx = st && typeof st.currentIndex === 'number' ? st.currentIndex : playlist.currentIndex;
          syncTrackByNativeIndex(nativeIdx);

          const playing = st ? Boolean(st.playing) : Boolean(playlist.playing);
          const curSec =
            st && typeof st.currentTime === 'number' ? st.currentTime : playlist.currentTime;
          const durSec =
            st && typeof st.duration === 'number' ? st.duration : playlist.duration;

          setIsPlaying(playing);
          if (typeof curSec === 'number' && Number.isFinite(curSec) && curSec >= 0) {
            const ms = Math.round(curSec * 1000);
            positionMsRef.current = ms;
            setPositionMs(ms);
            if (Date.now() - lastSavedPosAtRef.current > 5000) {
              lastSavedPosAtRef.current = Date.now();
              persistStateNow({ positionMs: ms });
            }
          }
          if (typeof durSec === 'number' && Number.isFinite(durSec) && durSec > 0) {
            setDurationMs(Math.round(durSec * 1000));
          }
          if (st?.isLoaded || playlist.playing) {
            setIsLoading(false);
          }
        };

        nativeTrackSubRef.current = playlist.addListener('trackChanged', (ev) => {
          if (seq !== loadSeqRef.current) return;
          if (ev && typeof ev.currentIndex === 'number') {
            syncTrackByNativeIndex(ev.currentIndex);
          }
        });

        nativeStatusSubRef.current = playlist.addListener('playlistStatusUpdate', (st) => {
          syncPlaylistStatus(st);
        });

        nativePollRef.current = setInterval(() => {
          if (seq !== loadSeqRef.current) return;
          try {
            syncPlaylistStatus(playlist.currentStatus || null);
          } catch {}
        }, 300);

        recordPlayed(targetTrack);

        if (autoPlay) {
          playlist.play();
          setIsPlaying(true);
        }
        setIsLoading(false);
        return true;
      } catch (err) {
        if (seq === loadSeqRef.current) {
          setIsLoading(false);
          setIsPlaying(false);
          setAudioError(err?.message || 'Could not play audio file.');
        }
        return false;
      }
    },
    [applyQueueState, loadWebAudioAtIndex, persistStateNow, recordPlayed, unloadCurrent]
  );

  const loadAndPlay = useCallback(
    async (track, { autoPlay = true, queue: customQueue, activePlaylistId: plId = null } = {}) => {
      if (!track) return false;

      if (Array.isArray(customQueue) && customQueue.length > 0) {
        const idx = customQueue.findIndex((t) => t?.id === track.id);
        return playQueue(customQueue, idx >= 0 ? idx : 0, {
          autoPlay,
          activePlaylistId: plId,
        });
      }

      // If this track is already in the active native queue and playable, skip cleanly without tearing down ExoPlayer
      const existingIdx = queueRef.current.findIndex((t) => t?.id === track.id);
      if (
        Platform.OS !== 'web' &&
        existingIdx !== -1 &&
        nativePlaylistRef.current &&
        nativeToQueueIdxRef.current.includes(existingIdx)
      ) {
        const updatedQueue = queueRef.current.map((item, idx) =>
          idx === existingIdx ? { ...item, ...track } : item
        );
        queueRef.current = updatedQueue;
        setQueue(updatedQueue);

        const nativeIdx = nativeToQueueIdxRef.current.indexOf(existingIdx);
        if (nativeIdx !== -1) {
          const playlist = nativePlaylistRef.current;
          currentNativeIdxRef.current = nativeIdx;
          applyQueueState(updatedQueue, existingIdx, activePlaylistIdRef.current);
          playlist.skipTo(nativeIdx);
          updatePlaylistLockScreenMetadata(playlist, track);
          if (autoPlay) {
            playlist.play();
            setIsPlaying(true);
          }
          recordPlayed(track);
          return true;
        }
      }

      return playQueue([track], 0, { autoPlay, activePlaylistId: plId });
    },
    [applyQueueState, playQueue, recordPlayed]
  );

  const skipToQueueIndex = useCallback(
    async (queueIdx, { autoPlay = true } = {}) => {
      const list = queueRef.current;
      if (queueIdx < 0 || queueIdx >= list.length) return false;
      const target = list[queueIdx];
      if (!target) return false;

      if (Platform.OS === 'web') {
        if (!webAudioRef.current) {
          return playQueue(list, queueIdx, { autoPlay });
        }
        return loadWebAudioAtIndex(list, queueIdx, { autoPlay });
      }

      const playlist = nativePlaylistRef.current;
      const nativeIdx = nativeToQueueIdxRef.current.indexOf(queueIdx);
      if (playlist && nativeIdx !== -1) {
        currentNativeIdxRef.current = nativeIdx;
        applyQueueState(list, queueIdx);
        setPositionMs(0);
        positionMsRef.current = 0;
        setDurationMs(target.durationMs || 0);
        setAudioError('');
        playlist.skipTo(nativeIdx);
        updatePlaylistLockScreenMetadata(playlist, target);
        if (autoPlay) {
          playlist.play();
          setIsPlaying(true);
        }
        recordPlayed(target);
        return true;
      }

      return playQueue(list, queueIdx, { autoPlay });
    },
    [applyQueueState, loadWebAudioAtIndex, playQueue, recordPlayed]
  );

  const togglePlayPause = useCallback(async () => {
    setAudioError('');
    setAutoplayBlocked(false);

    if (Platform.OS === 'web') {
      const el = webAudioRef.current;
      if (!el) {
        if (queueRef.current.length > 0 && currentIndexRef.current >= 0) {
          return playQueue(queueRef.current, currentIndexRef.current, {
            autoPlay: true,
            startPositionMs: positionMsRef.current,
          });
        }
        if (currentTrackRef.current) {
          return loadAndPlay(currentTrackRef.current, { autoPlay: true });
        }
        return false;
      }
      if (el.paused) {
        try {
          await el.play();
          setIsPlaying(true);
          updateWebMediaSession(currentTrackRef.current, true, positionMsRef.current, durationMs);
        } catch {
          setAudioError('Could not resume playback.');
        }
      } else {
        el.pause();
        setIsPlaying(false);
        persistStateNow();
        updateWebMediaSession(currentTrackRef.current, false, positionMsRef.current, durationMs);
      }
      return true;
    }

    const playlist = nativePlaylistRef.current;
    if (!playlist) {
      if (queueRef.current.length > 0 && currentIndexRef.current >= 0) {
        return playQueue(queueRef.current, currentIndexRef.current, {
          autoPlay: true,
          startPositionMs: positionMsRef.current,
        });
      }
      if (currentTrackRef.current) {
        return loadAndPlay(currentTrackRef.current, { autoPlay: true });
      }
      return false;
    }

    try {
      await configureNativeAudioSession();
      if (playlist.playing) {
        playlist.pause();
        setIsPlaying(false);
        persistStateNow();
      } else {
        if (playlist.duration > 0 && playlist.currentTime >= playlist.duration - 0.35) {
          await playlist.seekTo(0);
        }
        playlist.play();
        setIsPlaying(true);
      }
      return true;
    } catch {
      setAudioError('Playback failed.');
      return false;
    }
  }, [durationMs, loadAndPlay, persistStateNow, playQueue, updateWebMediaSession]);

  const restart = useCallback(async () => {
    setAudioError('');
    setAutoplayBlocked(false);

    if (Platform.OS === 'web') {
      const el = webAudioRef.current;
      if (!el) {
        if (currentTrackRef.current) return loadAndPlay(currentTrackRef.current, { autoPlay: true });
        return;
      }
      el.currentTime = 0;
      setPositionMs(0);
      positionMsRef.current = 0;
      try {
        await el.play();
        setIsPlaying(true);
      } catch {}
      return;
    }

    const playlist = nativePlaylistRef.current;
    if (!playlist) {
      if (currentTrackRef.current) return loadAndPlay(currentTrackRef.current, { autoPlay: true });
      return;
    }
    try {
      await playlist.seekTo(0);
      playlist.play();
      setPositionMs(0);
      positionMsRef.current = 0;
      setIsPlaying(true);
    } catch {
      setAudioError('Could not restart audio.');
    }
  }, [loadAndPlay]);

  const seekTo = useCallback(
    async (targetMs) => {
      const maxMs = durationMs || 0;
      const clamped = Math.max(0, maxMs > 0 ? Math.min(maxMs, Math.round(targetMs)) : Math.round(targetMs));
      positionMsRef.current = clamped;
      setPositionMs(clamped);

      if (Platform.OS === 'web') {
        const el = webAudioRef.current;
        if (el) {
          el.currentTime = clamped / 1000;
          updateWebMediaSession(currentTrackRef.current, !el.paused, clamped, maxMs);
        }
        persistStateNow({ positionMs: clamped });
        return;
      }

      const playlist = nativePlaylistRef.current;
      if (playlist) {
        try {
          await playlist.seekTo(clamped / 1000);
        } catch {}
      }
      persistStateNow({ positionMs: clamped });
    },
    [durationMs, persistStateNow, updateWebMediaSession]
  );

  const playNext = useCallback(async () => {
    const list = queueRef.current;
    if (!list.length) return false;
    const nextIdx =
      currentIndexRef.current + 1 < list.length ? currentIndexRef.current + 1 : 0;
    return skipToQueueIndex(nextIdx, { autoPlay: true });
  }, [skipToQueueIndex]);

  const playPrev = useCallback(async () => {
    if (positionMsRef.current > 3000) {
      await restart();
      return true;
    }
    const list = queueRef.current;
    if (!list.length) {
      await restart();
      return false;
    }
    const prevIdx =
      currentIndexRef.current > 0
        ? currentIndexRef.current - 1
        : repeatModeRef.current === 'all'
        ? list.length - 1
        : 0;
    if (prevIdx === currentIndexRef.current) {
      await restart();
      return true;
    }
    return skipToQueueIndex(prevIdx, { autoPlay: true });
  }, [restart, skipToQueueIndex]);

  // Register web MediaSession action handlers now that callbacks exist
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }
    const ms = navigator.mediaSession;
    try {
      ms.setActionHandler('play', () => {
        if (!isPlaying) togglePlayPause();
      });
      ms.setActionHandler('pause', () => {
        if (isPlaying) togglePlayPause();
      });
      ms.setActionHandler('previoustrack', () => playPrev());
      ms.setActionHandler('nexttrack', () => playNext());
      ms.setActionHandler('seekto', (details) => {
        if (typeof details?.seekTime === 'number') {
          seekTo(details.seekTime * 1000);
        }
      });
    } catch {}
  }, [isPlaying, playNext, playPrev, seekTo, togglePlayPause]);

  const toggleShuffle = useCallback(() => {
    const nextShuffle = !shuffleRef.current;
    shuffleRef.current = nextShuffle;
    setShuffle(nextShuffle);

    const curQueue = queueRef.current;
    const curIdx = currentIndexRef.current;
    if (curQueue.length > 1) {
      let updatedQueue = curQueue;
      let updatedIdx = curIdx;

      if (nextShuffle) {
        originalQueueRef.current = curQueue;
        const shuffled = buildShuffledQueue(curQueue, curIdx);
        updatedQueue = shuffled.queue;
        updatedIdx = shuffled.currentIndex;
      } else if (originalQueueRef.current.length > 0) {
        const curTrack = curQueue[curIdx];
        const orig = originalQueueRef.current.filter((item) =>
          curQueue.some((q) => q?.id === item?.id)
        );
        if (orig.length > 0) {
          updatedQueue = orig;
          updatedIdx = Math.max(0, orig.findIndex((t) => t?.id === curTrack?.id));
        }
      }

      if (Platform.OS !== 'web' && nativePlaylistRef.current) {
        const nextMap = rebuildNativeQueueKeepingCurrent(
          nativePlaylistRef.current,
          currentNativeIdxRef.current,
          updatedQueue,
          updatedIdx
        );
        if (nextMap) {
          nativeToQueueIdxRef.current = nextMap;
          currentNativeIdxRef.current = Math.max(0, nextMap.indexOf(updatedIdx));
        }
      }
      queueRef.current = updatedQueue;
      currentIndexRef.current = updatedIdx;
      setQueue(updatedQueue);
      setCurrentIndex(updatedIdx);
    }

    persistStateNow({ shuffle: nextShuffle });
  }, [persistStateNow]);

  const cycleRepeatMode = useCallback(() => {
    const next =
      repeatModeRef.current === 'off'
        ? 'all'
        : repeatModeRef.current === 'all'
        ? 'one'
        : 'off';
    repeatModeRef.current = next;
    setRepeatMode(next);
    if (Platform.OS !== 'web' && nativePlaylistRef.current) {
      try {
        nativePlaylistRef.current.loop = repeatModeToNativeLoop(next);
      } catch {}
    }
    persistStateNow({ repeatMode: next });
  }, [persistStateNow]);

  const enqueueNext = useCallback(
    (track) => {
      if (!track) return;
      const { queue: nextQueue, currentIndex: nextIdx } = insertNextInQueue(
        queueRef.current,
        currentIndexRef.current,
        track
      );
      if (Platform.OS !== 'web' && nativePlaylistRef.current && nextIdx >= 0) {
        const nextMap = rebuildNativeQueueKeepingCurrent(
          nativePlaylistRef.current,
          currentNativeIdxRef.current,
          nextQueue,
          nextIdx
        );
        if (nextMap) {
          nativeToQueueIdxRef.current = nextMap;
          currentNativeIdxRef.current = Math.max(0, nextMap.indexOf(nextIdx));
        }
      }
      applyQueueState(nextQueue, nextIdx);
    },
    [applyQueueState]
  );

  const enqueueTrack = useCallback(
    (track) => {
      if (!track) return;
      const hadNoQueue = queueRef.current.length === 0;
      const { queue: nextQueue, currentIndex: nextIdx } = appendToQueue(
        queueRef.current,
        currentIndexRef.current,
        track
      );
      if (hadNoQueue) {
        playQueue(nextQueue, 0, { autoPlay: true });
        return;
      }
      if (Platform.OS !== 'web' && nativePlaylistRef.current && nextIdx >= 0) {
        const uri = getPlayableUri(track);
        const alreadyInNative = nativeToQueueIdxRef.current.some(
          (qIdx) => queueRef.current[qIdx]?.id === track.id
        );
        if (uri && !alreadyInNative && nextQueue.length > queueRef.current.length) {
          try {
            nativePlaylistRef.current.add({ uri, name: track.title || 'Track' });
            nativeToQueueIdxRef.current = [...nativeToQueueIdxRef.current, nextQueue.length - 1];
          } catch {}
        }
      }
      applyQueueState(nextQueue, nextIdx);
    },
    [applyQueueState, playQueue]
  );

  const removeQueueTrack = useCallback(
    async (removeIdx) => {
      const { queue: nextQueue, currentIndex: nextIdx, removedCurrent } = removeFromQueue(
        queueRef.current,
        currentIndexRef.current,
        removeIdx
      );
      if (nextQueue.length === 0) {
        await unloadCurrent();
        queueRef.current = [];
        currentIndexRef.current = -1;
        currentTrackRef.current = null;
        setQueue([]);
        setCurrentIndex(-1);
        setCurrentTrack(null);
        setIsPlaying(false);
        setPositionMs(0);
        setDurationMs(0);
        persistStateNow({ queue: [], currentIndex: -1, positionMs: 0 });
        return;
      }
      if (removedCurrent) {
        await playQueue(nextQueue, nextIdx, { autoPlay: isPlaying });
        return;
      }
      if (Platform.OS !== 'web' && nativePlaylistRef.current) {
        const nextMap = rebuildNativeQueueKeepingCurrent(
          nativePlaylistRef.current,
          currentNativeIdxRef.current,
          nextQueue,
          nextIdx
        );
        if (nextMap) {
          nativeToQueueIdxRef.current = nextMap;
          currentNativeIdxRef.current = Math.max(0, nextMap.indexOf(nextIdx));
        }
      }
      applyQueueState(nextQueue, nextIdx);
    },
    [applyQueueState, isPlaying, persistStateNow, playQueue, unloadCurrent]
  );

  const moveQueueTrack = useCallback(
    (fromIndex, toIndex) => {
      const { queue: nextQueue, currentIndex: nextIdx } = reorderQueue(
        queueRef.current,
        currentIndexRef.current,
        fromIndex,
        toIndex
      );
      if (Platform.OS !== 'web' && nativePlaylistRef.current && nextIdx >= 0) {
        const nextMap = rebuildNativeQueueKeepingCurrent(
          nativePlaylistRef.current,
          currentNativeIdxRef.current,
          nextQueue,
          nextIdx
        );
        if (nextMap) {
          nativeToQueueIdxRef.current = nextMap;
          currentNativeIdxRef.current = Math.max(0, nextMap.indexOf(nextIdx));
        }
      }
      applyQueueState(nextQueue, nextIdx);
    },
    [applyQueueState]
  );

  const clearQueue = useCallback(async () => {
    await unloadCurrent();
    queueRef.current = [];
    originalQueueRef.current = [];
    currentIndexRef.current = -1;
    currentTrackRef.current = null;
    activePlaylistIdRef.current = null;
    setQueue([]);
    setCurrentIndex(-1);
    setCurrentTrack(null);
    setActivePlaylistId(null);
    setIsPlaying(false);
    setPositionMs(0);
    setDurationMs(0);
    persistStateNow({ queue: [], currentIndex: -1, positionMs: 0, activePlaylistId: null });
  }, [persistStateNow, unloadCurrent]);

  // Playlist CRUD helpers (persisted via AsyncStorage)
  const createNewPlaylist = useCallback(async ({ name, description = '', trackIds = [] } = {}) => {
    const created = makePlaylist({ name, description, trackIds });
    const next = insertPlaylist(playlistsRef.current, created);
    playlistsRef.current = next;
    setPlaylists(next);
    await savePlaylists(next);
    return created;
  }, []);

  const renameExistingPlaylist = useCallback(async (playlistId, updates) => {
    const next = renamePlaylist(playlistsRef.current, playlistId, updates);
    playlistsRef.current = next;
    setPlaylists(next);
    await savePlaylists(next);
    return next;
  }, []);

  const deleteExistingPlaylist = useCallback(async (playlistId) => {
    const next = deletePlaylist(playlistsRef.current, playlistId);
    playlistsRef.current = next;
    setPlaylists(next);
    await savePlaylists(next);
    if (activePlaylistIdRef.current === playlistId) {
      activePlaylistIdRef.current = null;
      setActivePlaylistId(null);
    }
    return next;
  }, []);

  const addTracksToExistingPlaylist = useCallback(async (playlistId, trackIds) => {
    const next = addTracksToPlaylist(playlistsRef.current, playlistId, trackIds);
    playlistsRef.current = next;
    setPlaylists(next);
    await savePlaylists(next);
    return next;
  }, []);

  const removeTrackFromExistingPlaylist = useCallback(async (playlistId, trackId) => {
    const next = removeTrackFromPlaylist(playlistsRef.current, playlistId, trackId);
    playlistsRef.current = next;
    setPlaylists(next);
    await savePlaylists(next);
    return next;
  }, []);

  const moveTrackInPlaylist = useCallback(async (playlistId, fromIndex, toIndex) => {
    const next = reorderPlaylistTracks(playlistsRef.current, playlistId, fromIndex, toIndex);
    playlistsRef.current = next;
    setPlaylists(next);
    await savePlaylists(next);
    return next;
  }, []);

  const playPlaylist = useCallback(
    async (playlist, allAudioLibrary, { startIndex = 0, shuffle = false } = {}) => {
      const tracks = resolvePlaylistTracks(playlist, allAudioLibrary);
      if (tracks.length === 0) {
        setAudioError('This playlist has no playable MP3 tracks yet.');
        return false;
      }
      return playQueue(tracks, startIndex, {
        autoPlay: true,
        shuffleOverride: shuffle,
        activePlaylistId: playlist.id,
      });
    },
    [playQueue]
  );

  const syncLibraryTracks = useCallback((mp3Tracks) => {
    if (!Array.isArray(mp3Tracks)) return;
    const validIds = new Set(mp3Tracks.map((t) => String(t.id)));

    if (queueRef.current.length > 0) {
      const reconciled = reconcileQueueWithLibrary(queueRef.current, mp3Tracks);
      queueRef.current = reconciled;
      setQueue(reconciled);
      if (currentIndexRef.current >= 0 && reconciled[currentIndexRef.current]) {
        currentTrackRef.current = reconciled[currentIndexRef.current];
        setCurrentTrack(reconciled[currentIndexRef.current]);
      }
    }

    if (recentlyPlayedRef.current.length > 0) {
      const reconciledRecent = resolveRecentlyPlayed(recentlyPlayedRef.current, mp3Tracks);
      recentlyPlayedRef.current = reconciledRecent;
      setRecentlyPlayed(reconciledRecent);
    }

    // Prune tracks that were permanently deleted from the library only if library already loaded and track is missing
    if (mp3Tracks.length > 0) {
      const cleanedRecent = recentlyPlayedRef.current.filter((r) => validIds.has(String(r.id)));
      if (cleanedRecent.length !== recentlyPlayedRef.current.length) {
        recentlyPlayedRef.current = cleanedRecent;
        setRecentlyPlayed(cleanedRecent);
        saveRecentlyPlayed(cleanedRecent).catch(() => {});
      }
    }
  }, []);

  const removeDeletedTrackReferences = useCallback(
    async (trackId) => {
      if (!trackId) return;
      const nextPl = removeTrackFromAllPlaylists(playlistsRef.current, trackId);
      playlistsRef.current = nextPl;
      setPlaylists(nextPl);
      await savePlaylists(nextPl).catch(() => {});

      const nextRecent = removeFromRecentlyPlayed(recentlyPlayedRef.current, trackId);
      recentlyPlayedRef.current = nextRecent;
      setRecentlyPlayed(nextRecent);
      await saveRecentlyPlayed(nextRecent).catch(() => {});

      const qIdx = queueRef.current.findIndex((t) => t?.id === trackId);
      if (qIdx !== -1) {
        await removeQueueTrack(qIdx);
      }
    },
    [removeQueueTrack]
  );

  return {
    currentTrack,
    queue,
    currentIndex,
    activePlaylistId,
    playlists,
    recentlyPlayed,
    queueRestored,
    isPlaying,
    isLoading,
    positionMs,
    durationMs,
    audioError,
    autoplayBlocked,
    shuffle,
    repeatMode,
    toggleShuffle,
    cycleRepeatMode,
    setLoadingTrack,
    setTrackError,
    clearTrackError,
    loadAndPlay,
    playQueue,
    skipToQueueIndex,
    playNext,
    playPrev,
    enqueueNext,
    enqueueTrack,
    removeQueueTrack,
    moveQueueTrack,
    clearQueue,
    createNewPlaylist,
    renameExistingPlaylist,
    deleteExistingPlaylist,
    addTracksToExistingPlaylist,
    removeTrackFromExistingPlaylist,
    moveTrackInPlaylist,
    playPlaylist,
    syncLibraryTracks,
    removeDeletedTrackReferences,
    togglePlayPause,
    restart,
    seekTo,
    unloadCurrent,
  };
}
