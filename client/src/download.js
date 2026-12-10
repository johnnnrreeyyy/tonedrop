import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import { DownloadTask, File as TransferFile } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';
import { findHealthyApiUrl, getApiUrl } from '../config';
import { loadActiveDownload, saveActiveDownload } from './backgroundDownload';
import { getWebUrl, hasImageSignature, IMAGE_MIME_TYPES, isImageExtension } from './imageMedia';
import { formatGallerySaveError, writeToGallery } from './gallerySave';

let activeDownloadTask = null;
let pauseRequested = false;
let cancelRequested = false;

export function resetPauseFlag() {
  pauseRequested = false;
  cancelRequested = false;
}

export async function cancelActiveDownload() {
  cancelRequested = true;
  const existing = (await loadActiveDownload()) || {};
  const fileUri = existing?.savable?.fileUri;

  if (existing?.jobId) {
    Promise.resolve(existing.apiBase || getApiUrl())
      .then((baseUrl) =>
        fetch(`${baseUrl}/api/cancel/${existing.jobId}`, {
          method: 'POST',
          headers: tunnelHeaders,
        })
      )
      .catch(() => {});
  }

  if (activeDownloadTask && Platform.OS !== 'web') {
    try {
      if (activeDownloadTask.cancel) activeDownloadTask.cancel();
      else await activeDownloadTask.pauseAsync();
    } catch {}
    activeDownloadTask = null;
  }

  if (fileUri) {
    await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => {});
  }
  await saveActiveDownload(null);
}

export async function pauseActiveDownload(progressValue = 0) {
  pauseRequested = true;
  const existing = (await loadActiveDownload()) || {};
  let savable = existing.savable || null;

  if (activeDownloadTask && Platform.OS !== 'web') {
    try {
      const pauseRes = await activeDownloadTask.pauseAsync();
      if (pauseRes) savable = pauseRes;
      else savable = activeDownloadTask.savable();
    } catch {
      try {
        savable = activeDownloadTask.savable();
      } catch {}
    }
  }

  const pausedSnapshot = {
    ...existing,
    status: 'paused',
    progress: progressValue,
    savable,
  };
  await saveActiveDownload(pausedSnapshot);
  return pausedSnapshot;
}

const SAF_KEY = '@tonedrop_saf_download_dir_uri';

const safeName = (s) =>
  String(s || '')
    .replace(/[^\p{L}\p{N}\- _.]+/gu, '')
    .trim()
    .slice(0, 80) || 'tonedrop';

const cleanBaseName = (s) => {
  let name = safeName(s);
  name = name.replace(/\.(mp3|mp4|m4a|webm|wav|ogg)$/i, '').trim();
  return name || 'tonedrop-download';
};

// Android's MimeTypeMap.getFileExtensionFromUrl returns "" for spaces or non-ASCII characters.
const safeFileSlug = (s) =>
  String(s || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 72) || 'tonedrop';

// Headers for localtunnel & reverse proxies
const tunnelHeaders = {
  'Bypass-Tunnel-Reminder': 'true',
  'bypass-tunnel-reminder': 'true',
};

// ── ANDROID DIRECT DOWNLOAD FOLDER MANAGEMENT (SAF) ──────────────────────────
export async function getSavedDownloadFolder() {
  try {
    return await AsyncStorage.getItem(SAF_KEY);
  } catch {
    return null;
  }
}

export async function setSavedDownloadFolder(dirUri) {
  try {
    if (!dirUri) {
      await AsyncStorage.removeItem(SAF_KEY);
    } else {
      await AsyncStorage.setItem(SAF_KEY, dirUri);
    }
  } catch {}
}

export async function requestDownloadFolderPermission() {
  if (Platform.OS !== 'android') return null;
  try {
    const saf = FileSystem.StorageAccessFramework;
    if (!saf) return null;
    const initial = saf.getUriForDirectoryInRoot('Download');
    const perm = await saf.requestDirectoryPermissionsAsync(initial || null);
    if (perm && perm.granted && perm.directoryUri) {
      await setSavedDownloadFolder(perm.directoryUri);
      return perm.directoryUri;
    }
  } catch (err) {
    console.warn('requestDownloadFolderPermission error:', err);
  }
  return null;
}

// ── YOUTUBE & PLATFORM RESTRICTION CLASSIFIER ────────────────────────────────
export function getPlatformName(url, rawText) {
  const s = `${url || ''} ${rawText || ''}`.toLowerCase();
  if (s.includes('facebook') || s.includes('fb.watch') || s.includes('fb.com') || s.includes('fb.me')) return 'Facebook';
  if (s.includes('instagram') || s.includes('instagr.am')) return 'Instagram';
  if (s.includes('tiktok')) return 'TikTok';
  if (s.includes('twitter') || s.includes('x.com')) return 'X (Twitter)';
  if (s.includes('youtube') || s.includes('youtu.be')) return 'YouTube';
  return 'The platform';
}

export function classifyRestriction(rawText, url = '') {
  const str = String(rawText || '').toLowerCase();
  if (!str) return null;
  const platform = getPlatformName(url, rawText);

  // 1. Age-restricted videos
  if (
    str.includes('confirm your age') ||
    str.includes('age-restricted') ||
    str.includes('inappropriate for some users') ||
    str.includes('requires age verification')
  ) {
    return {
      restricted: true,
      type: 'age_restricted',
      title: 'Restricted Content',
      subtitle: 'Age-Restricted Content',
      message: `This content is age-restricted and unavailable for downloading due to ${platform} policies.`,
    };
  }

  // 2. Private content
  if (
    str.includes('private video') ||
    str.includes('private post') ||
    str.includes('granted access') ||
    str.includes('this is a private video')
  ) {
    return {
      restricted: true,
      type: 'private',
      title: 'Restricted Content',
      subtitle: 'Private Content',
      message: `This content is private and accessible only to authorized viewers on ${platform}.`,
    };
  }

  // 3. Members-only videos / content
  if (
    str.includes('members-only') ||
    str.includes('members only') ||
    str.includes('join this channel') ||
    str.includes('channel\'s members')
  ) {
    return {
      restricted: true,
      type: 'members_only',
      title: 'Restricted Content',
      subtitle: 'Members-Only Content',
      message: `This content is exclusively available to members or group members on ${platform}.`,
    };
  }

  // 4. Region-restricted videos
  if (
    str.includes('available in your country') ||
    str.includes('not available in your location') ||
    str.includes('region-restricted') ||
    str.includes('blocked in your country') ||
    str.includes('georestricted')
  ) {
    return {
      restricted: true,
      type: 'region_restricted',
      title: 'Restricted Content',
      subtitle: 'Region-Restricted',
      message: `This content is unavailable in certain countries due to ${platform} licensing or legal restrictions.`,
    };
  }

  // 5. Copyright restrictions
  if (
    str.includes('copyright grounds') ||
    str.includes('copyright claim') ||
    str.includes('copyright restriction') ||
    str.includes('blocked it on copyright') ||
    str.includes('copyright')
  ) {
    return {
      restricted: true,
      type: 'copyright',
      title: 'Restricted Content',
      subtitle: 'Copyright Restricted',
      message: `This content is restricted because of copyright ownership or licensing agreements on ${platform}.`,
    };
  }

  // 6. Deleted / Removed / Community Guidelines
  if (
    str.includes('removed by the uploader') ||
    str.includes('terms of service') ||
    str.includes('community guidelines') ||
    str.includes('video unavailable') ||
    str.includes('post unavailable') ||
    str.includes('no longer available') ||
    str.includes('video has been removed')
  ) {
    return {
      restricted: true,
      type: 'deleted',
      title: 'Restricted Content',
      subtitle: 'Content Unavailable',
      message: `This post or media has been removed by the creator or ${platform}.`,
    };
  }

  // 7. Bot detection / Automated requests block
  if (
    str.includes('not a bot') ||
    str.includes('bot detection') ||
    str.includes('automated access') ||
    str.includes('too many requests') ||
    str.includes('use --cookies') ||
    str.includes('http error 429')
  ) {
    return {
      restricted: true,
      type: 'bot_detection',
      title: 'Restricted Content',
      subtitle: 'Access Blocked',
      message: `${platform} blocked automated access or requires an account login to view this post. Try another link.`,
    };
  }

  // 8. DRM protected
  if (str.includes('drm protected') || str.includes('protected by drm') || str.includes('drm')) {
    return {
      restricted: true,
      type: 'drm',
      title: 'Restricted Content',
      subtitle: 'DRM-Protected Content',
      message: 'This media is protected against unauthorized copying or downloading by DRM.',
    };
  }

  // 9. Restricted Mode
  if (str.includes('restricted mode')) {
    return {
      restricted: true,
      type: 'restricted_mode',
      title: 'Restricted Content',
      subtitle: 'Restricted Mode Filter',
      message: `This content is unavailable because it is filtered under platform Restricted Mode policies.`,
    };
  }

  // 10. General sign-in required or policy restricted
  if (str.includes('sign in') || str.includes('login required') || str.includes('log in') || str.includes('restricted')) {
    return {
      restricted: true,
      type: 'sign_in_required',
      title: 'Restricted Content',
      subtitle: 'Login Required',
      message: `This post requires account sign-in or has privacy/access restrictions on ${platform}.`,
    };
  }

  return null;
}

async function fetchWithApiFailover(path, init = {}) {
  const baseUrl = await getApiUrl();
  try {
    const res = await fetch(`${baseUrl}${path}`, init);
    return { res, baseUrl };
  } catch (err) {
    if (err?.name === 'AbortError' || init?.signal?.aborted || typeof findHealthyApiUrl !== 'function') {
      throw err;
    }
    const nextBaseUrl = await findHealthyApiUrl({ forceRefresh: true }).catch(() => null);
    if (!nextBaseUrl || nextBaseUrl === baseUrl) {
      throw err;
    }
    const res = await fetch(`${nextBaseUrl}${path}`, init);
    return { res, baseUrl: nextBaseUrl };
  }
}

// ── FAST METADATA PREVIEW (ytmp3 style instant video info) ───────────────────
export async function fetchVideoInfo(link, { signal } = {}) {
  try {
    const { res } = await fetchWithApiFailover('/api/info', {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...tunnelHeaders,
      },
      body: JSON.stringify({ url: link }),
    });

    const data = await res.json();
    if (res.ok && data.ok) return data;
    if (data.restricted) {
      return {
        ok: false,
        restricted: true,
        restriction: data.restriction || {
          title: 'Restricted Content',
          message: `This media is restricted or unavailable for downloading due to ${getPlatformName(link)} policies.`,
        },
      };
    }
    if (data.error) return { ok: false, error: data.error };
  } catch (err) {
    if (err?.name === 'AbortError') return { aborted: true };
  }
  return null;
}

export async function fetchFileSizePreview(link, meta = null, { signal } = {}) {
  try {
    const { res } = await fetchWithApiFailover('/api/filesize', {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...tunnelHeaders,
      },
      body: JSON.stringify({
        url: link,
        isImage: Boolean(meta?.isImage),
        images: Array.isArray(meta?.images) ? meta.images : undefined,
      }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.ok) return data;
    }
  } catch (err) {
    if (err?.name === 'AbortError') return null;
  }
  return null;
}

// ── ASYNCHRONOUS INITIALIZE & PROGRESS POLLING (ytmp3 architecture) ───────────
// Never blocks the HTTP connection. Eliminates 502/504 proxy timeouts completely!
export async function pollConversionJob(jobId, link, onProgress, apiBase) {
  const baseUrl = apiBase || await getApiUrl();
  const startTime = Date.now();
  const MAX_POLL_TIME = 15 * 60 * 1000; // 15 min timeout for long/4K videos
  let consecutiveErrors = 0;
  let consecutive404s = 0;

  while (Date.now() - startTime < MAX_POLL_TIME) {
    if (cancelRequested) {
      const err = new Error('Download cancelled.');
      err.cancelled = true;
      throw err;
    }
    if (pauseRequested) {
      const err = new Error('Download paused.');
      err.paused = true;
      throw err;
    }

    try {
      const pollRes = await fetch(`${baseUrl}/api/progress/${jobId}`, {
        headers: {
          'Accept': 'application/json',
          ...tunnelHeaders,
        },
      });

      if (pollRes.status === 404) {
        consecutive404s++;
        if (consecutive404s >= 3) {
          throw new Error('Download job expired or was not found on the server. Please try again.');
        }
        await new Promise((r) => setTimeout(r, 700));
        continue;
      }
      consecutive404s = 0;

      if (!pollRes.ok) {
        consecutiveErrors++;
        if (consecutiveErrors >= 10) {
          throw new Error(`Server status check failed (${pollRes.status}). Please try again.`);
        }
        await new Promise((r) => setTimeout(r, Math.min(3000, 800 + consecutiveErrors * 300)));
        continue;
      }

      consecutiveErrors = 0;
      const job = await pollRes.json().catch(() => ({}));

      if (job.status === 'completed') {
        if (onProgress) {
          onProgress({
            progress: 1,
            stage: 'done',
            title: job.title,
            speed: null,
            eta: null,
            downloadedBytes: job.downloadedBytes || null,
            totalBytes: job.totalBytes || null,
          });
        }
        return {
          id: job.id,
          apiBase: baseUrl,
          title: job.title,
          ext: job.ext,
          fileSize: job.fileSize || job.totalBytes || null,
          hasVideo: job.hasVideo ?? null,
          hasAudio: job.hasAudio ?? null,
        };
      }

      if (job.status === 'cancelled') {
        const err = new Error('Download cancelled.');
        err.cancelled = true;
        throw err;
      }
      if (job.status === 'failed') {
        const err = new Error(job.error || 'Conversion failed on server.');
        const restriction = job.restriction || classifyRestriction(job.error, link);
        if (job.restricted || restriction) {
          err.restricted = true;
          err.restriction = restriction || {
            title: job.restrictionTitle || 'Restricted Content',
            message: job.error || 'This video is restricted or unavailable for downloading due to platform policies.',
          };
        }
        throw err;
      }

      if (onProgress && typeof job.progress === 'number') {
        onProgress({
          progress: job.progress / 100,
          stage: job.stage || 'downloading',
          title: job.title,
          speed: job.speed || null,
          eta: job.eta ?? null,
          downloadedBytes: job.downloadedBytes || null,
          totalBytes: job.totalBytes || null,
        });
      }
    } catch (err) {
      if (err.restricted || err.cancelled || err.paused) {
        throw err;
      }
      const msg = String(err?.message || '').toLowerCase();
      const isTransient =
        msg.includes('network') ||
        msg.includes('fetch') ||
        msg.includes('timeout') ||
        msg.includes('aborted') ||
        msg.includes('connection');
      if (!isTransient) {
        throw err;
      }
      consecutiveErrors++;
      if (consecutiveErrors >= 10) {
        throw new Error('Lost connection to the server while processing. Please check your internet and try again.');
      }
    }

    await new Promise((r) => setTimeout(r, 700));
  }

  throw new Error('Conversion timed out on the server.');
}

export async function prepare(link, format, onProgress, quality, selectedImageUrl, imageIndex, directMediaUrl = null, mediaTitle = null) {
  pauseRequested = false;
  cancelRequested = false;
  let baseUrl = await getApiUrl();

  // 1. Initiate the conversion job (responds in < 50ms)
  let res;
  try {
    const attempt = await fetchWithApiFailover('/api/convert', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...tunnelHeaders,
      },
      body: JSON.stringify({
        url: link,
        format,
        quality,
        selectedImageUrl,
        imageIndex,
        ...(directMediaUrl ? { directMediaUrl } : {}),
        ...(mediaTitle ? { mediaTitle } : {}),
        background: Platform.OS !== 'web',
      }),
    });
    res = attempt.res;
    baseUrl = attempt.baseUrl;
  } catch (err) {
    throw new Error(`Could not connect to backend server at ${baseUrl}. Ensure the server is running.`);
  }

  const initData = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(initData.error || `Server error (${res.status})`);
    const restriction = initData.restriction || classifyRestriction(initData.error, link);
    if (initData.restricted || restriction) {
      err.restricted = true;
      err.restriction = restriction || {
        title: 'Restricted Content',
        message: 'This video is restricted or unavailable for downloading due to platform policies.',
      };
    }
    throw err;
  }

  // Persist job metadata so if app is backgrounded/suspended, it can resume polling
  await saveActiveDownload({
    stage: 'preparing',
    jobId: initData.id,
    apiBase: baseUrl,
    url: link,
    format,
    quality,
    imageIndex,
    title: initData.title,
    ext: initData.ext,
  });

  // If already in server cache, it's instant!
  if (initData.status === 'completed') {
    if (onProgress) onProgress({ progress: 1, stage: 'cached', title: initData.title });
    return {
      id: initData.id,
      apiBase: baseUrl,
      title: initData.title,
      ext: initData.ext,
      fileSize: initData.fileSize || null,
    };
  }

  return await pollConversionJob(initData.id, link, onProgress, baseUrl);
}

function decodeBase64AsciiPrefix(b64) {
  if (!b64) return '';
  try {
    if (typeof atob === 'function') {
      return atob(b64);
    }
  } catch {}
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  let buf = 0;
  let bits = 0;
  for (let i = 0; i < b64.length; i++) {
    const idx = chars.indexOf(b64[i]);
    if (idx === -1) continue;
    buf = (buf << 6) | idx;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((buf >> bits) & 0xff);
    }
  }
  return out;
}

function getHeader(headers, name) {
  if (!headers) return '';
  if (typeof headers.get === 'function') return headers.get(name) || '';
  const key = Object.keys(headers).find((key) => key.toLowerCase() === name);
  return key ? String(headers[key]) : '';
}

async function verifyLocalDownloadedFile(uri, ext, expectedBytes = 0, headers = null) {
  if (!uri || Platform.OS === 'web') return;

  const contentType = getHeader(headers, 'content-type').split(';')[0].trim().toLowerCase();
  if (contentType.includes('text/html') || contentType.includes('application/json')) {
    throw new Error('Server returned an unexpected response instead of the media file.');
  }

  const isImage = isImageExtension(ext);
  const info = await FileSystem.getInfoAsync(uri);
  if (!info?.exists || typeof info.size !== 'number' || info.size < (isImage ? 20 : 1024)) {
    throw new Error('Downloaded file is empty or incomplete.');
  }

  const rangeTotal = getHeader(headers, 'content-range').match(/\/(\d+)$/)?.[1];
  const headerBytes = Number(rangeTotal || getHeader(headers, 'content-length')) || 0;
  const requiredBytes = Math.max(Number(expectedBytes || 0), Number(headerBytes || 0));
  if (requiredBytes > 0 && (isImage ? info.size !== requiredBytes : info.size < requiredBytes)) {
    throw new Error(`Incomplete download (${info.size} of ${requiredBytes} bytes transferred).`);
  }

  if (isImage) {
    if (headers && contentType !== IMAGE_MIME_TYPES[ext]) throw new Error('Unexpected image MIME type.');
    const read = (position) => FileSystem.readAsStringAsync(uri, {
      encoding: FileSystem.EncodingType.Base64, position, length: 16,
    }).then(decodeBase64AsciiPrefix);
    const [head, tail] = await Promise.all([read(0), read(info.size - 16)]);
    if (!hasImageSignature(ext, head, tail, info.size)) throw new Error('Downloaded image is incomplete or corrupt.');
  }

  if (ext === 'mp4') {
    try {
      const b64 = await FileSystem.readAsStringAsync(uri, {
        encoding: FileSystem.EncodingType.Base64,
        position: 0,
        length: 16,
      });
      const head = decodeBase64AsciiPrefix(b64);
      if (head.trimStart().toLowerCase().startsWith('<!doc') || head.trimStart().toLowerCase().startsWith('<html')) {
        throw new Error('Downloaded file is invalid HTML instead of an MP4 video.');
      }
      const boxType = head.slice(4, 8);
      if (boxType && !['ftyp', 'moov', 'wide', 'free', 'mdat'].includes(boxType)) {
        throw new Error('Downloaded file does not have a valid MP4 container header.');
      }
    } catch (hdrErr) {
      if (hdrErr?.message?.includes('MP4') || hdrErr?.message?.includes('HTML')) {
        throw hdrErr;
      }
    }
  }
}

// ── DOWNLOAD FILE FROM SERVER TO DEVICE ───────────────────────────────────────
function createTransferTask(url, fileUri, options, onProgress, resumeData) {
  if (Platform.OS !== 'ios') return FileSystem.createDownloadResumable(url, fileUri, options, onProgress, resumeData);
  const settings = {
    headers: options.headers,
    sessionType: 'background',
    onProgress: (event) => onProgress?.({ totalBytesWritten: event.bytesWritten, totalBytesExpectedToWrite: event.totalBytes }),
  };
  const task = resumeData
    ? DownloadTask.fromSavable({ url, fileUri, resumeData, isDirectory: false }, settings)
    : TransferFile.createDownloadTask(url, new TransferFile(fileUri), settings);
  const result = async (operation) => {
    try {
      const file = await operation();
      return file ? { uri: file.uri, status: 200 } : null;
    } finally {
      if (task.state !== 'paused') task.release();
    }
  };
  return {
    downloadAsync: () => result(() => task.downloadAsync()),
    resumeAsync: () => result(() => task.resumeAsync()),
    pauseAsync: async () => {
      await task.pauseAsync();
      const snapshot = task.savable();
      task.release();
      return { url, fileUri, options, resumeData: snapshot.resumeData };
    },
    cancel: () => task.cancel(),
    savable: () => ({ url, fileUri, options, resumeData }),
  };
}

export async function downloadToDevice({ id, title, ext, fileSize, apiBase }, onProgress) {
  const baseUrl = apiBase || await getApiUrl();
  const fileUrl = `${baseUrl}/api/file/${id}`;

  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      let downloadUrl = fileUrl;
      if (isImageExtension(ext)) {
        const response = await fetch(fileUrl, { headers: tunnelHeaders });
        const mimeType = getHeader(response.headers, 'content-type').split(';')[0].trim().toLowerCase();
        if (response.status !== 200 || mimeType !== IMAGE_MIME_TYPES[ext]) throw new Error('Image transfer failed.');
        const blob = await response.blob();
        const expectedSize = Number(fileSize || response.headers.get('content-length'));
        const toAscii = (buffer) => String.fromCharCode(...new Uint8Array(buffer));
        const head = toAscii(await blob.slice(0, 16).arrayBuffer());
        const tail = toAscii(await blob.slice(-16).arrayBuffer());
        if ((expectedSize && blob.size !== expectedSize) || !hasImageSignature(ext, head, tail, blob.size)) {
          throw new Error('Downloaded image is incomplete or corrupt.');
        }
        downloadUrl = URL.createObjectURL(blob);
      }
      const a = document.createElement('a');
      a.href = downloadUrl;
      a.download = `${cleanBaseName(title)}.${ext}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      if (downloadUrl !== fileUrl) setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
      onProgress?.(1);
      return fileUrl;
    }
  }

  const directory = Platform.OS === 'ios' ? `${FileSystem.documentDirectory}tonedrop-transfers/` : FileSystem.cacheDirectory;
  if (Platform.OS === 'ios') await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
  const safeExt = String(ext || '').toLowerCase();
  const target = `${directory}${safeFileSlug(cleanBaseName(title))}-${id.slice(0, 8)}.${safeExt}`;

  // Delete any stale partial file from a previous attempt
  await FileSystem.deleteAsync(target, { idempotent: true }).catch(() => {});

  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (cancelRequested) {
      const err = new Error('Download cancelled.');
      err.cancelled = true;
      throw err;
    }
    if (pauseRequested) {
      const err = new Error('Download paused.');
      err.paused = true;
      throw err;
    }

    const transferStart = Date.now();
    let lastReportAt = 0;

    const task = createTransferTask(
      fileUrl,
      target,
      {
        headers: tunnelHeaders,
        sessionType: FileSystem.FileSystemSessionType?.BACKGROUND,
      },
      (p) => {
        if (p.totalBytesExpectedToWrite > 0 && onProgress) {
          const now = Date.now();
          const fraction = p.totalBytesWritten / p.totalBytesExpectedToWrite;
          if (now - lastReportAt >= 200 || fraction >= 1) {
            lastReportAt = now;
            const elapsedSec = Math.max(0.2, (now - transferStart) / 1000);
            const speedBytes = p.totalBytesWritten / elapsedSec;
            const etaSec =
              speedBytes > 0
                ? Math.max(0, Math.round((p.totalBytesExpectedToWrite - p.totalBytesWritten) / speedBytes))
                : null;
            onProgress(fraction, {
              speedBytes,
              etaSec,
              downloadedBytes: p.totalBytesWritten,
              totalBytes: p.totalBytesExpectedToWrite,
            });
          }
        }
      }
    );
    activeDownloadTask = task;

    // Persist savable download snapshot for background / pause-resume
    try {
      const savable = task.savable();
      await saveActiveDownload({
        ...await loadActiveDownload(),
        stage: 'downloading',
        status: 'active',
        jobId: id,
        apiBase: baseUrl,
        title,
        ext,
        fileSize,
        savable,
      });
    } catch {}

    try {
      const result = await task.downloadAsync();
      activeDownloadTask = null;

      if (cancelRequested) {
        await FileSystem.deleteAsync(target, { idempotent: true }).catch(() => {});
        const err = new Error('Download cancelled.');
        err.cancelled = true;
        throw err;
      }

      if (pauseRequested) {
        const err = new Error('Download paused.');
        err.paused = true;
        throw err;
      }

      if (result && (result.status === 200 || result.status === 206)) {
        await verifyLocalDownloadedFile(result.uri, ext, fileSize, result.headers);
        return result.uri;
      }
      lastErr = new Error(`File transfer failed (HTTP ${result?.status || 'unknown'}).`);
    } catch (err) {
      activeDownloadTask = null;
      if (err?.cancelled || err?.paused) throw err;
      lastErr = err;
    }

    if (attempt < 2) {
      await FileSystem.deleteAsync(target, { idempotent: true }).catch(() => {});
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  await FileSystem.deleteAsync(target, { idempotent: true }).catch(() => {});
  throw lastErr || new Error('The download failed. Please try again.');
}

const TIKTOK_IMAGE_HOST_RE =
  /(?:^|\.)(?:tiktokcdn(?:-us|-eu|-sg|-in)?\.com|tiktokcdn\.net|tiktokv\.com|byteoversea\.com|ibytedtos\.com|byteimg\.com|tikwm\.com)$/i;

/** Direct mobile fallback for TikTok photo CDN URLs when server host cannot reach TikTok CDN. */
export async function downloadDirectTikTokImage(imageUrl, title, onProgress) {
  if (Platform.OS === 'web') throw new Error('Direct TikTok image download requires mobile.');
  const validUrl = getWebUrl(imageUrl);
  if (!validUrl || !TIKTOK_IMAGE_HOST_RE.test(new URL(validUrl).hostname)) {
    throw new Error('Invalid TikTok image URL.');
  }

  const stamp = Date.now().toString(36);
  const slug = safeFileSlug(cleanBaseName(title));
  const tempTarget = `${FileSystem.cacheDirectory}${slug}-${stamp}.tmp`;
  let finalTarget = null;
  await FileSystem.deleteAsync(tempTarget, { idempotent: true }).catch(() => {});

  const transferStart = Date.now();
  let lastReportAt = 0;
  try {
    const task = FileSystem.createDownloadResumable(
      validUrl,
      tempTarget,
      {
        headers: {
          Referer: 'https://www.tiktok.com/',
          Accept: 'image/jpeg,image/png,image/webp,image/gif',
        },
      },
      (p) => {
        if (p.totalBytesExpectedToWrite > 0 && onProgress) {
          const now = Date.now();
          const fraction = p.totalBytesWritten / p.totalBytesExpectedToWrite;
          if (now - lastReportAt >= 150 || fraction >= 1) {
            lastReportAt = now;
            const elapsedSec = Math.max(0.2, (now - transferStart) / 1000);
            const speedBytes = p.totalBytesWritten / elapsedSec;
            const etaSec =
              speedBytes > 0
                ? Math.max(0, Math.round((p.totalBytesExpectedToWrite - p.totalBytesWritten) / speedBytes))
                : null;
            onProgress(fraction, {
              speedBytes,
              etaSec,
              downloadedBytes: p.totalBytesWritten,
              totalBytes: p.totalBytesExpectedToWrite,
            });
          }
        }
      }
    );
    activeDownloadTask = task;
    const result = await task.downloadAsync();
    activeDownloadTask = null;

    if (!result || result.status !== 200) {
      throw new Error(`TikTok image download failed (HTTP ${result?.status || 'unknown'}).`);
    }

    const contentType = getHeader(result.headers, 'content-type').split(';')[0].trim().toLowerCase();
    const mimeType = contentType === 'image/apng' ? 'image/png' : contentType;
    const ext =
      mimeType === 'image/png'
        ? 'png'
        : mimeType === 'image/webp'
        ? 'webp'
        : mimeType === 'image/gif'
        ? 'gif'
        : mimeType === 'image/jpeg'
        ? 'jpg'
        : null;
    if (!ext) {
      throw new Error('TikTok returned an unsupported image format.');
    }

    finalTarget = `${FileSystem.cacheDirectory}${slug}-${stamp}.${ext}`;
    await FileSystem.deleteAsync(finalTarget, { idempotent: true }).catch(() => {});
    await FileSystem.moveAsync({ from: result.uri, to: finalTarget });
    await verifyLocalDownloadedFile(finalTarget, ext, 0, result.headers);
    const stat = await FileSystem.getInfoAsync(finalTarget);

    return {
      id: `tt-direct-${stamp}`,
      title: cleanBaseName(title),
      ext,
      fileSize: stat?.size || null,
      localUri: finalTarget,
    };
  } catch (err) {
    activeDownloadTask = null;
    await FileSystem.deleteAsync(tempTarget, { idempotent: true }).catch(() => {});
    if (finalTarget) await FileSystem.deleteAsync(finalTarget, { idempotent: true }).catch(() => {});
    throw err;
  }
}

const INSTAGRAM_CDN_HOST_RE = /(?:^|\.)(?:cdninstagram\.com|fbcdn\.net)$/i;

/** Direct mobile fallback for Instagram photo or MP4 CDN URLs when server IP is blocked by Instagram. */
export async function downloadDirectInstagramMedia(mediaUrl, format, title, onProgress) {
  if (Platform.OS === 'web') throw new Error('Direct Instagram download requires mobile.');
  const validUrl = getWebUrl(mediaUrl);
  if (!validUrl || !INSTAGRAM_CDN_HOST_RE.test(new URL(validUrl).hostname)) {
    throw new Error('Invalid Instagram media URL.');
  }
  const isVideo = format === 'mp4';
  if (!isVideo && format !== 'jpg' && format !== 'png' && format !== 'image') {
    throw new Error('Direct mobile fallback only supports Instagram photos and MP4 videos.');
  }

  const stamp = Date.now().toString(36);
  const slug = safeFileSlug(cleanBaseName(title));
  const tempTarget = `${FileSystem.cacheDirectory}${slug}-${stamp}.tmp`;
  let finalTarget = null;
  await FileSystem.deleteAsync(tempTarget, { idempotent: true }).catch(() => {});

  const transferStart = Date.now();
  let lastReportAt = 0;
  try {
    const task = FileSystem.createDownloadResumable(
      validUrl,
      tempTarget,
      {
        headers: {
          Referer: 'https://www.instagram.com/',
          Accept: isVideo ? 'video/mp4,*/*' : 'image/jpeg,image/png,image/webp,image/gif',
        },
      },
      (p) => {
        if (p.totalBytesExpectedToWrite > 0 && onProgress) {
          const now = Date.now();
          const fraction = p.totalBytesWritten / p.totalBytesExpectedToWrite;
          if (now - lastReportAt >= 150 || fraction >= 1) {
            lastReportAt = now;
            const elapsedSec = Math.max(0.2, (now - transferStart) / 1000);
            const speedBytes = p.totalBytesWritten / elapsedSec;
            const etaSec =
              speedBytes > 0
                ? Math.max(0, Math.round((p.totalBytesExpectedToWrite - p.totalBytesWritten) / speedBytes))
                : null;
            onProgress(fraction, {
              speedBytes,
              etaSec,
              downloadedBytes: p.totalBytesWritten,
              totalBytes: p.totalBytesExpectedToWrite,
            });
          }
        }
      }
    );
    activeDownloadTask = task;
    const result = await task.downloadAsync();
    activeDownloadTask = null;

    if (!result || result.status !== 200) {
      throw new Error(`Instagram media download failed (HTTP ${result?.status || 'unknown'}).`);
    }

    const contentType = getHeader(result.headers, 'content-type').split(';')[0].trim().toLowerCase();
    const mimeType = contentType === 'image/apng' ? 'image/png' : contentType;
    let ext;
    if (isVideo) {
      if (mimeType && !mimeType.includes('video') && !mimeType.includes('octet-stream')) {
        throw new Error('Instagram returned an unexpected response instead of a video.');
      }
      ext = 'mp4';
    } else {
      ext =
        mimeType === 'image/png'
          ? 'png'
          : mimeType === 'image/webp'
          ? 'webp'
          : mimeType === 'image/gif'
          ? 'gif'
          : mimeType === 'image/jpeg' || !mimeType
          ? 'jpg'
          : null;
      if (!ext) {
        throw new Error('Instagram returned an unsupported image format.');
      }
    }

    finalTarget = `${FileSystem.cacheDirectory}${slug}-${stamp}.${ext}`;
    await FileSystem.deleteAsync(finalTarget, { idempotent: true }).catch(() => {});
    await FileSystem.moveAsync({ from: result.uri, to: finalTarget });
    await verifyLocalDownloadedFile(finalTarget, ext, 0, isVideo ? null : result.headers);
    const stat = await FileSystem.getInfoAsync(finalTarget);

    return {
      id: `ig-direct-${stamp}`,
      title: cleanBaseName(title),
      ext,
      fileSize: stat?.size || null,
      localUri: finalTarget,
    };
  } catch (err) {
    activeDownloadTask = null;
    await FileSystem.deleteAsync(tempTarget, { idempotent: true }).catch(() => {});
    if (finalTarget) await FileSystem.deleteAsync(finalTarget, { idempotent: true }).catch(() => {});
    throw err;
  }
}

export async function resumeBackgroundDownload(activeJob, onProgress) {
  if (!activeJob || Platform.OS === 'web') return null;
  pauseRequested = false;
  cancelRequested = false;

  let info = { id: activeJob.jobId, title: activeJob.title, ext: activeJob.ext, fileSize: activeJob.fileSize, apiBase: activeJob.apiBase };
  if (activeJob.stage === 'preparing' && activeJob.jobId) {
    info = await pollConversionJob(activeJob.jobId, activeJob.url || '', (p) => {
      if (onProgress) onProgress({ phase: 'preparing', progress: p.progress, title: p.title });
    }, activeJob.apiBase);
    await saveActiveDownload({
      ...activeJob,
      stage: 'downloading',
      status: 'active',
      title: info.title,
      ext: info.ext,
      fileSize: info.fileSize,
    });
  }

  const saved = activeJob.savable;
  if (saved?.fileUri && info.fileSize > 0) {
    const stat = await FileSystem.getInfoAsync(saved.fileUri).catch(() => null);
    if (stat?.exists && stat.size === info.fileSize) {
      await verifyLocalDownloadedFile(saved.fileUri, info.ext, info.fileSize);
      return { info, uri: saved.fileUri };
    }
  }
  if (saved?.url && saved.fileUri && saved.resumeData) {
    const task = createTransferTask(
      activeJob.savable.url,
      activeJob.savable.fileUri,
      activeJob.savable.options || { headers: tunnelHeaders },
      (p) => {
        if (onProgress && p.totalBytesExpectedToWrite > 0) {
          onProgress({
            phase: 'downloading',
            progress: p.totalBytesWritten / p.totalBytesExpectedToWrite,
            title: info.title,
          });
        }
      },
      activeJob.savable.resumeData
    );
    activeDownloadTask = task;
    let res;
    try {
      res = await task.resumeAsync();
    } catch (err) {
      if (err?.cancelled || err?.paused || cancelRequested || pauseRequested) throw err;
      // The OS can discard resume data. Preserve the server job and request its file again.
    } finally {
      activeDownloadTask = null;
    }

    if (cancelRequested) {
      await FileSystem.deleteAsync(activeJob.savable.fileUri, { idempotent: true }).catch(() => {});
      const err = new Error('Download cancelled.');
      err.cancelled = true;
      throw err;
    }

    if (pauseRequested) {
      const err = new Error('Download paused.');
      err.paused = true;
      throw err;
    }

    if (res && (res.status === 200 || res.status === 206) && res.uri) {
      await verifyLocalDownloadedFile(res.uri, info.ext, info.fileSize, res.headers);
      return { info, uri: res.uri };
    }
  }

  // Fallback to fresh transfer if savable wasn't created yet
  const uri = await downloadToDevice(info, (p) => {
    if (onProgress) onProgress({ phase: 'downloading', progress: p, title: info.title });
  });
  return { info, uri };
}

// ── PERSISTENT IN-APP PLAYBACK / VIEW COPY (MP3, MP4 & IMAGES) ───────────────
export async function persistLocalMediaFile(uri, title, ext) {
  if (Platform.OS === 'web') return uri;
  try {
    if (!FileSystem.documentDirectory) return uri;
    if (uri && uri.startsWith(FileSystem.documentDirectory)) {
      const existing = await FileSystem.getInfoAsync(uri);
      if (existing?.exists && typeof existing.size === 'number' && existing.size > 0) {
        return uri;
      }
    }
    const folder =
      ext === 'mp3'
        ? 'tonedrop-audio'
        : ext === 'mp4'
        ? 'tonedrop-videos'
        : 'tonedrop-images';
    const mediaDir = `${FileSystem.documentDirectory}${folder}/`;
    await FileSystem.makeDirectoryAsync(mediaDir, { intermediates: true }).catch(() => {});
    const safeExt = String(ext || '').toLowerCase();
    const dest = `${mediaDir}${safeFileSlug(cleanBaseName(title))}-${Date.now().toString(36)}.${safeExt}`;
    const sourceSize = await getLocalFileSize(uri);
    if (!sourceSize) return uri;
    try {
      await FileSystem.copyAsync({ from: uri, to: dest });
      if (await getLocalFileSize(dest) === sourceSize) return dest;
    } catch (err) {
      console.warn('Local media copy failed:', err);
    }
    await FileSystem.deleteAsync(dest, { idempotent: true }).catch(() => {});
    return uri;
  } catch (err) {
    console.warn('persistLocalMediaFile error:', err);
    return uri;
  }
}

export async function getLocalFileSize(uri) {
  if (!uri || Platform.OS === 'web') return null;
  try {
    const info = await FileSystem.getInfoAsync(uri);
    if (info?.exists && typeof info.size === 'number' && info.size > 0) {
      return info.size;
    }
  } catch {}
  return null;
}

export async function shareLocalMedia(uri, mimeType = '*/*', dialogTitle = 'Share Media') {
  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined' && uri) {
      window.open(uri, '_blank');
      return true;
    }
    return false;
  }
  if (!(await Sharing.isAvailableAsync())) {
    throw new Error('Sharing is not available on this device.');
  }
  await Sharing.shareAsync(uri, { mimeType, dialogTitle });
  return true;
}

export async function deleteLocalMedia(uri) {
  if (!uri || Platform.OS === 'web') return;
  try {
    if (uri.startsWith('file://')) {
      await FileSystem.deleteAsync(uri, { idempotent: true });
    }
  } catch {}
}

async function saveToDownloadFolder(uri, filename, mimeType, sizeBytes, allowPicker) {
  const saf = FileSystem.StorageAccessFramework;
  if (!saf || sizeBytes > 25 * 1024 * 1024) return null;

  let directory = await getSavedDownloadFolder();
  if (!directory && allowPicker) directory = await requestDownloadFolderPermission();
  if (!directory) return null;

  let target;
  try {
    const contents = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
    const name = filename.replace(/\./g, ' ').replace(/\s+/g, ' ').trim() || 'tonedrop-download';
    target = await saf.createFileAsync(directory, name, mimeType);
    await saf.writeAsStringAsync(target, contents, { encoding: FileSystem.EncodingType.Base64 });
    return target;
  } catch (err) {
    console.warn('Download folder write failed:', err);
    if (target) await saf.deleteAsync(target, { idempotent: true }).catch(() => {});
    await setSavedDownloadFolder(null);
    return null;
  }
}

export async function saveFile(uri, title, ext, { galleryOnly = false, onGalleryReady } = {}) {
  if (Platform.OS === 'web') {
    return { type: 'web', title, ext, localUri: uri, sizeBytes: null };
  }

  await verifyLocalDownloadedFile(uri, ext);

  const filename = cleanBaseName(title);
  const galleryMedia = ext === 'mp4' || isImageExtension(ext);
  const localUri = await persistLocalMediaFile(uri, filename, ext);
  const sizeBytes = await getLocalFileSize(localUri);
  const result = { title: filename, ext, localUri, sizeBytes };
  const mimeType = IMAGE_MIME_TYPES[ext] || (ext === 'mp3' ? 'audio/mpeg' : 'video/mp4');

  if (galleryMedia && (Platform.OS === 'android' || Platform.OS === 'ios')) {
    if (!FileSystem.documentDirectory || !localUri.startsWith(FileSystem.documentDirectory)) {
      throw new Error('Could not keep a local copy. Free up space on your device and try again.');
    }
    await onGalleryReady?.(result);
    if (localUri !== uri) await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});

    let galleryUri;
    try {
      galleryUri = await writeToGallery(localUri);
    } catch (err) {
      console.warn('Gallery save failed:', err?.message || err);
      const friendly = new Error(formatGallerySaveError(err));
      friendly.gallerySaveFailed = true;
      throw friendly;
    }

    // Gallery media (MP4 videos and images) is already published to MediaStore/Photos above;
    // writing a second copy via StorageAccessFramework creates duplicate entries in Android Gallery.
    return { ...result, type: 'medialibrary', uri: galleryUri };
  }

  if (localUri !== uri) await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
  if (Platform.OS === 'android') {
    const folderUri = await saveToDownloadFolder(localUri, filename, mimeType, sizeBytes, true);
    if (folderUri) return { ...result, type: 'download_folder', uri: folderUri };
  }
  if (Platform.OS === 'android' || Platform.OS === 'ios') {
    if (!(await Sharing.isAvailableAsync())) {
      throw new Error('Sharing is unavailable on this device.');
    }
    await Sharing.shareAsync(localUri, {
      mimeType,
      ...(Platform.OS === 'ios' ? { UTI: 'public.mp3' } : { dialogTitle: 'Share or save audio' }),
    });
    return { ...result, type: 'shared' };
  }
  return { ...result, type: 'saved' };
}
