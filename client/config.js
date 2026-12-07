import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import activeTunnel from './active-tunnel.json';

// Local machine IP detected during setup (for physical devices on same private home Wi-Fi)
export const DETECTED_LAN_IP = '10.0.9.36';

const STORAGE_KEY = 'tonedrop:custom_api_url';
let cachedHealthyUrl = null;

// Headers to bypass reverse proxy splashes
export const TUNNEL_HEADERS = {
  'Bypass-Tunnel-Reminder': 'true',
  'bypass-tunnel-reminder': 'true',
  'Accept': 'application/json',
};

// Smart platform-aware default URL
export function getDefaultApiUrl() {
  if (activeTunnel && typeof activeTunnel.url === 'string' && activeTunnel.url.startsWith('http')) {
    return activeTunnel.url.trim().replace(/\/+$/, '');
  }

  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location) {
    const host = window.location.hostname || 'localhost';
    return `${window.location.protocol}//${host}:3000`;
  }
  return `http://${DETECTED_LAN_IP}:3000`;
}

export async function checkServerHealth(targetUrl) {
  if (!targetUrl || !targetUrl.startsWith('http')) return { ok: false, url: targetUrl };
  const target = targetUrl.trim().replace(/\/+$/, '');
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    const res = await fetch(`${target}/health`, {
      signal: controller.signal,
      headers: TUNNEL_HEADERS,
    });
    clearTimeout(timer);
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok && data.ok === true, url: target };
  } catch {
    return { ok: false, url: target };
  }
}

// ── Multi-Endpoint Health Auto-Discovery ─────────────────────────────────────
// Automatically tests all possible endpoints and picks the fastest online server!
export async function findHealthyApiUrl() {
  const activeUrl = activeTunnel?.url?.trim()?.replace(/\/+$/, '');
  let saved = null;
  try {
    saved = await AsyncStorage.getItem(STORAGE_KEY);
    if (saved) saved = saved.trim().replace(/\/+$/, '');
  } catch {}

  const candidates = [];
  // 1. Live Tunnel from active-tunnel.json (highest priority for college network / mobile data)
  if (activeUrl && activeUrl.startsWith('http')) {
    candidates.push(activeUrl);
  }
  // 2. User-configured custom URL in Settings
  if (saved && saved.startsWith('http') && !candidates.includes(saved)) {
    candidates.push(saved);
  }
  // 3. Local LAN IP for home Wi-Fi
  if (Platform.OS !== 'web') {
    const lan = `http://${DETECTED_LAN_IP}:3000`;
    if (!candidates.includes(lan)) candidates.push(lan);
  }
  // 4. Default fallback
  const def = getDefaultApiUrl();
  if (!candidates.includes(def)) candidates.push(def);

  // Fast parallel probe
  const probePromises = candidates.map(async (url) => {
    const res = await checkServerHealth(url);
    return res.ok ? url : null;
  });

  const results = await Promise.all(probePromises);
  const firstOnline = results.find((url) => url !== null);

  if (firstOnline) {
    cachedHealthyUrl = firstOnline;
    return firstOnline;
  }

  // Fallback to active tunnel or saved url
  return candidates[0] || def;
}

export async function getApiUrl() {
  try {
    const activeUrl = activeTunnel?.url?.trim()?.replace(/\/+$/, '');
    const saved = await AsyncStorage.getItem(STORAGE_KEY);

    if (saved && saved.trim()) {
      const trimmed = saved.trim().replace(/\/+$/, '');
      // If there is an active session tunnel running right now and the saved URL is a stale tunnel,
      // prefer the cached healthy endpoint or active session tunnel so connection doesn't fail.
      if (trimmed.includes('loca.lt') || trimmed.includes('trycloudflare.com')) {
        if (cachedHealthyUrl) return cachedHealthyUrl;
        if (activeUrl && activeUrl.startsWith('http') && trimmed !== activeUrl) {
          return activeUrl;
        }
      }
      return trimmed;
    }

    if (cachedHealthyUrl) {
      return cachedHealthyUrl;
    }

    if (activeUrl && activeUrl.startsWith('http')) {
      return activeUrl;
    }
  } catch {}
  return getDefaultApiUrl();
}

export async function saveApiUrl(url) {
  try {
    if (!url || !url.trim()) {
      await AsyncStorage.removeItem(STORAGE_KEY);
    } else {
      await AsyncStorage.setItem(STORAGE_KEY, url.trim().replace(/\/+$/, ''));
    }
  } catch {}
}
