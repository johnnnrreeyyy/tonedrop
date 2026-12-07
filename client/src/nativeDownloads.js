import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

export const nativeDownloads = Platform.OS === 'android' && Number(Platform.Version) >= 29
  ? requireOptionalNativeModule('TonedropDownloads')
  : null;

export async function listNativeDownloads() {
  return nativeDownloads ? JSON.parse(await nativeDownloads.list()) : [];
}

export function nativeDownloadHistoryEntry(job) {
  return {
    id: job.id,
    title: job.title,
    ext: job.ext,
    quality: job.quality,
    url: job.url,
    slideIndex: job.imageIndex,
    author: job.author || job.platform,
    thumbnail: job.thumbnail,
    localUri: job.localUri,
    remoteUrl: `${job.apiBase}/api/file/${job.serverId}`,
    sizeBytes: job.totalBytes,
    at: job.finishedAt || Date.now(),
  };
}

export function parseDownloadLink(url) {
  if (typeof url !== 'string') return null;
  const match = /^tonedrop:\/\/downloads(?:\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))?\/?$/i.exec(url);
  return match ? { id: match[1] || null } : null;
}
