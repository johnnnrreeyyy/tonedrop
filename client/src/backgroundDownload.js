import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

const ACTIVE_DOWNLOAD_KEY = '@tonedrop_active_download_v1';
const JOB_TTL_MS = 24 * 60 * 60 * 1000;

let notificationHandlerConfigured = false;

export function configureNotifications() {
  if (Platform.OS === 'web' || notificationHandlerConfigured) return;
  notificationHandlerConfigured = true;
  try {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert: true,
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
    });
  } catch {}
}

export async function requestDownloadNotificationPermission() {
  if (Platform.OS === 'web') return false;
  try {
    configureNotifications();
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('downloads', {
        name: 'Downloads',
        importance: Notifications.AndroidImportance.DEFAULT,
      }).catch(() => {});
    }
    const existing = await Notifications.getPermissionsAsync();
    if (existing.granted) return true;
    const req = await Notifications.requestPermissionsAsync();
    return Boolean(req.granted);
  } catch {
    return false;
  }
}

export async function notifyDownloadResult({ title, body }) {
  if (Platform.OS === 'web') return;
  try {
    configureNotifications();
    const perm = await Notifications.getPermissionsAsync();
    if (!perm.granted) return;
    await Notifications.scheduleNotificationAsync({
      content: {
        title,
        body,
        sound: true,
      },
      trigger: null,
    });
  } catch {}
}

export async function saveActiveDownload(data) {
  try {
    if (!data) {
      await AsyncStorage.removeItem(ACTIVE_DOWNLOAD_KEY);
      return;
    }
    await AsyncStorage.setItem(
      ACTIVE_DOWNLOAD_KEY,
      JSON.stringify({ ...data, updatedAt: Date.now() })
    );
  } catch {}
}

export async function loadActiveDownload() {
  try {
    const raw = await AsyncStorage.getItem(ACTIVE_DOWNLOAD_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.updatedAt || Date.now() - parsed.updatedAt > JOB_TTL_MS) {
      await AsyncStorage.removeItem(ACTIVE_DOWNLOAD_KEY).catch(() => {});
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function clearActiveDownload() {
  try {
    await AsyncStorage.removeItem(ACTIVE_DOWNLOAD_KEY);
  } catch {}
}
