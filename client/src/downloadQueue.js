import AsyncStorage from '@react-native-async-storage/async-storage';

const QUEUE_KEY = '@tonedrop_download_queue_v1';

export async function loadDownloadQueue() {
  try {
    const raw = await AsyncStorage.getItem(QUEUE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function saveDownloadQueue(queue) {
  try {
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(queue || []));
  } catch {}
}

export function createQueueItem({
  url,
  format,
  quality,
  title,
  author,
  thumbnail,
  selectedImageUrl = null,
  directMediaUrl = null,
  imageIndex = 0,
  priority = 'normal',
}) {
  return {
    queueId: `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    url,
    format,
    quality,
    title: title || url,
    author: author || '',
    thumbnail: thumbnail || null,
    selectedImageUrl,
    directMediaUrl,
    imageIndex,
    priority,
    addedAt: Date.now(),
  };
}

export function moveQueueItem(queue, queueId, direction) {
  const idx = queue.findIndex((item) => item.queueId === queueId);
  if (idx === -1) return queue;
  const targetIdx =
    direction === 'top'
      ? 0
      : direction === 'up'
      ? Math.max(0, idx - 1)
      : Math.min(queue.length - 1, idx + 1);
  if (targetIdx === idx) return queue;
  const next = [...queue];
  const [moved] = next.splice(idx, 1);
  if (direction === 'top') {
    moved.priority = 'high';
  }
  next.splice(targetIdx, 0, moved);
  return next;
}

export function removeQueueItem(queue, queueId) {
  return queue.filter((item) => item.queueId !== queueId);
}
