import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import * as LegacyMediaLibrary from 'expo-media-library/legacy';
import { Platform } from 'react-native';

const PENDING_PREFIX = 'tonedrop:pending-gallery:';

export async function loadPendingGallerySaves() {
  const keys = (await AsyncStorage.getAllKeys()).filter((key) => key.startsWith(PENDING_PREFIX));
  if (!keys.length) return [];
  const records = await AsyncStorage.multiGet(keys);
  const pending = await Promise.all(records.map(async ([key, value]) => {
    const entry = JSON.parse(value || 'null');
    if (!entry?.localUri) return null;
    const info = await FileSystem.getInfoAsync(entry.localUri);
    if (info.exists && info.size === entry.sizeBytes) return entry;
    await AsyncStorage.removeItem(key);
    return null;
  }));
  return pending.filter(Boolean).sort((a, b) => a.at - b.at);
}

export function keepPendingGallerySave(entry) {
  return AsyncStorage.setItem(`${PENDING_PREFIX}${entry.id}`, JSON.stringify(entry));
}

export function removePendingGallerySave(id) {
  return AsyncStorage.removeItem(`${PENDING_PREFIX}${id}`);
}

async function getWritePermission(library, ...args) {
  const existing = await library.getPermissionsAsync(true, ...args);
  if (existing.granted) return;
  if (existing.canAskAgain !== false && (await library.requestPermissionsAsync(true, ...args)).granted) return;
  throw new Error('Gallery write permission was denied.');
}

export function formatGallerySaveError(err) {
  const message = `${err?.code || ''} ${err?.message || ''}`;
  if (/expo go|development build|cannot find native module|unavailable.*expo/i.test(message)) {
    return 'Gallery saving is unavailable in this version of Expo Go. Update Expo Go to a version that supports SDK 58, or use a Tonedrop development build.';
  }
  if (/permission|not authorized|denied|photo library access/i.test(message)) {
    return Platform.OS === 'ios'
      ? 'Allow Tonedrop to add to Photos in Settings, then retry saving.'
      : 'Gallery access was denied. Check the app’s storage permission in Settings, then retry saving.';
  }
  return 'Your phone couldn’t add the file to the gallery. Check available storage and retry saving.';
}

const SAFE_ANDROID_MEDIA_NAME_RE = /^[A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp|gif|mp4)$/;

function buildSafeAndroidFileName(fileName) {
  const match = String(fileName || '').match(/^(.*)\.([A-Za-z0-9]+)$/);
  if (!match) return null;
  const ext = match[2].toLowerCase();
  if (!/^(?:jpg|jpeg|png|webp|gif|mp4)$/.test(ext)) return null;
  const stem =
    match[1]
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Za-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 64) || 'tonedrop';
  return `gallery-${stem}-${Date.now().toString(36)}.${ext}`;
}

async function withAndroidSafeUri(localUri, write) {
  if (Platform.OS !== 'android') return write(localUri);
  const cleanUri = String(localUri || '').split(/[?#]/)[0];
  const fileName = cleanUri.slice(cleanUri.lastIndexOf('/') + 1);
  if (SAFE_ANDROID_MEDIA_NAME_RE.test(fileName)) return write(localUri);

  const safeName = buildSafeAndroidFileName(fileName);
  const stageDir = FileSystem.cacheDirectory || FileSystem.documentDirectory;
  if (!safeName || !stageDir || typeof FileSystem.copyAsync !== 'function') {
    return write(localUri);
  }
  const stagedUri = `${stageDir}${safeName}`;
  await FileSystem.copyAsync({ from: localUri, to: stagedUri });
  try {
    return await write(stagedUri);
  } finally {
    await FileSystem.deleteAsync?.(stagedUri, { idempotent: true }).catch(() => {});
  }
}

export async function writeToGallery(localUri) {
  const sdk = Number(Platform.Version);
  if (Platform.OS === 'android' && sdk < 30) {
    // SDK 58 uses its legacy writer on these Android versions. The empty list also avoids Expo Go’s read-permission check.
    await getWritePermission(LegacyMediaLibrary, []);
    await withAndroidSafeUri(localUri, (uri) => LegacyMediaLibrary.saveToLibraryAsync(uri));
    return null;
  }

  let mediaLibrary;
  try {
    mediaLibrary = require('expo-media-library');
  } catch (err) {
    if (!/cannot find native module/i.test(err?.message || '')) throw err;
  }
  if (typeof mediaLibrary?.Asset?.create !== 'function') {
    if (Platform.OS === 'android' && sdk >= 33) {
      // The legacy Android writer also permits add-only writes without a permission probe on API 33+.
      await withAndroidSafeUri(localUri, (uri) => LegacyMediaLibrary.saveToLibraryAsync(uri));
      return null;
    }
    throw new Error('Gallery saving requires an SDK 58-compatible Expo Go or development build.');
  }

  if (Platform.OS === 'ios') await getWritePermission(mediaLibrary);
  // On Android 11+ Asset.create inserts and publishes a MediaStore row without requesting read access.
  const asset = await withAndroidSafeUri(localUri, (uri) => mediaLibrary.Asset.create(uri));
  return asset.id;
}
