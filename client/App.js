import { useEffect, useRef, useState } from 'react';
import {
  Animated,
  AppState,
  Easing,
  FlatList,
  Image,
  Keyboard,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import * as Clipboard from 'expo-clipboard';
import * as FileSystem from 'expo-file-system/legacy';
import {
  cancelActiveDownload,
  classifyRestriction,
  deleteLocalMedia,
  downloadDirectInstagramMedia,
  downloadDirectTikTokImage,
  downloadToDevice,
  fetchFileSizePreview,
  fetchVideoInfo,
  getPlatformName,
  getSavedDownloadFolder,
  pauseActiveDownload,
  persistLocalMediaFile,
  prepare,
  requestDownloadFolderPermission,
  resumeBackgroundDownload,
  saveFile,
  setSavedDownloadFolder,
  shareLocalMedia,
} from './src/download';
import {
  clearActiveDownload,
  loadActiveDownload,
  notifyDownloadResult,
  requestDownloadNotificationPermission,
} from './src/backgroundDownload';
import { addHistory, clearRecentHistory, hideRecentHistoryItem, loadHistory, removeHistoryItem } from './src/history';
import { keepPendingGallerySave, loadPendingGallerySaves, removePendingGallerySave } from './src/gallerySave';
import {
  createQueueItem,
  loadDownloadQueue,
  moveQueueItem,
  removeQueueItem,
  saveDownloadQueue,
} from './src/downloadQueue';
import { formatPlaybackTime, useAudioPlayer } from './src/useAudioPlayer';
import { resolvePlaylistTracks } from './src/musicLibrary';
import ImageViewerModal from './src/ImageViewerModal';
import { isInstagramCdnUrl, resolveInstagramMediaClient } from './src/instagram';
import { getLinkHost, getWebUrl, isImageExtension } from './src/imageMedia';
import MediaLibraryModal from './src/MediaLibraryModal';
import NowPlayingModal from './src/NowPlayingModal';
import VideoPlayerModal from './src/VideoPlayerModal';
import BentoDialogModal, { BentoToast } from './src/BentoDialogModal';
import { checkServerHealth, discoverHealthyApiUrl, getApiUrl, saveApiUrl } from './config';
import DownloadManagerModal from './src/DownloadManagerModal';
import {
  listNativeDownloads, nativeDownloadHistoryEntry, nativeDownloads, parseDownloadLink,
} from './src/nativeDownloads';

// Color Palette inspired by the Modern Minimalist Yellow & Charcoal Bento Widget Theme
const C = {
  bg: '#0E0E10',            // Deep matte charcoal / pitch black background
  surface: '#17171B',       // Dark card background
  surfaceElevated: '#212126', // Elevated card / widget surface
  border: 'rgba(255, 255, 255, 0.08)',
  borderLight: 'rgba(255, 255, 255, 0.14)',
  
  // Signature Warm Mustard / Golden Yellow from reference
  yellow: '#EEA21A',
  yellowDark: '#D48C0F',
  yellowLight: '#F5B73D',
  yellowCard: '#EEA21A',
  
  // Text colors
  text: '#F5F5F7',
  textMuted: '#8E8E93',
  textDark: '#121214',      // Crisp black for high-contrast on yellow cards
  
  // Feedback
  danger: '#FF453A',
  dangerBg: '#2A1417',
  dangerBorder: '#5E1E23',
  success: '#30D158',
};

const STATUS_LABEL = {
  preparing: 'Preparing on server…',
  downloading: 'Downloading…',
  saving: 'Saving to device…',
};

const hostMatches = (url, ...domains) => {
  const host = getLinkHost(url);
  return domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
};
const isTikTokLink = (url) => hostMatches(url, 'tiktok.com');
const isFacebookLink = (url) => hostMatches(url, 'facebook.com', 'fb.watch', 'fb.com', 'fb.me');
const isInstagramLink = (url) => hostMatches(url, 'instagram.com', 'instagr.am');
const isTikTokImageHost = (url) =>
  hostMatches(
    url,
    'tiktokcdn.com',
    'tiktokcdn-us.com',
    'tiktokcdn-eu.com',
    'tiktokcdn-sg.com',
    'tiktokcdn-in.com',
    'tiktokcdn.net',
    'tiktokv.com',
    'byteoversea.com',
    'ibytedtos.com',
    'byteimg.com',
    'tikwm.com'
  );
const isPhotoFormat = (format) => isImageExtension(format) || format === 'image';

const PLATFORMS = [
  {
    id: 'youtube',
    name: 'YouTube',
    image: require('./assets/platforms/youtube.png'),
    match: (url) => hostMatches(url, 'youtube.com', 'youtu.be'),
    format: 'mp3',
  },
  {
    id: 'tiktok',
    name: 'TikTok',
    image: require('./assets/platforms/tiktok.png'),
    match: isTikTokLink,
    format: 'mp3',
  },
  {
    id: 'instagram',
    name: 'Instagram',
    image: require('./assets/platforms/instagram.png'),
    match: (url) => hostMatches(url, 'instagram.com', 'instagr.am'),
    format: 'mp4',
  },
  {
    id: 'facebook',
    name: 'Facebook',
    image: require('./assets/platforms/facebook.png'),
    match: (url) => hostMatches(url, 'facebook.com', 'fb.watch', 'fb.com', 'fb.me'),
    format: 'mp4',
  },
];

function formatClockParts(d = new Date()) {
  const h24 = d.getHours();
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 || 12;
  const mins = String(d.getMinutes()).padStart(2, '0');
  return {
    digits: `${h12}:${mins}`,
    period,
  };
}

function normalizeCompareUrl(raw) {
  try {
    let str = String(raw || '').trim().replace(/^\.+/, '');
    if (!str) return '';
    if (!/^https?:\/\//i.test(str)) str = `https://${str}`;
    const u = new URL(str);
    if (isTikTokLink(str)) {
      const postId = u.pathname.match(/\/(?:photo|video)\/(\d+)\/?$/i)?.[1];
      return postId ? `tiktok:${postId}` : `${u.hostname}${u.pathname}`.replace(/\/+$/, '');
    }
    const stripParams = [
      'mibextid', 'rdid', 'ref', 's', 'fs', 'app', '__tn__',
      'checkpoint_src', 'sfnsn', 'fbclid', 'igsh', 'utm_source', 'utm_medium', 'utm_campaign',
    ];
    for (const p of stripParams) u.searchParams.delete(p);
    return u.toString().replace(/\/+$/, '').toLowerCase();
  } catch {
    return String(raw || '').trim().toLowerCase();
  }
}

function isSameMediaFormat(a, b) {
  const fa = String(a || '').toLowerCase();
  const fb = String(b || '').toLowerCase();
  if (isPhotoFormat(fa) && isPhotoFormat(fb)) return true;
  return fa === fb;
}

function formatFileSize(bytes) {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

const MODE_ICONS = {
  mp3: require('./assets/icons/audio-4d.jpg'),
  mp4: require('./assets/icons/video-4d.jpg'),
  jpg: require('./assets/icons/image-4d.jpg'),
};

const STANDARD_VIDEO_RESOLUTIONS = [
  { key: '360p', label: '360p', sub: 'Data' },
  { key: '720p', label: '720p', sub: 'HD' },
  { key: '1080p', label: '1080p', sub: 'Full HD' },
  { key: '4k', label: '4K', sub: 'Ultra HD' },
];

function getVideoResolutionOptions(isTikTok, meta, sizes) {
  if (isTikTok) {
    if (Array.isArray(sizes?.mp4Options) && sizes.mp4Options.length > 0) {
      return sizes.mp4Options;
    }
    const heights = Array.isArray(meta?.availableResolutions)
      ? [...new Set(meta.availableResolutions.map(Number).filter((h) => h > 0))].sort((a, b) => a - b)
      : [];
    if (heights.length > 0) {
      return heights.map((h) => {
        const key = h >= 2160 ? '4k' : `${h}p`;
        return {
          key,
          label: h >= 2160 ? '4K' : `${h}p`,
          sub: h >= 2160 ? 'Ultra HD' : h >= 1080 ? 'Full HD' : h >= 720 ? 'HD' : 'SD',
          bytes: sizes?.sizes?.mp4?.[key] || null,
        };
      });
    }
  }
  return STANDARD_VIDEO_RESOLUTIONS.map((opt) => ({
    ...opt,
    bytes: sizes?.sizes?.mp4?.[opt.key] || null,
  }));
}

function PreviewImage({ uri, fallbackUri, fallback = MODE_ICONS.jpg, ...props }) {
  const primaryUri = getWebUrl(uri);
  const secondaryUri = getWebUrl(fallbackUri);
  const candidates = [primaryUri, secondaryUri].filter(
    (u, idx, arr) => Boolean(u) && arr.indexOf(u) === idx
  );
  const sourceKey = candidates.join('|');
  const [errorState, setErrorState] = useState({ key: '', count: 0 });
  const attemptIndex = errorState.key === sourceKey ? errorState.count : 0;
  const activeUri = candidates[attemptIndex] || null;
  const source = activeUri
    ? Platform.OS !== 'web' && isTikTokImageHost(activeUri)
      ? { uri: activeUri, headers: { Referer: 'https://www.tiktok.com/' } }
      : Platform.OS !== 'web' && hostMatches(activeUri, 'fbcdn.net', 'fbsbx.com')
      ? { uri: activeUri, headers: { Referer: 'https://www.facebook.com/' } }
      : Platform.OS !== 'web' && hostMatches(activeUri, 'cdninstagram.com', 'instagram.com')
      ? { uri: activeUri, headers: { Referer: 'https://www.instagram.com/' } }
      : { uri: activeUri }
    : fallback;

  return (
    <Image
      key={activeUri || 'fallback'}
      {...props}
      source={source}
      onError={() => {
        if (activeUri) {
          setErrorState((prev) => ({
            key: sourceKey,
            count: prev.key === sourceKey ? prev.count + 1 : 1,
          }));
        }
      }}
    />
  );
}

function Main() {
  const [url, setUrl] = useState('');
  const [format, setFormat] = useState('mp3');
  const [audioBitrate, setAudioBitrate] = useState('320k'); // '128k' | '192k' | '320k'
  const [videoResolution, setVideoResolution] = useState('1080p'); // '720p' | '1080p' | '4k'
  const [imageQuality, setImageQuality] = useState('original'); // 'original' | 'optimized'
  const [selectedImageIndex, setSelectedImageIndex] = useState(0); // Currently viewed slide in carousel
  const [selectedImageIndices, setSelectedImageIndices] = useState([0]); // Multi-select image indices for download
  const [carouselWidth, setCarouselWidth] = useState(300);
  const carouselRef = useRef(null);
  const thumbStripRef = useRef(null);
  const programmaticTargetRef = useRef(null);
  const programmaticTimerRef = useRef(null);
  const [previewImageIndex, setPreviewImageIndex] = useState(null);
  const analyzeRequestRef = useRef(0);
  const analyzeAbortRef = useRef(null);
  const downloadInProgressRef = useRef(false);
  const [apiBaseUrl, setApiBaseUrl] = useState('');
  const [status, setStatus] = useState('idle'); // idle | preparing | downloading | saving
  const [statusMessage, setStatusMessage] = useState('');
  const [progress, setProgress] = useState(0);
  const [downloadStage, setDownloadStage] = useState('initializing');
  const [downloadSpeed, setDownloadSpeed] = useState(null);
  const [downloadEta, setDownloadEta] = useState(null);
  const [error, setError] = useState('');
  const [pendingGallerySaves, setPendingGallerySaves] = useState([]);
  const [gallerySaveError, setGallerySaveError] = useState('');
  const [history, setHistory] = useState([]);
  const [previewMeta, setPreviewMeta] = useState(null);
  const [restrictedInfo, setRestrictedInfo] = useState(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);

  // In-App Audio Player state
  const trackEndedHandlerRef = useRef(null);
  const audio = useAudioPlayer({
    onTrackEnded: (opts) => trackEndedHandlerRef.current && trackEndedHandlerRef.current(opts),
  });
  const [seekbarWidth, setSeekbarWidth] = useState(140);
  const vizAnims = useRef(
    [0.35, 0.7, 0.5, 0.85, 0.4].map((v) => new Animated.Value(v))
  ).current;

  useEffect(() => {
    const loops = [];
    if (audio.isPlaying) {
      vizAnims.forEach((anim, idx) => {
        const loop = Animated.loop(
          Animated.sequence([
            Animated.timing(anim, {
              toValue: 0.95,
              duration: 240 + idx * 70,
              easing: Easing.inOut(Easing.ease),
              useNativeDriver: false,
            }),
            Animated.timing(anim, {
              toValue: 0.25 + (idx % 2) * 0.15,
              duration: 260 + idx * 60,
              easing: Easing.inOut(Easing.ease),
              useNativeDriver: false,
            }),
          ])
        );
        loop.start();
        loops.push(loop);
      });
    } else {
      vizAnims.forEach((anim, idx) => {
        Animated.timing(anim, {
          toValue: 0.22 + (idx % 3) * 0.08,
          duration: 180,
          useNativeDriver: false,
        }).start();
      });
    }
    return () => {
      loops.forEach((l) => l.stop());
    };
  }, [audio.isPlaying, vizAnims]);

  // Live real-time clock and date (12-hour format)
  const [clockParts, setClockParts] = useState(() => formatClockParts(new Date()));
  const [dateStr, setDateStr] = useState(() => {
    const d = new Date();
    return d.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short' }).toLowerCase();
  });

  // Server settings & health check
  const [serverUrl, setServerUrl] = useState('');
  const [serverOnline, setServerOnline] = useState(null); // null | true | false
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [tempUrl, setTempUrl] = useState('');
  const [testingConnection, setTestingConnection] = useState(false);
  const [downloadFolderUri, setDownloadFolderUri] = useState(null);
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [downloadSuccessInfo, setDownloadSuccessInfo] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [toast, setToast] = useState(null);
  const toastTimerRef = useRef(null);
  const [selectedHistoryItem, setSelectedHistoryItem] = useState(null);
  const [viewingImageItem, setViewingImageItem] = useState(null);
  const [watchingVideoItem, setWatchingVideoItem] = useState(null);
  const [videoPlayerLoading, setVideoPlayerLoading] = useState(false);
  const [videoPlayerError, setVideoPlayerError] = useState('');
  const [pausedJob, setPausedJob] = useState(null);
  const [downloadQueue, setDownloadQueue] = useState([]);
  const [queueLoaded, setQueueLoaded] = useState(false);
  const [activeQueueTitle, setActiveQueueTitle] = useState('');
  const [duplicatePrompt, setDuplicatePrompt] = useState(null);
  const [sizePreview, setSizePreview] = useState(null);
  const [loadingSize, setLoadingSize] = useState(false);
  const [mediaLibTab, setMediaLibTab] = useState(null);
  const [nowPlayingSection, setNowPlayingSection] = useState(null); // null | 'player' | 'queue' | 'playlists'
  const wasPlayingInBgRef = useRef(false);
  const appStateRef = useRef(AppState.currentState);
  const statusRef = useRef('idle');
  statusRef.current = status;
  const recoveringBgRef = useRef(false);
  const downloadRunIdRef = useRef(0);
  const queueProcessingRef = useRef(false);
  const [nativeJobs, setNativeJobs] = useState([]);
  const [downloadManagerOpen, setDownloadManagerOpen] = useState(false);
  const [nativeConcurrency, setNativeConcurrency] = useState(2);
  const [nativeDownloadError, setNativeDownloadError] = useState('');
  const [downloadOpenRequest, setDownloadOpenRequest] = useState(null);
  const migratingQueueRef = useRef(false);
  const mainListRef = useRef(null);

  useEffect(() => {
    if (!nativeDownloads) return;
    let mounted = true;
    let refreshing = false;
    let dirty = false;
    const refresh = async () => {
      if (refreshing) {
        dirty = true;
        return;
      }
      refreshing = true;
      try {
        do {
          dirty = false;
          const jobs = await listNativeDownloads();
          if (!mounted) return;
          setNativeJobs(jobs);
          for (const job of jobs) {
            if (job.status !== 'completed' || job.imported) continue;
            const updated = await addHistory(nativeDownloadHistoryEntry(job));
            await nativeDownloads.markImported(job.id);
            if (mounted) setHistory(updated);
          }
        } while (dirty && mounted);
      } catch {
        if (mounted) setNativeDownloadError('Could not read the download queue. Open Downloads to retry.');
      } finally {
        refreshing = false;
      }
    };
    const wake = () => nativeDownloads.wake().catch(() => {
      if (mounted) setNativeDownloadError('Android paused background transfers. Open Downloads to continue.');
    });
    const subscription = nativeDownloads.addListener('onDownloadChange', () => { refresh(); });
    const state = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        wake();
        refresh();
      }
    });
    const openLink = (url) => {
      const route = parseDownloadLink(url);
      if (route) setDownloadOpenRequest(route);
    };
    const link = Linking.addEventListener('url', ({ url }) => openLink(url));
    Linking.getInitialURL().then((url) => { if (mounted) openLink(url); }).catch(() => {});
    nativeDownloads.getConcurrency().then((count) => { if (mounted) setNativeConcurrency(count); }).catch(() => {});
    wake();
    refresh();
    return () => {
      mounted = false;
      subscription.remove();
      state.remove();
      link.remove();
    };
  }, []);

  const openDownloadManager = async () => {
    setSettingsOpen(false);
    setMediaLibTab(null);
    setDownloadManagerOpen(true);
    setNativeDownloadError('');
    try {
      await nativeDownloads.wake();
      setNativeJobs(await listNativeDownloads());
    } catch {
      setNativeDownloadError('Android is holding the download queue. Return to Tonedrop and try again.');
    }
  };

  const changeNativeConcurrency = async (count) => {
    try {
      await nativeDownloads.setConcurrency(count);
      setNativeConcurrency(await nativeDownloads.getConcurrency());
    } catch { setNativeDownloadError('Could not update the concurrent download limit.'); }
  };

  const commandNativeDownload = async (id, action) => {
    setNativeDownloadError('');
    try {
      if (action === 'retry' && Platform.OS !== 'web' && nativeDownloads) {
        const currentJob = nativeJobs.find((item) => item.id === id);
        if (currentJob && isInstagramLink(currentJob.url)) {
          const clientMeta = await resolveInstagramMediaClient(currentJob.url).catch(() => null);
          const isImg = isPhotoFormat(currentJob.format);
          const idx = Number.isInteger(currentJob.imageIndex) ? currentJob.imageIndex : 0;
          const freshImageUrl = isImg
            ? (clientMeta?.images?.[idx] || clientMeta?.imageUrl || clientMeta?.thumbnail || null)
            : null;
          const freshVideoUrl = !isImg ? (clientMeta?.directVideoUrl || null) : null;
          if ((isImg && isInstagramCdnUrl(freshImageUrl)) || (!isImg && isInstagramCdnUrl(freshVideoUrl))) {
            const apiBase = (await getApiUrl())?.replace(/\/+$/, '');
            const retryPayload = {
              url: currentJob.url,
              format: currentJob.format,
              quality: currentJob.quality || '720p',
              title: clientMeta?.title || currentJob.title,
              author: clientMeta?.author || currentJob.author || 'Instagram',
              thumbnail: freshImageUrl || clientMeta?.thumbnail || currentJob.thumbnail || null,
              selectedImageUrl: isImg ? freshImageUrl : null,
              directImageUrl: isImg ? freshImageUrl : null,
              directMediaUrl: freshVideoUrl,
              imageIndex: isImg ? idx : null,
              apiBase: getWebUrl(apiBase) ? apiBase : currentJob.apiBase,
              platform: 'Instagram',
              mediaKey: currentJob.mediaKey || JSON.stringify([normalizeCompareUrl(currentJob.url), isImg ? 'image' : currentJob.format, currentJob.quality || '720p', currentJob.imageIndex ?? null]),
              downloadFolder: currentJob.downloadFolder || null,
              priority: Boolean(currentJob.priority),
              allowDuplicate: false,
            };
            await nativeDownloads.enqueue(JSON.stringify([retryPayload]));
            return;
          }
        }
      }
      await nativeDownloads.command(id, action);
    } catch {
      setNativeDownloadError('Android could not start this action. Keep Tonedrop open and try again.');
    }
  };

  const clearNativeDownloads = async () => {
    try {
      await nativeDownloads.clearFinished();
    } catch { setNativeDownloadError('Could not clear the finished downloads.'); }
  };

  const refreshGallerySaves = async () => {
    const entries = await loadPendingGallerySaves().catch(() => null);
    if (entries) setPendingGallerySaves(entries);
  };

  useEffect(() => {
    refreshGallerySaves();
  }, []);

  const saveAndRecordDownload = async (uri, entry) => {
    let staged = false;
    try {
      const saveResult = await saveFile(uri, entry.title, entry.ext, {
        galleryOnly: entry.ext === 'mp4' || isImageExtension(entry.ext),
        onGalleryReady: async (file) => {
          await keepPendingGallerySave({ ...entry, ...file });
          staged = true;
          if ((await loadActiveDownload())?.jobId === entry.id) await clearActiveDownload();
        },
      });
      const saved = { ...entry, localUri: saveResult.localUri, sizeBytes: saveResult.sizeBytes, at: Date.now() };
      if (staged) await removePendingGallerySave(entry.id);
      const latestHistory = await addHistory(saved);
      setHistory(latestHistory);
      return { saveResult, entry: saved, latestHistory };
    } catch (err) {
      if (err?.gallerySaveFailed) setGallerySaveError(err.message);
      throw err;
    } finally {
      if (staged) await refreshGallerySaves();
    }
  };

  const findPendingGallerySave = (files, link, format, quality, index) => {
    const normalized = normalizeCompareUrl(link);
    return files.find((file) =>
      normalizeCompareUrl(file.url) === normalized &&
      isSameMediaFormat(file.ext, format) &&
      file.quality === quality &&
      (file.slideIndex ?? 0) === (index ?? 0)
    );
  };

  const getSaveDestination = (result) => {
    if (result.type === 'shared') return 'Share sheet opened';
    if (result.type === 'web') return 'Download sent to your browser';
    if (result.type === 'download_folder') return 'Saved to your device Download folder';
    if (result.type === 'medialibrary') return 'Saved to your gallery';
    return 'Saved on this device';
  };

  const showSavedMedia = (entry, result) => {
    setDownloadSuccessInfo({
      badge: result.type === 'shared' ? 'AUDIO READY' : result.type === 'web' ? 'DOWNLOAD STARTED' : 'DOWNLOAD COMPLETE',
      isPartial: false,
      title: entry.title,
      formatLabel: entry.ext.toUpperCase(),
      destination: getSaveDestination(result),
      hint: result.type === 'shared' ? 'Choose a destination in the share sheet to export your audio.' : '',
      ext: entry.ext,
      isMp3: entry.ext === 'mp3',
      isMp4: entry.ext === 'mp4',
      isImage: isImageExtension(entry.ext),
      historyEntry: entry,
      thumbnail: entry.thumbnail,
    });
  };

  const onRetryGallerySave = async () => {
    if (statusRef.current !== 'idle' || downloadInProgressRef.current || queueProcessingRef.current || recoveringBgRef.current) return;
    downloadInProgressRef.current = true;
    setStatus('saving');
    setStatusMessage('Saving local files to your gallery…');
    setDownloadStage('saving');
    setGallerySaveError('');
    setDownloadSuccessInfo(null);

    try {
      const files = await loadPendingGallerySaves();
      let count = 0;
      let lastSaved;
      for (const [index, file] of files.entries()) {
        try {
          lastSaved = await saveAndRecordDownload(file.localUri, file);
          count++;
        } catch (err) {
          setGallerySaveError(err?.gallerySaveFailed ? err.message : 'Could not finish saving one or more local files. Try again.');
        }
        setProgress((index + 1) / files.length);
      }
      if (count === 1 && files.length === 1) showSavedMedia(lastSaved.entry, lastSaved.saveResult);
      if (count > 0 && files.length > 1) {
        setDownloadSuccessInfo({
          badge: count === files.length ? 'DOWNLOAD COMPLETE' : 'PARTIAL DOWNLOAD',
          isPartial: count < files.length,
          title: 'Gallery saves',
          formatLabel: `${count} ${count === 1 ? 'FILE' : 'FILES'}`,
          destination: `Saved ${count} of ${files.length} files to your gallery`,
          hint: count < files.length ? 'The remaining files are still on this device.' : 'Open your gallery to view them.',
        });
      }
    } catch {
      setGallerySaveError('Could not open the local save list. Try again.');
    } finally {
      await refreshGallerySaves();
      downloadInProgressRef.current = false;
      setStatus('idle');
      setStatusMessage('');
      setProgress(0);
    }
  };

  const refreshServerStatus = async (forceRefresh = false) => {
    try {
      const { url: healthy, ok } = await discoverHealthyApiUrl({ forceRefresh });
      setServerUrl(healthy);
      setApiBaseUrl(healthy);
      setServerOnline(ok);
      return ok;
    } catch {
      setServerOnline(false);
      return false;
    }
  };

  const busy = status !== 'idle';
  const uiStateRef = useRef({});
  uiStateRef.current = {
    busy,
    previewMeta,
    watchingVideoItem,
    viewingImageItem,
    mediaLibTab,
    downloadManagerOpen,
    nowPlayingSection,
  };

  useEffect(() => {
    let isMounted = true;
    loadHistory().then((h) => isMounted && setHistory(h));
    loadDownloadQueue().then((q) => {
      if (isMounted) {
        setDownloadQueue(q);
        setQueueLoaded(true);
      }
    });
    getSavedDownloadFolder().then((f) => isMounted && setDownloadFolderUri(f));
    refreshServerStatus(true);

    const clockTimer = setInterval(() => {
      if (!isMounted) return;
      const d = new Date();
      setClockParts(formatClockParts(d));
      setDateStr(d.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short' }).toLowerCase());
    }, 1000);

    // Recover any interrupted background download on startup or return from background
    const recoverBackgroundJob = async () => {
      if (!isMounted || downloadInProgressRef.current || recoveringBgRef.current || statusRef.current !== 'idle') return;
      const pending = await loadActiveDownload();
      if (!pending || !isMounted || downloadInProgressRef.current || statusRef.current !== 'idle') return;
      if (pending.status === 'paused') {
        setPausedJob(pending);
        return;
      }
      recoveringBgRef.current = true;
      setStatus('downloading');
      setStatusMessage('Resuming background download…');
      try {
        const res = await resumeBackgroundDownload(pending, (p) => {
          if (!isMounted) return;
          setProgress(p.phase === 'downloading' ? p.progress || 0 : 0);
          setStatusMessage(
            p.phase === 'preparing'
              ? 'Reconnecting to the server job…'
              : `Resuming download ${Math.round((p.progress || 0) * 100)}%…`
          );
        });
        if (res && res.uri && res.info) {
          setStatus('saving');
          setStatusMessage('Saving to device…');
          const apiBase = await getApiUrl();
          const { entry, saveResult } = await saveAndRecordDownload(res.uri, {
            id: res.info.id,
            title: res.info.title || 'Media',
            ext: res.info.ext,
            url: pending.url || '',
            quality: pending.quality,
            slideIndex: pending.imageIndex,
            remoteUrl: apiBase ? `${apiBase}/api/file/${res.info.id}` : null,
            at: Date.now(),
          });
          await clearActiveDownload();
          if (entry.ext === 'mp3') audio.loadAndPlay(entry, { autoPlay: true });
          showSavedMedia(entry, saveResult);
        } else {
          await clearActiveDownload();
        }
      } catch (bgErr) {
        await clearActiveDownload();
        if (isMounted && !bgErr?.gallerySaveFailed) setError(bgErr?.message || 'Background download interrupted.');
      } finally {
        recoveringBgRef.current = false;
        if (isMounted) {
          setStatus('idle');
          setStatusMessage('');
          setProgress(0);
        }
      }
    };

    recoverBackgroundJob();

    // Recheck server & resume background downloads when returning from lock screen, Wi-Fi/data switch, or another app
    const appStateSub = AppState.addEventListener('change', (nextState) => {
      appStateRef.current = nextState;
      if (nextState === 'background') {
        wasPlayingInBgRef.current = Boolean(audio.isPlaying);
      } else if (nextState === 'active' && isMounted) {
        refreshServerStatus(true);
        recoverBackgroundJob();
        const cur = uiStateRef.current;
        if (
          wasPlayingInBgRef.current &&
          audio.currentTrack &&
          !cur.busy &&
          !cur.previewMeta &&
          !cur.watchingVideoItem &&
          !cur.viewingImageItem &&
          !cur.mediaLibTab &&
          !cur.downloadManagerOpen &&
          !cur.nowPlayingSection
        ) {
          setNowPlayingSection('player');
        }
        wasPlayingInBgRef.current = false;
      }
    });

    return () => {
      isMounted = false;
      clearInterval(clockTimer);
      appStateSub.remove();
    };
  }, []);

  // Active heartbeat: checks every 10s when offline, steady 20s pulse when online
  useEffect(() => {
    const intervalMs = serverOnline === true ? 20000 : 10000;
    const healthTimer = setInterval(() => {
      refreshServerStatus(serverOnline !== true);
    }, intervalMs);
    return () => clearInterval(healthTimer);
  }, [serverOnline]);

  const formatSpeedLabel = (speedVal) => {
    if (!speedVal) return null;
    if (typeof speedVal === 'string') return speedVal;
    if (typeof speedVal === 'number' && speedVal > 0) {
      if (speedVal >= 1024 * 1024) return `${(speedVal / (1024 * 1024)).toFixed(2)} MB/s`;
      return `${Math.round(speedVal / 1024)} KB/s`;
    }
    return null;
  };

  const formatEtaLabel = (etaVal) => {
    if (etaVal === null || etaVal === undefined) return null;
    if (typeof etaVal === 'string') return etaVal;
    if (typeof etaVal === 'number' && etaVal >= 0) {
      const mins = Math.floor(etaVal / 60);
      const secs = Math.floor(etaVal % 60);
      return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
    }
    return null;
  };

  const getServerStageLabel = (stageVal, batchPrefix = '') => {
    if (stageVal === 'queued') return `${batchPrefix}Waiting for a server slot…`;
    if (stageVal === 'downloading_video') return `${batchPrefix}Server is retrieving video…`;
    if (stageVal === 'downloading_audio') return `${batchPrefix}Server is retrieving audio…`;
    if (stageVal === 'merging') return `${batchPrefix}Converting & merging MP4…`;
    if (stageVal === 'validating') return `${batchPrefix}Verifying MP4 playback compatibility…`;
    if (stageVal === 'transcoding') return `${batchPrefix}Converting…`;
    if (stageVal === 'cached') return `${batchPrefix}Instant Cache Hit! Ready…`;
    if (stageVal === 'initializing' || stageVal === 'starting') return `${batchPrefix}Initializing…`;
    return `${batchPrefix}Preparing media on the server…`;
  };

  useEffect(() => {
    getApiUrl()
      .then((u) => {
        if (u) setApiBaseUrl(u);
      })
      .catch(() => {});
  }, []);

  const getProxyImageUrl = (rawUrl) => {
    const uri = getWebUrl(rawUrl);
    if (!uri || !apiBaseUrl) return null;
    const needsProxy =
      isTikTokImageHost(uri) ||
      hostMatches(uri, 'cdninstagram.com', 'fbcdn.net', 'fbsbx.com');
    return needsProxy ? `${apiBaseUrl}/api/image-proxy?url=${encodeURIComponent(uri)}` : null;
  };

  const getDisplayImageUrl = (rawUrl) => {
    const uri = getWebUrl(rawUrl);
    if (!uri) return uri;
    const proxyUri = getProxyImageUrl(uri);
    if (Platform.OS === 'web' && proxyUri) {
      return proxyUri;
    }
    return uri;
  };

  const getDisplayImageProps = (rawUrl) => {
    const directUri = getWebUrl(rawUrl);
    const proxyUri = getProxyImageUrl(directUri);
    if (Platform.OS === 'web' && proxyUri) {
      return { uri: proxyUri, fallbackUri: directUri };
    }
    return { uri: directUri, fallbackUri: proxyUri };
  };

  const resetCarouselSelection = () => {
    programmaticTargetRef.current = null;
    if (programmaticTimerRef.current) {
      clearTimeout(programmaticTimerRef.current);
      programmaticTimerRef.current = null;
    }
    setSelectedImageIndex(0);
    setSelectedImageIndices([0]);
    setSizePreview(null);
    setLoadingSize(false);
    try {
      carouselRef.current?.scrollToOffset?.({ offset: 0, animated: false });
      thumbStripRef.current?.scrollToOffset?.({ offset: 0, animated: false });
    } catch {}
  };

  const toggleImageSelection = (idx) => {
    setSelectedImageIndices((prev) => {
      if (prev.includes(idx)) {
        return prev.filter((i) => i !== idx);
      }
      return [...prev, idx].sort((a, b) => a - b);
    });
  };

  const selectAllImages = () => {
    const count = previewMeta?.images?.length || 0;
    setSelectedImageIndices(Array.from({ length: count }, (_, i) => i));
  };

  const clearImageSelection = () => {
    setSelectedImageIndices([]);
  };

  const goToSlide = (idx) => {
    const count = previewMeta?.images?.length || 1;
    const clamped = Math.max(0, Math.min(count - 1, idx));
    programmaticTargetRef.current = clamped;
    if (programmaticTimerRef.current) clearTimeout(programmaticTimerRef.current);
    programmaticTimerRef.current = setTimeout(() => {
      programmaticTargetRef.current = null;
      programmaticTimerRef.current = null;
    }, 450);
    setSelectedImageIndex(clamped);
    try {
      carouselRef.current?.scrollToIndex({ index: clamped, animated: true });
    } catch {}
    try {
      if (count > 1) {
        thumbStripRef.current?.scrollToIndex({ index: clamped, animated: true, viewPosition: 0.5 });
      }
    } catch {}
  };

  useEffect(() => {
    const count = previewMeta?.images?.length || 0;
    if (count > 1 && selectedImageIndex >= 0 && selectedImageIndex < count) {
      try {
        thumbStripRef.current?.scrollToIndex({ index: selectedImageIndex, animated: true, viewPosition: 0.5 });
      } catch {}
    }
  }, [selectedImageIndex, previewMeta?.images?.length]);

  const onUrlChange = async (text) => {
    const requestId = ++analyzeRequestRef.current;
    if (analyzeAbortRef.current) {
      try { analyzeAbortRef.current.abort(); } catch {}
      analyzeAbortRef.current = null;
    }
    setUrl(text);
    setError('');
    setRestrictedInfo(null);
    setPreviewMeta(null);
    setPreviewImageIndex(null);
    setDownloadSuccessInfo(null);
    resetCarouselSelection();

    let link = text.trim().replace(/^\.+/, '');
    const platform = PLATFORMS.find(({ match }) => match(link));
    if (platform && !/^https?:\/\//i.test(link)) link = `https://${link}`;
    if (!getWebUrl(link)) {
      setIsAnalyzing(false);
      return;
    }

    const tikTok = platform?.id === 'tiktok';
    const facebook = platform?.id === 'facebook';
    const instagram = platform?.id === 'instagram';
    const controller = new AbortController();
    analyzeAbortRef.current = controller;
    setIsAnalyzing(true);
    let meta = await fetchVideoInfo(link, { signal: controller.signal });
    if (requestId !== analyzeRequestRef.current || meta?.aborted) return;

    // On mobile, if the server IP was login-walled by Instagram (common on cloud/Render hosts)
    // or only returned OpenGraph metadata without a video stream, resolve directly from the device network.
    const serverIgSubtitle = meta?.restriction?.subtitle;
    const isConfirmedServerIgRestriction =
      serverIgSubtitle === 'Gated or Restricted Post' ||
      serverIgSubtitle === 'Private or Deleted Post' ||
      serverIgSubtitle === 'Post Link Required';
    const needsClientIgVideo = Boolean(meta?.isVideo && !meta?.directVideoUrl);
    if (instagram && Platform.OS !== 'web' && !isConfirmedServerIgRestriction && (!meta?.ok || needsClientIgVideo || meta?.metadataOnly)) {
      const clientMeta = await resolveInstagramMediaClient(link, { signal: controller.signal });
      if (requestId !== analyzeRequestRef.current || clientMeta?.aborted) return;
      if (clientMeta?.ok) {
        const clientHasMoreImages = (clientMeta.images?.length || 0) > (meta?.images?.length || 0);
        if (!meta?.ok || clientMeta.directVideoUrl || clientHasMoreImages) {
          meta = {
            ...clientMeta,
            title: clientMeta.title || meta?.title || 'Instagram Media',
            thumbnail: clientMeta.thumbnail || meta?.thumbnail || null,
          };
        }
      } else if (clientMeta?.restricted && !meta?.restricted && !meta?.ok) {
        meta = clientMeta;
      }
    }
    setIsAnalyzing(false);

    if (meta?.restricted) {
      setRestrictedInfo(meta.restriction);
      return;
    }
    if (meta?.ok === false && meta.error) {
      setError(meta.error);
      return;
    }
    if (facebook && (!meta || !meta.ok)) {
      setError('Could not extract media from this Facebook post. Please make sure the post is public and try again.');
      return;
    }
    if (instagram && (!meta || !meta.ok)) {
      setError('Could not extract media from this Instagram post. Please make sure the post is public and try again.');
      return;
    }
    if (!meta || !meta.ok) {
      setError('Could not retrieve media details. Please check your connection and try again.');
      return;
    }

    const detected = meta;
    const images = Array.isArray(detected?.images) ? [...new Set(detected.images.map(getWebUrl).filter(Boolean))] : [];
    if (tikTok && (!detected?.title || (detected.isImage ? !images.length : detected.isVideo !== true))) {
      setError('Could not initialize this TikTok post. Please try again.');
      return;
    }
    if (facebook && detected?.isImage && !detected?.isVideo && images.length === 0) {
      setError('No downloadable images were found in this Facebook post.');
      return;
    }
    if (instagram && detected?.isImage && !detected?.isVideo && images.length === 0) {
      setError('No downloadable images were found in this Instagram post.');
      return;
    }
    if (!detected?.title) return;

    console.log('[Carousel] Frontend rendered image count:', {
      platform: platform?.id || 'other',
      imageCount: images.length,
      expectedCount: detected.expectedCount ?? images.length,
      partial: Boolean(detected.partial),
      mediaType: detected.mediaType || null,
    });

    const normalizedMeta = {
      ...detected,
      sourceUrl: link,
      canonicalUrl: getWebUrl(detected.canonicalUrl) || link,
      thumbnail: getWebUrl(detected.thumbnail),
      images,
      imageCount: images.length,
    };
    setPreviewMeta(normalizedMeta);
    setFormat((current) => {
      if (normalizedMeta.isImage && (images.length > 1 || !normalizedMeta.isVideo || normalizedMeta.isMixed)) return 'jpg';
      return isPhotoFormat(current) ? 'mp4' : current;
    });
    const initialOptions = getVideoResolutionOptions(tikTok, normalizedMeta, null);
    setVideoResolution((current) => {
      if (initialOptions.some((opt) => opt.key === current)) return current;
      return tikTok ? initialOptions[initialOptions.length - 1]?.key || '720p' : '1080p';
    });
    if (tikTok && normalizedMeta.isImage) return;
    setLoadingSize(true);
    try {
      const sizes = await fetchFileSizePreview(normalizedMeta.canonicalUrl || link, normalizedMeta, {
        signal: controller.signal,
      });
      if (requestId === analyzeRequestRef.current) {
        setSizePreview(sizes);
        const resolvedOptions = getVideoResolutionOptions(tikTok, normalizedMeta, sizes);
        if (resolvedOptions.length > 0) {
          setVideoResolution((current) =>
            resolvedOptions.some((opt) => opt.key === current)
              ? current
              : resolvedOptions[resolvedOptions.length - 1].key
          );
        }
      }
    } finally {
      if (requestId === analyzeRequestRef.current) setLoadingSize(false);
    }
  };

  const onTryAnotherLink = () => onUrlChange('');

  const showToast = (nextToast) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast(nextToast);
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 4200);
  };

  const handlePlatformPress = async (platform) => {
    try {
      const text = (await Clipboard.getStringAsync()).trim();
      const lower = text.toLowerCase();
      const isMatch = platform.match(lower);

      if (text && isMatch) {
        onUrlChange(text);
        if (platform.id === 'facebook') {
          const isVideo =
            lower.includes('/reel') ||
            lower.includes('/reels') ||
            lower.includes('/share/r/') ||
            lower.includes('/share/v/') ||
            lower.includes('/watch') ||
            lower.includes('video.php');
          if (isVideo) {
            setFormat('mp4');
          } else {
            setFormat('jpg');
          }
        } else if (platform.format === 'jpg') {
          setFormat('jpg');
        }
        setDialog({
          tone: 'success',
          badge: `${platform.name.toUpperCase()} LINK LOADED`,
          title: `Ready to download from ${platform.name}`,
          message: text,
          media: {
            fallbackIcon: platform.image,
            title: `${platform.name} Link Detected`,
            tag: platform.name.toUpperCase(),
          },
          buttons: [{ label: 'Got it', variant: 'primary' }],
        });
      } else {
        if (platform.format && !isTikTokLink(url)) {
          setFormat(platform.format);
        }
        setDialog({
          tone: 'info',
          badge: `READY FOR ${platform.name.toUpperCase()}`,
          title: platform.name,
          message: `Copy any ${platform.name} link and tap "Paste" above to verify and download.`,
          media: {
            fallbackIcon: platform.image,
            title: `${platform.name} Downloader`,
            tag: 'SUPPORTED PLATFORM',
          },
          buttons: [{ label: 'Got it', variant: 'primary' }],
        });
      }
    } catch {
      setDialog({
        tone: 'info',
        badge: platform.name.toUpperCase(),
        title: platform.name,
        message: `Ready for ${platform.name}.`,
        buttons: [{ label: 'OK', variant: 'primary' }],
      });
    }
  };

  const pasteFromClipboard = async () => {
    try {
      const text = (await Clipboard.getStringAsync()).trim();
      if (text) {
        onUrlChange(text);
      } else {
        setError('Clipboard is empty.');
      }
    } catch {
      setError('Could not access clipboard.');
    }
  };

  const findDuplicateEntry = (link, targetFormat, slideIndices = [0], isMulti = false) => {
    const norm = normalizeCompareUrl(link);
    if (!norm) return null;

    // Check active queue first
    const inQueue = downloadQueue.find((q) => {
      if (normalizeCompareUrl(q.url) !== norm || !isSameMediaFormat(q.format, targetFormat)) {
        return false;
      }
      if (isMulti) return slideIndices.includes(q.imageIndex ?? 0);
      return true;
    });
    if (inQueue) {
      return { source: 'queue', item: inQueue };
    }

    // Check downloaded history
    const inHistory = history.find((h) => {
      if (normalizeCompareUrl(h.url) !== norm || !isSameMediaFormat(h.ext, targetFormat)) {
        return false;
      }
      if (isMulti) return slideIndices.includes(h.slideIndex ?? 0);
      return true;
    });
    if (inHistory) {
      return { source: 'history', item: inHistory };
    }
    return null;
  };

  const getDownloadSelection = (link, overrideIndices) => {
    const isImage = isPhotoFormat(format);
    const tikTokPhotos = isImage && isTikTokLink(link);
    const imageCount = previewMeta?.images?.length || 0;
    const hasSelection = isImage && (imageCount > 1 || tikTokPhotos);
    let indices = hasSelection
      ? [...new Set(Array.isArray(overrideIndices) ? overrideIndices : selectedImageIndices)]
          .filter((index) => Number.isInteger(index) && index >= 0 && index < imageCount)
          .sort((a, b) => a - b)
      : [0];
    if (tikTokPhotos) {
      indices = indices.filter((index) =>
        !findDuplicateEntry(link, format, [index], true) &&
        !findDuplicateEntry(url, format, [index], true)
      );
    }
    if (!indices.length) {
      setError(selectedImageIndices.length || overrideIndices?.length
        ? 'The selected photos have already been downloaded or queued.'
        : 'Select at least one photo.');
    }
    return { isImage, tikTokPhotos, hasSelection, indices };
  };

  const queueNativeDownloads = async (items, showManager = true, allowDuplicate = false) => {
    const apiBase = (await getApiUrl())?.replace(/\/+$/, '');
    if (!getWebUrl(apiBase)) throw new Error('Set a Tonedrop server address in Settings.');
    const downloadFolder = await getSavedDownloadFolder();

    const igClientCache = new Map();
    if (Platform.OS !== 'web') {
      for (const item of items) {
        if (!isInstagramLink(item.url)) continue;
        const image = isPhotoFormat(item.format);
        const hasValidDirect = image
          ? isInstagramCdnUrl(item.selectedImageUrl || item.thumbnail)
          : isInstagramCdnUrl(item.directMediaUrl);
        if (hasValidDirect || igClientCache.has(item.url)) continue;
        const resolved = await resolveInstagramMediaClient(item.url).catch(() => null);
        igClientCache.set(item.url, resolved?.ok ? resolved : null);
      }
    }

    const payload = items.map((item) => {
      const image = isPhotoFormat(item.format);
      const platform = getPlatformName(item.url);
      const normalizedFormat = image ? 'image' : item.format;
      const clientIg = platform === 'Instagram' ? igClientCache.get(item.url) : null;
      const idx = Number.isInteger(item.imageIndex) ? item.imageIndex : 0;
      const resolvedIgImage = image && clientIg
        ? (clientIg.images?.[idx] || clientIg.imageUrl || clientIg.thumbnail || null)
        : null;
      const resolvedIgVideo = !image && clientIg ? (clientIg.directVideoUrl || null) : null;
      const effectiveSelectedImage = item.selectedImageUrl || resolvedIgImage || null;
      const effectiveDirectMedia = item.directMediaUrl || resolvedIgVideo || null;
      const directImageUrl =
        image && platform === 'TikTok' && isTikTokImageHost(item.thumbnail)
          ? item.thumbnail
          : image && platform === 'Instagram' && isInstagramCdnUrl(effectiveSelectedImage || item.thumbnail)
          ? (effectiveSelectedImage || item.thumbnail)
          : null;
      return {
        ...item,
        title: (clientIg?.title && (!item.title || item.title.includes('&#'))) ? clientIg.title : item.title,
        selectedImageUrl: effectiveSelectedImage,
        apiBase,
        platform,
        format: image ? 'jpg' : item.format,
        mediaKey: JSON.stringify([normalizeCompareUrl(item.url), normalizedFormat, item.quality, item.imageIndex ?? null]),
        directImageUrl,
        directMediaUrl: !image && platform === 'Instagram' && isInstagramCdnUrl(effectiveDirectMedia) ? effectiveDirectMedia : null,
        downloadFolder: image || item.format === 'mp4' ? null : downloadFolder,
        priority: item.priority === 'high',
        allowDuplicate,
      };
    });
    const added = await nativeDownloads.enqueue(JSON.stringify(payload));
    if (showManager) {
      requestDownloadNotificationPermission().catch(() => {});
      if (!added) setNativeDownloadError('Those files are already in Downloads.');
      else setNativeDownloadError('');
      setDownloadManagerOpen(true);
    }
    return added;
  };

  const createSelectionItems = (link, indices, quality, priority = 'normal') => {
    const isImage = isPhotoFormat(format);
    const isTikTokPhoto = isImage && isTikTokLink(link);
    return indices.map((index) => {
      const imageUrl = isImage ? (previewMeta?.images?.[index] || previewMeta?.imageUrl || previewMeta?.thumbnail) : null;
      const title = previewMeta?.title || `${getPlatformName(link)} ${format.toUpperCase()}`;
      return createQueueItem({
        url: link, format, quality,
        title: isImage && previewMeta?.images?.length > 1 ? `${title} (Photo ${index + 1})` : title,
        author: previewMeta?.author || getPlatformName(link),
        thumbnail: imageUrl || previewMeta?.thumbnail,
        selectedImageUrl: isImage && !isTikTokPhoto ? imageUrl : null,
        directMediaUrl: !isImage && isInstagramLink(link) ? (previewMeta?.directVideoUrl || null) : null,
        imageIndex: isImage ? index : null,
        priority,
      });
    });
  };

  const acquireMediaFile = async ({
    link,
    format: targetFormat,
    quality,
    selectedImageUrl,
    directMediaUrl,
    imageIndex,
    directTikTokImageUrl,
    fallbackTitle,
    isCancelled = () => false,
    onPrepareProgress,
    onTransferStart,
    onTransferProgress,
  }) => {
    try {
      const info = await prepare(
        link,
        targetFormat,
        onPrepareProgress,
        quality,
        selectedImageUrl,
        imageIndex,
        directMediaUrl,
        fallbackTitle
      );
      if (isCancelled()) return null;
      onTransferStart?.();
      const uri = await downloadToDevice(info, onTransferProgress);
      return { info, uri };
    } catch (err) {
      if (err?.paused || err?.cancelled) {
        throw err;
      }
      const igFallbackUrl = isInstagramLink(link)
        ? (isPhotoFormat(targetFormat) ? selectedImageUrl : targetFormat === 'mp4' ? directMediaUrl : null)
        : null;
      const restrictionSub = err?.restriction?.subtitle;
      const canTryIgDirect =
        Platform.OS !== 'web' &&
        isInstagramCdnUrl(igFallbackUrl) &&
        restrictionSub !== 'Gated or Restricted Post' &&
        restrictionSub !== 'Private or Deleted Post';
      if (canTryIgDirect) {
        onTransferStart?.();
        const directInfo = await downloadDirectInstagramMedia(
          igFallbackUrl,
          targetFormat,
          fallbackTitle,
          onTransferProgress
        );
        return { info: directInfo, uri: directInfo.localUri };
      }
      if (err?.restricted || classifyRestriction(err?.message, link)) {
        throw err;
      }
      if (
        Platform.OS !== 'web' &&
        isPhotoFormat(targetFormat) &&
        isTikTokLink(link) &&
        isTikTokImageHost(directTikTokImageUrl)
      ) {
        onTransferStart?.();
        const directInfo = await downloadDirectTikTokImage(
          directTikTokImageUrl,
          fallbackTitle,
          onTransferProgress
        );
        return { info: directInfo, uri: directInfo.localUri };
      }
      throw err;
    }
  };

  const onDownload = async (overrideIndices = null, bypassDuplicateCheck = false) => {
    if (busy || isAnalyzing || downloadInProgressRef.current || restrictedInfo) return;
    let link = (previewMeta?.canonicalUrl || url).trim().replace(/^\.+/, '');
    if (!link) {
      setError('Please paste a media link.');
      return;
    }
    if (!/^https?:\/\//i.test(link)) {
      link = `https://${link}`;
    }

    if ((isTikTokLink(link) || isFacebookLink(link)) && !previewMeta) {
      onUrlChange(url);
      return;
    }
    const { isImage: isImageFormat, tikTokPhotos, hasSelection, indices: targetIndices } =
      getDownloadSelection(link, overrideIndices);
    if (!targetIndices.length) return;

    if (!bypassDuplicateCheck && !tikTokPhotos) {
      const dup = findDuplicateEntry(link, format, targetIndices, hasSelection);
      if (dup) {
        setDuplicatePrompt({
          ...dup,
          action: 'download',
          overrideIndices,
        });
        return;
      }
    }

    const quality = format === 'mp3' ? audioBitrate : format === 'mp4' ? videoResolution : imageQuality;
    const hasPendingLocalCopy = targetIndices.some((index) => findPendingGallerySave(pendingGallerySaves, link, format, quality, index));
    if (nativeDownloads && !hasPendingLocalCopy) {
      downloadInProgressRef.current = true;
      setError('');
      try {
        Keyboard.dismiss();
        if (await queueNativeDownloads(createSelectionItems(link, targetIndices, quality), true, bypassDuplicateCheck)) onUrlChange('');
      } catch (err) {
        setError(err?.message || 'Could not open the Android download queue.');
      } finally {
        downloadInProgressRef.current = false;
      }
      return;
    }

    downloadInProgressRef.current = true;
    Keyboard.dismiss();
    requestDownloadNotificationPermission().catch(() => {});
    setPausedJob(null);
    setError('');
    setRestrictedInfo(null);
    setDownloadSuccessInfo(null);
    setProgress(0);
    setDownloadStage('initializing');
    setDownloadSpeed(null);
    setDownloadEta(null);
    setStatus('preparing');
    setStatusMessage('Initializing…');

    try {
      const selectedQuality =
        format === 'mp3' ? audioBitrate : format === 'mp4' ? videoResolution : imageQuality;
      const pendingFiles = await loadPendingGallerySaves().catch(() => []);

      const totalItems = targetIndices.length;
      let latestHistory = history;
      let lastSaveResult = null;
      let lastTitle = previewMeta?.title || 'Media';
      let lastExt = format;
      let lastMp3Entry = null;
      let succeededCount = 0;
      let firstSlideError;
      const failedSlides = [];

      for (let i = 0; i < totalItems; i++) {
        const slideIdx = targetIndices[i];
        const selectedImageUrl = isImageFormat
          ? (previewMeta?.images && previewMeta.images.length > 0
              ? previewMeta.images[slideIdx]
              : previewMeta?.imageUrl || previewMeta?.thumbnail || null)
          : null;

        const batchPrefix = totalItems > 1 ? `(${i + 1}/${totalItems}) ` : '';

        try {
          const pending = findPendingGallerySave(pendingFiles, link, format, selectedQuality, slideIdx);
          let info = pending;
          let uri = pending?.localUri;

          if (!uri) {
            // 1 & 2. Prepare on server (with mobile direct TikTok photo fallback) & transfer to device
            setStatus('preparing');
            setDownloadStage('initializing');
            setDownloadSpeed(null);
            setDownloadEta(null);
            setStatusMessage(`${batchPrefix}Initializing…`);
            const acquired = await acquireMediaFile({
              link,
              format,
              quality: selectedQuality,
              selectedImageUrl: isImageFormat && !tikTokPhotos ? selectedImageUrl : null,
              directMediaUrl: !isImageFormat && isInstagramLink(link) ? (previewMeta?.directVideoUrl || null) : null,
              imageIndex: isImageFormat ? slideIdx : null,
              directTikTokImageUrl: isImageFormat && tikTokPhotos ? selectedImageUrl : null,
              fallbackTitle:
                previewMeta?.title && previewMeta.images?.length > 1
                  ? `${previewMeta.title} (Photo ${slideIdx + 1})`
                  : previewMeta?.title || `TikTok Photo ${slideIdx + 1}`,
              onPrepareProgress: ({ stage, title }) => {
                setProgress(i / totalItems);
                setDownloadStage(stage || 'downloading_video');
                setStatusMessage(getServerStageLabel(stage, batchPrefix));
                if (title && !previewMeta) {
                  setPreviewMeta({ title });
                }
              },
              onTransferStart: () => {
                setStatus('downloading');
                setDownloadStage('transferring');
                setDownloadSpeed(null);
                setDownloadEta(null);
                setStatusMessage(`${batchPrefix}Downloading file to device…`);
              },
              onTransferProgress: (p, transferMeta) => {
                setProgress((i + p) / totalItems);
                if (transferMeta) {
                  setDownloadSpeed(transferMeta.speedBytes || null);
                  setDownloadEta(transferMeta.etaSec ?? null);
                }
                setStatusMessage(`${batchPrefix}Downloading ${Math.round(p * 100)}%…`);
              },
            });
            info = acquired.info;
            uri = acquired.uri;
          }

          // 3. Save directly to device storage / gallery
          setStatus('saving');
          setDownloadStage('saving');
          setDownloadSpeed(null);
          setDownloadEta(null);
          setStatusMessage(`${batchPrefix}Saving to device…`);
          const apiBase = await getApiUrl();
          const saved = await saveAndRecordDownload(uri, {
            id: info.id,
            title: info.title,
            ext: info.ext,
            quality: selectedQuality,
            slideIndex: slideIdx,
            url: link,
            author: previewMeta?.author || getPlatformName(link),
            thumbnail: selectedImageUrl || previewMeta?.thumbnail || null,
            remoteUrl: pending ? pending.remoteUrl : (apiBase ? `${apiBase}/api/file/${info.id}` : null),
            at: Date.now(),
          });
          setDownloadStage('completed');
          setProgress((i + 1) / totalItems);
          lastSaveResult = saved.saveResult;
          lastExt = saved.entry.ext;
          lastTitle = saved.entry.title;
          latestHistory = saved.latestHistory;
          if (lastExt === 'mp3') lastMp3Entry = saved.entry;
          succeededCount++;
        } catch (itemErr) {
          if (itemErr?.paused || itemErr?.cancelled) {
            throw itemErr;
          }
          if (itemErr?.restricted || classifyRestriction(itemErr?.message, link)) {
            throw itemErr;
          }
          if (totalItems === 1) {
            throw itemErr;
          }
          firstSlideError ||= itemErr;
          failedSlides.push(slideIdx + 1);
        }
      }

      if (succeededCount === 0) {
        throw firstSlideError || new Error('All selected image downloads failed. Please try again.');
      }

      if (failedSlides.length === 0) {
        setUrl('');
        setPreviewMeta(null);
        resetCarouselSelection();
        setError('');
      } else {
        setSelectedImageIndices(failedSlides.map((slide) => slide - 1));
        setError(
          `Downloaded ${succeededCount} of ${totalItems} images. Failed slides: ${failedSlides.join(', ')}. Tap Download Selected Images to retry.`
        );
      }
      await clearActiveDownload();
      if (lastExt === 'mp3' && lastMp3Entry) {
        // Automatically load and play the newly downloaded MP3 inside the Bento player
        audio.loadAndPlay(lastMp3Entry, { autoPlay: true });
      }
      if (appStateRef.current !== 'active' && lastSaveResult?.type !== 'shared') {
        notifyDownloadResult({
          title: failedSlides.length ? '📥 Photos Partially Saved' : '📥 Download Completed',
          body: `${totalItems > 1 ? `${succeededCount} photos` : lastTitle} saved to your device.`,
        });
      }

      const formatLabel =
        lastExt === 'mp3'
          ? `MP3 · ${audioBitrate.toUpperCase()}`
          : lastExt === 'mp4'
          ? `MP4 · ${videoResolution.toUpperCase()}`
          : totalItems > 1
          ? `${succeededCount} PHOTOS · ORIGINAL`
          : 'IMAGE · ORIGINAL';

      const thumbUri = previewMeta?.thumbnail || (previewMeta?.images && previewMeta.images[0]) || null;

      if (totalItems > 1) {
        setDownloadSuccessInfo({
          badge: failedSlides.length > 0 ? 'PARTIAL DOWNLOAD' : 'DOWNLOAD COMPLETE',
          isPartial: failedSlides.length > 0,
          title: previewMeta?.title || `${succeededCount} Photos Saved`,
          formatLabel,
          destination:
            failedSlides.length > 0
              ? `Saved ${succeededCount} of ${totalItems} photos`
              : tikTokPhotos && Platform.OS !== 'web'
              ? `Saved ${succeededCount} photos to your gallery`
              : `Saved ${succeededCount} photos to your device`,
          hint:
            failedSlides.length > 0
              ? `Failed items: Image ${failedSlides.join(', Image ')}`
              : tikTokPhotos && Platform.OS !== 'web'
              ? 'Open your Gallery to view.'
              : 'Open File Manager > Downloads or your Gallery to view.',
          ext: lastExt,
          isMp3: false,
          thumbnail: thumbUri,
        });
      } else if (lastSaveResult?.type === 'download_folder') {
        setDownloadSuccessInfo({
          badge: 'DOWNLOAD COMPLETE',
          isPartial: false,
          title: lastTitle,
          formatLabel,
          destination: 'Saved to your device Download folder',
          hint: 'Open File Manager > Download tab to view your file.',
          ext: lastExt,
          isMp3: lastExt === 'mp3',
          isMp4: lastExt === 'mp4',
          isImage: isImageExtension(lastExt),
          historyEntry:
            lastExt === 'mp4' || isImageExtension(lastExt)
              ? latestHistory?.[0]
              : null,
          thumbnail: thumbUri,
        });
      } else if (lastSaveResult?.type === 'shared' || lastSaveResult?.type === 'web') {
        setDownloadSuccessInfo({
          badge: lastSaveResult.type === 'shared' ? 'AUDIO READY' : 'DOWNLOAD STARTED',
          isPartial: false,
          title: lastTitle,
          formatLabel,
          destination: getSaveDestination(lastSaveResult),
          hint: lastSaveResult.type === 'shared' ? 'Use the share sheet to export your audio.' : 'Check your browser downloads.',
          ext: lastExt,
          isMp3: lastExt === 'mp3',
          isMp4: lastExt === 'mp4',
          isImage: isImageExtension(lastExt),
          historyEntry:
            lastExt === 'mp4' || isImageExtension(lastExt)
              ? latestHistory?.[0]
              : null,
          thumbnail: thumbUri,
        });
      } else {
        const destination =
          lastExt === 'mp3'
            ? 'Saved to Music library'
            : isImageExtension(lastExt)
            ? 'Saved to Photo Gallery'
            : 'Saved to Video library';
        setDownloadSuccessInfo({
          badge: 'DOWNLOAD COMPLETE',
          isPartial: false,
          title: lastTitle,
          formatLabel,
          destination,
          hint: 'Your media is ready on your device.',
          ext: lastExt,
          isMp3: lastExt === 'mp3',
          isMp4: lastExt === 'mp4',
          isImage: isImageExtension(lastExt),
          historyEntry:
            lastExt === 'mp4' || isImageExtension(lastExt)
              ? latestHistory?.[0]
              : null,
          thumbnail: thumbUri,
        });
      }
    } catch (e) {
      if (e?.paused || e?.cancelled) {
        return;
      }
      await clearActiveDownload();
      const restriction = e.restriction || classifyRestriction(e.message, link);
      if (e.restricted || restriction) {
        setRestrictedInfo(
          restriction || {
            title: 'Restricted Content',
            message:
              e.message ||
              'This content is restricted or unavailable for downloading due to platform policies.',
          }
        );
        setPreviewMeta(null);
        setError('');
      } else if (!e?.gallerySaveFailed) {
        setError(e?.message || 'Something went wrong. Please try again.');
      }
    } finally {
      downloadInProgressRef.current = false;
      setStatus('idle');
      setStatusMessage('');
      setProgress(0);
    }
  };

  const onPauseDownload = async () => {
    if (statusRef.current === 'saving') return;
    try {
      const snapshot = await pauseActiveDownload(progress);
      setPausedJob({
        ...snapshot,
        title: snapshot.title || previewMeta?.title || 'Media Download',
        progress,
      });
      setStatus('idle');
      setStatusMessage('');
    } catch {}
  };

  const onResumePausedDownload = async () => {
    if (!pausedJob || busy) return;
    const jobToResume = pausedJob;
    setPausedJob(null);
    setError('');
    setStatus('downloading');
    setProgress(jobToResume.progress || 0);
    setStatusMessage('Resuming download…');

    try {
      const res = await resumeBackgroundDownload(jobToResume, (p) => {
        setProgress(p.phase === 'downloading' ? p.progress || 0 : 0);
        setStatusMessage(
          p.phase === 'preparing'
            ? 'Reconnecting to the server job…'
            : `Downloading ${Math.round((p.progress || 0) * 100)}%…`
        );
      });
      if (res && res.uri && res.info) {
        setStatus('saving');
        setStatusMessage('Saving to device…');
        const apiBase = await getApiUrl();
        const { entry, saveResult } = await saveAndRecordDownload(res.uri, {
          id: res.info.id,
          title: res.info.title || 'Media',
          ext: res.info.ext,
          url: jobToResume.url || '',
          quality: jobToResume.quality,
          slideIndex: jobToResume.imageIndex,
          remoteUrl: apiBase ? `${apiBase}/api/file/${res.info.id}` : null,
          at: Date.now(),
        });
        await clearActiveDownload();
        if (entry.ext === 'mp3') audio.loadAndPlay(entry, { autoPlay: true });
        showSavedMedia(entry, saveResult);
      }
    } catch (e) {
      if (e?.paused) return;
      await clearActiveDownload();
      if (!e?.gallerySaveFailed) setError(e?.message || 'Could not resume download.');
    } finally {
      setStatus('idle');
      setStatusMessage('');
      setProgress(0);
    }
  };

  const onCancelPausedDownload = async () => {
    const fileUri = pausedJob?.savable?.fileUri;
    setPausedJob(null);
    await clearActiveDownload();
    if (fileUri) {
      await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => {});
    }
  };

  // Persist queue changes
  useEffect(() => {
    if (queueLoaded) {
      saveDownloadQueue(downloadQueue);
    }
  }, [downloadQueue, queueLoaded]);

  const onCancelActiveDownload = async () => {
    if (statusRef.current === 'saving') return;
    downloadRunIdRef.current++;
    queueProcessingRef.current = false;
    try {
      await cancelActiveDownload();
    } finally {
      setStatus('idle');
      setStatusMessage('');
      setProgress(0);
      setActiveQueueTitle('');
    }
  };

  const enqueueCurrentLink = (priority = 'normal', bypassDuplicateCheck = false) => {
    if (isAnalyzing || restrictedInfo || (isTikTokLink(url) && !previewMeta)) return;
    let link = (previewMeta?.canonicalUrl || url).trim().replace(/^\.+/, '');
    if (!link) {
      setError('Please paste a media link.');
      return;
    }
    if (!/^https?:\/\//i.test(link)) {
      link = `https://${link}`;
    }

    const selectedQuality =
      format === 'mp3' ? audioBitrate : format === 'mp4' ? videoResolution : imageQuality;
    const { tikTokPhotos, hasSelection, indices: targetIndices } = getDownloadSelection(link);
    if (!targetIndices.length) return;

    if (!bypassDuplicateCheck && !tikTokPhotos) {
      const dup = findDuplicateEntry(link, format, targetIndices, hasSelection);
      if (dup) {
        setDuplicatePrompt({ ...dup, action: 'queue', priority });
        return;
      }
    }

    const newItems = createSelectionItems(link, targetIndices, selectedQuality, priority);
    if (nativeDownloads) {
      queueNativeDownloads(newItems, true, bypassDuplicateCheck).then((added) => {
        if (added) onUrlChange('');
      }).catch((err) => setError(err?.message || 'Could not add the files to Downloads.'));
      return;
    }

    setDownloadQueue((prev) => (priority === 'high' ? [...newItems, ...prev] : [...prev, ...newItems]));
    setUrl('');
    setPreviewMeta(null);
    resetCarouselSelection();
    setError('');
  };

  const onMoveQueueItem = (queueId, direction) => {
    setDownloadQueue((prev) => moveQueueItem(prev, queueId, direction));
  };

  const onRemoveQueueItem = (queueId) => {
    setDownloadQueue((prev) => removeQueueItem(prev, queueId));
  };

  const onClearQueue = () => {
    if (!downloadQueue.length) return;
    setDialog({
      tone: 'warning',
      badge: 'CLEAR DOWNLOAD QUEUE',
      title: `Clear ${downloadQueue.length} Queued ${downloadQueue.length === 1 ? 'Item' : 'Items'}?`,
      message: 'Pending downloads waiting in the queue will be removed.',
      buttons: [
        {
          label: 'Clear Queue',
          variant: 'danger',
          onPress: () => {
            setDownloadQueue([]);
            showToast({ title: 'Download queue cleared' });
          },
        },
        { label: 'Keep Queue', variant: 'secondary' },
      ],
    });
  };

  const processQueueItem = async (qItem) => {
    if (!qItem) return;
    const runId = ++downloadRunIdRef.current;
    queueProcessingRef.current = true;
    requestDownloadNotificationPermission().catch(() => {});
    setError('');
    setRestrictedInfo(null);
    setDownloadSuccessInfo(null);
    setProgress(0);
    setDownloadStage('initializing');
    setDownloadSpeed(null);
    setDownloadEta(null);
    setStatus('preparing');
    setActiveQueueTitle(qItem.title || 'Queued Media');
    setStatusMessage(`Queue: Initializing "${(qItem.title || 'Media').slice(0, 22)}"…`);

    try {
      const pendingFiles = await loadPendingGallerySaves().catch(() => []);
      const pending = findPendingGallerySave(pendingFiles, qItem.url, qItem.format, qItem.quality, qItem.imageIndex);
      const acquired = pending ? { info: pending, uri: pending.localUri } : await acquireMediaFile({
        link: qItem.url,
        format: qItem.format,
        quality: qItem.quality,
        selectedImageUrl: qItem.selectedImageUrl,
        directMediaUrl: qItem.directMediaUrl || null,
        imageIndex: qItem.imageIndex,
        directTikTokImageUrl: qItem.thumbnail,
        fallbackTitle: qItem.title || 'TikTok Photo',
        isCancelled: () => runId !== downloadRunIdRef.current,
        onPrepareProgress: ({ stage }) => {
          if (runId !== downloadRunIdRef.current) return;
          setDownloadStage(stage || 'downloading_video');
          setStatusMessage(getServerStageLabel(stage));
        },
        onTransferStart: () => {
          if (runId !== downloadRunIdRef.current) return;
          setStatus('downloading');
          setDownloadStage('transferring');
          setDownloadSpeed(null);
          setDownloadEta(null);
          setStatusMessage('Downloading file to device…');
        },
        onTransferProgress: (p, transferMeta) => {
          if (runId !== downloadRunIdRef.current) return;
          setProgress(p);
          if (transferMeta) {
            setDownloadSpeed(transferMeta.speedBytes || null);
            setDownloadEta(transferMeta.etaSec ?? null);
          }
          setStatusMessage(`Downloading ${Math.round(p * 100)}%…`);
        },
      });
      if (!acquired || runId !== downloadRunIdRef.current) return;
      const { info, uri } = acquired;

      setStatus('saving');
      setDownloadStage('saving');
      setDownloadSpeed(null);
      setDownloadEta(null);
      setStatusMessage('Saving to device…');
      const apiBase = await getApiUrl();
      const { entry, saveResult } = await saveAndRecordDownload(uri, {
        id: info.id,
        title: info.title,
        ext: info.ext,
        quality: qItem.quality,
        url: qItem.url,
        slideIndex: qItem.imageIndex,
        author: qItem.author || getPlatformName(qItem.url),
        thumbnail: qItem.thumbnail || null,
        remoteUrl: pending ? pending.remoteUrl : (apiBase ? `${apiBase}/api/file/${info.id}` : null),
        at: Date.now(),
      });
      setDownloadStage('completed');
      setProgress(1);
      await clearActiveDownload();
      if (runId !== downloadRunIdRef.current) return;

      if (info.ext === 'mp3') {
        audio.loadAndPlay(entry, { autoPlay: true });
      }
      if (appStateRef.current !== 'active' && saveResult.type !== 'shared') {
        notifyDownloadResult({
          title: '📥 Queued Download Completed',
          body: `${entry.title} saved to your device.`,
        });
      }
    } catch (e) {
      if (runId !== downloadRunIdRef.current || e?.paused || e?.cancelled) return;
      await clearActiveDownload();
      if (!e?.gallerySaveFailed) {
        setError(`Queue item "${qItem.title?.slice(0, 28) || 'Download'}": ${e?.message || 'Failed.'}`);
      }
    } finally {
      queueProcessingRef.current = false;
      if (runId === downloadRunIdRef.current) {
        setStatus('idle');
        setStatusMessage('');
        setProgress(0);
        setActiveQueueTitle('');
      }
    }
  };

  // Automatically process next queued download when idle and not paused
  useEffect(() => {
    if (nativeDownloads) {
      if (queueLoaded && downloadQueue.length > 0 && status === 'idle' && !pausedJob && !migratingQueueRef.current) {
        migratingQueueRef.current = true;
        const ids = new Set(downloadQueue.map((item) => item.queueId));
        queueNativeDownloads(downloadQueue, false)
          .then(() => setDownloadQueue((current) => current.filter((item) => !ids.has(item.queueId))))
          .catch(() => setNativeDownloadError('The previous queue is still saved. Reopen Tonedrop to import it.'))
          .finally(() => { migratingQueueRef.current = false; });
      }
      return;
    }
    if (
      queueLoaded &&
      status === 'idle' &&
      !pausedJob &&
      !recoveringBgRef.current &&
      !downloadInProgressRef.current &&
      !queueProcessingRef.current &&
      downloadQueue.length > 0
    ) {
      const [nextItem, ...rest] = downloadQueue;
      setDownloadQueue(rest);
      processQueueItem(nextItem);
    }
  }, [queueLoaded, status, pausedJob, downloadQueue]);

  const onClear = () => {
    if (!recentDrops.length) return;
    const count = recentDrops.length;
    setDialog({
      tone: 'warning',
      badge: 'CLEAR RECENT DROPS',
      title: `Clear ${count} Recent ${count === 1 ? 'Drop' : 'Drops'}?`,
      message: 'This clears the Recent Drops feed on your home screen.',
      note: {
        title: '📁 Your media stays safe in Media Library',
        text: 'All downloaded Audio, Video, and Image files remain available in your Media Library and on your phone.',
      },
      buttons: [
        {
          label: 'Clear Recent Drops',
          variant: 'primary',
          onPress: async () => {
            setHistory(await clearRecentHistory());
            showToast({
              title: 'Recent Drops cleared',
              subtitle: 'Your saved files are still in Media Library.',
            });
          },
        },
        { label: 'Cancel', variant: 'secondary' },
      ],
    });
  };

  const onDeleteItem = (id) => {
    const removed = history.find((item) => item.id === id);
    hideRecentHistoryItem(id).then((updated) => {
      setHistory(updated);
      showToast({
        title: 'Removed from Recent Drops',
        subtitle: 'Still saved in your Media Library.',
        actionLabel: removed ? 'Undo' : undefined,
        onAction: removed
          ? async () => {
              setHistory(await addHistory({ ...removed, hiddenFromRecent: false }));
            }
          : undefined,
      });
    });
  };

  const recentDrops = history.filter((item) => !item?.hiddenFromRecent);
  const mp3History = history.filter((item) => item?.ext === 'mp3');

  useEffect(() => {
    audio.syncLibraryTracks?.(mp3History);
  }, [history]);

  const playTrackSmart = async (item, customQueue = null, { activePlaylistId = null } = {}) => {
    if (!item) return;
    audio.setLoadingTrack(item);

    const effectiveQueue =
      Array.isArray(customQueue) && customQueue.length > 0
        ? customQueue
        : audio.queue?.length > 0 && audio.queue.some((q) => q?.id === item.id)
        ? audio.queue
        : mp3History.some((m) => m?.id === item.id)
        ? mp3History
        : [item];

    try {
      // 1. Instant offline playback if localUri exists on device (< 0.2s)
      if (item.localUri) {
        if (Platform.OS === 'web') {
          const ok = await audio.loadAndPlay(item, {
            autoPlay: true,
            queue: effectiveQueue,
            activePlaylistId,
          });
          if (ok) return;
        } else {
          const info = await FileSystem.getInfoAsync(item.localUri).catch(() => ({ exists: false }));
          if (info?.exists) {
            await audio.loadAndPlay(item, {
              autoPlay: true,
              queue: effectiveQueue,
              activePlaylistId,
            });
            return;
          }
        }
      }

      // 2. Fast check if file is still cached on server (< 1.5s) and stream directly
      const apiBase = await getApiUrl();
      const candidateRemote = item.remoteUrl || (item.id ? `${apiBase}/api/file/${item.id}` : null);
      if (candidateRemote) {
        try {
          const c = new AbortController();
          const t = setTimeout(() => c.abort(), 1500);
          const headRes = await fetch(candidateRemote, {
            method: 'HEAD',
            signal: c.signal,
            headers: { 'Bypass-Tunnel-Reminder': 'true' },
          });
          clearTimeout(t);
          if (headRes.ok) {
            const enriched = { ...item, remoteUrl: candidateRemote };
            const enrichedQueue = effectiveQueue.map((q) => (q?.id === item.id ? enriched : q));
            await audio.loadAndPlay(enriched, {
              autoPlay: true,
              queue: enrichedQueue,
              activePlaylistId,
            });
            return;
          }
        } catch {}
      }

      // 3. Fast 2-second direct audio stream resolution via /api/audio-stream
      if (item.url) {
        try {
          const c = new AbortController();
          const t = setTimeout(() => c.abort(), 7000);
          const streamRes = await fetch(`${apiBase}/api/audio-stream`, {
            method: 'POST',
            signal: c.signal,
            headers: {
              'Content-Type': 'application/json',
              'Bypass-Tunnel-Reminder': 'true',
            },
            body: JSON.stringify({ url: item.url }),
          });
          clearTimeout(t);
          if (streamRes.ok) {
            const sData = await streamRes.json().catch(() => ({}));
            if (sData.isLocalFile && sData.id) {
              const fastUrl = `${apiBase}/api/file/${sData.id}`;
              const enriched = { ...item, remoteUrl: fastUrl };
              const enrichedQueue = effectiveQueue.map((q) => (q?.id === item.id ? enriched : q));
              await audio.loadAndPlay(enriched, {
                autoPlay: true,
                queue: enrichedQueue,
                activePlaylistId,
              });
              return;
            }
            if (sData.streamUrl) {
              const enriched = { ...item, remoteUrl: sData.streamUrl };
              const enrichedQueue = effectiveQueue.map((q) => (q?.id === item.id ? enriched : q));
              await audio.loadAndPlay(enriched, {
                autoPlay: true,
                queue: enrichedQueue,
                activePlaylistId,
              });
              return;
            }
          }
        } catch {}

        // 4. Fallback: full MP3 conversion if direct stream wasn't available
        const info = await prepare(item.url, 'mp3', null, item.quality || '128k');
        const dlUri = await downloadToDevice(info, () => {});
        const localUri =
          Platform.OS === 'web'
            ? dlUri
            : await persistLocalMediaFile(dlUri, info.title || item.title, 'mp3');
        if (Platform.OS !== 'web' && dlUri !== localUri) {
          await FileSystem.deleteAsync(dlUri, { idempotent: true }).catch(() => {});
        }
        const remoteUrl = `${apiBase}/api/file/${info.id}`;
        const updated = { ...item, localUri, remoteUrl };
        setHistory(await addHistory(updated));
        const enrichedQueue = effectiveQueue.map((q) => (q?.id === item.id ? updated : q));
        await audio.loadAndPlay(updated, {
          autoPlay: true,
          queue: enrichedQueue,
          activePlaylistId,
        });
        return;
      }

      audio.setTrackError('Tap Re-download to play this track.');
    } catch (err) {
      audio.setTrackError(err?.message || 'Could not load audio track.');
    }
  };

  const playPrevMp3 = () => {
    if (audio.positionMs > 3000) {
      audio.restart();
      return;
    }
    if (audio.queue?.length > 0 && audio.playPrev) {
      audio.playPrev();
      return;
    }
    if (mp3History.length === 0) {
      audio.restart();
      return;
    }
    const idx = mp3History.findIndex((t) => t.id === audio.currentTrack?.id);
    const prevIdx = idx <= 0 ? mp3History.length - 1 : idx - 1;
    playTrackSmart(mp3History[prevIdx], mp3History);
  };

  const playNextMp3 = () => {
    if (audio.queue?.length > 0 && audio.playNext) {
      audio.playNext();
      return;
    }
    if (mp3History.length === 0) {
      audio.restart();
      return;
    }
    if (audio.shuffle && mp3History.length > 1) {
      const others = mp3History.filter((t) => t.id !== audio.currentTrack?.id);
      const pick = others[Math.floor(Math.random() * others.length)] || mp3History[0];
      playTrackSmart(pick, mp3History);
      return;
    }
    const idx = mp3History.findIndex((t) => t.id === audio.currentTrack?.id);
    const nextIdx = idx === -1 ? 0 : (idx + 1) % mp3History.length;
    playTrackSmart(mp3History[nextIdx], mp3History);
  };

  const handlePlayPlaylist = async (playlist, { startIndex = 0, shuffle = false } = {}) => {
    if (!playlist) return;
    const tracks = resolvePlaylistTracks(playlist, mp3History);
    if (tracks.length === 0) {
      showToast({
        title: 'Playlist has no MP3s',
        subtitle: 'Download or add MP3 tracks to play this playlist.',
      });
      return;
    }
    const ok = await audio.playPlaylist(playlist, mp3History, { startIndex, shuffle });
    if (!ok) {
      const target = tracks[Math.max(0, Math.min(startIndex, tracks.length - 1))];
      if (target) {
        await playTrackSmart(target, tracks, { activePlaylistId: playlist.id });
      }
    }
  };

  trackEndedHandlerRef.current = ({ shuffle, repeatMode }) => {
    if (mp3History.length === 0) return;
    if (shuffle || repeatMode === 'all') {
      playNextMp3();
    }
  };

  const handleShareLibraryItem = async (item) => {
    if (!item) return;
    try {
      const apiBase = await getApiUrl();
      const target = item.localUri || item.remoteUrl || `${apiBase}/api/file/${item.id}`;
      const mime =
        item.ext === 'mp3'
          ? 'audio/mpeg'
          : item.ext === 'mp4'
          ? 'video/mp4'
          : item.ext === 'png'
          ? 'image/png'
          : 'image/jpeg';
      await shareLocalMedia(target, mime, item.title || 'Share Media');
    } catch (err) {
      setDialog({
        tone: 'danger',
        badge: 'SHARE UNAVAILABLE',
        title: 'Could Not Share File',
        message: err?.message || 'Sharing is unavailable for this item on your device.',
        buttons: [{ label: 'OK', variant: 'primary' }],
      });
    }
  };

  const handleDeleteLibraryItem = (item) => {
    if (!item) return;
    const sizeText = formatFileSize(item.sizeBytes);
    const tag = [item.ext?.toUpperCase(), sizeText].filter(Boolean).join(' · ');
    setDialog({
      tone: 'danger',
      icon: '🗑',
      badge: 'DELETE MEDIA FILE',
      title: 'Delete from Media Library?',
      message: 'This permanently deletes the saved file from your Media Library and removes Tonedrop’s local copy.',
      media: {
        thumbnail: item.thumbnail || item.localUri,
        fallbackIcon: MODE_ICONS[item.ext] || MODE_ICONS.jpg,
        title: item.title || 'Media File',
        tag: tag || 'SAVED MEDIA',
      },
      buttons: [
        {
          label: '🗑 Delete Permanently',
          variant: 'danger',
          onPress: async () => {
            await audio.removeDeletedTrackReferences?.(item.id);
            if (viewingImageItem?.id === item.id) setViewingImageItem(null);
            if (watchingVideoItem?.id === item.id) setWatchingVideoItem(null);
            await deleteLocalMedia(item.localUri);
            nativeDownloads?.command?.(item.id, 'dismiss')?.catch?.(() => {});
            setHistory(await removeHistoryItem(item.id));
            showToast({ title: 'Deleted from Media Library' });
          },
        },
        { label: 'Keep File', variant: 'secondary' },
      ],
    });
  };

  const handleVideoDuration = async (item, durationMs) => {
    if (!item || !durationMs || item.durationMs === durationMs) return;
    const updated = { ...item, durationMs };
    setHistory(await addHistory(updated));
  };

  const handleItemPress = (item) => {
    setSelectedHistoryItem(item);
  };

  const handlePlayHistoryItem = (item) => {
    setSelectedHistoryItem(null);
    playTrackSmart(item);
  };

  const imageHistory = history.filter((item) =>
    isImageExtension(item?.ext)
  );
  const videoHistory = history.filter((item) => item?.ext === 'mp4');

  const handleViewHistoryImage = async (item) => {
    setSelectedHistoryItem(null);
    const apiBase = await getApiUrl();
    let viewUri = null;
    if (item.localUri) {
      if (Platform.OS === 'web') {
        viewUri = item.localUri;
      } else {
        const info = await FileSystem.getInfoAsync(item.localUri).catch(() => ({ exists: false }));
        if (info?.exists) viewUri = item.localUri;
      }
    }
    if (!viewUri) {
      viewUri = item.thumbnail || item.remoteUrl || `${apiBase}/api/file/${item.id}`;
    }
    setViewingImageItem({
      ...item,
      viewUri,
    });
  };

  const handleWatchHistoryVideo = async (item) => {
    if (!item) return;
    setSelectedHistoryItem(null);
    setVideoPlayerError('');
    setVideoPlayerLoading(true);
    setWatchingVideoItem({ ...item, viewUri: null });

    // Pause in-app MP3 audio if playing
    if (audio.isPlaying) {
      audio.togglePlayPause();
    }

    try {
      // 1. Offline local MP4 file
      if (item.localUri) {
        if (Platform.OS === 'web') {
          setWatchingVideoItem({ ...item, viewUri: item.localUri });
          setVideoPlayerLoading(false);
          return;
        }
        const info = await FileSystem.getInfoAsync(item.localUri).catch(() => ({ exists: false }));
        if (info?.exists) {
          setWatchingVideoItem({ ...item, viewUri: item.localUri });
          setVideoPlayerLoading(false);
          return;
        }
      }

      // 2. Server file endpoint if still cached
      const apiBase = await getApiUrl();
      const candidateRemote = item.remoteUrl || (item.id ? `${apiBase}/api/file/${item.id}` : null);
      if (candidateRemote) {
        try {
          const c = new AbortController();
          const t = setTimeout(() => c.abort(), 1800);
          const headRes = await fetch(candidateRemote, {
            method: 'HEAD',
            signal: c.signal,
            headers: { 'Bypass-Tunnel-Reminder': 'true' },
          });
          clearTimeout(t);
          if (headRes.ok) {
            setWatchingVideoItem({ ...item, viewUri: candidateRemote });
            setVideoPlayerLoading(false);
            return;
          }
        } catch {}
      }

      // 3. Re-prepare from original link if expired
      if (item.url) {
        const info = await prepare(item.url, 'mp4', null, item.quality || '720p');
        const dlUri = await downloadToDevice(info, () => {});
        const localUri =
          Platform.OS === 'web'
            ? dlUri
            : await persistLocalMediaFile(dlUri, info.title || item.title, 'mp4');
        if (Platform.OS !== 'web' && dlUri !== localUri) {
          await FileSystem.deleteAsync(dlUri, { idempotent: true }).catch(() => {});
        }
        const remoteUrl = `${apiBase}/api/file/${info.id}`;
        const updated = { ...item, localUri, remoteUrl };
        setHistory(await addHistory(updated));
        setWatchingVideoItem({ ...updated, viewUri: localUri || remoteUrl });
        setVideoPlayerLoading(false);
        return;
      }

      setVideoPlayerError('Video file is unavailable. Tap Re-download to watch.');
    } catch (err) {
      setVideoPlayerError(err?.message || 'Could not load video.');
    } finally {
      setVideoPlayerLoading(false);
    }
  };

  const handleOpenSettings = async () => {
    const current = await getApiUrl();
    setTempUrl(current);
    setServerUrl(current);
    const folder = await getSavedDownloadFolder();
    setDownloadFolderUri(folder);
    setSettingsOpen(true);
  };

  const openNativeMedia = (job) => {
    const item = nativeDownloadHistoryEntry(job);
    setDownloadManagerOpen(false);
    setSettingsOpen(false);
    setMediaLibTab(null);
    setPreviewImageIndex(null);
    if (item.ext === 'mp3') {
      mainListRef.current?.scrollToOffset({ offset: 0, animated: false });
      playTrackSmart(item);
    }
    else if (item.ext === 'mp4') handleWatchHistoryVideo(item);
    else if (isImageExtension(item.ext)) handleViewHistoryImage(item);
  };

  useEffect(() => {
    if (!downloadOpenRequest) return;
    const job = nativeJobs.find((item) => item.id === downloadOpenRequest.id);
    if (job?.status === 'completed') {
      openNativeMedia(job);
      setDownloadOpenRequest(null);
    } else if (nativeJobs.length || !downloadOpenRequest.id) {
      openDownloadManager();
      setDownloadOpenRequest(null);
    } else {
      // The tap may arrive before the disk snapshot during cold start.
      listNativeDownloads().then((jobs) => {
        const found = jobs.find((item) => item.id === downloadOpenRequest.id && item.status === 'completed');
        if (found) openNativeMedia(found);
        else openDownloadManager();
        setDownloadOpenRequest(null);
      }).catch(() => { setDownloadOpenRequest(null); });
    }
  }, [downloadOpenRequest]);

  const handleManualRetry = async () => {
    setIsReconnecting(true);
    try {
      const { url: healthy, ok } = await discoverHealthyApiUrl({ forceRefresh: true });
      setServerUrl(healthy);
      setApiBaseUrl(healthy);
      setServerOnline(ok);
      if (ok) {
        setDialog({
          tone: 'success',
          badge: 'SERVER ONLINE',
          title: 'Connected to Tonedrop',
          message: 'Your backend server is online and ready for downloads.',
          note: { title: 'Active Server Address', text: healthy },
          buttons: [{ label: 'Done', variant: 'primary' }],
        });
      } else {
        setDialog({
          tone: 'warning',
          badge: 'SERVER OFFLINE',
          title: 'Could Not Connect',
          message: `Tonedrop could not reach ${healthy}.`,
          note: {
            title: 'How to reconnect',
            text: '1. On Wi-Fi, ensure "npm run dev" is running in your PC terminal.\n2. On mobile data, wait a few seconds for the cloud server to wake up or verify your server URL in Settings.',
          },
          buttons: [
            { label: 'Open Settings', variant: 'primary', onPress: handleOpenSettings },
            { label: 'Retry Connection', variant: 'secondary', onPress: handleManualRetry },
            { label: 'Dismiss', variant: 'secondary' },
          ],
        });
      }
    } catch (e) {
      setServerOnline(false);
      setDialog({
        tone: 'danger',
        badge: 'CONNECTION FAILED',
        title: 'Server Unreachable',
        message: e.message || 'Could not connect to server.',
        buttons: [
          { label: 'Open Settings', variant: 'primary', onPress: handleOpenSettings },
          { label: 'Dismiss', variant: 'secondary' },
        ],
      });
    } finally {
      setIsReconnecting(false);
    }
  };

  const handleChangeDownloadFolder = async () => {
    try {
      const uri = await requestDownloadFolderPermission();
      if (uri) {
        setDownloadFolderUri(uri);
        setDialog({
          tone: 'success',
          badge: 'FOLDER UPDATED',
          title: 'Download Folder Set',
          message: 'Future audio downloads will save directly into your selected folder.',
          buttons: [{ label: 'Done', variant: 'primary' }],
        });
      }
    } catch (e) {
      setDialog({
        tone: 'danger',
        badge: 'FOLDER ERROR',
        title: 'Could Not Set Folder',
        message: e.message || 'Could not choose folder.',
        buttons: [{ label: 'OK', variant: 'primary' }],
      });
    }
  };

  const handleResetDownloadFolder = async () => {
    await setSavedDownloadFolder(null);
    setDownloadFolderUri(null);
    setDialog({
      tone: 'info',
      badge: 'FOLDER RESET',
      title: 'Download Folder Reset',
      message: 'Tonedrop will ask you for a folder on the next audio download.',
      buttons: [{ label: 'OK', variant: 'primary' }],
    });
  };

  const pasteTunnelToSettings = async () => {
    try {
      const text = (await Clipboard.getStringAsync()).trim();
      if (text) {
        setTempUrl(text);
      }
    } catch {}
  };

  const handleResetToAuto = async () => {
    await saveApiUrl('');
    setSettingsOpen(false);
    await refreshServerStatus(true);
    const fresh = await getApiUrl();
    setTempUrl(fresh);
  };

  const handleSaveSettings = async () => {
    await saveApiUrl(tempUrl);
    setSettingsOpen(false);
    await refreshServerStatus(true);
  };

  const handleTestConnection = async () => {
    setTestingConnection(true);
    const health = await checkServerHealth(tempUrl);
    setTestingConnection(false);
    setDialog({
      tone: health.ok ? 'success' : 'danger',
      badge: health.ok ? 'CONNECTION SUCCESSFUL' : 'CONNECTION FAILED',
      title: health.ok ? 'Backend Reachable' : 'Could Not Reach Server',
      message: health.ok
        ? `Backend is online and responding at ${tempUrl}`
        : `Could not reach ${tempUrl}. Ensure your backend server is running and reachable.`,
      buttons: [{ label: 'OK', variant: 'primary' }],
    });
  };

  // Derive active MP3 info for the vertical music card (MP3 only — never images)
  const latestMp3History = history.find((item) => item?.ext === 'mp3');
  const activePlayerTrack = audio.currentTrack || latestMp3History;
  const isMp3Preview = Boolean(
    previewMeta && format === 'mp3' && !previewMeta.isImage
  );
  const musicTitle =
    restrictedInfo && format === 'mp3'
      ? 'Restricted Content'
      : isMp3Preview && previewMeta?.title
      ? previewMeta.title
      : busy && format === 'mp3'
      ? statusMessage || 'Processing MP3…'
      : activePlayerTrack?.title || 'Prometti...';
  const musicArtist =
    restrictedInfo && format === 'mp3'
      ? restrictedInfo.subtitle || 'Platform Policy Restricted'
      : isMp3Preview && previewMeta?.author
      ? previewMeta.author
      : audio.audioError
      ? audio.audioError
      : audio.autoplayBlocked
      ? 'Tap ▶ to play audio'
      : activePlayerTrack
      ? activePlayerTrack.author || 'MP3 · Ready'
      : 'Elisa · Live';

  const getActiveSizeBytes = () => {
    if (!sizePreview) return null;
    if (format === 'mp3') {
      return sizePreview?.sizes?.mp3?.[audioBitrate] || null;
    }
    if (format === 'mp4') {
      return sizePreview?.sizes?.mp4?.[videoResolution] || null;
    }
    if (previewMeta?.images?.length > 1 && Array.isArray(sizePreview.imageSizes)) {
      const indices =
        selectedImageIndices.length > 0 ? selectedImageIndices : [selectedImageIndex];
      const known = indices
        .map((i) => sizePreview.imageSizes[i])
        .filter((s) => typeof s === 'number' && s > 0);
      if (known.length === 0) return null;
      const sum = known.reduce((a, b) => a + b, 0);
      // Scale if some selected indices didn't return Content-Length
      return Math.round((sum / known.length) * indices.length);
    }
    return sizePreview.primaryImageBytes || sizePreview.imageSizes?.[0] || null;
  };

  const activeSizeLabel = formatFileSize(getActiveSizeBytes());

  const tikTokLink = isTikTokLink(url);
  const tikTokInitializing = tikTokLink && !previewMeta;
  const videoResolutionOptions = getVideoResolutionOptions(tikTokLink, previewMeta, sizePreview);
  const showImageCarousel = Boolean(
    previewMeta?.isImage && (isPhotoFormat(format) || !previewMeta.isVideo) &&
    (previewMeta.images?.length > 1 || (tikTokLink && previewMeta.images?.length === 1))
  );
  const previewImages = previewImageIndex === null ? [] : (previewMeta?.images || []).map((uri, index) => ({
    id: `preview-${index}`,
    title: `Photo ${index + 1}`,
    viewUri: getDisplayImageUrl(uri),
    fallbackUri: getDisplayImageProps(uri).fallbackUri,
  }));


  const header = (
    <View style={styles.headerContainer}>
      {/* ── BENTO WIDGET SECTION (REFERENCE INSPIRED) ── */}
      <View style={styles.bentoSection}>
        {/* Left Column: Yellow Hero Clock + Weather-style Format Card + 100% Pill */}
        <View style={styles.bentoLeft}>
          {/* Top Yellow Hero Card */}
          <View style={styles.yellowHeroCard}>
            <View style={styles.clockRow}>
              <Text style={styles.clockDigits} numberOfLines={1} adjustsFontSizeToFit>
                {clockParts.digits}
              </Text>
              <View style={styles.clockPeriodPill}>
                <Text style={styles.clockPeriodText}>{clockParts.period}</Text>
              </View>
            </View>
            <View style={styles.heroMetaRow}>
              <Text style={styles.heroMetaText}>
                {dateStr} 🌔 {serverOnline ? '4°C' : 'offline'}
              </Text>
            </View>
            <Text style={styles.heroBrandText}>tonedrop by clean drop</Text>
          </View>

          {/* Format / Mode Card (Cycles through MP3 -> MP4 -> HD Image) */}
          <Pressable
            style={({ pressed }) => [styles.modeCard, pressed && styles.cardPressed]}
            onPress={() => setFormat((f) => (f === 'mp3' ? 'mp4' : f === 'mp4' && !tikTokLink ? 'jpg' : 'mp3'))}
            disabled={busy || isAnalyzing || tikTokInitializing || (tikTokLink && previewMeta?.isImage)}
          >
            <Image
              source={tikTokInitializing ? PLATFORMS.find(({ id }) => id === 'tiktok').image : MODE_ICONS[format] || MODE_ICONS.mp3}
              style={styles.modeIconImg}
              resizeMode="cover"
            />
            <Text style={styles.modeTemp}>
              {tikTokInitializing ? 'TIKTOK' : format === 'mp3'
                ? audioBitrate.toUpperCase()
                : format === 'mp4'
                ? videoResolution.toUpperCase()
                : 'HD PIC'}
            </Text>
            <Text style={styles.modeTitle}>
              {tikTokInitializing ? 'TikTok Link' : format === 'mp3' ? 'Hi-Fi Audio' : format === 'mp4' ? 'HD Video' : 'Image'}
            </Text>
            <Text style={styles.modeSub}>
              {tikTokInitializing ? (isAnalyzing ? 'Checking post type' : 'Post type unavailable') : format === 'mp3'
                ? `${audioBitrate.replace('k', '')} kbps · Hi-Fi`
                : format === 'mp4'
                ? `${videoResolution.toUpperCase()} · HD Video`
                : 'Full HD · No Blur'}
            </Text>
          </Pressable>
        </View>

        {/* Right Column: Vertical Music Player Card + Launcher Tag */}
        <View style={styles.bentoRight}>
          <View style={styles.musicCard}>
            {/* Album Art + Track Info (Tap to open full Now Playing screen) */}
            <Pressable
              onPress={() => setNowPlayingSection('player')}
              hitSlop={4}
            >
              <View style={styles.albumArtWrapper}>
                <View style={styles.albumArtImage}>
                {isMp3Preview && previewMeta?.thumbnail && !restrictedInfo ? (
                  <PreviewImage
                    {...getDisplayImageProps(previewMeta.thumbnail)}
                    fallback={MODE_ICONS.mp3}
                    style={{ width: '100%', height: '100%' }}
                    resizeMode="cover"
                  />
                ) : activePlayerTrack?.thumbnail ? (
                  <PreviewImage
                    {...getDisplayImageProps(activePlayerTrack.thumbnail)}
                    fallback={MODE_ICONS.mp3}
                    style={{ width: '100%', height: '100%' }}
                    resizeMode="cover"
                  />
                ) : restrictedInfo && format === 'mp3' ? (
                  <Text style={styles.albumArtIcon}>🔒</Text>
                ) : (
                  <Image
                    source={MODE_ICONS.mp3}
                    style={{ width: '100%', height: '100%' }}
                    resizeMode="cover"
                  />
                )}
                <View style={[styles.albumArtBadge, restrictedInfo && format === 'mp3' && styles.albumArtBadgeRestricted]}>
                  <Text style={[styles.albumArtBadgeText, restrictedInfo && format === 'mp3' && styles.albumArtBadgeTextRestricted]}>
                    {restrictedInfo && format === 'mp3'
                      ? 'RESTRICTED'
                      : audio.isLoading
                      ? 'LOADING'
                      : audio.isPlaying
                      ? 'PLAYING'
                      : audio.autoplayBlocked
                      ? 'TAP ▶'
                      : audio.currentTrack
                      ? 'PAUSED'
                      : isMp3Preview
                      ? 'VERIFIED'
                      : 'ISA LIVE'}
                  </Text>
                </View>

                {/* Animated Audio Visualizer */}
                {(audio.currentTrack || audio.isPlaying) && (
                  <View style={styles.vizOverlay}>
                    {vizAnims.map((anim, idx) => (
                      <Animated.View
                        key={`viz-${idx}`}
                        style={[
                          styles.vizBar,
                          {
                            height: anim.interpolate({
                              inputRange: [0, 1],
                              outputRange: [4, 18],
                            }),
                          },
                        ]}
                      />
                    ))}
                  </View>
                )}
              </View>
            </View>

            {/* Track Info */}
            <View style={styles.musicMeta}>
              <Text style={styles.musicTitleText} numberOfLines={1}>
                {musicTitle}
              </Text>
              <Text
                style={[
                  styles.musicArtistText,
                  !!audio.audioError && { color: C.danger },
                  audio.autoplayBlocked && { color: C.yellow },
                ]}
                numberOfLines={1}
              >
                {musicArtist}
              </Text>
            </View>
            </Pressable>

            {/* Playback Controls */}
            <View style={styles.playerControlsRow}>
              <Pressable
                style={styles.playerControlBtn}
                onPress={playPrevMp3}
                hitSlop={6}
              >
                <Text style={styles.playerControlIcon}>⏮</Text>
              </Pressable>
              <Pressable
                style={styles.playerPlayBtn}
                onPress={() => {
                  if (audio.currentTrack && !audio.audioError) {
                    audio.togglePlayPause();
                  } else if (audio.currentTrack) {
                    playTrackSmart(audio.currentTrack);
                  } else if (latestMp3History) {
                    playTrackSmart(latestMp3History);
                  }
                }}
                hitSlop={6}
              >
                <Text style={styles.playerPlayIcon}>
                  {audio.isLoading ? '…' : audio.isPlaying ? '⏸' : '▶'}
                </Text>
              </Pressable>
              <Pressable
                style={styles.playerControlBtn}
                onPress={playNextMp3}
                onLongPress={() => audio.restart()}
                hitSlop={6}
              >
                <Text style={styles.playerControlIcon}>⏭</Text>
              </Pressable>
            </View>

            {/* Interactive Seekbar Track + Time Display */}
            <Pressable
              style={styles.seekbarHitArea}
              onLayout={(e) => {
                const w = e.nativeEvent.layout.width;
                if (w > 0) setSeekbarWidth(w);
              }}
              onPress={(e) => {
                if (!audio.durationMs || audio.durationMs <= 0) return;
                const x = e.nativeEvent.locationX ?? 0;
                const ratio = Math.max(0, Math.min(1, x / Math.max(1, seekbarWidth)));
                audio.seekTo(ratio * audio.durationMs);
              }}
            >
              <View style={styles.seekbarTrack}>
                <View
                  style={[
                    styles.seekbarFill,
                    {
                      width:
                        busy && status === 'downloading'
                          ? `${Math.max(6, Math.round(progress * 100))}%`
                          : audio.durationMs > 0
                          ? `${Math.min(100, Math.round((audio.positionMs / audio.durationMs) * 100))}%`
                          : '0%',
                    },
                  ]}
                />
              </View>
            </Pressable>
            <View style={styles.seekbarTimeRow}>
              <Text style={styles.seekbarTimeText}>
                {formatPlaybackTime(audio.positionMs)}
              </Text>
              <Pressable
                onPress={() => setNowPlayingSection('queue')}
                hitSlop={6}
              >
                <Text style={styles.musicQueueHint}>
                  {audio.queue?.length > 0 ? `Queue ${audio.queue.length} ⌄` : 'Now Playing ⌄'}
                </Text>
              </Pressable>
              <Text style={styles.seekbarTimeText}>
                {formatPlaybackTime(audio.durationMs)}
              </Text>
            </View>
          </View>
        </View>
      </View>

      {/* ── INPUT & DOWNLOAD CONTROL SECTION ── */}
      <View style={styles.actionSection}>
        {/* URL Input Box */}
        <View style={styles.inputContainer}>
          <Text style={styles.inputIcon}>🔗</Text>
          <TextInput
            style={styles.inputField}
            value={url}
            onChangeText={onUrlChange}
            placeholder="Paste YouTube, TikTok, IG, or FB link"
            placeholderTextColor={C.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            editable={!busy}
            returnKeyType="go"
            onSubmitEditing={() => onDownload()}
          />
          {url.length > 0 && (
            <Pressable
              style={styles.clearInputBtn}
              onPress={onTryAnotherLink}
            >
              <Text style={styles.clearInputText}>✕</Text>
            </Pressable>
          )}
          <Pressable
            style={[styles.pastePill, busy && styles.disabledBtn]}
            onPress={pasteFromClipboard}
            disabled={busy}
          >
            <Text style={styles.pastePillText}>Paste</Text>
          </Pressable>
        </View>

        {/* ── 1. INITIALIZING LINK BANNER ── */}
        {isAnalyzing && (
          <View style={styles.analyzingCard}>
            <Text style={styles.analyzingIcon}>⚡</Text>
            <View style={styles.analyzingDetails}>
              <Text style={styles.analyzingTitle}>Initializing link details…</Text>
              <Text style={styles.analyzingSub}>Checking stream & platform policies</Text>
            </View>
          </View>
        )}

        {/* ── 2. RESTRICTED CONTENT CARD (MOCKUP ACCURATE) ── */}
        {!isAnalyzing && restrictedInfo && status === 'idle' && (
          <View style={styles.restrictedCard}>
            <View style={styles.restrictedHeaderRow}>
              <Text style={styles.restrictedBrandText}>tonedrop.</Text>
              <Text style={styles.restrictedWifiIcon}>📶</Text>
            </View>

            <View style={styles.restrictedCenterCol}>
              <View style={styles.restrictedLockBadge}>
                <View style={styles.lockVector}>
                  <View style={styles.lockShackle} />
                  <View style={styles.lockBody}>
                    <View style={styles.lockKeyholeDot} />
                    <View style={styles.lockKeyholeBar} />
                  </View>
                </View>
              </View>

              <Text style={styles.restrictedTitle}>Restricted Content</Text>
              <Text style={styles.restrictedDescription}>
                {restrictedInfo.message ||
                  'This video is restricted or unavailable for downloading due to platform policies.'}
              </Text>
            </View>

            <Pressable
              style={({ pressed }) => [
                styles.restrictedActionBtn,
                pressed && styles.restrictedActionBtnPressed,
              ]}
              onPress={onTryAnotherLink}
            >
              <Text style={styles.restrictedActionBtnText}>Try Another Link</Text>
            </Pressable>
          </View>
        )}

        {/* ── 3. VERIFICATION, FORMAT & QUALITY SELECTION CARD ── */}
        {!isAnalyzing && !restrictedInfo && previewMeta && status === 'idle' && (
          <View style={styles.verifyCard}>
            <View style={styles.verifyBadgeRow}>
              <View style={styles.verifyStatusPill}>
                <Text style={styles.verifyStatusDot}>●</Text>
                <Text style={styles.verifyStatusText}>VERIFIED MEDIA</Text>
              </View>
              {format === 'mp4' && previewMeta.watermarkFree === true && (
                <View style={styles.watermarkFreePill}>
                  <Text style={styles.watermarkFreePillText}>✓ Watermark-Free</Text>
                </View>
              )}
              <View style={[styles.verifyFormatPill, { flexDirection: 'row', alignItems: 'center', gap: 6 }]}>
                <Image
                  source={MODE_ICONS[format] || MODE_ICONS.jpg}
                  style={styles.inlineBadgeIcon}
                  resizeMode="cover"
                />
                <Text style={styles.verifyFormatPillText} numberOfLines={1} ellipsizeMode="tail">
                  {format === 'mp3'
                    ? `MP3 · ${audioBitrate.replace('k', '')}k${activeSizeLabel ? ` · ~${activeSizeLabel}` : ''}`
                    : format === 'mp4'
                    ? `MP4 · ${videoResolution.toUpperCase()}${activeSizeLabel ? ` · ~${activeSizeLabel}` : ''}`
                    : previewMeta.images && previewMeta.images.length > 1
                    ? `${previewMeta.images.length} Photos · #${selectedImageIndex + 1}${activeSizeLabel ? ` · ${activeSizeLabel}` : ''}`
                    : `High Quality${activeSizeLabel ? ` · ${activeSizeLabel}` : ' · No Blur'}`}
                </Text>
              </View>
            </View>

            {/* Auto-Detected Format Banner & MP3/MP4 Option for Video Links */}
            <View style={styles.autoDetectRow}>
              <View style={styles.autoDetectBadge}>
                <Text style={styles.autoDetectDot}>●</Text>
                <Image
                  source={
                    format === 'jpg' && previewMeta.isImage
                      ? MODE_ICONS.jpg
                      : previewMeta.isImage && !previewMeta.isVideo
                      ? MODE_ICONS.jpg
                      : format === 'mp3'
                      ? MODE_ICONS.mp3
                      : MODE_ICONS.mp4
                  }
                  style={styles.inlineBadgeIcon}
                  resizeMode="cover"
                />
                <Text style={styles.autoDetectText} numberOfLines={1} ellipsizeMode="tail">
                  {previewMeta.isMixed || (previewMeta.isImage && previewMeta.isVideo)
                    ? format === 'mp3'
                      ? 'MIXED · MP3 AUDIO'
                      : format === 'mp4'
                      ? 'MIXED · MP4 VIDEO'
                      : `MIXED (${previewMeta.images?.length || 1} PHOTOS + VIDEO)`
                    : previewMeta.isImage && !previewMeta.isVideo
                    ? previewMeta.images && previewMeta.images.length > 1
                      ? `PHOTO GALLERY (${previewMeta.images.length} PHOTOS)`
                      : 'AUTO-DETECTED: HD PHOTO'
                    : format === 'mp3'
                    ? 'VIDEO · MP3 AUDIO'
                    : 'VIDEO · MP4 VIDEO'}
                </Text>
              </View>

              {/* Photos / MP4 / MP3 Format Options for Video or Mixed-Media links */}
              {(!previewMeta.isImage || previewMeta.isVideo) && (
                <View style={styles.videoFormatSwitchRow}>
                  {previewMeta.isImage && (previewMeta.images?.length || 0) > 0 && (
                    <Pressable
                      style={[
                        styles.extractAudioBtn,
                        { flexDirection: 'row', alignItems: 'center', gap: 5 },
                        isPhotoFormat(format) && styles.extractAudioBtnActive,
                      ]}
                      onPress={() => setFormat('jpg')}
                    >
                      <Image
                        source={MODE_ICONS.jpg}
                        style={styles.inlineSmallIcon}
                        resizeMode="cover"
                      />
                      <Text
                        style={[
                          styles.extractAudioBtnText,
                          isPhotoFormat(format) && styles.extractAudioBtnTextActive,
                        ]}
                      >
                        {previewMeta.images.length > 1 ? `Photos (${previewMeta.images.length})` : 'Photo'}
                      </Text>
                    </Pressable>
                  )}
                  <Pressable
                    style={[
                      styles.extractAudioBtn,
                      { flexDirection: 'row', alignItems: 'center', gap: 5 },
                      format === 'mp4' && styles.extractAudioBtnActive,
                    ]}
                    onPress={() => setFormat('mp4')}
                  >
                    <Image
                      source={MODE_ICONS.mp4}
                      style={styles.inlineSmallIcon}
                      resizeMode="cover"
                    />
                    <Text
                      style={[
                        styles.extractAudioBtnText,
                        format === 'mp4' && styles.extractAudioBtnTextActive,
                      ]}
                    >
                      MP4
                    </Text>
                  </Pressable>
                  <Pressable
                    style={[
                      styles.extractAudioBtn,
                      { flexDirection: 'row', alignItems: 'center', gap: 5 },
                      format === 'mp3' && styles.extractAudioBtnActive,
                    ]}
                    onPress={() => setFormat('mp3')}
                  >
                    <Image
                      source={MODE_ICONS.mp3}
                      style={styles.inlineSmallIcon}
                      resizeMode="cover"
                    />
                    <Text
                      style={[
                        styles.extractAudioBtnText,
                        format === 'mp3' && styles.extractAudioBtnTextActive,
                      ]}
                    >
                      MP3
                    </Text>
                  </Pressable>
                </View>
              )}
            </View>

            {/* Interactive Swipeable Multi-Image Carousel */}
            {showImageCarousel ? (
              <View style={styles.slidePickerSection}>
                {/* Header: Platform Carousel / Image Preview  |  X images detected */}
                <View style={styles.slidePickerHeaderRow}>
                  <View style={styles.imagePreviewTitleRow}>
                    <Image
                      source={
                        PLATFORMS.find((p) => p.match(url.toLowerCase()))?.image ||
                        MODE_ICONS.jpg
                      }
                      style={styles.inlineHeaderIcon}
                      resizeMode="cover"
                    />
                    <Text style={styles.imagePreviewTitle}>
                      {getPlatformName(url) !== 'The platform'
                        ? getPlatformName(url)
                        : 'Image Preview'}
                    </Text>
                  </View>
                  <Text style={styles.imagesFoundText}>
                    {previewMeta.images.length} {previewMeta.images.length === 1 ? 'image' : 'images'} detected
                  </Text>
                </View>

                {previewMeta.partial && previewMeta.partialMessage && (
                  <View style={[styles.wmUnavailableBanner, { marginBottom: 8 }]}>
                    <Text style={styles.wmUnavailableText}>
                      ⚠ {previewMeta.partialMessage}
                    </Text>
                  </View>
                )}

                {/* Swipeable Hero Carousel with Floating Side Arrows */}
                <View
                  style={styles.carouselHeroContainer}
                  onLayout={(e) => {
                    const w = Math.floor(e.nativeEvent.layout.width);
                    if (w > 0 && w !== carouselWidth) setCarouselWidth(w);
                  }}
                >
                  <FlatList
                    key={previewMeta?.canonicalUrl || previewMeta?.sourceUrl || url}
                    ref={carouselRef}
                    style={{ width: '100%', height: 220 }}
                    data={previewMeta.images}
                    extraData={{ selectedImageIndices, carouselWidth }}
                    keyExtractor={(_, idx) => `hero-slide-${idx}`}
                    horizontal
                    pagingEnabled
                    nestedScrollEnabled
                    initialNumToRender={3}
                    maxToRenderPerBatch={4}
                    windowSize={5}
                    removeClippedSubviews={Platform.OS !== 'web'}
                    decelerationRate="fast"
                    snapToInterval={carouselWidth}
                    snapToAlignment="start"
                    showsHorizontalScrollIndicator={false}
                    scrollEventThrottle={16}
                    getItemLayout={(_, index) => ({
                      length: carouselWidth,
                      offset: carouselWidth * index,
                      index,
                    })}
                    onScrollToIndexFailed={(info) => {
                      setTimeout(() => {
                        carouselRef.current?.scrollToOffset({
                          offset: info.index * carouselWidth,
                          animated: true,
                        });
                      }, 50);
                    }}
                    onScroll={(e) => {
                      if (programmaticTargetRef.current !== null) return;
                      const offsetX = e.nativeEvent.contentOffset.x;
                      const idx = Math.round(offsetX / Math.max(1, carouselWidth));
                      const clamped = Math.max(0, Math.min(previewMeta.images.length - 1, idx));
                      if (clamped !== selectedImageIndex) {
                        setSelectedImageIndex(clamped);
                      }
                    }}
                    onMomentumScrollEnd={(e) => {
                      programmaticTargetRef.current = null;
                      const offsetX = e.nativeEvent.contentOffset.x;
                      const idx = Math.round(offsetX / Math.max(1, carouselWidth));
                      const clamped = Math.max(0, Math.min(previewMeta.images.length - 1, idx));
                      setSelectedImageIndex(clamped);
                    }}
                    renderItem={({ item, index }) => {
                      const isChecked = selectedImageIndices.includes(index);
                      return (
                        <View style={{ width: carouselWidth, height: 220, position: 'relative' }}>
                          <Pressable
                            style={styles.carouselHeroImg}
                            accessibilityRole="button"
                            accessibilityLabel={`Open image ${index + 1} full screen`}
                            onPress={() => setPreviewImageIndex(index)}
                          >
                            <PreviewImage
                              {...getDisplayImageProps(item)}
                              style={styles.carouselHeroImg}
                              resizeMode="contain"
                            />
                          </Pressable>
                          <Pressable
                            style={[
                              styles.carouselSelectPill,
                              isChecked && styles.carouselSelectPillActive,
                            ]}
                            accessibilityRole="checkbox"
                            accessibilityState={{ checked: isChecked }}
                            accessibilityLabel={`Select image ${index + 1}`}
                            onPress={() => {
                              toggleImageSelection(index);
                              setFormat('jpg');
                            }}
                          >
                            <Text
                              style={[
                                styles.carouselSelectPillText,
                                isChecked && styles.carouselSelectPillTextActive,
                              ]}
                            >
                              {isChecked ? '✓ Selected' : '○ Select'}
                            </Text>
                          </Pressable>
                          <View style={styles.carouselHeroBadge}>
                            <Text style={styles.carouselHeroBadgeText}>
                              {index + 1} / {previewMeta.images.length}
                            </Text>
                          </View>
                          <Pressable
                            style={styles.heroBottomCaption}
                            accessibilityRole="button"
                            onPress={() => setPreviewImageIndex(index)}
                          >
                            <Text style={styles.heroBottomCaptionText}>View full screen</Text>
                          </Pressable>
                        </View>
                      );
                    }}
                  />

                  {/* Floating Left / Right Carousel Arrows */}
                  {selectedImageIndex > 0 && (
                    <Pressable
                      style={[styles.heroEdgeArrow, styles.heroEdgeArrowLeft]}
                      onPress={() => goToSlide(selectedImageIndex - 1)}
                    >
                      <Text style={styles.heroEdgeArrowText}>‹</Text>
                    </Pressable>
                  )}
                  {selectedImageIndex < previewMeta.images.length - 1 && (
                    <Pressable
                      style={[styles.heroEdgeArrow, styles.heroEdgeArrowRight]}
                      onPress={() => goToSlide(selectedImageIndex + 1)}
                    >
                      <Text style={styles.heroEdgeArrowText}>›</Text>
                    </Pressable>
                  )}
                </View>

                {/* Centered <  1 / 5  > Pagination Row + Dots */}
                <View style={styles.carouselPagerRow}>
                  <Pressable
                    onPress={() => goToSlide(selectedImageIndex - 1)}
                    disabled={selectedImageIndex === 0}
                    style={[
                      styles.carouselPagerArrowBtn,
                      selectedImageIndex === 0 && styles.heroNavBtnDisabled,
                    ]}
                  >
                    <Text style={styles.carouselPagerArrowText}>‹</Text>
                  </Pressable>
                  <Text style={styles.carouselPagerCountText}>
                    {selectedImageIndex + 1} / {previewMeta.images.length}
                  </Text>
                  <Pressable
                    onPress={() => goToSlide(selectedImageIndex + 1)}
                    disabled={selectedImageIndex === previewMeta.images.length - 1}
                    style={[
                      styles.carouselPagerArrowBtn,
                      selectedImageIndex === previewMeta.images.length - 1 &&
                        styles.heroNavBtnDisabled,
                    ]}
                  >
                    <Text style={styles.carouselPagerArrowText}>›</Text>
                  </Pressable>
                </View>

                <View style={styles.carouselDotsRow}>
                  {previewMeta.images.map((_, dotIdx) => (
                    <Pressable
                      key={`dot-${dotIdx}`}
                      onPress={() => goToSlide(dotIdx)}
                      style={[
                        styles.carouselDot,
                        selectedImageIndex === dotIdx && styles.carouselDotActive,
                      ]}
                    />
                  ))}
                </View>

                {/* Horizontal Thumbnail Strip with Green Checkmark & Image X Label Below */}
                <FlatList
                  key={`thumbs-${previewMeta?.canonicalUrl || previewMeta?.sourceUrl || url}`}
                  ref={thumbStripRef}
                  data={previewMeta.images}
                  extraData={{ selectedImageIndex, selectedImageIndices }}
                  keyExtractor={(_, idx) => `slide-${idx}`}
                  horizontal
                  nestedScrollEnabled
                  initialNumToRender={8}
                  maxToRenderPerBatch={8}
                  windowSize={7}
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.slideScrollContent}
                  getItemLayout={(_, index) => ({
                    length: 74,
                    offset: 74 * index,
                    index,
                  })}
                  onScrollToIndexFailed={(info) => {
                    setTimeout(() => {
                      thumbStripRef.current?.scrollToOffset?.({
                        offset: Math.max(0, info.index * 74 - 74),
                        animated: true,
                      });
                    }, 50);
                  }}
                  renderItem={({ item: imgUrl, index: idx }) => {
                    const isActive = selectedImageIndex === idx;
                    const isChecked = selectedImageIndices.includes(idx);
                    return (
                      <View
                        style={[
                          styles.slideThumbWrapper,
                          { width: 66, marginRight: idx < previewMeta.images.length - 1 ? 8 : 0 },
                        ]}
                      >
                        <Pressable
                          style={[
                            styles.slideCard,
                            isActive && styles.slideCardActive,
                            isChecked && !isActive && styles.slideCardChecked,
                          ]}
                          onPress={() => {
                            goToSlide(idx);
                            setFormat('jpg');
                          }}
                        >
                          <PreviewImage
                            {...getDisplayImageProps(imgUrl)}
                            style={styles.slideCardImg}
                            resizeMode="cover"
                          />
                          <Pressable
                            style={[
                              styles.slideCheckBadge,
                              isChecked && styles.slideCheckBadgeGreen,
                            ]}
                            onPress={(e) => {
                              e.stopPropagation?.();
                              toggleImageSelection(idx);
                              setFormat('jpg');
                            }}
                          >
                            <Text style={styles.slideCheckGreenText}>
                              {isChecked ? '✓' : ''}
                            </Text>
                          </Pressable>
                        </Pressable>
                        <Text
                          style={[
                            styles.slideThumbLabel,
                            isActive && styles.slideThumbLabelActive,
                          ]}
                          numberOfLines={1}
                        >
                          Image {idx + 1}
                        </Text>
                      </View>
                    );
                  }}
                />

                {/* Bottom Selection Summary & Select All */}
                <View style={styles.selectionSummaryRow}>
                  <Text style={styles.selectionSummaryText}>
                    {selectedImageIndices.length} of {previewMeta.images.length} selected
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={
                      selectedImageIndices.length === previewMeta.images.length
                        ? clearImageSelection
                        : selectAllImages
                    }
                  >
                    <Text style={styles.selectionSummaryAction}>
                      {selectedImageIndices.length === previewMeta.images.length
                        ? 'Deselect All'
                        : 'Select All'}
                    </Text>
                  </Pressable>
                </View>
              </View>
            ) : (
              /* Single Media Header Row (for single video or single photo) */
              <View style={styles.verifyContentRow}>
                <PreviewImage
                  {...getDisplayImageProps(previewMeta.images?.[0] || previewMeta.thumbnail)}
                  fallback={PLATFORMS.find(({ match }) => match(url))?.image || MODE_ICONS[format] || MODE_ICONS.jpg}
                  style={styles.verifyThumbnail}
                  resizeMode={previewMeta.isImage ? 'contain' : 'cover'}
                />
                <View style={styles.verifyMetaCol}>
                  <Text style={styles.verifyTitle} numberOfLines={2}>
                    {previewMeta.title}
                  </Text>
                  <Text style={styles.verifyAuthor} numberOfLines={1}>
                    {previewMeta.author || 'Ready to download'}
                  </Text>
                </View>
              </View>
            )}

            {/* Quality & Bitrate Selection (Directly rendered for the detected type) */}
            <View style={styles.qualitySection}>
              {format === 'mp3' && (
                <>
                  <Text style={styles.qualitySectionHeader}>Audio Bitrate Selection</Text>
                  <View style={styles.qualityRow}>
                    <Pressable
                      style={[
                        styles.qualityPill,
                        audioBitrate === '128k' ? styles.qualityPillActive : styles.qualityPillInactive,
                      ]}
                      onPress={() => setAudioBitrate('128k')}
                    >
                      <Text
                        style={[
                          styles.qualityPillTitle,
                          audioBitrate === '128k' && styles.qualityPillTitleActive,
                        ]}
                      >
                        128 kbps
                      </Text>
                      <Text
                        style={[
                          styles.qualityPillSub,
                          audioBitrate === '128k' && styles.qualityPillSubActive,
                        ]}
                      >
                        {formatFileSize(sizePreview?.sizes?.mp3?.['128k'])
                          ? `~${formatFileSize(sizePreview.sizes.mp3['128k'])}`
                          : 'Standard'}
                      </Text>
                    </Pressable>

                    <Pressable
                      style={[
                        styles.qualityPill,
                        audioBitrate === '192k' ? styles.qualityPillActive : styles.qualityPillInactive,
                      ]}
                      onPress={() => setAudioBitrate('192k')}
                    >
                      <Text
                        style={[
                          styles.qualityPillTitle,
                          audioBitrate === '192k' && styles.qualityPillTitleActive,
                        ]}
                      >
                        192 kbps
                      </Text>
                      <Text
                        style={[
                          styles.qualityPillSub,
                          audioBitrate === '192k' && styles.qualityPillSubActive,
                        ]}
                      >
                        {formatFileSize(sizePreview?.sizes?.mp3?.['192k'])
                          ? `~${formatFileSize(sizePreview.sizes.mp3['192k'])}`
                          : 'High'}
                      </Text>
                    </Pressable>

                    <Pressable
                      style={[
                        styles.qualityPill,
                        audioBitrate === '320k' ? styles.qualityPillActive : styles.qualityPillInactive,
                      ]}
                      onPress={() => setAudioBitrate('320k')}
                    >
                      <Text
                        style={[
                          styles.qualityPillTitle,
                          audioBitrate === '320k' && styles.qualityPillTitleActive,
                        ]}
                      >
                        320 kbps
                      </Text>
                      <Text
                        style={[
                          styles.qualityPillSub,
                          audioBitrate === '320k' && styles.qualityPillSubActive,
                        ]}
                      >
                        {formatFileSize(sizePreview?.sizes?.mp3?.['320k'])
                          ? `~${formatFileSize(sizePreview.sizes.mp3['320k'])}`
                          : 'Ultra Hi-Fi'}
                      </Text>
                    </Pressable>
                  </View>
                </>
              )}

              {format === 'mp4' && (
                <>
                  <Text style={styles.qualitySectionHeader}>Video Resolution Selection</Text>
                  <View style={styles.qualityRow}>
                    {videoResolutionOptions.map((opt) => {
                      const active = videoResolution === opt.key;
                      const sizeLabel = formatFileSize(opt.bytes);
                      return (
                        <Pressable
                          key={opt.key}
                          style={[
                            styles.qualityPill,
                            active ? styles.qualityPillActive : styles.qualityPillInactive,
                          ]}
                          onPress={() => setVideoResolution(opt.key)}
                        >
                          <Text
                            style={[
                              styles.qualityPillTitle,
                              active && styles.qualityPillTitleActive,
                            ]}
                            numberOfLines={1}
                            adjustsFontSizeToFit
                            minimumFontScale={0.8}
                          >
                            {opt.label}
                          </Text>
                          <Text
                            style={[
                              styles.qualityPillSub,
                              active && styles.qualityPillSubActive,
                            ]}
                            numberOfLines={1}
                            adjustsFontSizeToFit
                            minimumFontScale={0.75}
                          >
                            {sizeLabel ? `~${sizeLabel}` : opt.sub}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </>
              )}

              {format === 'mp4' &&
                isTikTokLink(url) &&
                previewMeta.isVideo &&
                previewMeta.watermarkFree === false && (
                  <View style={styles.wmUnavailableBanner}>
                    <Text style={styles.wmUnavailableText}>
                      ℹ Watermark-free source unavailable —{' '}
                      {previewMeta.watermarkFreeReason ||
                        'Only a standard download is available for this video.'}
                    </Text>
                  </View>
                )}

              {format === 'jpg' && (
                <View style={styles.highQualityBanner}>
                  <Text style={styles.highQualityBannerText}>
                    ✨ High Quality Image · Original Full Resolution
                    {loadingSize
                      ? ' · Checking size…'
                      : activeSizeLabel
                      ? ` · Est. ${activeSizeLabel}`
                      : ''}
                  </Text>
                </View>
              )}
            </View>

            {showImageCarousel ? (
              <View style={styles.carouselActionsStack}>
                <Pressable
                  accessibilityRole="button"
                  disabled={selectedImageIndices.length === 0}
                  style={({ pressed }) => [
                    styles.verifyConfirmBtnFull,
                    selectedImageIndices.length === 0 && styles.ctaDisabled,
                    pressed && selectedImageIndices.length > 0 && styles.ctaPressed,
                  ]}
                  onPress={() => onDownload()}
                >
                  <Text style={styles.verifyConfirmBtnText} adjustsFontSizeToFit numberOfLines={1}>
                    {`Download Selected Images (${selectedImageIndices.length})`}
                  </Text>
                </Pressable>

                <View style={styles.carouselSecondaryActionRow}>
                  <Pressable
                    style={({ pressed }) => [
                      styles.downloadAllBtn,
                      { flex: 1 },
                      pressed && styles.ctaPressed,
                    ]}
                    onPress={() =>
                      onDownload(
                        Array.from({ length: previewMeta.images.length }, (_, i) => i)
                      )
                    }
                  >
                    <Text style={styles.downloadAllBtnText} numberOfLines={1}>
                      {`⬇ Download All (${previewMeta.images.length})`}
                    </Text>
                  </Pressable>

                  <Pressable
                    style={[styles.verifyCancelBtn, { flex: 1, alignItems: 'center' }]}
                    onPress={onTryAnotherLink}
                  >
                    <Text style={styles.verifyCancelBtnText} numberOfLines={1}>
                      Change Link
                    </Text>
                  </Pressable>
                </View>
              </View>
            ) : format === 'mp4' && previewMeta.watermarkFree === true ? (
              <View style={styles.carouselActionsStack}>
                <Pressable
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.verifyConfirmBtnFull,
                    pressed && styles.ctaPressed,
                  ]}
                  onPress={() => onDownload()}
                >
                  <Text
                    style={styles.verifyConfirmBtnText}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.85}
                  >
                    ⬇ Download Watermark-Free MP4
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  style={styles.verifyCancelBtnFull}
                  onPress={onTryAnotherLink}
                >
                  <Text style={styles.verifyCancelBtnText} numberOfLines={1}>
                    Change Link
                  </Text>
                </Pressable>
                <Text style={styles.wmQualityFootnote}>
                  Original quality · No cropping · Gallery compatible
                </Text>
              </View>
            ) : (
              <>
                <View style={styles.verifyActionRow}>
                  <Pressable
                    style={({ pressed }) => [
                      styles.verifyConfirmBtn,
                      pressed && styles.ctaPressed,
                    ]}
                    onPress={() => onDownload()}
                  >
                    <Text
                      style={styles.verifyConfirmBtnText}
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.8}
                    >
                      {format === 'mp3'
                        ? `✓ Download MP3 (${audioBitrate.replace('k', '')}k)`
                        : format === 'mp4'
                        ? `✓ Download MP4 (${videoResolution.toUpperCase()})`
                        : '✓ Download High Quality Image'}
                    </Text>
                  </Pressable>

                  <Pressable
                    style={styles.verifyCancelBtn}
                    onPress={onTryAnotherLink}
                  >
                    <Text style={styles.verifyCancelBtnText} numberOfLines={1}>
                      Change Link
                    </Text>
                  </Pressable>
                </View>
              </>
            )}
          </View>
        )}

        {/* ── 4. IDLE OR BUSY CTA BUTTON (Hidden while analyzing; supports queueing while busy) ── */}
        {!restrictedInfo && !isAnalyzing && (!previewMeta || busy) && !(busy && tikTokInitializing) && (
          <Pressable
            style={({ pressed }) => [
              styles.ctaButton,
              (!url.trim() || (busy && !url.trim())) && styles.ctaDisabled,
              pressed && url.trim() && styles.ctaPressed,
            ]}
            onPress={() => (busy ? enqueueCurrentLink('normal') : onDownload())}
            disabled={!url.trim()}
          >
            <Text style={styles.ctaButtonText}>
              {busy
                ? url.trim()
                  ? `+ Add to Queue (${downloadQueue.length} waiting)`
                  : statusMessage || STATUS_LABEL[status] || 'Processing…'
                : url.trim()
                ? '⚡ Check & Verify Clip'
                : '⚡ Paste a Link Above to Start'}
            </Text>
          </Pressable>
        )}

        {/* Real-time Progress Card, Pause & Cancel Controls */}
        {busy && (() => {
          const pctInt = Math.max(0, Math.min(100, Math.round(progress * 100)));
          const speedLabel = formatSpeedLabel(downloadSpeed);
          const etaLabel = formatEtaLabel(downloadEta);
          return (
            <View style={styles.activeProgressCard}>
              <View style={styles.activeProgressHeader}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.activeProgressTitle} numberOfLines={1}>
                    {activeQueueTitle || previewMeta?.title || `${format.toUpperCase()} Download`}
                  </Text>
                  <Text style={styles.activeProgressSub}>
                    {format.toUpperCase()} · {format === 'mp4' ? videoResolution.toUpperCase() : format === 'mp3' ? audioBitrate.toUpperCase() : 'HD'}
                  </Text>
                </View>
                <Text style={styles.activeProgressPct}>{status === 'preparing' ? 'Preparing' : `${pctInt}%`}</Text>
              </View>

              <View style={styles.downloadBarTrack}>
                <View
                  style={[
                    styles.downloadBarFill,
                    { width: `${pctInt}%` },
                  ]}
                />
              </View>

              <View style={styles.activeProgressMetaRow}>
                <Text style={styles.activeProgressStatusText} numberOfLines={1}>
                  {statusMessage || STATUS_LABEL[status] || 'Initializing…'}
                </Text>
                {(speedLabel || etaLabel) && (
                  <Text style={styles.activeProgressStatsText}>
                    {[speedLabel, etaLabel ? `ETA ${etaLabel}` : null].filter(Boolean).join(' · ')}
                  </Text>
                )}
              </View>

              <View style={styles.activeDownloadFooter}>
                <Text style={styles.bgDownloadHint}>
                  {Platform.OS !== 'web'
                    ? 'App remains responsive · Safe to switch apps'
                    : 'Streaming directly from server…'}
                </Text>
                {status !== 'saving' && <View style={{ flexDirection: 'row', gap: 6 }}>
                  {Platform.OS !== 'web' && (
                    <Pressable style={styles.pauseBtn} onPress={onPauseDownload}>
                      <Text style={styles.pauseBtnText}>⏸ Pause</Text>
                    </Pressable>
                  )}
                  <Pressable style={styles.cancelActiveBtn} onPress={onCancelActiveDownload}>
                    <Text style={styles.cancelActiveBtnText}>✕ Cancel</Text>
                  </Pressable>
                </View>}
              </View>
            </View>
          );
        })()}

        {nativeDownloads && (
          <Pressable accessibilityRole="button" style={styles.queueCard} onPress={openDownloadManager}>
            <View style={styles.queueHeaderRow}>
              <Text style={styles.queueHeaderTitle}>Downloads</Text>
              <Text style={styles.queueClearText}>
                {nativeJobs.filter((job) => !['completed', 'failed', 'cancelled'].includes(job.status)).length} active · Open
              </Text>
            </View>
          </Pressable>
        )}

        {/* Download Queue Management Card */}
        {downloadQueue.length > 0 && (
          <View style={styles.queueCard}>
            <View style={styles.queueHeaderRow}>
              <Text style={styles.queueHeaderTitle}>
                📋 DOWNLOAD QUEUE ({downloadQueue.length})
              </Text>
              <Pressable onPress={onClearQueue} hitSlop={6}>
                <Text style={styles.queueClearText}>Clear Queue</Text>
              </Pressable>
            </View>

            {downloadQueue.map((qItem, idx) => (
              <View key={qItem.queueId} style={styles.queueItemRow}>
                <View style={styles.queueIndexPill}>
                  <Text style={styles.queueIndexText}>#{idx + 1}</Text>
                </View>

                <View style={styles.queueItemMeta}>
                  <Text style={styles.queueItemTitle} numberOfLines={1}>
                    {qItem.title}
                  </Text>
                  <Text style={styles.queueItemSub} numberOfLines={1}>
                    {qItem.format?.toUpperCase()} · {qItem.quality?.toUpperCase() || 'HD'}
                    {qItem.priority === 'high' ? ' · ⚡ Priority' : ''}
                  </Text>
                </View>

                <View style={styles.queueItemActions}>
                  {idx > 0 && (
                    <>
                      <Pressable
                        style={styles.queueActionBtn}
                        onPress={() => onMoveQueueItem(qItem.queueId, 'top')}
                        hitSlop={4}
                      >
                        <Text style={styles.queuePriorityText}>⚡</Text>
                      </Pressable>
                      <Pressable
                        style={styles.queueActionBtn}
                        onPress={() => onMoveQueueItem(qItem.queueId, 'up')}
                        hitSlop={4}
                      >
                        <Text style={styles.queueActionText}>▲</Text>
                      </Pressable>
                    </>
                  )}
                  {idx < downloadQueue.length - 1 && (
                    <Pressable
                      style={styles.queueActionBtn}
                      onPress={() => onMoveQueueItem(qItem.queueId, 'down')}
                      hitSlop={4}
                    >
                      <Text style={styles.queueActionText}>▼</Text>
                    </Pressable>
                  )}
                  <Pressable
                    style={[styles.queueActionBtn, styles.queueRemoveBtn]}
                    onPress={() => onRemoveQueueItem(qItem.queueId)}
                    hitSlop={4}
                  >
                    <Text style={styles.queueRemoveText}>✕</Text>
                  </Pressable>
                </View>
              </View>
            ))}
          </View>
        )}

        {/* Paused Download Card with Resume & Cancel */}
        {!busy && pausedJob && (
          <View style={styles.pausedCard}>
            <View style={styles.pausedCardHeader}>
              <Text style={styles.pausedBadgeText}>⏸ DOWNLOAD PAUSED</Text>
              <Text style={styles.pausedPercentText}>
                {Math.round((pausedJob.progress || 0) * 100)}%
              </Text>
            </View>
            <Text style={styles.pausedTitleText} numberOfLines={1}>
              {pausedJob.title || 'Pending Download'}
            </Text>
            <View style={styles.pausedActionsRow}>
              <Pressable
                style={({ pressed }) => [
                  styles.resumeDownloadBtn,
                  pressed && styles.ctaPressed,
                ]}
                onPress={onResumePausedDownload}
              >
                <Text style={styles.resumeDownloadBtnText}>▶ Resume Download</Text>
              </Pressable>
              <Pressable style={styles.cancelPausedBtn} onPress={onCancelPausedDownload}>
                <Text style={styles.cancelPausedBtnText}>Cancel</Text>
              </Pressable>
            </View>
          </View>
        )}

        {/* Friendly Error Notification with Retry */}
        {pendingGallerySaves.length > 0 && !busy && (
          <View style={styles.errorBox}>
            <View style={styles.errorHeaderRow}>
              <Text style={styles.errorIcon}>⚠️</Text>
              <View style={{ flex: 1 }}>
                <Text style={styles.errorTitleText}>Waiting to save to gallery</Text>
                <Text style={styles.errorText}>
                  {`${pendingGallerySaves.length} ${pendingGallerySaves.length === 1 ? 'file is' : 'files are'} kept on this device. ${gallerySaveError || 'Retry saving to add them to your gallery.'}`}
                </Text>
              </View>
            </View>
            <Pressable
              accessibilityRole="button"
              style={({ pressed }) => [styles.retryFullBtn, pressed && styles.ctaPressed]}
              onPress={onRetryGallerySave}
            >
              <Text style={styles.retryFullBtnText}>Retry Save to Gallery</Text>
            </Pressable>
          </View>
        )}
        {!!error && (() => {
          const isTimeoutErr = /timed out|timeout|couldn't connect/i.test(error);
          const firstDotIdx = error.indexOf('. ');
          const errTitle = isTimeoutErr
            ? firstDotIdx !== -1
              ? error.slice(0, firstDotIdx)
              : 'Connection timed out'
            : 'Download could not complete';
          const errDetail = isTimeoutErr && firstDotIdx !== -1
            ? error.slice(firstDotIdx + 2)
            : error;
          return (
            <View style={[styles.errorBox, isTimeoutErr && styles.errorBoxWarning]}>
              <View style={styles.errorHeaderRow}>
                <Text style={styles.errorIcon}>⚠️</Text>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.errorTitleText, isTimeoutErr && styles.errorTitleTextWarn]}>
                    {errTitle}
                  </Text>
                  <Text style={styles.errorText}>{errDetail}</Text>
                </View>
              </View>
              {!!url.trim() && !busy && (
                <Pressable
                  style={({ pressed }) => [styles.retryFullBtn, pressed && styles.ctaPressed]}
                  onPress={() => {
                    setError('');
                    if (previewMeta) {
                      onDownload();
                    } else {
                      onUrlChange(url);
                    }
                  }}
                >
                  <Text style={styles.retryFullBtnText}>↻ Retry Download</Text>
                </Pressable>
              )}
            </View>
          );
        })()}
      </View>

      {/* ── SUPPORTED APPS ICON DOCK (ONLY OFFICIAL ICONS) ── */}
      <View style={styles.platformDockWrapper}>
        <View style={styles.platformDockContainer}>
          {PLATFORMS.map((platform) => (
            <Pressable
              key={platform.id}
              style={({ pressed }) => [
                styles.platformIconBtn,
                pressed && styles.platformIconBtnPressed,
              ]}
              onPress={() => handlePlatformPress(platform)}
              hitSlop={6}
            >
              <Image
                source={platform.image}
                style={styles.platformIconImage}
                resizeMode="contain"
              />
            </Pressable>
          ))}
        </View>
      </View>

      {/* ── MEDIA LIBRARY BENTO SECTION ── */}
      <View style={styles.mediaLibSection}>
        <Text style={styles.mediaLibHeader}>Media Library</Text>
        <View style={styles.mediaLibRow}>
          <Pressable
            style={({ pressed }) => [
              styles.mediaLibCard,
              styles.mediaLibCardAudio,
              pressed && styles.cardPressed,
            ]}
            onPress={() => setMediaLibTab('audio')}
          >
            <Image source={MODE_ICONS.mp3} style={styles.mediaLibIcon} resizeMode="cover" />
            <Text style={styles.mediaLibTitle}>Audio</Text>
            <Text style={styles.mediaLibCount}>
              {mp3History.length} {mp3History.length === 1 ? 'file' : 'files'}
            </Text>
          </Pressable>

          <Pressable
            style={({ pressed }) => [
              styles.mediaLibCard,
              styles.mediaLibCardVideo,
              pressed && styles.cardPressed,
            ]}
            onPress={() => setMediaLibTab('video')}
          >
            <Image source={MODE_ICONS.mp4} style={styles.mediaLibIcon} resizeMode="cover" />
            <Text style={styles.mediaLibTitle}>Video</Text>
            <Text style={styles.mediaLibCount}>
              {videoHistory.length} {videoHistory.length === 1 ? 'file' : 'files'}
            </Text>
          </Pressable>

          <Pressable
            style={({ pressed }) => [
              styles.mediaLibCard,
              styles.mediaLibCardImages,
              pressed && styles.cardPressed,
            ]}
            onPress={() => setMediaLibTab('images')}
          >
            <Image source={MODE_ICONS.jpg} style={styles.mediaLibIcon} resizeMode="cover" />
            <Text style={styles.mediaLibTitle}>Images</Text>
            <Text style={styles.mediaLibCount}>
              {imageHistory.length} {imageHistory.length === 1 ? 'file' : 'files'}
            </Text>
          </Pressable>
        </View>
      </View>

      {/* ── RECENTLY PLAYED AUDIO SECTION ── */}
      {audio.recentlyPlayed?.length > 0 && (
        <View style={styles.musicBentoSection}>
          <View style={styles.musicBentoHeaderRow}>
            <Text style={styles.mediaLibHeader}>Recently Played</Text>
            <Pressable onPress={() => setNowPlayingSection('player')} hitSlop={8}>
              <Text style={styles.musicBentoLink}>Now Playing ›</Text>
            </Pressable>
          </View>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.musicBentoScroll}
          >
            {audio.recentlyPlayed.slice(0, 10).map((track) => {
              const isCurrent = audio.currentTrack?.id === track.id;
              return (
                <Pressable
                  key={`rp-${track.id}`}
                  style={({ pressed }) => [
                    styles.recentPlayCard,
                    isCurrent && styles.recentPlayCardActive,
                    pressed && styles.cardPressed,
                  ]}
                  onPress={() => {
                    playTrackSmart(track, audio.recentlyPlayed);
                    setNowPlayingSection('player');
                  }}
                >
                  <Image
                    source={track.thumbnail ? { uri: track.thumbnail } : MODE_ICONS.mp3}
                    style={styles.recentPlayThumb}
                    resizeMode="cover"
                  />
                  <Text style={styles.recentPlayTitle} numberOfLines={1}>
                    {track.title}
                  </Text>
                  <Text style={styles.recentPlaySub} numberOfLines={1}>
                    {isCurrent && audio.isPlaying
                      ? 'Playing now'
                      : track.author || 'MP3 Audio'}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      )}

      {/* ── PLAYLISTS BENTO SECTION ── */}
      {(audio.playlists?.length > 0 || mp3History.length > 0) && (
        <View style={styles.musicBentoSection}>
          <View style={styles.musicBentoHeaderRow}>
            <Text style={styles.mediaLibHeader}>Playlists</Text>
            <Pressable onPress={() => setNowPlayingSection('playlists')} hitSlop={8}>
              <Text style={styles.musicBentoLink}>
                {audio.playlists?.length > 0 ? 'Manage ›' : '+ New Playlist'}
              </Text>
            </Pressable>
          </View>
          {audio.playlists?.length > 0 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.musicBentoScroll}
            >
              {audio.playlists.map((pl) => {
                const tracks = resolvePlaylistTracks(pl, mp3History);
                const cover = tracks.find((t) => t?.thumbnail)?.thumbnail;
                const isActive = audio.activePlaylistId === pl.id;
                return (
                  <Pressable
                    key={`bento-pl-${pl.id}`}
                    style={({ pressed }) => [
                      styles.playlistBentoCard,
                      isActive && styles.recentPlayCardActive,
                      pressed && styles.cardPressed,
                    ]}
                    onPress={() => setNowPlayingSection('playlists')}
                  >
                    <Image
                      source={cover ? { uri: cover } : MODE_ICONS.mp3}
                      style={styles.recentPlayThumb}
                      resizeMode="cover"
                    />
                    <Text style={styles.recentPlayTitle} numberOfLines={1}>
                      {pl.name}
                    </Text>
                    <Text style={styles.recentPlaySub} numberOfLines={1}>
                      {tracks.length} {tracks.length === 1 ? 'song' : 'songs'}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          ) : (
            <Pressable
              style={styles.emptyPlaylistBanner}
              onPress={() => setNowPlayingSection('playlists')}
            >
              <Text style={styles.emptyPlaylistTitle}>🎼 Create a Music Playlist</Text>
              <Text style={styles.emptyPlaylistSub}>
                Organize your {mp3History.length} downloaded MP3{' '}
                {mp3History.length === 1 ? 'track' : 'tracks'} for continuous background playback
              </Text>
            </Pressable>
          )}
        </View>
      )}

      {/* ── RECENT DOWNLOADS HEADER ── */}
      <View style={styles.historyHeader}>
        <View style={styles.historyTitleRow}>
          <Text style={styles.sectionTitle}>Recent Drops</Text>
          <View style={styles.historyCountBadge}>
            <Text style={styles.historyCountText}>{recentDrops.length}</Text>
          </View>
        </View>
        {recentDrops.length > 0 && (
          <Pressable onPress={onClear} hitSlop={8}>
            <Text style={styles.clearText}>Clear all</Text>
          </Pressable>
        )}
      </View>
    </View>
  );

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar style="light" />

      <FlatList
        ref={mainListRef}
        data={recentDrops}
        keyExtractor={(item) => item.id}
        ListHeaderComponent={header}
        ListEmptyComponent={
          <View style={styles.emptyContainer}>
            <Text style={styles.emptyIcon}>🎧</Text>
            <Text style={styles.emptyTitle}>
              {history.length > 0 ? 'Recent drops cleared' : 'No downloads yet'}
            </Text>
            <Text style={styles.emptySub}>
              {history.length > 0
                ? 'Your saved files are still available in Media Library above.'
                : 'Paste a link above to save high quality audio or video.'}
            </Text>
          </View>
        }
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.contentList}
        renderItem={({ item }) => (
          <View style={styles.historyRow}>
            <View
              style={[
                styles.badgeContainer,
                item.ext === 'mp3'
                  ? styles.badgeAudio
                  : isImageExtension(item.ext)
                  ? styles.badgeImage
                  : styles.badgeVideo,
              ]}
            >
              <Text
                style={[
                  styles.badgeText,
                  item.ext === 'mp3'
                    ? styles.badgeTextDark
                    : isImageExtension(item.ext)
                    ? styles.badgeTextImage
                    : styles.badgeTextLight,
                ]}
              >
                {item.ext.toUpperCase()}
              </Text>
            </View>

            <Pressable
              style={styles.rowDetails}
              onPress={() => handleItemPress(item)}
              hitSlop={4}
            >
              <Text style={styles.rowTitle} numberOfLines={1}>
                {item.title}
              </Text>
              <Text style={styles.rowMeta}>
                {new Date(item.at).toLocaleDateString([], { month: 'short', day: 'numeric' })} ·{' '}
                {new Date(item.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true })} · Tap for options
              </Text>
            </Pressable>

            <Pressable
              style={styles.deleteRowBtn}
              onPress={() => onDeleteItem(item.id)}
              hitSlop={8}
            >
              <Text style={styles.deleteRowText}>✕</Text>
            </Pressable>
          </View>
        )}
      />

      {/* Backend & Download Settings Modal */}
      <Modal visible={settingsOpen} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeaderRow}>
              <Text style={styles.modalTitle}>App Settings</Text>
              <View
                style={[
                  styles.serverStatusDot,
                  serverOnline === true
                    ? styles.dotOnline
                    : serverOnline === false
                    ? styles.dotOffline
                    : styles.dotChecking,
                ]}
              />
            </View>
            <Text style={styles.modalDesc}>
              Auto-discovery checks your Wi-Fi local server and cloud server automatically. Paste a custom backend URL here only if you want to override it.
            </Text>
            {Platform.OS === 'android' && !nativeDownloads && (
              <Text style={styles.modalDesc}>Native background controls need a Tonedrop build on Android 10 or later.</Text>
            )}

            <View style={styles.modalInputRow}>
              <TextInput
                style={styles.modalInput}
                value={tempUrl}
                onChangeText={setTempUrl}
                placeholder="https://tonedrop-server.onrender.com"
                placeholderTextColor={C.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <Pressable style={styles.modalPasteBtn} onPress={pasteTunnelToSettings}>
                <Text style={styles.modalPasteBtnText}>Paste</Text>
              </Pressable>
            </View>

            <View style={styles.modalActions}>
              <Pressable
                style={[styles.modalBtn, styles.modalBtnSecondary]}
                onPress={handleTestConnection}
                disabled={testingConnection}
              >
                <Text style={styles.modalBtnSecondaryText}>
                  {testingConnection ? 'Testing…' : 'Test Ping'}
                </Text>
              </Pressable>

              <Pressable
                style={[styles.modalBtn, styles.modalBtnPrimary]}
                onPress={handleSaveSettings}
              >
                <Text style={styles.modalBtnPrimaryText}>Save</Text>
              </Pressable>
            </View>

            {/* 📁 Android Direct Download Folder Destination */}
            {Platform.OS === 'android' && (
              <View style={styles.modalFolderBox}>
                <View style={styles.modalFolderHeader}>
                  <Text style={styles.modalFolderTitle}>📁 Download Destination</Text>
                  <View style={[styles.folderBadge, downloadFolderUri ? styles.folderBadgeActive : styles.folderBadgeDefault]}>
                    <Text style={styles.folderBadgeText}>
                      {downloadFolderUri ? 'Ready' : 'Device Downloads'}
                    </Text>
                  </View>
                </View>
                <Text style={styles.modalFolderSub}>
                  Files are saved directly to your phone's public Download folder so they show up in your File Manager.
                </Text>
                <View style={styles.modalFolderActionRow}>
                  <Pressable style={styles.folderActionBtn} onPress={handleChangeDownloadFolder}>
                    <Text style={styles.folderActionBtnText}>📂 Change Folder</Text>
                  </Pressable>
                  {!!downloadFolderUri && (
                    <Pressable style={styles.folderResetBtn} onPress={handleResetDownloadFolder}>
                      <Text style={styles.folderResetBtnText}>Reset</Text>
                    </Pressable>
                  )}
                </View>
              </View>
            )}

            <View style={styles.modalBottomRow}>
              <Pressable onPress={handleResetToAuto} hitSlop={6}>
                <Text style={styles.modalAutoText}>↺ Reset to Auto</Text>
              </Pressable>
              <Pressable onPress={() => setSettingsOpen(false)} hitSlop={6}>
                <Text style={styles.modalCloseText}>Close</Text>
              </Pressable>
            </View>
          </View>
          <BentoDialogModal dialog={dialog} onClose={() => setDialog(null)} inline />
        </View>
      </Modal>

      {/* Professional Bento Download Confirmation Modal */}
      <Modal
        visible={Boolean(downloadSuccessInfo)}
        transparent
        animationType="fade"
        onRequestClose={() => setDownloadSuccessInfo(null)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.confirmModalCard}>
            {/* Top Status Pill + Checkmark */}
            <View style={styles.confirmTopRow}>
              <View
                style={[
                  styles.confirmCheckCircle,
                  downloadSuccessInfo?.isPartial && styles.confirmCheckCircleWarn,
                ]}
              >
                <Text style={styles.confirmCheckIcon}>
                  {downloadSuccessInfo?.isPartial ? '!' : '✓'}
                </Text>
              </View>
              <View
                style={[
                  styles.confirmBadgePill,
                  downloadSuccessInfo?.isPartial && styles.confirmBadgePillWarn,
                ]}
              >
                <Text
                  style={[
                    styles.confirmBadgeText,
                    downloadSuccessInfo?.isPartial && styles.confirmBadgeTextWarn,
                  ]}
                >
                  {downloadSuccessInfo?.badge || 'DOWNLOAD COMPLETE'}
                </Text>
              </View>
            </View>

            {/* Media Preview Row */}
            <View style={styles.confirmMediaBox}>
              <PreviewImage
                {...getDisplayImageProps(downloadSuccessInfo?.thumbnail)}
                fallback={MODE_ICONS[downloadSuccessInfo?.ext] || MODE_ICONS.jpg}
                style={styles.confirmMediaThumb}
                resizeMode="cover"
              />
              <View style={styles.confirmMediaMeta}>
                <Text style={styles.confirmMediaTitle} numberOfLines={2}>
                  {downloadSuccessInfo?.title}
                </Text>
                <View style={styles.confirmFormatTag}>
                  <Text style={styles.confirmFormatTagText}>
                    {downloadSuccessInfo?.formatLabel}
                  </Text>
                </View>
              </View>
            </View>

            {/* Save Location Details */}
            <View style={styles.confirmLocationBox}>
              <Text style={styles.confirmLocationTitle}>
                📁 {downloadSuccessInfo?.destination}
              </Text>
              <Text style={styles.confirmLocationHint}>
                {downloadSuccessInfo?.hint}
              </Text>
              {downloadSuccessInfo?.isMp3 && (
                <Text style={styles.confirmNowPlayingHint}>
                  🎵 Now playing in Tonedrop Audio Player
                </Text>
              )}
            </View>

            {/* Action Buttons */}
            <View style={{ gap: 8 }}>
              {downloadSuccessInfo?.isImage && downloadSuccessInfo?.historyEntry && (
                <Pressable
                  style={({ pressed }) => [
                    styles.historyActionSecondaryBtn,
                    { borderColor: C.yellow },
                    pressed && styles.ctaPressed,
                  ]}
                  onPress={() => {
                    const entry = downloadSuccessInfo.historyEntry;
                    setDownloadSuccessInfo(null);
                    handleViewHistoryImage(entry);
                  }}
                >
                  <Text style={[styles.historyActionSecondaryText, { color: C.yellow }]}>
                    🖼️ View Image Now
                  </Text>
                </Pressable>
              )}
              {downloadSuccessInfo?.isMp4 && downloadSuccessInfo?.historyEntry && (
                <Pressable
                  style={({ pressed }) => [
                    styles.historyActionSecondaryBtn,
                    { borderColor: C.yellow },
                    pressed && styles.ctaPressed,
                  ]}
                  onPress={() => {
                    const entry = downloadSuccessInfo.historyEntry;
                    setDownloadSuccessInfo(null);
                    handleWatchHistoryVideo(entry);
                  }}
                >
                  <Text style={[styles.historyActionSecondaryText, { color: C.yellow }]}>
                    🎬 Watch Video Now
                  </Text>
                </Pressable>
              )}
              <Pressable
                style={({ pressed }) => [
                  styles.confirmDoneBtn,
                  pressed && styles.ctaPressed,
                ]}
                onPress={() => setDownloadSuccessInfo(null)}
              >
                <Text style={styles.confirmDoneBtnText}>Done</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* Recent Drop Action Modal (Play for MP3 / View for Image) */}
      <Modal
        visible={Boolean(selectedHistoryItem)}
        transparent
        animationType="fade"
        onRequestClose={() => setSelectedHistoryItem(null)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.confirmModalCard}>
            <View style={styles.confirmMediaBox}>
              <PreviewImage
                {...getDisplayImageProps(selectedHistoryItem?.thumbnail)}
                fallback={MODE_ICONS[selectedHistoryItem?.ext] || MODE_ICONS.jpg}
                style={styles.confirmMediaThumb}
                resizeMode="cover"
              />
              <View style={styles.confirmMediaMeta}>
                <Text style={styles.confirmMediaTitle} numberOfLines={2}>
                  {selectedHistoryItem?.title}
                </Text>
                <View style={styles.confirmFormatTag}>
                  <Text style={styles.confirmFormatTagText}>
                    {selectedHistoryItem?.ext?.toUpperCase()} ·{' '}
                    {selectedHistoryItem?.at
                      ? new Date(selectedHistoryItem.at).toLocaleDateString([], {
                          month: 'short',
                          day: 'numeric',
                        })
                      : 'Saved'}
                  </Text>
                </View>
              </View>
            </View>

            <View style={{ gap: 8 }}>
              {selectedHistoryItem?.ext === 'mp3' && (
                <Pressable
                  style={({ pressed }) => [
                    styles.confirmDoneBtn,
                    pressed && styles.ctaPressed,
                  ]}
                  onPress={() => handlePlayHistoryItem(selectedHistoryItem)}
                >
                  <Text style={styles.confirmDoneBtnText}>▶ Play</Text>
                </Pressable>
              )}

              {isImageExtension(selectedHistoryItem?.ext) && (
                <Pressable
                  style={({ pressed }) => [
                    styles.confirmDoneBtn,
                    pressed && styles.ctaPressed,
                  ]}
                  onPress={() => handleViewHistoryImage(selectedHistoryItem)}
                >
                  <Text style={styles.confirmDoneBtnText}>🖼️ View</Text>
                </Pressable>
              )}

              {selectedHistoryItem?.ext === 'mp4' && (
                <Pressable
                  style={({ pressed }) => [
                    styles.confirmDoneBtn,
                    pressed && styles.ctaPressed,
                  ]}
                  onPress={() => handleWatchHistoryVideo(selectedHistoryItem)}
                >
                  <Text style={styles.confirmDoneBtnText}>🎬 Watch Video</Text>
                </Pressable>
              )}

              {!!selectedHistoryItem?.url && (
                <Pressable
                  style={styles.historyActionSecondaryBtn}
                  onPress={() => {
                    const item = selectedHistoryItem;
                    setSelectedHistoryItem(null);
                    setFormat(item.ext);
                    onUrlChange(item.url);
                  }}
                >
                  <Text style={styles.historyActionSecondaryText}>
                    📥 Re-download to Downloads
                  </Text>
                </Pressable>
              )}

              <Pressable
                style={styles.historyActionCancelBtn}
                onPress={() => setSelectedHistoryItem(null)}
              >
                <Text style={styles.historyActionCancelText}>Cancel</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {nativeDownloads && (
        <DownloadManagerModal
          visible={downloadManagerOpen}
          jobs={nativeJobs}
          concurrency={nativeConcurrency}
          error={nativeDownloadError}
          onClose={() => setDownloadManagerOpen(false)}
          onLimit={changeNativeConcurrency}
          onCommand={commandNativeDownload}
          onOpen={openNativeMedia}
          onClear={clearNativeDownloads}
        />
      )}

      {previewImages[previewImageIndex] && (
        <ImageViewerModal
          fullScreen
          imageItem={previewImages[previewImageIndex]}
          galleryItems={previewImages}
          onClose={() => setPreviewImageIndex(null)}
        />
      )}

      {/* In-App Image Viewer Modal */}
      <ImageViewerModal
        imageItem={viewingImageItem}
        galleryItems={viewingImageItem && !imageHistory.some((item) => item.id === viewingImageItem.id)
          ? [viewingImageItem, ...imageHistory] : imageHistory}
        onSelectGalleryItem={handleViewHistoryImage}
        onShare={handleShareLibraryItem}
        onDelete={handleDeleteLibraryItem}
        confirmDialog={dialog}
        onDismissConfirm={() => setDialog(null)}
        onClose={() => setViewingImageItem(null)}
      />

      {/* Media Library Modal (Audio, Video, Images) */}
      <MediaLibraryModal
        visible={Boolean(mediaLibTab)}
        initialTab={mediaLibTab || 'audio'}
        history={history}
        modeIcons={MODE_ICONS}
        audio={audio}
        onPlayAudio={(item, customQueue) => playTrackSmart(item, customQueue)}
        onPrevAudio={playPrevMp3}
        onNextAudio={playNextMp3}
        onOpenNowPlaying={(sec) => {
          setMediaLibTab(null);
          setNowPlayingSection(sec || 'player');
        }}
        onEnqueueAudio={(item) => {
          audio.enqueueTrack?.(item);
          showToast({ title: 'Added to queue', subtitle: item.title });
        }}
        onWatchVideo={(item) => {
          setMediaLibTab(null);
          handleWatchHistoryVideo(item);
        }}
        onViewImage={(item) => {
          setMediaLibTab(null);
          handleViewHistoryImage(item);
        }}
        onShareItem={handleShareLibraryItem}
        onDeleteItem={handleDeleteLibraryItem}
        confirmDialog={dialog}
        onDismissConfirm={() => setDialog(null)}
        onClose={() => setMediaLibTab(null)}
      />

      {/* Full Now Playing, Playing Queue, and Playlists Modal */}
      <NowPlayingModal
        visible={Boolean(nowPlayingSection)}
        initialSection={nowPlayingSection || 'player'}
        audio={audio}
        audioLibrary={mp3History}
        modeIcons={MODE_ICONS}
        onPlayTrack={(track, queueList) => playTrackSmart(track, queueList)}
        onPlayPlaylist={handlePlayPlaylist}
        onShareTrack={handleShareLibraryItem}
        onNotify={(opts) => showToast(opts)}
        onClose={() => setNowPlayingSection(null)}
      />

      {/* Duplicate Download Detection Modal */}
      <Modal
        visible={Boolean(duplicatePrompt)}
        transparent
        animationType="fade"
        onRequestClose={() => setDuplicatePrompt(null)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.confirmModalCard}>
            <View style={styles.confirmTopRow}>
              <View style={[styles.confirmCheckCircle, styles.confirmCheckCircleWarn]}>
                <Text style={[styles.confirmCheckIcon, { color: C.yellow }]}>!</Text>
              </View>
              <View style={[styles.confirmBadgePill, styles.confirmBadgePillWarn]}>
                <Text style={[styles.confirmBadgeText, styles.confirmBadgeTextWarn]}>
                  {duplicatePrompt?.source === 'queue'
                    ? 'ALREADY IN QUEUE'
                    : 'DUPLICATE DOWNLOAD DETECTED'}
                </Text>
              </View>
            </View>

            <View style={styles.confirmMediaBox}>
              <PreviewImage
                {...getDisplayImageProps(duplicatePrompt?.item?.thumbnail)}
                fallback={MODE_ICONS[duplicatePrompt?.item?.ext || duplicatePrompt?.item?.format] || MODE_ICONS.jpg}
                style={styles.confirmMediaThumb}
                resizeMode="cover"
              />
              <View style={styles.confirmMediaMeta}>
                <Text style={styles.confirmMediaTitle} numberOfLines={2}>
                  {duplicatePrompt?.item?.title || 'Media File'}
                </Text>
                <Text style={styles.confirmLocationHint}>
                  {duplicatePrompt?.source === 'queue'
                    ? 'This file is already waiting in your Download Queue.'
                    : duplicatePrompt?.item?.at
                    ? `Already downloaded on ${new Date(duplicatePrompt.item.at).toLocaleDateString([], {
                        month: 'short',
                        day: 'numeric',
                      })} at ${new Date(duplicatePrompt.item.at).toLocaleTimeString([], {
                        hour: 'numeric',
                        minute: '2-digit',
                        hour12: true,
                      })}`
                    : 'This media file has already been downloaded.'}
                </Text>
              </View>
            </View>

            <View style={{ gap: 8 }}>
              {duplicatePrompt?.source === 'history' &&
                duplicatePrompt?.item?.ext === 'mp3' && (
                  <Pressable
                    style={({ pressed }) => [
                      styles.confirmDoneBtn,
                      pressed && styles.ctaPressed,
                    ]}
                    onPress={() => {
                      const item = duplicatePrompt.item;
                      setDuplicatePrompt(null);
                      playTrackSmart(item);
                    }}
                  >
                    <Text style={styles.confirmDoneBtnText}>▶ Play Existing Audio</Text>
                  </Pressable>
                )}

              {duplicatePrompt?.source === 'history' &&
                duplicatePrompt?.item?.ext === 'mp4' && (
                  <Pressable
                    style={({ pressed }) => [
                      styles.confirmDoneBtn,
                      pressed && styles.ctaPressed,
                    ]}
                    onPress={() => {
                      const item = duplicatePrompt.item;
                      setDuplicatePrompt(null);
                      handleWatchHistoryVideo(item);
                    }}
                  >
                    <Text style={styles.confirmDoneBtnText}>🎬 Watch Existing Video</Text>
                  </Pressable>
                )}

              {duplicatePrompt?.source === 'history' &&
                isImageExtension(duplicatePrompt?.item?.ext) && (
                  <Pressable
                    style={({ pressed }) => [
                      styles.confirmDoneBtn,
                      pressed && styles.ctaPressed,
                    ]}
                    onPress={() => {
                      const item = duplicatePrompt.item;
                      setDuplicatePrompt(null);
                      handleViewHistoryImage(item);
                    }}
                  >
                    <Text style={styles.confirmDoneBtnText}>🖼️ View Existing Image</Text>
                  </Pressable>
                )}

              <Pressable
                style={styles.historyActionSecondaryBtn}
                onPress={() => {
                  const prompt = duplicatePrompt;
                  setDuplicatePrompt(null);
                  if (prompt?.action === 'queue') {
                    enqueueCurrentLink(prompt.priority || 'normal', true);
                  } else {
                    onDownload(prompt?.overrideIndices ?? null, true);
                  }
                }}
              >
                <Text style={styles.historyActionSecondaryText}>
                  📥 Download Anyway
                </Text>
              </Pressable>

              <Pressable
                style={styles.historyActionCancelBtn}
                onPress={() => setDuplicatePrompt(null)}
              >
                <Text style={styles.historyActionCancelText}>Cancel</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* In-App Video Player Modal */}
      <VideoPlayerModal
        videoItem={watchingVideoItem}
        loading={videoPlayerLoading}
        error={videoPlayerError}
        onDuration={handleVideoDuration}
        onShare={handleShareLibraryItem}
        onDelete={handleDeleteLibraryItem}
        confirmDialog={dialog}
        onDismissConfirm={() => setDialog(null)}
        onClose={() => {
          setWatchingVideoItem(null);
          setVideoPlayerLoading(false);
          setVideoPlayerError('');
        }}
      />

      <BentoDialogModal
        dialog={!settingsOpen && !mediaLibTab && !viewingImageItem && !watchingVideoItem ? dialog : null}
        onClose={() => setDialog(null)}
      />

      <BentoToast toast={toast} onDismiss={() => setToast(null)} />

      {/* Floating Settings FAB (Bottom Right - Reference Style) */}
      <Pressable
        style={({ pressed }) => [styles.floatingSettingsFab, pressed && styles.cardPressed]}
        onPress={handleOpenSettings}
        hitSlop={8}
      >
        <Text style={styles.floatingSettingsIcon}>⚙️</Text>
      </Pressable>
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <Main />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: C.bg,
  },
  contentList: {
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 40,
  },
  headerContainer: {
    marginBottom: 8,
  },

  /* ── BENTO WIDGET SECTION ── */
  bentoSection: {
    flexDirection: 'row',
    gap: 12,
    marginBottom: 16,
  },
  bentoLeft: {
    flex: 1.15,
  },
  bentoRight: {
    flex: 0.95,
    justifyContent: 'space-between',
  },

  /* Yellow Clock Hero Card */
  yellowHeroCard: {
    backgroundColor: C.yellowCard,
    borderRadius: 28,
    paddingVertical: 18,
    paddingHorizontal: 16,
    justifyContent: 'center',
    shadowColor: C.yellow,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.25,
    shadowRadius: 12,
    elevation: 4,
  },
  clockRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 6,
  },
  clockDigits: {
    color: C.textDark,
    fontSize: 40,
    fontWeight: '900',
    letterSpacing: -1.5,
    lineHeight: 44,
    fontVariant: ['tabular-nums'],
  },
  clockPeriodPill: {
    backgroundColor: 'rgba(18, 18, 20, 0.14)',
    borderRadius: 8,
    paddingHorizontal: 6,
    paddingVertical: 2,
    marginBottom: 4,
  },
  clockPeriodText: {
    color: C.textDark,
    fontSize: 12,
    fontWeight: '900',
    letterSpacing: 0.6,
  },
  heroMetaRow: {
    marginTop: 4,
  },
  heroMetaText: {
    color: 'rgba(18, 18, 20, 0.82)',
    fontSize: 12,
    fontWeight: '600',
    textTransform: 'lowercase',
  },
  heroBrandText: {
    color: 'rgba(18, 18, 20, 0.65)',
    fontSize: 10,
    fontWeight: '700',
    marginTop: 12,
    letterSpacing: 0.3,
  },

  /* Weather-style Mode Card */
  modeCard: {
    backgroundColor: C.surface,
    borderColor: C.border,
    borderWidth: 1,
    borderRadius: 24,
    padding: 14,
    marginTop: 12,
    flex: 1,
    justifyContent: 'center',
  },
  cardPressed: {
    opacity: 0.85,
    transform: [{ scale: 0.98 }],
  },
  modeIcon: {
    fontSize: 22,
    marginBottom: 4,
  },
  modeIconImg: {
    width: 40,
    height: 40,
    borderRadius: 12,
    marginBottom: 6,
    borderWidth: 1,
    borderColor: 'rgba(238, 162, 26, 0.25)',
  },
  inlineBadgeIcon: {
    width: 18,
    height: 18,
    borderRadius: 5,
    borderWidth: 0.5,
    borderColor: 'rgba(238, 162, 26, 0.35)',
  },
  inlineSmallIcon: {
    width: 15,
    height: 15,
    borderRadius: 4,
  },
  inlineHeaderIcon: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: 'rgba(238, 162, 26, 0.3)',
  },
  imagePreviewTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  modeTemp: {
    color: C.text,
    fontSize: 24,
    fontWeight: '800',
    letterSpacing: -0.5,
  },
  modeTitle: {
    color: C.yellow,
    fontSize: 13,
    fontWeight: '700',
    marginTop: 2,
  },
  modeSub: {
    color: C.textMuted,
    fontSize: 10,
    marginTop: 1,
  },

  /* 100% / Ready Status Pill */
  readyPillContainer: {
    marginTop: 10,
    alignItems: 'flex-start',
  },
  readyPill: {
    backgroundColor: C.surfaceElevated,
    borderColor: C.border,
    borderWidth: 1,
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  readyPillError: {
    backgroundColor: 'rgba(255, 69, 58, 0.14)',
    borderColor: C.dangerBorder,
  },
  readyPillText: {
    color: C.text,
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  readyPillTextError: {
    color: '#FF8A80',
  },

  /* Vertical Music Card (Right Column) */
  musicCard: {
    backgroundColor: C.surface,
    borderColor: C.border,
    borderWidth: 1,
    borderRadius: 26,
    padding: 12,
    flex: 1,
    justifyContent: 'space-between',
  },
  albumArtWrapper: {
    alignItems: 'center',
    marginBottom: 8,
  },
  albumArtImage: {
    width: '100%',
    aspectRatio: 1,
    borderRadius: 18,
    backgroundColor: '#1E1B26',
    borderColor: 'rgba(238, 162, 26, 0.25)',
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
    position: 'relative',
    overflow: 'hidden',
  },
  albumArtIcon: {
    fontSize: 32,
  },
  albumArtBadge: {
    position: 'absolute',
    top: 8,
    left: 8,
    backgroundColor: 'rgba(0,0,0,0.6)',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  albumArtBadgeText: {
    color: C.yellow,
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  albumArtBadgeRestricted: {
    backgroundColor: 'rgba(255, 69, 58, 0.25)',
    borderColor: 'rgba(255, 69, 58, 0.6)',
    borderWidth: 1,
  },
  albumArtBadgeTextRestricted: {
    color: C.danger,
  },
  musicMeta: {
    marginVertical: 4,
  },
  musicTitleText: {
    color: C.text,
    fontSize: 13,
    fontWeight: '700',
  },
  musicArtistText: {
    color: C.textMuted,
    fontSize: 11,
    marginTop: 1,
  },
  playerControlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    marginVertical: 6,
  },
  playerControlBtn: {
    padding: 4,
  },
  playerControlIcon: {
    color: C.textMuted,
    fontSize: 13,
  },
  playerPlayBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: C.yellow,
    justifyContent: 'center',
    alignItems: 'center',
  },
  playerPlayIcon: {
    color: C.textDark,
    fontSize: 11,
    fontWeight: '900',
    marginLeft: 1,
  },
  seekbarHitArea: {
    paddingVertical: 6,
    marginTop: 2,
  },
  seekbarTrack: {
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.08)',
    overflow: 'hidden',
  },
  seekbarFill: {
    height: 4,
    borderRadius: 2,
    backgroundColor: C.yellow,
  },
  seekbarTimeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 1,
  },
  seekbarTimeText: {
    color: C.textMuted,
    fontSize: 9,
    fontWeight: '700',
  },
  vizOverlay: {
    position: 'absolute',
    bottom: 8,
    right: 8,
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 2.5,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderRadius: 8,
  },
  vizBar: {
    width: 3,
    borderRadius: 1.5,
    backgroundColor: C.yellow,
  },

  /* Smart Launcher Pro tag */
  smartLauncherTag: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: C.surface,
    borderColor: C.border,
    borderWidth: 1,
    borderRadius: 16,
    paddingVertical: 8,
    paddingHorizontal: 10,
    marginTop: 10,
    gap: 6,
  },
  smartLauncherText: {
    color: C.textMuted,
    fontSize: 11,
    fontWeight: '600',
  },
  smartLauncherTagOffline: {
    borderColor: 'rgba(255, 69, 58, 0.45)',
    backgroundColor: '#1E1416',
  },

  /* ── INPUT & DOWNLOAD ACTIONS ── */
  actionSection: {
    marginBottom: 16,
  },
  inputContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: C.surface,
    borderColor: C.border,
    borderWidth: 1,
    borderRadius: 20,
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginBottom: 10,
  },
  inputIcon: {
    fontSize: 16,
    marginRight: 6,
  },
  inputField: {
    flex: 1,
    color: C.text,
    fontSize: 14,
    paddingVertical: 8,
  },
  clearInputBtn: {
    padding: 6,
    marginRight: 4,
  },
  clearInputText: {
    color: C.textMuted,
    fontSize: 13,
  },
  pastePill: {
    backgroundColor: C.yellow,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  pastePillText: {
    color: C.textDark,
    fontWeight: '800',
    fontSize: 12,
    letterSpacing: 0.3,
  },
  disabledBtn: {
    opacity: 0.5,
  },

  /* Auto-Detect Banner & Audio Extract Pill */
  autoDetectRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: 'rgba(238, 162, 26, 0.08)',
    borderColor: 'rgba(238, 162, 26, 0.28)',
    borderWidth: 1,
    borderRadius: 14,
    paddingVertical: 8,
    paddingHorizontal: 12,
    marginBottom: 10,
    marginTop: 2,
  },
  autoDetectBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  autoDetectDot: {
    color: C.yellow,
    fontSize: 9,
  },
  autoDetectText: {
    color: C.yellow,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.4,
    flexShrink: 1,
  },
  extractAudioBtn: {
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    borderColor: 'rgba(238, 162, 26, 0.35)',
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 5,
    paddingHorizontal: 10,
  },
  extractAudioBtnActive: {
    backgroundColor: C.yellow,
    borderColor: C.yellow,
  },
  extractAudioBtnText: {
    color: C.yellow,
    fontSize: 10,
    fontWeight: '700',
  },
  extractAudioBtnTextActive: {
    color: '#16161A',
    fontWeight: '800',
  },

  /* Format Options (Legacy fallback) */
  formatToggleRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 12,
  },
  formatOption: {
    flex: 1,
    borderRadius: 18,
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderWidth: 1,
    alignItems: 'center',
  },
  formatOptionActive: {
    backgroundColor: '#272016',
    borderColor: C.yellow,
  },
  formatOptionInactive: {
    backgroundColor: C.surface,
    borderColor: C.border,
  },
  formatOptionTitle: {
    color: C.text,
    fontSize: 14,
    fontWeight: '700',
  },
  formatOptionSub: {
    color: C.textMuted,
    fontSize: 11,
    marginTop: 2,
  },
  formatActiveTitle: {
    color: C.yellow,
  },
  formatActiveSub: {
    color: '#D4AB65',
  },

  /* Quality & Bitrate Selection */
  qualitySection: {
    marginTop: 8,
    marginBottom: 6,
  },
  qualitySectionHeader: {
    color: '#D4AB65',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    marginBottom: 8,
  },
  qualityRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 8,
  },
  qualityPill: {
    flex: 1,
    minWidth: 0,
    borderRadius: 14,
    paddingVertical: 10,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
  qualityPillActive: {
    backgroundColor: '#272016',
    borderColor: C.yellow,
  },
  qualityPillInactive: {
    backgroundColor: C.surfaceElevated,
    borderColor: 'rgba(255, 255, 255, 0.08)',
  },
  qualityPillTitle: {
    color: C.text,
    fontSize: 13,
    fontWeight: '800',
    textAlign: 'center',
  },
  qualityPillTitleActive: {
    color: C.yellow,
  },
  qualityPillSub: {
    color: C.textMuted,
    fontSize: 10,
    fontWeight: '600',
    marginTop: 2,
    textAlign: 'center',
  },
  qualityPillSubActive: {
    color: '#D4AB65',
  },

  /* TikTok & Photo Slideshow Picker (SnapTik Style) */
  slidePickerSection: {
    backgroundColor: 'rgba(0, 0, 0, 0.28)',
    borderColor: 'rgba(238, 162, 26, 0.25)',
    borderWidth: 1,
    borderRadius: 16,
    padding: 10,
    marginTop: 4,
    marginBottom: 10,
  },
  carouselHeroContainer: {
    width: '100%',
    height: 220,
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: '#0A0A0C',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.1)',
    position: 'relative',
    marginBottom: 8,
  },
  carouselHeroImg: {
    width: '100%',
    height: '100%',
  },
  carouselHeroBadge: {
    position: 'absolute',
    top: 10,
    right: 10,
    backgroundColor: 'rgba(0, 0, 0, 0.75)',
    borderColor: 'rgba(238, 162, 26, 0.4)',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  carouselHeroBadgeText: {
    color: C.yellow,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  heroNavRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
    paddingHorizontal: 2,
  },
  heroNavBtn: {
    backgroundColor: C.surfaceElevated,
    borderColor: 'rgba(255, 255, 255, 0.12)',
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 6,
    paddingHorizontal: 12,
  },
  heroNavBtnDisabled: {
    opacity: 0.35,
    borderColor: 'rgba(255, 255, 255, 0.05)',
  },
  heroNavBtnText: {
    color: C.text,
    fontSize: 11,
    fontWeight: '700',
  },
  heroNavBtnTextDisabled: {
    color: C.textMuted,
  },
  heroNavCenter: {
    backgroundColor: 'rgba(238, 162, 26, 0.12)',
    borderColor: 'rgba(238, 162, 26, 0.3)',
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 4,
    paddingHorizontal: 10,
  },
  heroNavCenterText: {
    color: C.yellow,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  slidePickerHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  slideCounterPill: {
    backgroundColor: 'rgba(238, 162, 26, 0.15)',
    borderColor: 'rgba(238, 162, 26, 0.35)',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  slideCounterPillText: {
    color: C.yellow,
    fontSize: 10,
    fontWeight: '800',
  },
  slideScrollContent: {
    paddingVertical: 2,
    paddingHorizontal: 2,
  },
  slideCard: {
    width: 66,
    height: 84,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: 'rgba(255, 255, 255, 0.12)',
    overflow: 'hidden',
    position: 'relative',
    backgroundColor: '#1B1822',
  },
  slideCardActive: {
    borderColor: C.yellow,
    shadowColor: C.yellow,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.45,
    shadowRadius: 6,
    elevation: 4,
    transform: [{ scale: 1.03 }],
  },
  slideCardImg: {
    width: '100%',
    height: '100%',
  },
  slideBadge: {
    position: 'absolute',
    bottom: 4,
    right: 4,
    backgroundColor: 'rgba(0, 0, 0, 0.75)',
    borderRadius: 6,
    paddingHorizontal: 5,
    paddingVertical: 1.5,
  },
  slideBadgeActive: {
    backgroundColor: C.yellow,
  },
  slideBadgeText: {
    color: '#E5E5E5',
    fontSize: 9,
    fontWeight: '800',
  },
  slideBadgeTextActive: {
    color: C.textDark,
  },
  slideHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  videoFormatSwitchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  selectAllBtn: {
    backgroundColor: 'rgba(238, 162, 26, 0.2)',
    borderColor: C.yellow,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  selectAllBtnText: {
    color: C.yellow,
    fontSize: 10,
    fontWeight: '800',
  },
  carouselSelectPill: {
    position: 'absolute',
    top: 10,
    left: 10,
    backgroundColor: 'rgba(0, 0, 0, 0.78)',
    borderColor: 'rgba(255, 255, 255, 0.25)',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  carouselSelectPillActive: {
    backgroundColor: C.yellow,
    borderColor: C.yellow,
  },
  carouselSelectPillText: {
    color: C.text,
    fontSize: 11,
    fontWeight: '800',
  },
  carouselSelectPillTextActive: {
    color: C.textDark,
  },
  carouselDotsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 12,
    gap: 6,
    marginBottom: 8,
  },
  carouselDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: 'rgba(255, 255, 255, 0.22)',
  },
  carouselDotActive: {
    width: 16,
    backgroundColor: C.yellow,
  },
  heroNavCenterSelected: {
    backgroundColor: 'rgba(238, 162, 26, 0.22)',
    borderColor: C.yellow,
  },
  slideCardChecked: {
    borderColor: 'rgba(238, 162, 26, 0.55)',
  },
  slideCheckBadge: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: 'rgba(0, 0, 0, 0.65)',
    borderWidth: 1.5,
    borderColor: 'rgba(255, 255, 255, 0.5)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  slideCheckBadgeActive: {
    backgroundColor: C.yellow,
    borderColor: C.yellow,
  },
  slideCheckText: {
    color: '#FFF',
    fontSize: 10,
    fontWeight: '900',
  },
  slideCheckTextActive: {
    color: C.textDark,
  },
  imagePreviewTitle: {
    color: C.text,
    fontSize: 13,
    fontWeight: '800',
  },
  imagesFoundText: {
    color: C.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  heroBottomCaption: {
    position: 'absolute',
    bottom: 10,
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  heroBottomCaptionText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
    paddingHorizontal: 12,
    paddingVertical: 3,
    borderRadius: 10,
    overflow: 'hidden',
  },
  heroEdgeArrow: {
    position: 'absolute',
    top: '50%',
    marginTop: -16,
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(18, 18, 20, 0.78)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.22)',
    justifyContent: 'center',
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.45,
    shadowRadius: 4,
    elevation: 4,
  },
  heroEdgeArrowLeft: {
    left: 10,
  },
  heroEdgeArrowRight: {
    right: 10,
  },
  heroEdgeArrowText: {
    color: '#FFFFFF',
    fontSize: 20,
    fontWeight: '700',
    textAlign: 'center',
    includeFontPadding: false,
    marginTop: -2,
  },
  carouselPagerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 18,
    marginTop: 2,
    marginBottom: 10,
  },
  carouselPagerArrowBtn: {
    paddingHorizontal: 10,
    paddingVertical: 2,
  },
  carouselPagerArrowText: {
    color: C.text,
    fontSize: 18,
    fontWeight: '700',
  },
  carouselPagerCountText: {
    color: C.textMuted,
    fontSize: 13,
    fontWeight: '700',
  },
  slideThumbWrapper: {
    alignItems: 'center',
    gap: 4,
  },
  slideThumbLabel: {
    color: C.textMuted,
    fontSize: 10,
    fontWeight: '600',
  },
  slideThumbLabelActive: {
    color: C.text,
    fontWeight: '800',
  },
  slideCheckBadgeGreen: {
    backgroundColor: '#16A34A',
    borderColor: '#FFFFFF',
  },
  slideCheckGreenText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '900',
  },
  selectionSummaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 10,
    paddingTop: 6,
    paddingHorizontal: 2,
  },
  selectionSummaryText: {
    color: C.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  selectionSummaryAction: {
    color: C.yellow,
    fontSize: 12,
    fontWeight: '800',
  },
  carouselActionsStack: {
    gap: 8,
  },
  verifyConfirmBtnFull: {
    width: '100%',
    backgroundColor: C.yellow,
    borderRadius: 16,
    paddingVertical: 14,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  carouselSecondaryActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  downloadAllBtn: {
    backgroundColor: 'rgba(238, 162, 26, 0.16)',
    borderColor: C.yellow,
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 13,
    justifyContent: 'center',
    alignItems: 'center',
  },
  downloadAllBtnText: {
    color: C.yellow,
    fontSize: 13,
    fontWeight: '800',
  },
  highQualityBanner: {
    backgroundColor: 'rgba(238, 162, 26, 0.1)',
    borderColor: 'rgba(238, 162, 26, 0.28)',
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 8,
    paddingHorizontal: 12,
    alignItems: 'center',
    marginTop: 2,
  },
  highQualityBannerText: {
    color: C.yellow,
    fontSize: 11,
    fontWeight: '700',
  },
  watermarkFreePill: {
    backgroundColor: 'rgba(52, 199, 89, 0.14)',
    borderColor: 'rgba(52, 199, 89, 0.45)',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  watermarkFreePillText: {
    color: '#4CD964',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.2,
  },
  wmUnavailableBanner: {
    backgroundColor: 'rgba(238, 162, 26, 0.08)',
    borderColor: 'rgba(238, 162, 26, 0.28)',
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 8,
    paddingHorizontal: 12,
    marginTop: 6,
  },
  wmUnavailableText: {
    color: C.textMuted,
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
  },
  wmQualityFootnote: {
    color: C.textMuted,
    fontSize: 11,
    fontWeight: '600',
    textAlign: 'center',
    marginTop: 8,
  },
  retryBtn: {
    backgroundColor: 'rgba(255, 69, 58, 0.2)',
    borderColor: C.danger,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  retryBtnText: {
    color: '#FF8A80',
    fontSize: 11,
    fontWeight: '800',
  },
  bgDownloadHint: {
    color: C.textMuted,
    fontSize: 10,
    fontWeight: '600',
    flex: 1,
  },
  activeDownloadFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 8,
    gap: 8,
  },
  pauseBtn: {
    backgroundColor: 'rgba(238, 162, 26, 0.16)',
    borderColor: C.yellow,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  pauseBtnText: {
    color: C.yellow,
    fontSize: 11,
    fontWeight: '800',
  },
  pausedCard: {
    backgroundColor: C.surfaceElevated,
    borderColor: 'rgba(238, 162, 26, 0.35)',
    borderWidth: 1,
    borderRadius: 16,
    padding: 12,
    marginTop: 10,
    gap: 8,
  },
  pausedCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  pausedBadgeText: {
    color: C.yellow,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  pausedPercentText: {
    color: C.textMuted,
    fontSize: 11,
    fontWeight: '700',
  },
  pausedTitleText: {
    color: C.text,
    fontSize: 13,
    fontWeight: '700',
  },
  pausedActionsRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 2,
  },
  resumeDownloadBtn: {
    flex: 1,
    backgroundColor: C.yellow,
    borderRadius: 12,
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  resumeDownloadBtnText: {
    color: C.textDark,
    fontSize: 12,
    fontWeight: '800',
  },
  cancelPausedBtn: {
    backgroundColor: C.surface,
    borderColor: C.borderLight,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    justifyContent: 'center',
    alignItems: 'center',
  },
  cancelPausedBtnText: {
    color: C.textMuted,
    fontSize: 12,
    fontWeight: '700',
  },
  activeQueueCaption: {
    color: C.text,
    fontSize: 11,
    fontWeight: '700',
    marginTop: 8,
  },
  cancelActiveBtn: {
    backgroundColor: 'rgba(255, 69, 58, 0.16)',
    borderColor: C.danger,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  cancelActiveBtnText: {
    color: '#FF8A80',
    fontSize: 11,
    fontWeight: '800',
  },
  queueCard: {
    backgroundColor: C.surfaceElevated,
    borderColor: C.borderLight,
    borderWidth: 1,
    borderRadius: 16,
    padding: 12,
    marginTop: 10,
    gap: 8,
  },
  queueHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  queueHeaderTitle: {
    color: C.yellow,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  queueClearText: {
    color: C.danger,
    fontSize: 11,
    fontWeight: '700',
  },
  queueItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: C.surface,
    borderColor: C.border,
    borderWidth: 1,
    borderRadius: 12,
    padding: 8,
  },
  queueIndexPill: {
    backgroundColor: 'rgba(238, 162, 26, 0.16)',
    borderRadius: 8,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  queueIndexText: {
    color: C.yellow,
    fontSize: 10,
    fontWeight: '800',
  },
  queueItemMeta: {
    flex: 1,
  },
  queueItemTitle: {
    color: C.text,
    fontSize: 12,
    fontWeight: '700',
  },
  queueItemSub: {
    color: C.textMuted,
    fontSize: 10,
    marginTop: 1,
  },
  queueItemActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  queueActionBtn: {
    width: 24,
    height: 24,
    borderRadius: 8,
    backgroundColor: C.surfaceElevated,
    borderColor: C.borderLight,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  queuePriorityText: {
    color: C.yellow,
    fontSize: 11,
    fontWeight: '800',
  },
  queueActionText: {
    color: C.text,
    fontSize: 10,
    fontWeight: '800',
  },
  queueRemoveBtn: {
    backgroundColor: 'rgba(255, 69, 58, 0.14)',
    borderColor: 'rgba(255, 69, 58, 0.45)',
  },
  queueRemoveText: {
    color: '#FF8A80',
    fontSize: 10,
    fontWeight: '800',
  },
  mediaLibSection: {
    marginBottom: 18,
  },
  mediaLibHeader: {
    color: C.text,
    fontSize: 15,
    fontWeight: '800',
    marginBottom: 10,
    letterSpacing: 0.2,
  },
  mediaLibRow: {
    flexDirection: 'row',
    gap: 8,
  },
  mediaLibCard: {
    flex: 1,
    borderRadius: 18,
    borderWidth: 1,
    paddingVertical: 14,
    paddingHorizontal: 10,
    alignItems: 'center',
    gap: 5,
  },
  mediaLibCardAudio: {
    backgroundColor: 'rgba(138, 92, 246, 0.12)',
    borderColor: 'rgba(138, 92, 246, 0.32)',
  },
  mediaLibCardVideo: {
    backgroundColor: 'rgba(56, 139, 253, 0.12)',
    borderColor: 'rgba(56, 139, 253, 0.32)',
  },
  mediaLibCardImages: {
    backgroundColor: 'rgba(48, 209, 88, 0.12)',
    borderColor: 'rgba(48, 209, 88, 0.32)',
  },
  mediaLibIcon: {
    width: 30,
    height: 30,
    borderRadius: 9,
    marginBottom: 2,
  },
  mediaLibTitle: {
    color: C.text,
    fontSize: 13,
    fontWeight: '800',
  },
  mediaLibCount: {
    color: C.textMuted,
    fontSize: 11,
    fontWeight: '600',
  },
  musicQueueHint: {
    color: C.yellow,
    fontSize: 9,
    fontWeight: '800',
  },
  musicBentoSection: {
    marginBottom: 18,
  },
  musicBentoHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 2,
  },
  musicBentoLink: {
    color: C.yellow,
    fontSize: 12,
    fontWeight: '800',
    marginBottom: 8,
  },
  musicBentoScroll: {
    gap: 10,
    paddingRight: 8,
  },
  recentPlayCard: {
    width: 118,
    backgroundColor: C.surface,
    borderColor: C.border,
    borderWidth: 1,
    borderRadius: 16,
    padding: 8,
    gap: 4,
  },
  playlistBentoCard: {
    width: 124,
    backgroundColor: C.surface,
    borderColor: 'rgba(238, 162, 26, 0.25)',
    borderWidth: 1,
    borderRadius: 16,
    padding: 8,
    gap: 4,
  },
  recentPlayCardActive: {
    borderColor: C.yellow,
    backgroundColor: 'rgba(238, 162, 26, 0.1)',
  },
  recentPlayThumb: {
    width: '100%',
    height: 82,
    borderRadius: 11,
    backgroundColor: C.surfaceAlt,
  },
  recentPlayTitle: {
    color: C.text,
    fontSize: 12,
    fontWeight: '700',
  },
  recentPlaySub: {
    color: C.textMuted,
    fontSize: 10,
    fontWeight: '600',
  },
  emptyPlaylistBanner: {
    backgroundColor: C.surface,
    borderColor: 'rgba(238, 162, 26, 0.25)',
    borderWidth: 1,
    borderRadius: 16,
    padding: 14,
    gap: 3,
  },
  emptyPlaylistTitle: {
    color: C.yellow,
    fontSize: 13,
    fontWeight: '800',
  },
  emptyPlaylistSub: {
    color: C.textMuted,
    fontSize: 11,
  },
  confirmModalCard: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: C.surface,
    borderColor: 'rgba(238, 162, 26, 0.35)',
    borderWidth: 1,
    borderRadius: 26,
    padding: 20,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 14 },
    shadowOpacity: 0.65,
    shadowRadius: 24,
    elevation: 14,
  },
  confirmTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 14,
  },
  confirmCheckCircle: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: 'rgba(48, 209, 88, 0.18)',
    borderWidth: 1.5,
    borderColor: C.success,
    justifyContent: 'center',
    alignItems: 'center',
  },
  confirmCheckCircleWarn: {
    backgroundColor: 'rgba(238, 162, 26, 0.18)',
    borderColor: C.yellow,
  },
  confirmCheckIcon: {
    color: C.success,
    fontSize: 15,
    fontWeight: '900',
  },
  confirmBadgePill: {
    backgroundColor: 'rgba(48, 209, 88, 0.12)',
    borderColor: 'rgba(48, 209, 88, 0.35)',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  confirmBadgePillWarn: {
    backgroundColor: 'rgba(238, 162, 26, 0.14)',
    borderColor: 'rgba(238, 162, 26, 0.4)',
  },
  confirmBadgeText: {
    color: C.success,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  confirmBadgeTextWarn: {
    color: C.yellow,
  },
  confirmMediaBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: C.surfaceElevated,
    borderColor: C.border,
    borderWidth: 1,
    borderRadius: 18,
    padding: 12,
    marginBottom: 12,
  },
  confirmMediaThumb: {
    width: 52,
    height: 52,
    borderRadius: 12,
    backgroundColor: '#121214',
    borderWidth: 1,
    borderColor: 'rgba(238, 162, 26, 0.25)',
  },
  confirmMediaMeta: {
    flex: 1,
    gap: 6,
  },
  confirmMediaTitle: {
    color: C.text,
    fontSize: 14,
    fontWeight: '700',
    lineHeight: 19,
  },
  confirmFormatTag: {
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(238, 162, 26, 0.14)',
    borderColor: 'rgba(238, 162, 26, 0.3)',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  confirmFormatTagText: {
    color: C.yellow,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  confirmLocationBox: {
    backgroundColor: 'rgba(0, 0, 0, 0.28)',
    borderColor: C.border,
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
    marginBottom: 16,
    gap: 4,
  },
  confirmLocationTitle: {
    color: C.text,
    fontSize: 12,
    fontWeight: '700',
  },
  confirmLocationHint: {
    color: C.textMuted,
    fontSize: 11,
    lineHeight: 16,
  },
  confirmNowPlayingHint: {
    color: C.yellow,
    fontSize: 11,
    fontWeight: '700',
    marginTop: 4,
  },
  confirmDoneBtn: {
    width: '100%',
    backgroundColor: C.yellow,
    borderRadius: 16,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmDoneBtnText: {
    color: C.textDark,
    fontSize: 14,
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  historyActionSecondaryBtn: {
    width: '100%',
    backgroundColor: C.surfaceElevated,
    borderColor: C.borderLight,
    borderWidth: 1,
    borderRadius: 16,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  historyActionSecondaryText: {
    color: C.text,
    fontSize: 13,
    fontWeight: '700',
  },
  historyActionCancelBtn: {
    width: '100%',
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  historyActionCancelText: {
    color: C.textMuted,
    fontSize: 13,
    fontWeight: '600',
  },
  imageViewerCard: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: C.surface,
    borderColor: 'rgba(238, 162, 26, 0.35)',
    borderWidth: 1,
    borderRadius: 26,
    padding: 16,
  },
  imageViewerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
    gap: 10,
  },
  imageViewerTitle: {
    flex: 1,
    color: C.text,
    fontSize: 14,
    fontWeight: '700',
  },
  imageViewerCloseBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: C.surfaceElevated,
    justifyContent: 'center',
    alignItems: 'center',
  },
  imageViewerCloseText: {
    color: C.textMuted,
    fontSize: 13,
    fontWeight: '800',
  },
  imageViewerImg: {
    width: '100%',
    height: 360,
    borderRadius: 16,
    backgroundColor: '#0A0A0C',
  },

  /* Analyzing Banner */
  analyzingCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: C.surface,
    borderColor: 'rgba(238, 162, 26, 0.3)',
    borderWidth: 1,
    borderRadius: 18,
    padding: 14,
    marginBottom: 12,
  },
  analyzingIcon: {
    fontSize: 22,
  },
  analyzingDetails: {
    flex: 1,
  },
  analyzingTitle: {
    color: C.text,
    fontSize: 14,
    fontWeight: '700',
  },
  analyzingSub: {
    color: C.textMuted,
    fontSize: 11,
    marginTop: 2,
  },

  /* Restricted Content Card (Matches user reference) */
  restrictedCard: {
    backgroundColor: C.surface,
    borderColor: 'rgba(255, 255, 255, 0.08)',
    borderWidth: 1,
    borderRadius: 20,
    padding: 18,
    marginBottom: 12,
  },
  restrictedHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
  },
  restrictedBrandText: {
    color: C.yellow,
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  restrictedWifiIcon: {
    fontSize: 14,
  },
  restrictedCenterCol: {
    alignItems: 'center',
    paddingHorizontal: 8,
    marginBottom: 18,
  },
  restrictedLockBadge: {
    width: 44,
    height: 44,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: C.yellow,
    backgroundColor: 'rgba(238, 162, 26, 0.12)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  lockVector: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  lockShackle: {
    width: 12,
    height: 10,
    borderTopLeftRadius: 6,
    borderTopRightRadius: 6,
    borderWidth: 2,
    borderColor: C.yellow,
    borderBottomWidth: 0,
    marginBottom: -1,
  },
  lockBody: {
    width: 17,
    height: 12,
    backgroundColor: C.yellow,
    borderRadius: 3,
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 1,
  },
  lockKeyholeDot: {
    width: 3,
    height: 3,
    borderRadius: 1.5,
    backgroundColor: C.surface,
  },
  lockKeyholeBar: {
    width: 1.5,
    height: 3,
    backgroundColor: C.surface,
    marginTop: 0.5,
  },
  restrictedTitle: {
    color: C.text,
    fontSize: 18,
    fontWeight: '700',
    textAlign: 'center',
    marginBottom: 8,
  },
  restrictedDescription: {
    color: C.textMuted,
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
    paddingHorizontal: 10,
  },
  restrictedActionBtn: {
    backgroundColor: C.surfaceElevated,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.08)',
  },
  restrictedActionBtnPressed: {
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    transform: [{ scale: 0.99 }],
  },
  restrictedActionBtnText: {
    color: C.yellow,
    fontSize: 15,
    fontWeight: '700',
    letterSpacing: 0.2,
  },

  /* Verification Card */
  verifyCard: {
    backgroundColor: C.surface,
    borderColor: 'rgba(238, 162, 26, 0.45)',
    borderWidth: 1.5,
    borderRadius: 22,
    padding: 16,
    marginBottom: 12,
    shadowColor: C.yellow,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 10,
    elevation: 3,
  },
  verifyBadgeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 6,
    marginBottom: 12,
  },
  verifyStatusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(48, 209, 88, 0.15)',
    borderColor: 'rgba(48, 209, 88, 0.3)',
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  verifyStatusDot: {
    color: C.success,
    fontSize: 8,
  },
  verifyStatusText: {
    color: C.success,
    fontSize: 10,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  verifyFormatPill: {
    backgroundColor: C.surfaceElevated,
    borderColor: C.border,
    borderWidth: 1,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 12,
    maxWidth: '100%',
    flexShrink: 1,
  },
  verifyFormatPillText: {
    color: C.yellow,
    fontSize: 11,
    fontWeight: '700',
    flexShrink: 1,
  },
  verifyContentRow: {
    flexDirection: 'row',
    gap: 12,
    alignItems: 'center',
    marginBottom: 12,
  },
  verifyThumbnail: {
    width: 72,
    height: 72,
    borderRadius: 14,
    backgroundColor: '#1E1B26',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
  },
  verifyThumbFallback: {
    width: 72,
    height: 72,
    borderRadius: 14,
    backgroundColor: '#1E1B26',
    justifyContent: 'center',
    alignItems: 'center',
  },
  verifyThumbIcon: {
    fontSize: 28,
  },
  verifyMetaCol: {
    flex: 1,
  },
  verifyTitle: {
    color: C.text,
    fontSize: 14,
    fontWeight: '800',
    lineHeight: 18,
  },
  verifyAuthor: {
    color: C.textMuted,
    fontSize: 12,
    marginTop: 4,
  },
  verifyPromptBanner: {
    backgroundColor: 'rgba(238, 162, 26, 0.08)',
    borderColor: 'rgba(238, 162, 26, 0.2)',
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 8,
    paddingHorizontal: 12,
    marginBottom: 12,
  },
  verifyPromptText: {
    color: C.yellow,
    fontSize: 11,
    fontWeight: '600',
    textAlign: 'center',
    lineHeight: 15,
  },
  verifyActionRow: {
    flexDirection: 'row',
    gap: 10,
  },
  verifyConfirmBtn: {
    flex: 1.6,
    backgroundColor: C.yellow,
    borderRadius: 16,
    paddingVertical: 14,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: C.yellow,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 8,
    elevation: 3,
  },
  verifyConfirmBtnText: {
    color: C.textDark,
    fontWeight: '900',
    fontSize: 14,
    letterSpacing: 0.3,
    textAlign: 'center',
  },
  verifyCancelBtn: {
    flex: 1,
    backgroundColor: C.surfaceElevated,
    borderColor: C.border,
    borderWidth: 1,
    borderRadius: 16,
    paddingVertical: 14,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  verifyCancelBtnFull: {
    width: '100%',
    backgroundColor: C.surfaceElevated,
    borderColor: C.border,
    borderWidth: 1,
    borderRadius: 16,
    paddingVertical: 13,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  verifyCancelBtnText: {
    color: C.textMuted,
    fontWeight: '700',
    fontSize: 13,
  },

  /* Main CTA Download Button */
  ctaButton: {
    backgroundColor: C.yellow,
    borderRadius: 22,
    paddingVertical: 16,
    alignItems: 'center',
    shadowColor: C.yellow,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.35,
    shadowRadius: 10,
    elevation: 4,
  },
  ctaPressed: {
    backgroundColor: C.yellowDark,
    transform: [{ scale: 0.99 }],
  },
  ctaDisabled: {
    opacity: 0.65,
  },
  ctaButtonText: {
    color: C.textDark,
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: 0.3,
  },

  /* Progress Bar & Active Download Card */
  activeProgressCard: {
    backgroundColor: C.surfaceElevated,
    borderColor: C.border,
    borderWidth: 1,
    borderRadius: 16,
    padding: 12,
    marginTop: 10,
  },
  activeProgressHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    marginBottom: 8,
  },
  activeProgressTitle: {
    color: C.text,
    fontSize: 13,
    fontWeight: '800',
  },
  activeProgressSub: {
    color: C.textMuted,
    fontSize: 11,
    fontWeight: '600',
    marginTop: 1,
  },
  activeProgressPct: {
    color: C.yellow,
    fontSize: 15,
    fontWeight: '900',
  },
  activeProgressMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginTop: 6,
  },
  activeProgressStatusText: {
    color: C.text,
    fontSize: 11,
    fontWeight: '700',
    flex: 1,
  },
  activeProgressStatsText: {
    color: C.yellow,
    fontSize: 11,
    fontWeight: '700',
  },
  downloadBarTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: C.surface,
    borderColor: C.border,
    borderWidth: 1,
    marginTop: 10,
    overflow: 'hidden',
  },
  downloadBarFill: {
    height: 6,
    backgroundColor: C.yellow,
    borderRadius: 3,
  },

  /* Error Box */
  errorBox: {
    backgroundColor: C.dangerBg,
    borderColor: C.dangerBorder,
    borderWidth: 1,
    borderRadius: 16,
    padding: 12,
    marginTop: 10,
    gap: 10,
  },
  errorBoxWarning: {
    backgroundColor: 'rgba(238, 162, 26, 0.08)',
    borderColor: 'rgba(238, 162, 26, 0.35)',
  },
  errorHeaderRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  errorIcon: {
    fontSize: 16,
    marginTop: 1,
  },
  errorTitleText: {
    color: '#FF8A80',
    fontSize: 13,
    fontWeight: '800',
    marginBottom: 2,
  },
  errorTitleTextWarn: {
    color: C.text,
  },
  errorText: {
    color: C.textMuted,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
  },
  retryFullBtn: {
    backgroundColor: C.yellow,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  retryFullBtnText: {
    color: C.textDark,
    fontSize: 13,
    fontWeight: '800',
  },

  /* ── SUPPORTED APPS ICON DOCK (ONLY OFFICIAL ICONS) ── */
  platformDockWrapper: {
    alignItems: 'center',
    marginBottom: 16,
  },
  platformDockContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 34,
    backgroundColor: 'rgba(23, 23, 27, 0.85)',
    borderColor: C.borderLight,
    borderWidth: 1,
    borderRadius: 22,
    paddingVertical: 9,
    paddingHorizontal: 16,
    width: '100%',
  },
  platformIconBtn: {
    width: 34,
    height: 34,
    backgroundColor: 'transparent',
    justifyContent: 'center',
    alignItems: 'center',
  },
  platformIconBtnPressed: {
    transform: [{ scale: 0.9 }],
    opacity: 0.75,
  },
  platformIconImage: {
    width: '100%',
    height: '100%',
  },

  /* ── HISTORY LIST ── */
  historyHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  historyTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  sectionTitle: {
    color: C.text,
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  historyCountBadge: {
    backgroundColor: C.surfaceElevated,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: C.border,
  },
  historyCountText: {
    color: C.yellow,
    fontSize: 11,
    fontWeight: '800',
  },
  clearText: {
    color: C.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },

  historyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: C.surface,
    borderColor: C.border,
    borderWidth: 1,
    borderRadius: 18,
    padding: 12,
    marginBottom: 8,
    gap: 12,
  },
  badgeContainer: {
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 5,
    justifyContent: 'center',
    alignItems: 'center',
  },
  badgeAudio: {
    backgroundColor: C.yellow,
  },
  badgeVideo: {
    backgroundColor: '#273444',
  },
  badgeImage: {
    backgroundColor: 'rgba(230, 0, 35, 0.22)',
    borderColor: 'rgba(230, 0, 35, 0.4)',
    borderWidth: 1,
  },
  badgeText: {
    fontSize: 10,
    fontWeight: '900',
  },
  badgeTextDark: {
    color: C.textDark,
  },
  badgeTextLight: {
    color: '#82B1FF',
  },
  badgeTextImage: {
    color: '#FF6B8B',
  },
  rowDetails: {
    flex: 1,
  },
  rowTitle: {
    color: C.text,
    fontSize: 13,
    fontWeight: '600',
  },
  rowMeta: {
    color: C.textMuted,
    fontSize: 11,
    marginTop: 2,
  },
  deleteRowBtn: {
    padding: 6,
  },
  deleteRowText: {
    color: C.textMuted,
    fontSize: 13,
    fontWeight: '700',
  },

  /* Empty state */
  emptyContainer: {
    paddingVertical: 28,
    alignItems: 'center',
  },
  emptyIcon: {
    fontSize: 32,
    marginBottom: 6,
  },
  emptyTitle: {
    color: C.text,
    fontSize: 14,
    fontWeight: '700',
  },
  emptySub: {
    color: C.textMuted,
    fontSize: 12,
    textAlign: 'center',
    marginTop: 2,
    maxWidth: 240,
  },

  /* ── SERVER STATUS INDICATOR ── */
  serverStatusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  dotOnline: {
    backgroundColor: C.success,
  },
  dotOffline: {
    backgroundColor: C.danger,
  },
  dotChecking: {
    backgroundColor: C.yellow,
  },

  /* ── MODAL STYLES ── */
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.8)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalCard: {
    backgroundColor: C.surface,
    borderColor: C.borderLight,
    borderWidth: 1,
    borderRadius: 26,
    padding: 22,
    width: '100%',
    maxWidth: 380,
  },
  modalHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  modalTitle: {
    color: C.text,
    fontSize: 18,
    fontWeight: '800',
  },
  modalDesc: {
    color: C.textMuted,
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 16,
  },
  modalInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 16,
  },
  modalInput: {
    flex: 1,
    backgroundColor: C.bg,
    borderColor: C.border,
    borderWidth: 1,
    borderRadius: 14,
    color: C.text,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 14,
  },
  modalPasteBtn: {
    backgroundColor: C.yellow,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  modalPasteBtnText: {
    color: C.textDark,
    fontWeight: '800',
    fontSize: 12,
  },
  modalBottomRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: 8,
    paddingHorizontal: 6,
  },
  modalAutoText: {
    color: C.yellow,
    fontSize: 12,
    fontWeight: '700',
  },
  modalActions: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 12,
  },
  modalBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 14,
    alignItems: 'center',
  },
  modalBtnPrimary: {
    backgroundColor: C.yellow,
  },
  modalBtnPrimaryText: {
    color: C.textDark,
    fontWeight: '800',
    fontSize: 14,
  },
  modalBtnSecondary: {
    backgroundColor: C.surfaceElevated,
    borderColor: C.border,
    borderWidth: 1,
  },
  modalBtnSecondaryText: {
    color: C.text,
    fontWeight: '700',
    fontSize: 13,
  },
  /* Folder Destination Section */
  modalFolderBox: {
    backgroundColor: C.bg,
    borderColor: C.border,
    borderWidth: 1,
    borderRadius: 16,
    padding: 12,
    marginBottom: 16,
  },
  modalFolderHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  modalFolderTitle: {
    color: C.text,
    fontSize: 13,
    fontWeight: '700',
  },
  folderBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 8,
  },
  folderBadgeActive: {
    backgroundColor: 'rgba(52, 199, 89, 0.2)',
  },
  folderBadgeDefault: {
    backgroundColor: 'rgba(238, 162, 26, 0.2)',
  },
  folderBadgeText: {
    color: C.yellow,
    fontSize: 10,
    fontWeight: '800',
  },
  modalFolderSub: {
    color: C.textMuted,
    fontSize: 11,
    lineHeight: 15,
    marginBottom: 10,
  },
  modalFolderActionRow: {
    flexDirection: 'row',
    gap: 8,
  },
  folderActionBtn: {
    flex: 1,
    backgroundColor: C.surfaceElevated,
    borderColor: C.borderLight,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 8,
    alignItems: 'center',
  },
  folderActionBtnText: {
    color: C.text,
    fontSize: 12,
    fontWeight: '700',
  },
  folderResetBtn: {
    backgroundColor: 'rgba(255, 69, 58, 0.15)',
    borderColor: 'rgba(255, 69, 58, 0.3)',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  folderResetBtnText: {
    color: '#FF453A',
    fontSize: 12,
    fontWeight: '700',
  },
  modalClose: {
    alignItems: 'center',
    paddingVertical: 6,
  },
  modalCloseText: {
    color: C.textMuted,
    fontSize: 12,
  },
  floatingSettingsFab: {
    position: 'absolute',
    bottom: 24,
    right: 20,
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: C.surfaceElevated,
    borderColor: C.borderLight,
    borderWidth: 1.5,
    justifyContent: 'center',
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 6,
    elevation: 6,
  },
  floatingSettingsIcon: {
    fontSize: 20,
  },
});
