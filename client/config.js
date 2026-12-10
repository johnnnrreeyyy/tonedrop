import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import activeTunnel from './active-tunnel.json';

// Local machine IP detected during setup (for physical devices on same private home Wi-Fi)
export const DETECTED_LAN_IP = '10.0.9.36';
export const PRODUCTION_API_URL = 'https://tonedrop-server.onrender.com';

const STORAGE_KEY = 'tonedrop:custom_api_url';
const PRIVATE_HOST_RE = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|::1|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/i;

let cachedHealthyUrl = null;
let cachedHealthyOk = false;
let inFlightDiscovery = null;

// Headers to bypass reverse proxy splashes
export const TUNNEL_HEADERS = {
  'Bypass-Tunnel-Reminder': 'true',
  'bypass-tunnel-reminder': 'true',
  'Accept': 'application/json',
};

function normalizeApiBase(url) {
  return typeof url === 'string' ? url.trim().replace(/\/+$/, '') : '';
}

function isEphemeralTunnelUrl(url) {
  return url.includes('loca.lt') || url.includes('trycloudflare.com');
}

function isLocalOrPrivateUrl(url) {
  try {
    const parsed = new URL(url);
    return PRIVATE_HOST_RE.test(parsed.hostname);
  } catch {
    return false;
  }
}

function getLanApiUrl() {
  const lanIp = normalizeApiBase(activeTunnel?.lanIp) || DETECTED_LAN_IP;
  return lanIp ? `http://${lanIp}:3000` : '';
}

// Smart platform-aware default URL
export function getDefaultApiUrl() {
  const activeUrl = normalizeApiBase(activeTunnel?.url);
  if (activeUrl.startsWith('http')) {
    return activeUrl;
  }

  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location) {
    const host = window.location.hostname || 'localhost';
    return `${window.location.protocol}//${host}:3000`;
  }
  return PRODUCTION_API_URL || getLanApiUrl();
}

export async function checkServerHealth(targetUrl, options = {}) {
  const target = normalizeApiBase(targetUrl);
  if (!target || !/^https?:\/\//i.test(target)) return { ok: false, url: targetUrl };

  const defaultTimeout = isLocalOrPrivateUrl(target) ? 2500 : 35000;
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : defaultTimeout;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${target}/health`, {
      signal: controller.signal,
      headers: TUNNEL_HEADERS,
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok && data.ok === true, url: target };
  } catch {
    return { ok: false, url: target };
  } finally {
    clearTimeout(timer);
  }
}

// ── Multi-Endpoint Health Auto-Discovery ─────────────────────────────────────
// Probes Wi-Fi LAN, active tunnel, custom URL, and cloud production endpoints in parallel
// and returns as soon as the highest-priority reachable server responds.
export async function discoverHealthyApiUrl({ forceRefresh = false } = {}) {
  if (inFlightDiscovery && !forceRefresh) {
    return inFlightDiscovery;
  }

  const runDiscovery = async () => {
    const activeUrl = normalizeApiBase(activeTunnel?.url);
    let saved = '';
    try {
      saved = normalizeApiBase(await AsyncStorage.getItem(STORAGE_KEY));
    } catch {}

    const candidates = [];
    const pushCandidate = (candidate) => {
      const clean = normalizeApiBase(candidate);
      if (clean && /^https?:\/\//i.test(clean) && !candidates.includes(clean)) {
        candidates.push(clean);
      }
    };

    // 1. User-configured custom URL in Settings
    pushCandidate(saved);

    // 2. Fast local Wi-Fi LAN server on native devices
    if (Platform.OS !== 'web') {
      pushCandidate(getLanApiUrl());
    } else if (typeof window !== 'undefined' && window.location) {
      const host = window.location.hostname || 'localhost';
      if (PRIVATE_HOST_RE.test(host)) {
        pushCandidate(`${window.location.protocol}//${host}:3000`);
      }
    }

    // 3. Active session tunnel or configured URL from active-tunnel.json
    pushCandidate(activeUrl);

    // 4. Always-on cloud production backend (works on Mobile Data & Wi-Fi)
    pushCandidate(PRODUCTION_API_URL);

    // 5. Default fallback
    pushCandidate(getDefaultApiUrl());

    const results = new Array(candidates.length).fill(undefined);

    const firstOnline = await new Promise((resolve) => {
      if (candidates.length === 0) {
        resolve(null);
        return;
      }
      let settled = false;
      const tryResolve = () => {
        if (settled) return;
        for (let i = 0; i < candidates.length; i++) {
          if (results[i] === undefined) {
            // Wait for higher-priority candidates to settle before accepting a lower one
            return;
          }
          if (results[i] === true) {
            settled = true;
            resolve(candidates[i]);
            return;
          }
        }
        // All candidates settled as false
        settled = true;
        resolve(null);
      };

      candidates.forEach((url, index) => {
        checkServerHealth(url)
          .then((res) => {
            results[index] = Boolean(res?.ok);
          })
          .catch(() => {
            results[index] = false;
          })
          .finally(tryResolve);
      });
    });

    if (firstOnline) {
      cachedHealthyUrl = firstOnline;
      cachedHealthyOk = true;
      return { url: firstOnline, ok: true };
    }

    cachedHealthyUrl = null;
    cachedHealthyOk = false;
    const fallbackUrl =
      (saved && !isEphemeralTunnelUrl(saved) ? saved : '') ||
      (activeUrl && !isEphemeralTunnelUrl(activeUrl) ? activeUrl : '') ||
      PRODUCTION_API_URL ||
      candidates[0] ||
      getDefaultApiUrl();
    return { url: fallbackUrl, ok: false };
  };

  const promise = runDiscovery().finally(() => {
    if (inFlightDiscovery === promise) {
      inFlightDiscovery = null;
    }
  });
  inFlightDiscovery = promise;
  return promise;
}

export async function findHealthyApiUrl(options = {}) {
  const res = await discoverHealthyApiUrl(options);
  return res.url;
}

export async function getApiUrl() {
  try {
    const activeUrl = normalizeApiBase(activeTunnel?.url);
    const saved = normalizeApiBase(await AsyncStorage.getItem(STORAGE_KEY));

    // Prefer the most recently verified healthy endpoint so switching between
    // Wi-Fi (LAN) and Mobile Data (Render/cloud) transitions seamlessly.
    if (cachedHealthyUrl) {
      return cachedHealthyUrl;
    }

    if (saved) {
      if (isEphemeralTunnelUrl(saved) && activeUrl.startsWith('http') && saved !== activeUrl) {
        return activeUrl;
      }
      return saved;
    }

    if (activeUrl.startsWith('http')) {
      return activeUrl;
    }
  } catch {}
  return getDefaultApiUrl();
}

export async function saveApiUrl(url) {
  cachedHealthyUrl = null;
  cachedHealthyOk = false;
  try {
    const clean = normalizeApiBase(url);
    if (!clean) {
      await AsyncStorage.removeItem(STORAGE_KEY);
    } else {
      await AsyncStorage.setItem(STORAGE_KEY, clean);
    }
  } catch {}
}
