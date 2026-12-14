import express from 'express';
import cors from 'cors';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { createJobStore, JOB_ID_PATTERN } from './job-store.js';
import {
  cleanFacebookInputUrl,
  cleanFbUrl,
  clearFacebookResolveCache,
  getFbImageDedupKey,
  hashImageList,
  isFacebookUrl,
  resolveFacebookMedia,
} from './extractors/facebook.js';
import { clearInstagramResolveCache, resolveInstagramMedia } from './extractors/instagram.js';
import {
  isTikTokImageUrl, isTikTokPhotoUrl, isTikTokUrl, pickTikTokVariantForQuality,
  resolveTikTokMedia, TIKTOK_PHOTOS_UNAVAILABLE,
} from './extractors/tiktok.js';
import { fetchTikTokImage, IMAGE_MIME_TYPES, validateTikTokImageFile } from './extractors/tiktok-image.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TMP_DIR = process.env.TONEDROP_JOB_DIR ? path.resolve(process.env.TONEDROP_JOB_DIR) : path.join(__dirname, 'tmp');
const PORT = Number(process.env.PORT) || 3000;

// ─── yt-dlp resolver ─────────────────────────────────────────────────────────
function resolveYtDlp() {
  if (process.env.YTDLP_PATH && fsSync.existsSync(process.env.YTDLP_PATH)) {
    return process.env.YTDLP_PATH;
  }
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || '';
    const appData = process.env.APPDATA || '';
    const candidates = [
      path.join(localAppData, 'Programs', 'Python', 'Python311', 'Scripts', 'yt-dlp.exe'),
      path.join(localAppData, 'Programs', 'Python', 'Python312', 'Scripts', 'yt-dlp.exe'),
      path.join(localAppData, 'Programs', 'Python', 'Python310', 'Scripts', 'yt-dlp.exe'),
      path.join(appData, 'Python', 'Python311', 'Scripts', 'yt-dlp.exe'),
      path.join(appData, 'Python', 'Scripts', 'yt-dlp.exe'),
    ];
    for (const c of candidates) {
      if (fsSync.existsSync(c)) return c;
    }
  }
  return 'yt-dlp';
}

const YTDLP = resolveYtDlp();
const ytdlpCapabilities = { version: null, chromeImpersonate: false };

function spawnYtDlp(args, options) {
  if (/\.(?:m|c)?js$/i.test(YTDLP)) {
    return spawn(process.execPath, [YTDLP, ...args], options);
  }
  return spawn(YTDLP, args, options);
}

const NODE_MAJOR_VERSION = Number(String(process.versions.node || '0').split('.')[0]) || 0;
function getYtDlpJsRuntimeArgs() {
  return NODE_MAJOR_VERSION >= 22 ? ['--js-runtimes', `node:${process.execPath}`] : [];
}

function getYtDlpProxyArgs() {
  const proxy = String(process.env.YTDLP_PROXY || '').trim();
  return proxy ? ['--proxy', proxy] : [];
}

function getYouTubeStrategies(hasCookies) {
  const imp =
    ytdlpCapabilities.chromeImpersonate || process.env.YTDLP_IMPERSONATE === '1'
      ? ['--impersonate', 'chrome']
      : [];
  if (!hasCookies) {
    return [
      { name: 'default', useCookies: false, extraArgs: [] },
      {
        name: 'ipv4_web_tv',
        useCookies: false,
        extraArgs: ['-4', ...imp, '--extractor-args', 'youtube:player_client=tv,mweb,web'],
      },
      {
        name: 'ipv4_mobile',
        useCookies: false,
        extraArgs: ['-4', '--extractor-args', 'youtube:player_client=android,ios,visionos'],
      },
    ];
  }
  return [
    { name: 'cookies_default', useCookies: true, extraArgs: [] },
    {
      name: 'cookies_ipv4_clients',
      useCookies: true,
      extraArgs: ['-4', ...imp, '--extractor-args', 'youtube:player_client=tv,web_embedded,mweb,web'],
    },
    {
      name: 'nocookies_web_tv',
      useCookies: false,
      extraArgs: ['-4', ...imp, '--extractor-args', 'youtube:player_client=tv,mweb,web'],
    },
    {
      name: 'nocookies_mobile',
      useCookies: false,
      extraArgs: ['-4', '--extractor-args', 'youtube:player_client=android,ios,visionos'],
    },
  ];
}

function isYouTubeUrl(url = '') {
  const lower = String(url || '').toLowerCase();
  return lower.includes('youtube.com') || lower.includes('youtu.be');
}

// Ensure ffmpeg & python paths are present in process.env.PATH on Windows
if (process.platform === 'win32') {
  const extraPaths = [
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python311', 'Scripts'),
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links'),
  ];
  for (const p of extraPaths) {
    if (fsSync.existsSync(p) && !process.env.PATH?.includes(p)) {
      process.env.PATH = `${p};${process.env.PATH}`;
    }
  }
}

// ─── Optimal concurrent fragment count for yt-dlp ────────────────────────────
const IS_LOW_MEMORY = process.env.LOW_MEMORY_MODE === '1' || Boolean(process.env.RENDER);
const CPU_CORES = os.cpus().length;
const CONCURRENT_FRAGMENTS = IS_LOW_MEMORY ? 2 : Math.min(Math.max(CPU_CORES, 4), 8);
const FFMPEG_THREADS = IS_LOW_MEMORY ? '1' : '2';

// ─── Constants ───────────────────────────────────────────────────────────────
const FILE_TTL_MS    = 20 * 60 * 1000; // delete files after 20 min
const JOB_TIMEOUT_MS = 15 * 60 * 1000; // 15 min maximum per conversion (for long/4K videos)
const MAX_ACTIVE_JOBS = IS_LOW_MEMORY ? 1 : 3;

function pruneMapCache(map, maxEntries = 30) {
  const now = Date.now();
  for (const [k, v] of map) {
    if (!v || (typeof v.expiresAt === 'number' && v.expiresAt <= now)) {
      map.delete(k);
    }
  }
  while (map.size > maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}
const ALLOWED_PLATFORMS = [
  'youtube.com', 'youtu.be',
  'tiktok.com',
  'facebook.com', 'fb.watch', 'fb.com', 'fb.me',
  'instagram.com', 'instagr.am',
  'twitter.com', 'x.com',
];

const UUID_RE = JOB_ID_PATTERN;
const BACKGROUND_TTL_MS = 24 * 60 * 60 * 1000;
const jobStore = createJobStore(TMP_DIR);
const logJournalError = (err) => console.error('Download job storage:', err.message);

// ─── YTMP3 Architecture: In-Memory State & Caches ───────────────────────────
const jobMap = new Map();       // jobId -> JobState
const conversionCache = new Map(); // `${cleanUrl}::${format}` -> { id, title, ext, file, expiresAt }
let activeJobsCount = 0;
const jobQueue = [];

function isDirectImageUrl(value) {
  try {
    const u = new URL(value);
    return /\.(jpe?g|png|webp|gif|bmp)(\?.*)?$/i.test(u.pathname) || u.hostname.includes('fbcdn.net');
  } catch {
    return false;
  }
}

function sanitizeInputUrl(value) {
  let str = String(value || '').trim().replace(/^\.+/, '');
  if (!str) return '';
  if (!/^https?:\/\//i.test(str)) {
    str = `https://${str}`;
  }
  return str;
}

function isAllowedUrl(value) {
  try {
    const clean = sanitizeInputUrl(value);
    if (!clean || !/^https?:\/\//i.test(clean)) return false;
    const u = new URL(clean);
    const host = u.hostname.toLowerCase();
    // Block internal loopback and private IP addresses for SSRF protection
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)/.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function normalizeUrl(value) {
  try {
    const clean = sanitizeInputUrl(value);
    const u = new URL(clean);
    if (isTikTokUrl(u.href)) return new URL(u.pathname, u.origin).href;
    if (u.hostname.includes('youtube.com')) {
      const v = u.searchParams.get('v');
      if (v) return `https://www.youtube.com/watch?v=${v}`;
    }
    if (u.hostname === 'youtu.be') {
      const v = u.pathname.replace(/^\//, '');
      if (v) return `https://www.youtube.com/watch?v=${v}`;
    }
    if (isFacebookUrl(u.toString())) {
      return cleanFacebookInputUrl(u.toString());
    }
    return u.toString();
  } catch {
    return sanitizeInputUrl(value);
  }
}

function acquireJobSlot(job) {
  const enter = () => {
    activeJobsCount++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      activeJobsCount--;
      jobQueue.shift()?.start();
    };
  };
  if (activeJobsCount < MAX_ACTIVE_JOBS) return Promise.resolve(enter());
  job.stage = 'queued';
  return new Promise((resolve) => {
    jobQueue.push({ id: job.id, start: () => resolve(enter()), cancel: () => resolve(() => {}) });
  });
}

function getPlatformName(url, rawText) {
  const s = `${url || ''} ${rawText || ''}`.toLowerCase();
  if (s.includes('facebook') || s.includes('fb.watch') || s.includes('fb.com') || s.includes('fb.me')) return 'Facebook';
  if (s.includes('instagram') || s.includes('instagr.am')) return 'Instagram';
  if (s.includes('tiktok')) return 'TikTok';
  if (s.includes('twitter') || s.includes('x.com')) return 'X (Twitter)';
  if (s.includes('youtube') || s.includes('youtu.be')) return 'YouTube';
  return 'The platform';
}

function parseYtDlpStderr(rawText) {
  const lines = String(rawText || '').split(/\r?\n/);
  const errorLines = [];
  const warningLines = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^ERROR:/i.test(line)) errorLines.push(line);
    else if (/^WARNING:/i.test(line)) warningLines.push(line);
  }
  return {
    errorText: errorLines.join('\n').toLowerCase(),
    warningText: warningLines.join('\n').toLowerCase(),
    hasErrorLines: errorLines.length > 0,
  };
}

function buildYouTubeBlockedMessage(platform, fullStr, cookieInfo = null) {
  if (platform === 'YouTube' && cookieInfo?.malformed) {
    return {
      subtitle: 'Invalid Cookies Format',
      message:
        'The server YouTube cookies file is not valid tab-separated Netscape format. Re-export using Export (not space-converted text) and redeploy.',
    };
  }
  if (
    platform === 'YouTube' &&
    (fullStr.includes('cookies are no longer valid') || fullStr.includes('rotated in the browser'))
  ) {
    return {
      subtitle: 'Cookies Expired',
      message:
        'YouTube rejected or rotated the server cookies. Export fresh cookies from a new Incognito window (then close it), update the server secret file, and redeploy.',
    };
  }
  if (platform === 'YouTube' && cookieInfo?.configured) {
    if (!cookieInfo.hasAuthCookies) {
      return {
        subtitle: 'Cookies Missing Auth',
        message:
          'The server YouTube cookies file is missing required login cookies (LOGIN_INFO/SAPISID). Re-export Netscape cookies while signed into YouTube in an Incognito window and redeploy.',
      };
    }
    if (
      fullStr.includes('not a bot') ||
      fullStr.includes('bot detection') ||
      fullStr.includes('use --cookies')
    ) {
      return {
        subtitle: 'Cookies Expired',
        message:
          'YouTube rejected or rotated the server cookies (bot check triggered). Export fresh cookies from a new Incognito window (then close it), update the server secret file, and redeploy.',
      };
    }
    return {
      subtitle: 'Access Blocked',
      message:
        'YouTube blocked this cloud server request even with cookies (cookies may have expired/rotated, or Render IP/yt-dlp needs an update). Export fresh Incognito cookies and redeploy with Clear build cache.',
    };
  }
  if (fullStr.includes('failed to extract any player response')) {
    return {
      subtitle: 'Access Blocked',
      message: `${platform} blocked this cloud server request. Add YouTube cookies on the server or try another platform.`,
    };
  }
  return {
    subtitle: 'Access Blocked',
    message: `${platform} blocked automated access or requires an account login to view this post. Try another link.`,
  };
}

function classifyRestriction(rawText, url = '', cookieInfo = null) {
  const fullStr = String(rawText || '').toLowerCase();
  if (!fullStr) return null;
  const platform = getPlatformName(url, rawText);
  const { errorText, hasErrorLines } = parseYtDlpStderr(rawText);
  const primaryStr = hasErrorLines ? errorText : fullStr;
  const playerResponseFailed = primaryStr.includes('failed to extract any player response');
  const checkStr = playerResponseFailed ? fullStr : primaryStr;

  // 1. Age-restricted (18+ requirement / account confirmation)
  if (
    checkStr.includes('confirm your age') ||
    checkStr.includes('age-restricted') ||
    checkStr.includes('inappropriate for some users') ||
    checkStr.includes('requires age verification')
  ) {
    return {
      restricted: true,
      type: 'age_restricted',
      title: 'Restricted Content',
      subtitle: 'Age-Restricted Content',
      message: `This content is age-restricted and unavailable for downloading due to ${platform} policies.`,
    };
  }

  // 2. Private content (Authorized viewers only)
  if (
    checkStr.includes('private video') ||
    checkStr.includes('private post') ||
    checkStr.includes('granted access') ||
    checkStr.includes('this is a private video')
  ) {
    return {
      restricted: true,
      type: 'private',
      title: 'Restricted Content',
      subtitle: 'Private Content',
      message: `This content is private and accessible only to authorized viewers on ${platform}.`,
    };
  }

  // 3. Members-only content (Channel/Group membership required)
  if (
    checkStr.includes('members-only') ||
    checkStr.includes('members only') ||
    checkStr.includes('join this channel') ||
    checkStr.includes('channel\'s members')
  ) {
    return {
      restricted: true,
      type: 'members_only',
      title: 'Restricted Content',
      subtitle: 'Members-Only Content',
      message: `This content is exclusively available to members or group members on ${platform}.`,
    };
  }

  // 4. Region-restricted videos (Geoblocked due to country licensing)
  if (
    checkStr.includes('available in your country') ||
    checkStr.includes('not available in your location') ||
    checkStr.includes('region-restricted') ||
    checkStr.includes('blocked in your country') ||
    checkStr.includes('georestricted')
  ) {
    return {
      restricted: true,
      type: 'region_restricted',
      title: 'Restricted Content',
      subtitle: 'Region-Restricted',
      message: `This content is unavailable in certain countries due to ${platform} licensing or legal restrictions.`,
    };
  }

  // 5. Copyright restrictions (Owner blocked or licensing claim)
  if (
    checkStr.includes('copyright grounds') ||
    checkStr.includes('copyright claim') ||
    checkStr.includes('copyright restriction') ||
    checkStr.includes('blocked it on copyright') ||
    checkStr.includes('copyright')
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
    checkStr.includes('removed by the uploader') ||
    checkStr.includes('terms of service') ||
    checkStr.includes('community guidelines') ||
    checkStr.includes('video unavailable') ||
    checkStr.includes('post unavailable') ||
    checkStr.includes('no longer available') ||
    checkStr.includes('video has been removed')
  ) {
    return {
      restricted: true,
      type: 'deleted',
      title: 'Restricted Content',
      subtitle: 'Content Unavailable',
      message: `This post or media has been removed by the creator or ${platform}.`,
    };
  }

  // 7. Bot detection / Automated access blocked / Cookies expired or required
  if (
    playerResponseFailed ||
    fullStr.includes('cookies are no longer valid') ||
    fullStr.includes('rotated in the browser') ||
    checkStr.includes('not a bot') ||
    checkStr.includes('bot detection') ||
    checkStr.includes('automated access') ||
    checkStr.includes('too many requests') ||
    checkStr.includes('use --cookies') ||
    checkStr.includes('http error 429')
  ) {
    const blocked = buildYouTubeBlockedMessage(platform, fullStr, cookieInfo);
    return {
      restricted: true,
      type: 'bot_detection',
      title: 'Restricted Content',
      subtitle: blocked.subtitle,
      message: blocked.message,
    };
  }

  // 8. DRM-protected content
  if (primaryStr.includes('drm protected') || primaryStr.includes('protected by drm') || primaryStr.includes('drm')) {
    return {
      restricted: true,
      type: 'drm',
      title: 'Restricted Content',
      subtitle: 'DRM-Protected Content',
      message: 'This media is protected against unauthorized copying or downloading by DRM.',
    };
  }

  // 9. Restricted Mode (Platform Restricted Mode filter)
  if (primaryStr.includes('restricted mode')) {
    return {
      restricted: true,
      type: 'restricted_mode',
      title: 'Restricted Content',
      subtitle: 'Restricted Mode Filter',
      message: 'This content is unavailable because it is filtered under platform Restricted Mode policies.',
    };
  }

  // 10. General sign in required / Restricted policy
  if (
    primaryStr.includes('sign in') ||
    primaryStr.includes('login required') ||
    primaryStr.includes('log in') ||
    primaryStr.includes('restricted')
  ) {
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

function friendlyError(stderr, url = '', cookieInfo = null) {
  const restriction = classifyRestriction(stderr, url, cookieInfo);
  if (restriction) {
    return restriction.message;
  }
  const raw = String(stderr || '');
  const lower = raw.toLowerCase();
  const platform = getPlatformName(url, raw);

  if (
    lower.includes('timed out') ||
    lower.includes('transporterror') ||
    lower.includes('readtimeout') ||
    lower.includes('connecttimeout') ||
    lower.includes('etimedout') ||
    lower.includes('econnreset') ||
    lower.includes('urlopen error')
  ) {
    return `${platform} connection timed out. We couldn't connect to ${platform}. Please try again.`;
  }

  if (lower.includes('http error 403') || lower.includes('http error 429')) {
    return `${platform} temporarily blocked this request. Please wait a moment and try again.`;
  }

  if (lower.includes('failed to extract any player response')) {
    return buildYouTubeBlockedMessage(platform, lower, cookieInfo).message;
  }

  if (lower.includes('unable to extract') || lower.includes('unable to download webpage')) {
    return `Could not extract media from this ${platform} link. Please verify the link is public and try again.`;
  }

  const line = raw.split('\n').reverse().find((l) => l.startsWith('ERROR:'));
  const msg = (line || '').replace(/^ERROR:\s*(\[[^\]]+\]\s*)?/, '').trim();
  if (!msg) return 'Could not download that link. Please try again.';
  return msg.slice(0, 200);
}

function sanitizeFilename(title) {
  return String(title || 'tonedrop')
    .replace(/[^\p{L}\p{N}\- _]+/gu, '')
    .trim()
    .slice(0, 80) || 'tonedrop';
}

async function removeJob(id, cacheKey) {
  jobMap.delete(id);
  if (conversionCache.get(cacheKey)?.id === id) conversionCache.delete(cacheKey);
  await jobStore.remove(id);
  await fs.rm(path.join(TMP_DIR, id), { recursive: true, force: true }).catch(() => {});
}

// Keep failed job status available to clients while cleaning up partial output immediately.
async function scheduleFailedJobCleanup(id, cacheKey) {
  if (conversionCache.get(cacheKey)?.id === id) conversionCache.delete(cacheKey);
  await fs.rm(path.join(TMP_DIR, id), { recursive: true, force: true }).catch(() => {});

}

// ─── Image Buffer Validators (used across Instagram, Facebook & direct images) ──
function isValidImageBuffer(buffer) {
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length < 500) return false;
  const headStr = buffer.slice(0, 120).toString('utf8').trim().toLowerCase();
  if (
    headStr.startsWith('<!doctype') ||
    headStr.startsWith('<html') ||
    headStr.startsWith('<head') ||
    headStr.startsWith('<script') ||
    headStr.startsWith('<?xml') ||
    headStr.startsWith('{')
  ) {
    return false;
  }
  // JPEG: 0xFF, 0xD8
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return true;
  // PNG: 0x89, 0x50, 0x4E, 0x47
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return true;
  // WebP: RIFF....WEBP
  if (
    buffer.length > 12 &&
    buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
    buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50
  ) return true;
  // GIF: GIF87a or GIF89a
  if (buffer.length > 6 && buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46) return true;
  return false;
}

function getImageExtension(buffer) {
  if (!buffer || !Buffer.isBuffer(buffer)) return 'jpg';
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'png';
  if (
    buffer.length > 12 &&
    buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
    buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50
  ) return 'webp';
  if (buffer.length > 6 && buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46) return 'gif';
  return 'jpg';
}

// Facebook Media Resolver is imported from ./extractors/facebook.js
// Instagram Media Resolver is imported from ./extractors/instagram.js
// TikTok Media Resolver is imported from ./extractors/tiktok.js

// Fast OpenGraph scraper fallback for social media previews (Twitter/X, etc.)
async function fetchOpenGraphMeta(targetUrl) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const resp = await fetch(targetUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      redirect: 'follow',
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const html = await resp.text();
    const titleMatch =
      html.match(/<meta[^>]*?(?:property|name)=["']og:title["'][^>]*?content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]*?content=["']([^"']+)["'][^>]*?(?:property|name)=["']og:title["']/i) ||
      html.match(/<title>([^<]+)<\/title>/i);
    const imgMatch =
      html.match(/<meta[^>]*?(?:property|name)=["']og:image(?::secure_url|:url)?["'][^>]*?content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]*?content=["']([^"']+)["'][^>]*?(?:property|name)=["']og:image(?::secure_url|:url)?["']/i) ||
      html.match(/<meta[^>]*?(?:property|name)=["']twitter:image(?::src)?["'][^>]*?content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]*?content=["']([^"']+)["'][^>]*?(?:property|name)=["']twitter:image(?::src)?["']/i);
    const title = titleMatch ? titleMatch[1].trim() : null;
    const thumbnail = imgMatch ? imgMatch[1].trim() : null;
    if (title || thumbnail) {
      const decodeTitle = (raw) =>
        String(raw || '')
          .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
            const cp = Number.parseInt(hex, 16);
            return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : _;
          })
          .replace(/&#([0-9]+);/g, (_, dec) => {
            const cp = Number.parseInt(dec, 10);
            return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : _;
          })
          .replace(/&amp;/g, '&')
          .replace(/&#39;|&apos;/g, "'")
          .replace(/&quot;/g, '"');
      return {
        title: title ? decodeTitle(title) : '',
        thumbnail: thumbnail ? thumbnail.replace(/&amp;/g, '&') : null,
      };
    }
  } catch {}
  return null;
}

function isValidInstagramCdnUrl(value) {
  if (typeof value !== 'string' || !/^https:\/\//i.test(value)) return false;
  try {
    const host = new URL(value).hostname.toLowerCase();
    return (
      host === 'cdninstagram.com' ||
      host.endsWith('.cdninstagram.com') ||
      host === 'fbcdn.net' ||
      host.endsWith('.fbcdn.net')
    );
  } catch {
    return false;
  }
}

function normalizeCookieText(rawText) {
  if (!rawText || typeof rawText !== 'string') return '';
  return rawText
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\r\n/g, '\n')
    .trim();
}

function parseNetscapeCookieSummary(normalizedText, domainNeedle = 'youtube.com') {
  if (!normalizedText) {
    return { configured: false, malformed: false, cookieCount: 0, domainCookieCount: 0, hasAuthCookies: false };
  }
  let nonCommentLines = 0;
  let cookieCount = 0;
  let domainCookieCount = 0;
  const names = new Set();

  for (const rawLine of normalizedText.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#') && !line.startsWith('#HttpOnly_')) continue;
    nonCommentLines++;
    const cols = line.split('\t');
    if (cols.length < 7) continue;
    cookieCount++;
    const rawDomain = cols[0].replace(/^#HttpOnly_/i, '').toLowerCase();
    const name = cols[5]?.trim();
    if (rawDomain.includes(domainNeedle)) {
      domainCookieCount++;
      if (name) names.add(name);
    }
  }

  const hasAuthCookies =
    domainNeedle === 'youtube.com'
      ? names.has('LOGIN_INFO') &&
        (names.has('SAPISID') || names.has('__Secure-1PAPISID') || names.has('__Secure-3PAPISID'))
      : domainCookieCount > 0;

  return {
    configured: cookieCount > 0,
    malformed: nonCommentLines > 0 && cookieCount === 0,
    cookieCount,
    domainCookieCount,
    hasAuthCookies,
  };
}

function classifyCookieSourceType(filePath) {
  if (!filePath) return 'env';
  if (filePath.startsWith('/etc/secrets/')) return 'secret_file';
  return 'local_file';
}

function readCookieConfig({ inlineEnv, fileCandidates, domainNeedle }) {
  const empty = {
    configured: false,
    malformed: false,
    cookieCount: 0,
    domainCookieCount: 0,
    hasAuthCookies: false,
    sourceType: null,
    text: '',
  };

  const normalizedInline = normalizeCookieText(inlineEnv);
  if (normalizedInline) {
    return {
      ...parseNetscapeCookieSummary(normalizedInline, domainNeedle),
      sourceType: 'env',
      text: normalizedInline,
    };
  }

  for (const src of fileCandidates.filter(Boolean)) {
    if (!fsSync.existsSync(src)) continue;
    const raw = fsSync.readFileSync(src, 'utf8');
    const normalizedFile = normalizeCookieText(raw);
    if (!normalizedFile) continue;
    return {
      ...parseNetscapeCookieSummary(normalizedFile, domainNeedle),
      sourceType: classifyCookieSourceType(src),
      text: normalizedFile,
    };
  }

  return empty;
}

function getCookieSourceConfig(url = '') {
  const lower = String(url || '').toLowerCase();
  try {
    if (lower.includes('instagram.com') || lower.includes('instagr.am')) {
      return readCookieConfig({
        inlineEnv: process.env.INSTAGRAM_COOKIES || process.env.IG_COOKIES,
        fileCandidates: [
          process.env.INSTAGRAM_COOKIES_FILE,
          process.env.IG_COOKIES_FILE,
          '/etc/secrets/instagram_cookies.txt',
          path.join(__dirname, 'instagram_cookies.txt'),
          path.join(__dirname, 'secrets', 'instagram_cookies.txt'),
        ],
        domainNeedle: 'instagram.com',
      });
    }
    if (!isYouTubeUrl(lower)) {
      return {
        configured: false,
        malformed: false,
        cookieCount: 0,
        domainCookieCount: 0,
        hasAuthCookies: false,
        sourceType: null,
        text: '',
      };
    }
    return readCookieConfig({
      inlineEnv: process.env.YTDLP_COOKIES,
      fileCandidates: [
        process.env.YTDLP_COOKIES_FILE,
        '/etc/secrets/cookies.txt',
        '/etc/secrets/youtube_cookies.txt',
        path.join(__dirname, 'cookies.txt'),
        path.join(__dirname, 'youtube_cookies.txt'),
        path.join(__dirname, 'secrets', 'cookies.txt'),
      ],
      domainNeedle: 'youtube.com',
    });
  } catch (err) {
    console.warn('Could not read cookies configuration:', err.message);
    return {
      configured: false,
      malformed: false,
      cookieCount: 0,
      domainCookieCount: 0,
      hasAuthCookies: false,
      sourceType: null,
      text: '',
    };
  }
}

function prepareYtDlpCookies(url = '', targetDir = TMP_DIR) {
  const info = getCookieSourceConfig(url);
  const noop = { ...info, cookiePath: null, args: [], cleanup: () => {} };
  if (!info.configured || !info.text) return noop;
  try {
    const dir = targetDir || TMP_DIR;
    fsSync.mkdirSync(dir, { recursive: true });
    // Create an isolated copy per invocation because yt-dlp overwrites --cookies on exit.
    const cookiePath = path.join(dir, `.ytdlp-cookies-${randomUUID()}.txt`);
    fsSync.writeFileSync(cookiePath, info.text + '\n', { mode: 0o600 });
    return {
      ...info,
      cookiePath,
      args: ['--cookies', cookiePath],
      cleanup: () => {
        try {
          fsSync.rmSync(cookiePath, { force: true });
        } catch {}
      },
    };
  } catch (err) {
    console.warn('Could not prepare isolated cookies file:', err.message);
    return noop;
  }
}

function getYtDlpCookieArgs(url = '') {
  return prepareYtDlpCookies(url).args;
}

const GENERIC_YTDLP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function runYtDlpQueryOnce(url, extraFlags, { useCookies = true, extraArgs = [], timeoutMs = 15000 } = {}) {
  return new Promise((resolve) => {
    const cookieCtx = useCookies ? prepareYtDlpCookies(url, TMP_DIR) : { args: [], cleanup: () => {} };
    const uaArgs = isYouTubeUrl(url) ? [] : ['--user-agent', GENERIC_YTDLP_UA];
    let child;
    try {
      child = spawnYtDlp(
        [
          '--no-playlist',
          '--no-cache-dir',
          ...getYtDlpJsRuntimeArgs(),
          ...getYtDlpProxyArgs(),
          ...cookieCtx.args,
          ...extraArgs,
          ...uaArgs,
          ...extraFlags,
          '--',
          url,
        ],
        { windowsHide: true, env: process.env }
      );
    } catch (err) {
      cookieCtx.cleanup();
      return resolve({ code: -1, stdout: '', stderr: '', error: err });
    }

    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
    }, timeoutMs);
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cookieCtx.cleanup();
      resolve({ code: -1, stdout, stderr, error: err });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cookieCtx.cleanup();
      resolve({ code: code ?? -1, stdout, stderr, error: null });
    });
  });
}

async function runYtDlpQueryWithFallback(url, extraFlags, { isYouTube = isYouTubeUrl(url), cookieInfo = null, timeoutMs = 15000 } = {}) {
  const info = cookieInfo || getCookieSourceConfig(url);
  const strategies = isYouTube
    ? getYouTubeStrategies(info.configured)
    : [{ name: 'default', useCookies: true, extraArgs: [] }];

  let firstFailure = null;
  for (let i = 0; i < strategies.length; i++) {
    const strategy = strategies[i];
    const res = await runYtDlpQueryOnce(url, extraFlags, {
      useCookies: strategy.useCookies,
      extraArgs: strategy.extraArgs || [],
      timeoutMs,
    });
    if (res.code === 0) return res;
    if (!firstFailure) firstFailure = res;

    const shouldFallback =
      isYouTube &&
      i + 1 < strategies.length &&
      /403|forbidden|failed to extract any player response|not a bot|unable to extract|cookies are no longer valid/i.test(res.stderr || '');
    if (!shouldFallback) return firstFailure;
  }
  return firstFailure || { code: -1, stdout: '', stderr: '', error: null };
}

function buildArgs(dir, format, url, quality = '', cookieArgs = null, extraArgs = []) {
  const resolvedCookieArgs = Array.isArray(cookieArgs) ? cookieArgs : getYtDlpCookieArgs(url);
  const uaArgs = isYouTubeUrl(url) ? [] : ['--user-agent', GENERIC_YTDLP_UA];
  const common = [
    '--no-playlist',
    '--no-simulate',
    '--no-cache-dir',
    ...getYtDlpJsRuntimeArgs(),
    ...getYtDlpProxyArgs(),
    ...resolvedCookieArgs,
    ...extraArgs,
    '--newline',
    '--socket-timeout', '15',
    '--max-filesize', '1500M',
    '--concurrent-fragments', String(CONCURRENT_FRAGMENTS),
    '--buffer-size', '16K',
    '--retries', '5',
    '--fragment-retries', '5',
    ...uaArgs,
    '--print', '%(title)s',
    '-o', path.join(dir, 'media.%(ext)s'),
  ];

  if (format === 'mp3') {
    let bitrate = '320K';
    const q = String(quality || '').toLowerCase();
    if (q.includes('128')) {
      bitrate = '128K';
    } else if (q.includes('192')) {
      bitrate = '192K';
    } else {
      bitrate = '320K';
    }

    return [
      ...common,
      '-x',
      '--audio-format', 'mp3',
      '--audio-quality', bitrate,
      '-f', 'ba/b/best',
      '--',
      url,
    ];
  }

  if (format === 'jpg' || format === 'png' || format === 'image') {
    return [
      '--no-playlist',
      '--no-cache-dir',
      ...getYtDlpJsRuntimeArgs(),
      ...getYtDlpProxyArgs(),
      ...resolvedCookieArgs,
      ...extraArgs,
      ...uaArgs,
      '--skip-download',
      '--write-thumbnail',
      '--convert-thumbnails', 'jpg',
      '--print', '%(title)s',
      '-o', path.join(dir, 'media.%(ext)s'),
      '--',
      url,
    ];
  }

  // Format: mp4 (video) — support 360p, 720p, 1080p, 4K (2160p)
  let maxHeight = 1080;
  const q = String(quality || '').toLowerCase();
  if (q.includes('360')) {
    maxHeight = 360;
  } else if (q.includes('720')) {
    maxHeight = 720;
  } else if (q.includes('4k') || q.includes('2160')) {
    maxHeight = 2160;
  } else {
    maxHeight = 1080;
  }

  const formatSelector = `bestvideo[height<=${maxHeight}][vcodec^=avc1]+bestaudio[acodec^=mp4a]/bestvideo[height<=${maxHeight}][vcodec^=avc1]+bestaudio/best[height<=${maxHeight}][vcodec^=avc1]/bestvideo[height<=${maxHeight}][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=${maxHeight}]+bestaudio/best[height<=${maxHeight}][ext=mp4]/best[height<=${maxHeight}]/bestvideo+bestaudio/best`;

  return [
    ...common,
    '-f', formatSelector,
    '--merge-output-format', 'mp4',
    '--postprocessor-args', 'Merger:-movflags +faststart',
    '--',
    url,
  ];
}

function parseSizeToBytes(sizeStr) {
  const m = String(sizeStr || '').trim().match(/^([0-9]+(?:\.[0-9]+)?)\s*(Ki?B|Mi?B|Gi?B|B)$/i);
  if (!m) return null;
  const val = parseFloat(m[1]);
  const unit = m[2].toLowerCase();
  if (unit === 'b') return Math.round(val);
  if (unit === 'kb' || unit === 'kib') return Math.round(val * 1024);
  if (unit === 'mb' || unit === 'mib') return Math.round(val * 1024 * 1024);
  if (unit === 'gb' || unit === 'gib') return Math.round(val * 1024 * 1024 * 1024);
  return null;
}

async function streamResponseToFile(res, destPath, onProgress) {
  const totalBytes = Number(res.headers.get('content-length') || 0) || null;
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    await fs.writeFile(destPath, buf);
    if (onProgress) onProgress({ downloadedBytes: buf.length, totalBytes: buf.length, pct: 100, speed: null, eta: 0 });
    return buf.length;
  }

  const nodeStream = Readable.fromWeb(res.body);
  const writeStream = fsSync.createWriteStream(destPath);
  let downloadedBytes = 0;
  const startTime = Date.now();
  let lastEmit = 0;

  nodeStream.on('data', (chunk) => {
    downloadedBytes += chunk.length;
    const now = Date.now();
    if (onProgress && now - lastEmit >= 250) {
      lastEmit = now;
      const elapsedSec = Math.max(0.2, (now - startTime) / 1000);
      const bytesPerSec = downloadedBytes / elapsedSec;
      const pct = totalBytes ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : null;
      const eta = totalBytes && bytesPerSec > 0 ? Math.max(0, Math.round((totalBytes - downloadedBytes) / bytesPerSec)) : null;
      onProgress({ downloadedBytes, totalBytes, pct, speed: bytesPerSec, eta });
    }
  });

  await pipeline(nodeStream, writeStream);
  if (onProgress) {
    onProgress({ downloadedBytes, totalBytes: totalBytes || downloadedBytes, pct: 100, speed: null, eta: 0 });
  }
  return downloadedBytes;
}

async function hasFaststartMoov(filePath) {
  let fh;
  try {
    fh = await fs.open(filePath, 'r');
    const stat = await fh.stat();
    const buf = Buffer.alloc(8);
    let offset = 0;
    let steps = 0;
    while (offset + 8 <= stat.size && steps < 32) {
      const { bytesRead } = await fh.read(buf, 0, 8, offset);
      if (bytesRead < 8) break;
      const boxSize = buf.readUInt32BE(0);
      const boxType = buf.toString('ascii', 4, 8);
      if (boxType === 'moov') return true;
      if (boxType === 'mdat') return false;
      if (boxSize === 1) {
        const extBuf = Buffer.alloc(8);
        await fh.read(extBuf, 0, 8, offset + 8);
        const bigSize = Number(extBuf.readBigUInt64BE(0));
        if (!bigSize || bigSize < 16) break;
        offset += bigSize;
      } else if (boxSize >= 8) {
        offset += boxSize;
      } else {
        break;
      }
      steps++;
    }
  } catch {
    return true;
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
  return true;
}

async function runFfprobeJson(filePath) {
  const probeOut = await new Promise((resolve, reject) => {
    const ffprobe = spawn('ffprobe', [
      '-v', 'error',
      '-show_entries', 'stream=codec_type,codec_name,pix_fmt,profile,width,height:format=format_name,duration,size',
      '-of', 'json',
      filePath,
    ], { windowsHide: true });
    let out = '';
    let errOut = '';
    const t = setTimeout(() => {
      ffprobe.kill('SIGKILL');
      reject(new Error('ffprobe timeout'));
    }, 10000);
    ffprobe.stdout.on('data', (d) => { out += d.toString(); });
    ffprobe.stderr.on('data', (d) => { errOut += d.toString(); });
    ffprobe.on('error', (err) => { clearTimeout(t); reject(err); });
    ffprobe.on('close', (code) => {
      clearTimeout(t);
      if (code === 0) resolve(out);
      else reject(new Error(errOut.trim() || `ffprobe exited ${code}`));
    });
  });
  return JSON.parse(probeOut);
}

async function validateMp4File(filePath, job = null, expectAudio = false) {
  const stat = await fs.stat(filePath).catch(() => null);
  if (!stat || stat.size < 1024) {
    return { valid: false, reason: 'Output MP4 file is empty or corrupted.' };
  }

  let parsed = null;
  try {
    parsed = await runFfprobeJson(filePath);
  } catch (probeErr) {
    if (probeErr?.code === 'ENOENT') {
      return { valid: true, hasVideo: true, hasAudio: true, size: stat.size };
    }
    return { valid: false, reason: 'Completed MP4 could not be verified by FFprobe (corrupted container).' };
  }

  const formatName = String(parsed?.format?.format_name || '').toLowerCase();
  const durationSec = Number(parsed?.format?.duration || 0) || 0;
  const streams = Array.isArray(parsed?.streams) ? parsed.streams : [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  const hasVideo = Boolean(videoStream && Number(videoStream.width || 0) > 0 && Number(videoStream.height || 0) > 0);
  const hasAudio = Boolean(audioStream);

  if (!hasVideo || durationSec <= 0 || (!formatName.includes('mp4') && !formatName.includes('mov'))) {
    return { valid: false, reason: 'Completed MP4 has no playable video stream or invalid duration.' };
  }

  if (expectAudio && !hasAudio) {
    return { valid: false, reason: 'Merged MP4 is missing its expected audio stream.' };
  }

  const vCodec = String(videoStream.codec_name || '').toLowerCase();
  const pixFmt = String(videoStream.pix_fmt || '').toLowerCase();
  const vProfile = String(videoStream.profile || '').toLowerCase();
  const aCodec = String(audioStream?.codec_name || '').toLowerCase();

  // Android/iOS built-in Gallery previews require 8-bit H.264 (yuv420p) + AAC inside an MP4 container with faststart.
  const videoCompatible =
    vCodec === 'h264' &&
    !vProfile.includes('10') &&
    (!pixFmt || pixFmt === 'yuv420p' || pixFmt === 'yuvj420p');
  const audioCompatible =
    !hasAudio || aCodec === 'aac' || aCodec === 'mp3';
  const faststartReady = await hasFaststartMoov(filePath);

  if ((videoCompatible || IS_LOW_MEMORY) && audioCompatible && faststartReady) {
    return {
      valid: true,
      hasVideo,
      hasAudio,
      duration: durationSec,
      videoCodec: vCodec,
      audioCodec: aCodec || null,
      size: stat.size,
    };
  }

  if (job?.cancelled) {
    return { valid: false, reason: 'Download cancelled.' };
  }

  const compatPath = `${filePath}.compat.mp4`;
  try {
    if (job) {
      job.stage = 'merging';
      job.progress = Math.max(job.progress || 85, 86);
      job.speed = null;
      job.eta = null;
    }

    const ffArgs = [
      '-y',
      '-threads', FFMPEG_THREADS,
      '-i', filePath,
      '-map', '0:v:0',
      ...(hasAudio ? ['-map', '0:a:0'] : []),
      ...(videoCompatible || IS_LOW_MEMORY
        ? ['-c:v', 'copy']
        : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-level', '4.1']),
      ...(hasAudio
        ? (audioCompatible ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k', '-ac', '2'])
        : []),
      '-movflags', '+faststart',
      '-progress', 'pipe:1',
      '-nostats',
      compatPath,
    ];

    await new Promise((resolve, reject) => {
      const ffmpeg = spawn('ffmpeg', ffArgs, { windowsHide: true });
      if (job) job.activeChild = ffmpeg;
      let errTail = '';
      let progBuf = '';

      const ffTimer = setTimeout(() => {
        try { ffmpeg.kill('SIGKILL'); } catch {}
        reject(new Error('FFmpeg compatibility conversion timed out.'));
      }, 10 * 60 * 1000);

      ffmpeg.stdout.on('data', (chunk) => {
        progBuf += chunk.toString();
        const lines = progBuf.split(/\r\n|\n/);
        progBuf = lines.pop() || '';
        for (const l of lines) {
          const m = l.match(/^out_time_us=(\d+)/);
          if (m && durationSec > 0 && job) {
            const curSec = Number(m[1]) / 1_000_000;
            const frac = Math.min(1, Math.max(0, curSec / durationSec));
            job.progress = Math.max(job.progress, Math.min(95, Math.round(86 + frac * 9)));
          }
        }
      });

      ffmpeg.stderr.on('data', (d) => {
        errTail = (errTail + d.toString()).slice(-4096);
      });

      ffmpeg.on('error', (err) => {
        clearTimeout(ffTimer);
        if (job) job.activeChild = null;
        reject(err);
      });

      ffmpeg.on('close', (code) => {
        clearTimeout(ffTimer);
        if (job) job.activeChild = null;
        if (code === 0) resolve();
        else reject(new Error(`FFmpeg conversion failed (${code}): ${errTail.slice(-200)}`));
      });
    });

    const newStat = await fs.stat(compatPath).catch(() => null);
    if (!newStat || newStat.size < 1024) {
      throw new Error('FFmpeg produced an empty MP4 file.');
    }

    await fs.rename(compatPath, filePath);

    // Re-validate final converted MP4 with FFprobe before allowing transfer
    if (job) {
      job.stage = 'validating';
      job.progress = 97;
    }
    const finalProbe = await runFfprobeJson(filePath);
    const finalStreams = Array.isArray(finalProbe?.streams) ? finalProbe.streams : [];
    const finalV = finalStreams.find((s) => s.codec_type === 'video');
    const finalA = finalStreams.find((s) => s.codec_type === 'audio');
    const finalDur = Number(finalProbe?.format?.duration || 0) || 0;
    const finalVCodec = String(finalV?.codec_name || '').toLowerCase();
    const finalPixFmt = String(finalV?.pix_fmt || '').toLowerCase();
    const finalACodec = String(finalA?.codec_name || '').toLowerCase();

    if (!finalV || finalDur <= 0 || finalVCodec !== 'h264' || (finalPixFmt && !finalPixFmt.startsWith('yuv420p') && !finalPixFmt.startsWith('yuvj420p'))) {
      return { valid: false, reason: 'Final MP4 failed H.264/yuv420p FFprobe verification.' };
    }
    if (hasAudio && (!finalA || (finalACodec !== 'aac' && finalACodec !== 'mp3'))) {
      return { valid: false, reason: 'Final MP4 failed AAC audio FFprobe verification.' };
    }

    return {
      valid: true,
      hasVideo: true,
      hasAudio: Boolean(finalA),
      duration: finalDur,
      videoCodec: finalVCodec,
      audioCodec: finalACodec || null,
      size: newStat.size,
    };
  } catch (compatErr) {
    await fs.unlink(compatPath).catch(() => {});
    return { valid: false, reason: compatErr?.message || 'MP4 conversion failed.' };
  }
}

// ─── Asynchronous Background Worker (ytmp3 style non-blocking) ──────────────
function jobResponse(job) {
  const stat = job.status === 'completed' && job.file ? fsSync.statSync(job.file, { throwIfNoEntry: false }) : null;
  return {
    id: job.id, title: job.title, status: job.status, stage: job.stage, ext: job.ext,
    quality: job.quality, progress: job.progress, speed: job.speed || null, eta: job.eta ?? null,
    downloadedBytes: job.downloadedBytes || null, totalBytes: stat?.size || job.totalBytes || null,
    fileSize: stat?.size || null,
    hasVideo: job.hasVideo ?? null, hasAudio: job.hasAudio ?? null, watermarkFree: job.watermarkFree ?? null,
    error: job.error, restricted: Boolean(job.restricted), restriction: job.restriction || null,
  };
}

async function runConversion(job) {
  await executeConversion(job);
  if (jobMap.get(job.id) !== job) {
    // A fetch already in flight can settle after a cancellation.
    if (job.cancelled) await fs.rm(job.dir, { recursive: true, force: true }).catch(() => {});
    return;
  }
  if (job.cancelled) {
    Object.assign(job, { status: 'cancelled', stage: 'cancelled', file: null, error: 'Download cancelled.' });
    await scheduleFailedJobCleanup(job.id, job.cacheKey);
  }
  job.finishedAt = Date.now();
  await jobStore.save(job).catch(logJournalError);
}

async function restoreConversions() {
  for (const job of await jobStore.load()) {
    const ttl = job.background ? BACKGROUND_TTL_MS : FILE_TTL_MS;
    if ((job.finishedAt || job.createdAt) + ttl < Date.now()) {
      await removeJob(job.id, job.cacheKey);
      continue;
    }
    jobMap.set(job.id, job);
    if (job.status === 'processing') {
      await fs.rm(job.dir, { recursive: true, force: true });
      Object.assign(job, { stage: 'queued', progress: 0, file: null, totalBytes: null, downloadedBytes: null, fileSize: null });
      runConversion(job).catch(logJournalError);
    } else if (job.status === 'completed' && !fsSync.existsSync(job.file || '')) {
      Object.assign(job, { status: 'failed', stage: 'failed', error: 'The prepared file is no longer available.' });
      await jobStore.save(job);
    }
  }
}

setInterval(() => {
  const now = Date.now();
  pruneMapCache(conversionCache, 30);
  pruneMapCache(fileSizeCache, 30);
  for (const job of jobMap.values()) {
    if (job.status === 'processing') {
      jobStore.save(job).catch(logJournalError);
    } else if (job.finishedAt && job.finishedAt + (job.background ? BACKGROUND_TTL_MS : FILE_TTL_MS) <= now) {
      removeJob(job.id, job.cacheKey).catch(logJournalError);
    }
  }
}, 5000).unref();

async function executeConversion(job) {
  const { id, format, quality, selectedImageUrl, imageIndex, url, dir, cacheKey } = job;
  let releaseSlot;

  try {
    releaseSlot = await acquireJobSlot(job);
    if (job.cancelled) return;
    job.stage = 'initializing';
    job.progress = 2;

    await fs.mkdir(dir, { recursive: true });

    // ── Direct Selected Image Download (e.g. Instagram carousel photo, direct image, etc.) ──
    const isTikTok = isTikTokUrl(url);
    const isFacebook = isFacebookUrl(url);
    const isImageFormat = ['jpg', 'png', 'image'].includes(format);
    if (job.cancelled) return;

    if (!isTikTok && !isFacebook && isImageFormat && selectedImageUrl) {
      job.stage = 'downloading';
      job.progress = 30;
      try {
        let cleanSelected = String(selectedImageUrl)
          .replace(/&amp;/g, '&')
          .replace(/\\u0026/g, '&')
          .trim();
        // If it's a lookaside redirect, don't download directly as image!
        if (!cleanSelected.includes('lookaside.fbsbx.com')) {
          let referer = 'https://www.tiktok.com/';
          if (cleanSelected.includes('fbcdn.net') || url.includes('facebook.com') || url.includes('fb.')) {
            referer = 'https://www.facebook.com/';
          } else if (cleanSelected.includes('cdninstagram.com') || url.includes('instagram.com')) {
            referer = 'https://www.instagram.com/';
          }
          const res = await fetch(cleanSelected, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
              'Referer': referer,
              'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
            },
          });
          if (res.ok) {
            const buffer = Buffer.from(await res.arrayBuffer());
            if (isValidImageBuffer(buffer)) {
              const ext = getImageExtension(buffer);
              const targetPath = path.join(dir, `media.${ext}`);
              await fs.writeFile(targetPath, buffer);
              const platform = getPlatformName(url);
              const slideSuffix = typeof imageIndex === 'number' ? ` (Photo ${imageIndex + 1})` : '';
              const baseTitle = job.mediaTitle || ((job.title && !job.title.startsWith('Processing')) ? job.title : `${platform} Photo`);
              job.title = `${baseTitle}${slideSuffix}`;
              job.ext = ext;
              job.file = targetPath;
              job.status = 'completed';
              job.stage = 'done';
              job.progress = 100;
              conversionCache.set(cacheKey, { id, title: job.title, ext, file: targetPath, expiresAt: Date.now() + FILE_TTL_MS });
              if (releaseSlot) releaseSlot();
              return;
            }
          }
        }
      } catch (imgErr) {
        console.warn('Selected image direct fetch error:', imgErr);
      }
    }

    // Handle direct image URLs (CDNs, direct image links)
    if (!isTikTok && isDirectImageUrl(url)) {
      job.stage = 'downloading';
      job.progress = 50;
      try {
        const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } });
        if (res.ok) {
          const buffer = Buffer.from(await res.arrayBuffer());
          if (isValidImageBuffer(buffer)) {
            const ext = getImageExtension(buffer);
            const targetPath = path.join(dir, `media.${ext}`);
            await fs.writeFile(targetPath, buffer);
            const u = new URL(url);
            job.title = path.basename(u.pathname).replace(/\.[^/.]+$/, '') || 'HD Image';
            job.ext = ext;
            job.file = targetPath;
            job.status = 'completed';
            job.stage = 'done';
            job.progress = 100;
            conversionCache.set(cacheKey, { id, title: job.title, ext, file: targetPath, expiresAt: Date.now() + FILE_TTL_MS });
            if (releaseSlot) releaseSlot();
            return;
          }
        }
      } catch {}
    }

    // ── Facebook Media Direct Resolution & Download (Photos, Albums, Reels, Videos) ───
    if (isFacebook) {
      job.stage = 'initializing';
      job.progress = 5;
      try {
        const fb = await resolveFacebookMedia(url);
        if (fb?.restricted) {
          job.status = 'failed';
          job.restricted = true;
          job.restriction = {
            title: 'Restricted Content',
            subtitle: 'Login Required',
            message: fb.message || 'Facebook requires account login to view this content. The post may be private or friends-only.',
          };
          job.error = job.restriction.message;
          await scheduleFailedJobCleanup(id, cacheKey);
          if (releaseSlot) releaseSlot();
          return;
        }

        const isExplicitMediaFormat = format === 'mp4' || format === 'mp3';
        const isImageRequest = format === 'jpg' || format === 'png' || format === 'image';
        const fbImages = Array.isArray(fb?.images) ? fb.images : [];
        const hasImages = Boolean(fb?.isImage && fbImages.length > 0);
        const isPhotoIntent =
          isImageRequest ||
          Boolean(selectedImageUrl) ||
          typeof imageIndex === 'number' ||
          url.includes('/share/p/') ||
          url.includes('/photo') ||
          url.includes('story_fbid=') ||
          url.includes('fbid=');

        if (!fb || fb.error) {
          if (isPhotoIntent || !fb?.isVideo) {
            job.status = 'failed';
            job.error =
              fb?.error ||
              'Could not extract media from this Facebook post. Please make sure the post is public and try again.';
            await scheduleFailedJobCleanup(id, cacheKey);
            if (releaseSlot) releaseSlot();
            return;
          }
        }

        if (hasImages && isExplicitMediaFormat && !fb?.isVideo) {
          job.status = 'failed';
          job.error = 'This Facebook post contains photos. Choose Image to download them.';
          await scheduleFailedJobCleanup(id, cacheKey);
          if (releaseSlot) releaseSlot();
          return;
        }

        const isPhotoPost =
          hasImages &&
          !isExplicitMediaFormat &&
          (!fb?.videoUrl || isImageRequest || Boolean(selectedImageUrl) || typeof imageIndex === 'number');

        // Branch A: Facebook Photo or Album Download (strictly matched to target attachment)
        if (isPhotoPost) {
          const candidateUrls = [];
          const cleanSelected = selectedImageUrl ? cleanFbUrl(selectedImageUrl) : null;

          if (typeof imageIndex === 'number') {
            if (imageIndex < 0 || imageIndex >= fbImages.length) {
              job.status = 'failed';
              job.error = 'The selected Facebook photo is unavailable for this post.';
              await scheduleFailedJobCleanup(id, cacheKey);
              if (releaseSlot) releaseSlot();
              return;
            }
            const targetAttachment = fbImages[imageIndex];
            if (
              cleanSelected &&
              (cleanSelected === targetAttachment ||
                getFbImageDedupKey(cleanSelected) === getFbImageDedupKey(targetAttachment))
            ) {
              candidateUrls.push(cleanSelected);
            }
            if (!candidateUrls.includes(targetAttachment)) {
              candidateUrls.push(targetAttachment);
            }
          } else if (cleanSelected) {
            const matchingAttachment = fbImages.find(
              (u) => u === cleanSelected || getFbImageDedupKey(u) === getFbImageDedupKey(cleanSelected)
            );
            if (!matchingAttachment) {
              job.status = 'failed';
              job.error = 'The selected preview image does not match this Facebook post.';
              await scheduleFailedJobCleanup(id, cacheKey);
              if (releaseSlot) releaseSlot();
              return;
            }
            candidateUrls.push(cleanSelected);
            if (!candidateUrls.includes(matchingAttachment)) {
              candidateUrls.push(matchingAttachment);
            }
          } else if (fbImages[0]) {
            candidateUrls.push(fbImages[0]);
          }

          const tryDownloadFbImageCandidates = async (urlsToTry) => {
            for (const targetImgUrl of urlsToTry) {
              if (!targetImgUrl || targetImgUrl.includes('lookaside.fbsbx.com')) continue;
              try {
                job.progress = 60;
                const res = await fetch(targetImgUrl, {
                  headers: {
                    'User-Agent':
                      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                    'Referer': 'https://www.facebook.com/',
                    'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
                  },
                });
                if (res.ok) {
                  const buffer = Buffer.from(await res.arrayBuffer());
                  if (isValidImageBuffer(buffer)) return buffer;
                }
              } catch (candErr) {
                console.warn('[FB] Candidate download error:', candErr?.message || candErr);
              }
            }
            return null;
          };

          let fbImageBuffer = await tryDownloadFbImageCandidates(candidateUrls);
          if (!fbImageBuffer) {
            // Re-resolve once in case cached Facebook CDN URL signature expired
            clearFacebookResolveCache();
            const freshFb = await resolveFacebookMedia(url).catch(() => null);
            const freshList = Array.isArray(freshFb?.images) ? freshFb.images : [];
            const freshTarget =
              typeof imageIndex === 'number' && freshList[imageIndex]
                ? [freshList[imageIndex]]
                : cleanSelected
                ? freshList.filter((u) => getFbImageDedupKey(u) === getFbImageDedupKey(cleanSelected))
                : freshList.slice(0, 1);
            if (freshTarget.length > 0) {
              fbImageBuffer = await tryDownloadFbImageCandidates(freshTarget);
            }
          }

          if (fbImageBuffer) {
            const ext = getImageExtension(fbImageBuffer);
            const targetPath = path.join(dir, `media.${ext}`);
            await fs.writeFile(targetPath, fbImageBuffer);
            const count = fbImages.length || 1;
            const slideSuffix =
              count > 1 && typeof imageIndex === 'number' ? ` (Photo ${imageIndex + 1})` : '';
            job.title =
              (fb?.title && fb.title !== 'Facebook' ? fb.title : 'Facebook Photo') + slideSuffix;
            job.ext = ext;
            job.file = targetPath;
            job.status = 'completed';
            job.stage = 'done';
            job.progress = 100;
            conversionCache.set(cacheKey, {
              id,
              title: job.title,
              ext,
              file: targetPath,
              expiresAt: Date.now() + FILE_TTL_MS,
            });
            if (releaseSlot) releaseSlot();
            return;
          }

          // Photo extraction failed: terminate with clear message, never fall back to random image or yt-dlp
          job.status = 'failed';
          job.restricted = true;
          job.restriction = {
            title: 'Restricted Content',
            subtitle: 'Photo Unavailable',
            message:
              'Could not download the selected image from this Facebook post. The post or image may be private, expired, or restricted.',
          };
          job.error = job.restriction.message;
          await scheduleFailedJobCleanup(id, cacheKey);
          if (releaseSlot) releaseSlot();
          return;
        }

        // Branch B: Facebook Direct Video Stream Download
        if (fb?.videoUrl) {
          job.stage = 'downloading_video';
          job.progress = 5;
          const cleanVidUrl = String(fb.videoUrl).replace(/&amp;/g, '&').replace(/\\u0026/g, '&');
          const res = await fetch(cleanVidUrl, {
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
              'Referer': 'https://www.facebook.com/',
            },
          });
          if (res.ok) {
            const tempVideoPath = path.join(dir, format === 'mp3' ? 'temp_video.mp4' : 'media.mp4');
            await streamResponseToFile(res, tempVideoPath, ({ pct, speed, eta, downloadedBytes, totalBytes }) => {
              if (pct !== null) job.progress = Math.max(5, Math.min(85, Math.round(pct * 0.85)));
              job.speed = speed;
              job.eta = eta;
              job.downloadedBytes = downloadedBytes;
              job.totalBytes = totalBytes;
            });
            const headBuf = Buffer.alloc(100);
            const fh = await fs.open(tempVideoPath, 'r');
            const { bytesRead } = await fh.read(headBuf, 0, 100, 0);
            await fh.close();
            const head = headBuf.slice(0, bytesRead).toString('utf8').trim().toLowerCase();
            const fStat = await fs.stat(tempVideoPath).catch(() => null);
            if (head.startsWith('<!doctype') || head.startsWith('<html') || !fStat || fStat.size < 5000) {
              console.warn('[FB] Video download returned HTML or invalid buffer');
              await fs.unlink(tempVideoPath).catch(() => {});
            } else if (format === 'mp3') {
              job.stage = 'transcoding';
              job.progress = 88;
              const targetAudioPath = path.join(dir, 'media.mp3');
              const bitrate = ['128k', '192k', '320k'].includes(quality) ? quality : '320k';

              await new Promise((resolve, reject) => {
                const ffmpeg = spawn(
                  'ffmpeg',
                  ['-y', '-threads', FFMPEG_THREADS, '-i', tempVideoPath, '-vn', '-b:a', bitrate, targetAudioPath],
                  { windowsHide: true }
                );
                job.activeChild = ffmpeg;
                ffmpeg.on('close', (c) => {
                  job.activeChild = null;
                  c === 0 ? resolve() : reject(new Error('FFmpeg failed'));
                });
                ffmpeg.on('error', (e) => {
                  job.activeChild = null;
                  reject(e);
                });
              });
              await fs.unlink(tempVideoPath).catch(() => {});

              job.title = fb.title || 'Facebook Audio';
              job.ext = 'mp3';
              job.file = targetAudioPath;
              job.status = 'completed';
              job.stage = 'done';
              job.progress = 100;
              conversionCache.set(cacheKey, {
                id,
                title: job.title,
                ext: 'mp3',
                file: targetAudioPath,
                expiresAt: Date.now() + FILE_TTL_MS,
              });
              if (releaseSlot) releaseSlot();
              return;
            } else {
              // format === 'mp4'
              job.stage = 'validating';
              job.progress = 96;
              const check = await validateMp4File(tempVideoPath, job);
              if (!check.valid) {
                throw new Error(check.reason || 'Invalid MP4 file.');
              }
              job.hasVideo = check.hasVideo;
              job.hasAudio = check.hasAudio;
              job.fileSize = check.size;
              job.totalBytes = check.size;
              job.title = fb.title || 'Facebook Video';
              job.ext = 'mp4';
              job.file = tempVideoPath;
              job.status = 'completed';
              job.stage = 'done';
              job.progress = 100;
              conversionCache.set(cacheKey, {
                id,
                title: job.title,
                ext: 'mp4',
                file: tempVideoPath,
                fileSize: check.size,
                expiresAt: Date.now() + FILE_TTL_MS,
              });
              if (releaseSlot) releaseSlot();
              return;
            }
          }
        }
      } catch (fbErr) {
        console.warn('Facebook direct resolution error:', fbErr);
        if (isImageRequest || Boolean(selectedImageUrl) || typeof imageIndex === 'number') {
          job.status = 'failed';
          job.error = 'Could not extract the image from this Facebook post. Please try again.';
          await scheduleFailedJobCleanup(id, cacheKey);
          if (releaseSlot) releaseSlot();
          return;
        }
      }
    }

    let targetDownloadUrl = url;

    // ── TikTok Direct Watermark-Free Video, Audio & Slideshow Resolution ───────
    if (isTikTok) {
      const tt = await resolveTikTokMedia(url, YTDLP);
      if (job.cancelled) return;
      if (tt?.restricted) {
        job.restricted = true;
        job.restriction = tt.restriction;
        throw new Error(tt.restriction.message);
      }

      if (tt?.isImage || isTikTokPhotoUrl(url)) {
        if (!isImageFormat) throw new Error('This TikTok post contains photos. Choose Image to download them.');
        if (!tt?.images?.length) throw new Error(TIKTOK_PHOTOS_UNAVAILABLE);

        const index = imageIndex ?? 0;
        if (!Number.isInteger(index) || !tt.images[index]) throw new Error('The selected TikTok photo is unavailable.');

        job.stage = 'downloading';
        job.progress = 35;
        job.abortController = new AbortController();
        const { signal } = job.abortController;
        const timer = setTimeout(() => job.abortController.abort(), 15000);
        let image;
        try {
          image = await fetchTikTokImage(tt.images[index], signal);
        } finally {
          clearTimeout(timer);
        }
        if (job.cancelled) return;
        const { bytes, ext } = image;
        const file = path.join(dir, `media.${ext}`);
        job.stage = 'validating';
        job.progress = 85;
        await fs.writeFile(file, bytes, { signal });
        await validateTikTokImageFile(file, signal);
        if (job.cancelled) return;

        const title = tt.images.length > 1 ? `${tt.title} (Photo ${index + 1})` : tt.title;
        const fileSize = bytes.length;
        Object.assign(job, { title, ext, file, fileSize, totalBytes: fileSize, status: 'completed', stage: 'done', progress: 100 });
        conversionCache.set(cacheKey, { id, title, ext, file, fileSize, expiresAt: Date.now() + FILE_TTL_MS });
        return;
      }

      if (isImageFormat) throw new Error(TIKTOK_PHOTOS_UNAVAILABLE);
      if (!tt?.isVideo) throw new Error('Could not determine the TikTok post type. Please try again.');
      targetDownloadUrl = tt.canonicalUrl || url;
      try {
        if (format === 'mp3' && tt && (tt.audioUrl || tt.videoUrl)) {
          const srcUrl = tt.audioUrl || tt.videoUrl;
          job.stage = 'downloading_audio';
          job.progress = 10;
          const headers = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            'Referer': 'https://www.tiktok.com/',
          };
          if (tt.cookies) headers['Cookie'] = tt.cookies;

          const res = await fetch(srcUrl, { headers });
          if (res.ok) {
            const tempInputPath = path.join(dir, 'temp_tt_input.bin');
            await streamResponseToFile(res, tempInputPath, ({ pct, speed, eta, downloadedBytes, totalBytes }) => {
              if (pct !== null) job.progress = Math.max(10, Math.min(75, Math.round(pct * 0.75)));
              job.speed = speed;
              job.eta = eta;
              job.downloadedBytes = downloadedBytes;
              job.totalBytes = totalBytes;
            });
            job.stage = 'transcoding';
            job.progress = 85;
            const targetAudioPath = path.join(dir, 'media.mp3');
            const bitrate = ['128k', '192k', '320k'].includes(quality) ? quality : '320k';

            await new Promise((resolve, reject) => {
              const ffmpeg = spawn('ffmpeg', [
                '-y',
                '-threads', FFMPEG_THREADS,
                '-i', tempInputPath,
                '-vn',
                '-b:a', bitrate,
                targetAudioPath,
              ], { windowsHide: true });
              job.activeChild = ffmpeg;
              ffmpeg.on('close', (c) => { job.activeChild = null; c === 0 ? resolve() : reject(new Error('FFmpeg failed')); });
              ffmpeg.on('error', (e) => { job.activeChild = null; reject(e); });
            });
            await fs.unlink(tempInputPath).catch(() => {});

            const aStat = await fs.stat(targetAudioPath).catch(() => null);
            job.title = tt.title || 'TikTok Audio';
            job.ext = 'mp3';
            job.file = targetAudioPath;
            job.fileSize = aStat?.size || null;
            job.totalBytes = aStat?.size || null;
            job.status = 'completed';
            job.stage = 'done';
            job.progress = 100;
            conversionCache.set(cacheKey, { id, title: job.title, ext: 'mp3', file: targetAudioPath, fileSize: job.fileSize, expiresAt: Date.now() + FILE_TTL_MS });
            if (releaseSlot) releaseSlot();
            return;
          }
        }

        if (format === 'mp4' && tt) {
          const picked = pickTikTokVariantForQuality(tt, quality);
          const candidateVariants = [];
          if (picked?.url) candidateVariants.push(picked);
          if (Array.isArray(tt.variants)) {
            for (const v of tt.variants) {
              if (v?.url && !candidateVariants.some((c) => c.url === v.url)) {
                candidateVariants.push(v);
              }
            }
          }
          if (Array.isArray(tt.fallbackVariants)) {
            for (const v of tt.fallbackVariants) {
              if (v?.url && !candidateVariants.some((c) => c.url === v.url)) {
                candidateVariants.push(v);
              }
            }
          }

          let sawConnectTimeout = false;
          for (const cand of candidateVariants) {
            if (job.cancelled) break;
            job.stage = 'downloading_video';
            job.progress = 10;
            const headers = {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
              'Referer': 'https://www.tiktok.com/',
            };
            if (cand.cookies || tt.cookies) headers['Cookie'] = cand.cookies || tt.cookies;

            const dlCtrl = new AbortController();
            const dlConnectTimer = setTimeout(() => dlCtrl.abort(), 9000);
            let res;
            try {
              res = await fetch(cand.url, { headers, signal: dlCtrl.signal });
              clearTimeout(dlConnectTimer);
            } catch (fetchErr) {
              clearTimeout(dlConnectTimer);
              const causeCode = fetchErr?.cause?.code || fetchErr?.name || '';
              if (
                causeCode === 'UND_ERR_CONNECT_TIMEOUT' ||
                causeCode === 'AbortError' ||
                causeCode === 'ETIMEDOUT' ||
                String(fetchErr?.message || '').toLowerCase().includes('timed out')
              ) {
                sawConnectTimeout = true;
              }
              continue;
            }

            if (res.ok) {
              const ct = String(res.headers.get('content-type') || '').toLowerCase();
              if (!ct.includes('text/html') && !ct.includes('application/json')) {
                const targetPath = path.join(dir, 'media.mp4');
                await streamResponseToFile(res, targetPath, ({ pct, speed, eta, downloadedBytes, totalBytes }) => {
                  if (pct !== null) job.progress = Math.max(10, Math.min(85, Math.round(pct * 0.85)));
                  job.speed = speed;
                  job.eta = eta;
                  job.downloadedBytes = downloadedBytes;
                  job.totalBytes = totalBytes;
                });

                job.stage = 'validating';
                job.progress = 96;
                const check = await validateMp4File(targetPath, job);
                if (check.valid) {
                  job.hasVideo = check.hasVideo;
                  job.hasAudio = check.hasAudio;
                  job.watermarkFree = Boolean(cand.watermarkFree);
                  job.fileSize = check.size;
                  job.totalBytes = check.size;
                  job.title = tt.title || 'TikTok Video';
                  job.ext = 'mp4';
                  job.file = targetPath;
                  job.status = 'completed';
                  job.stage = 'done';
                  job.progress = 100;
                  conversionCache.set(cacheKey, {
                    id,
                    title: job.title,
                    ext: 'mp4',
                    file: targetPath,
                    fileSize: check.size,
                    watermarkFree: job.watermarkFree,
                    expiresAt: Date.now() + FILE_TTL_MS,
                  });
                  if (releaseSlot) releaseSlot();
                  return;
                }
                await fs.unlink(targetPath).catch(() => {});
              }
            }
          }

          if (sawConnectTimeout) {
            job.status = 'failed';
            job.error = "TikTok connection timed out. We couldn't connect to TikTok. Please try again.";
            await scheduleFailedJobCleanup(id, cacheKey);
            if (releaseSlot) releaseSlot();
            return;
          }
        }
      } catch (ttErr) {
        console.warn('TikTok direct resolution error:', ttErr);
      }
    }

    const deliverInstagramVideoStream = async (videoUrl, fallbackTitle) => {
      job.stage = 'downloading_video';
      job.progress = 10;
      const res = await fetch(videoUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Referer': 'https://www.instagram.com/',
        },
      });
      if (!res.ok) return false;

      const tempVideoPath = path.join(dir, format === 'mp3' ? 'temp_video.mp4' : 'media.mp4');
      await streamResponseToFile(res, tempVideoPath, ({ pct, speed, eta, downloadedBytes, totalBytes }) => {
        if (pct !== null) job.progress = Math.max(10, Math.min(85, Math.round(pct * 0.85)));
        job.speed = speed;
        job.eta = eta;
        job.downloadedBytes = downloadedBytes;
        job.totalBytes = totalBytes;
      });

      if (format === 'mp3') {
        job.stage = 'transcoding';
        job.progress = 88;
        const targetAudioPath = path.join(dir, 'media.mp3');
        const bitrate = ['128k', '192k', '320k'].includes(quality) ? quality : '320k';

        await new Promise((resolve, reject) => {
          const ffmpeg = spawn('ffmpeg', [
            '-y',
            '-threads', FFMPEG_THREADS,
            '-i', tempVideoPath,
            '-vn',
            '-b:a', bitrate,
            targetAudioPath,
          ], { windowsHide: true });
          job.activeChild = ffmpeg;
          ffmpeg.on('close', (c) => { job.activeChild = null; c === 0 ? resolve() : reject(new Error('FFmpeg failed')); });
          ffmpeg.on('error', (e) => { job.activeChild = null; reject(e); });
        });
        await fs.unlink(tempVideoPath).catch(() => {});

        job.title = fallbackTitle || 'Instagram Audio';
        job.ext = 'mp3';
        job.file = targetAudioPath;
        job.status = 'completed';
        job.stage = 'done';
        job.progress = 100;
        conversionCache.set(cacheKey, { id, title: job.title, ext: 'mp3', file: targetAudioPath, expiresAt: Date.now() + FILE_TTL_MS });
        if (releaseSlot) releaseSlot();
        return true;
      }

      job.stage = 'validating';
      job.progress = 96;
      const check = await validateMp4File(tempVideoPath, job);
      if (!check.valid) throw new Error(check.reason || 'Invalid MP4 file.');
      job.hasVideo = check.hasVideo;
      job.hasAudio = check.hasAudio;
      job.fileSize = check.size;
      job.totalBytes = check.size;
      job.title = fallbackTitle || 'Instagram Video';
      job.ext = 'mp4';
      job.file = tempVideoPath;
      job.status = 'completed';
      job.stage = 'done';
      job.progress = 100;
      conversionCache.set(cacheKey, { id, title: job.title, ext: 'mp4', file: tempVideoPath, fileSize: check.size, expiresAt: Date.now() + FILE_TTL_MS });
      if (releaseSlot) releaseSlot();
      return true;
    };

    // ── Instagram Direct Stream Download (bypasses login wall) ───────────────
    if (url.includes('instagram.com') || url.includes('instagr.am')) {
      if (job.directMediaUrl && (format === 'mp4' || format === 'mp3') && isValidInstagramCdnUrl(job.directMediaUrl)) {
        try {
          if (await deliverInstagramVideoStream(job.directMediaUrl, job.mediaTitle)) {
            return;
          }
        } catch (directIgErr) {
          console.warn('Instagram client-resolved stream failed, falling back to server extractor:', directIgErr?.message || directIgErr);
        }
      }

      try {
        const ig = await resolveInstagramMedia(url);
        if (ig?.restricted && !ig?.loginWallOnly) {
          job.status = 'failed';
          job.restricted = true;
          job.restriction = {
            title: ig.title || 'Restricted Content',
            subtitle: ig.subtitle || 'Content Unavailable',
            message: ig.message || 'This Instagram post is private or unavailable.',
          };
          job.error = job.restriction.message;
          await scheduleFailedJobCleanup(id, cacheKey);
          if (releaseSlot) releaseSlot();
          return;
        }
        if (ig && !ig.restricted) {
          const fetchIgImageCandidate = async (imgUrl) => {
            return fetch(imgUrl, {
              headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                'Referer': 'https://www.instagram.com/',
              },
            });
          };

          if (format === 'jpg' || format === 'png' || format === 'image') {
            const igImages = Array.isArray(ig.images) ? ig.images : [];
            const idx =
              typeof imageIndex === 'number' &&
              imageIndex >= 0 &&
              imageIndex < igImages.length
                ? imageIndex
                : 0;
            const candidateUrls = [];
            if (selectedImageUrl) candidateUrls.push(selectedImageUrl);
            if (igImages[idx] && !candidateUrls.includes(igImages[idx])) {
              candidateUrls.push(igImages[idx]);
            }
            if (!candidateUrls.length && (ig.imageUrl || ig.thumbnail)) {
              candidateUrls.push(ig.imageUrl || ig.thumbnail);
            }

            if (candidateUrls.length > 0) {
              job.stage = 'downloading';
              job.progress = 40;

              let buffer = null;
              for (const targetImg of candidateUrls) {
                const res = await fetchIgImageCandidate(targetImg);
                if (res.ok) {
                  const buf = Buffer.from(await res.arrayBuffer());
                  if (isValidImageBuffer(buf)) {
                    buffer = buf;
                    break;
                  }
                }
              }

              // Retry once with fresh resolution if cached CDN URL expired (403/410)
              if (!buffer) {
                clearInstagramResolveCache();
                const freshIg = await resolveInstagramMedia(url).catch(() => null);
                const freshImg = freshIg?.images?.[idx] || freshIg?.imageUrl || freshIg?.thumbnail;
                if (freshImg) {
                  const freshRes = await fetchIgImageCandidate(freshImg);
                  if (freshRes.ok) {
                    const buf = Buffer.from(await freshRes.arrayBuffer());
                    if (isValidImageBuffer(buf)) buffer = buf;
                  }
                }
              }

              if (buffer) {
                const ext = getImageExtension(buffer);
                const targetPath = path.join(dir, `media.${ext}`);
                await fs.writeFile(targetPath, buffer);
                const slideSuffix =
                  igImages.length > 1 ? ` (Photo ${idx + 1})` : '';
                job.title = (ig.title || 'Instagram Photo') + slideSuffix;
                job.ext = ext;
                job.file = targetPath;
                job.status = 'completed';
                job.stage = 'done';
                job.progress = 100;
                conversionCache.set(cacheKey, { id, title: job.title, ext, file: targetPath, expiresAt: Date.now() + FILE_TTL_MS });
                if (releaseSlot) releaseSlot();
                return;
              }
            }
            // Instagram Photo not found or expired: do not spawn yt-dlp
            job.status = 'failed';
            job.restricted = true;
            job.restriction = {
              title: 'Restricted Content',
              subtitle: 'Content Unavailable',
              message: 'Could not extract photo from this Instagram link. The post may be private, expired, or require login.',
            };
            job.error = job.restriction.message;
            await scheduleFailedJobCleanup(id, cacheKey);
            if (releaseSlot) releaseSlot();
            return;
          }

          if (ig.videoUrl && await deliverInstagramVideoStream(ig.videoUrl, ig.title)) {
            return;
          }
        }
      } catch (igErr) {
        console.warn('Instagram direct resolution error:', igErr);
      }
    }

    const initialCookieInfo = getCookieSourceConfig(targetDownloadUrl);
    const isSocialMedia =
      url.includes('facebook.com') ||
      url.includes('instagram.com') ||
      url.includes('fb.watch') ||
      url.includes('tiktok.com');
    const effectiveTimeoutMs = isSocialMedia ? 45000 : JOB_TIMEOUT_MS;
    const STALL_TIMEOUT_MS = 75000;

    let extractedTitle = '';
    let stderrTail = '';
    let exitCode = -1;
    let timedOut = false;
    let stalled = false;
    let sawAudioStream = false;

    const isYouTube = isYouTubeUrl(targetDownloadUrl);
    const strategies = isYouTube
      ? getYouTubeStrategies(initialCookieInfo.configured)
      : [{ name: 'default', useCookies: true, extraArgs: [] }];

    const runYtDlpAttempt = (strategy) =>
      new Promise((resolve, reject) => {
        if (job.cancelled) return reject(new Error('Download cancelled.'));

        const cookieCtx = strategy.useCookies
          ? prepareYtDlpCookies(targetDownloadUrl, dir)
          : { args: [], cleanup: () => {} };
        const args = buildArgs(dir, format, targetDownloadUrl, quality, cookieCtx.args, strategy.extraArgs || []);
        let child;
        try {
          child = spawnYtDlp(args, {
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
            env: process.env,
          });
        } catch (spawnErr) {
          cookieCtx.cleanup();
          return reject(spawnErr);
        }
        job.activeChild = child;

        let streamIndex = 0;
        let sawFirstStream = false;
        let lineBufOut = '';
        let lineBufErr = '';
        let lastActivityAt = Date.now();

        const processLine = (rawLine, isErr = false) => {
          const line = rawLine.trim();
          if (!line) return;
          lastActivityAt = Date.now();

          if (isErr) {
            stderrTail = (stderrTail + line + '\n').slice(-16384);
          } else if (!extractedTitle && !line.startsWith('[') && !line.startsWith('ERROR:')) {
            extractedTitle = line.slice(0, 140);
            job.title = extractedTitle;
          }

          if (line.includes('[download] Destination:')) {
            if (!sawFirstStream) {
              sawFirstStream = true;
              streamIndex = 0;
              job.stage = format === 'mp4' ? 'downloading_video' : 'downloading';
              job.progress = Math.max(job.progress, 5);
            } else {
              streamIndex = 1;
              if (format === 'mp4') sawAudioStream = true;
              job.stage = format === 'mp4' ? 'downloading_audio' : 'downloading';
              job.progress = Math.max(job.progress, 55);
            }
          }

          // Parse: [download]  42.3% of ~ 50.00MiB at    2.50MiB/s ETA 00:11
          const dlMatch = line.match(/\[download\]\s+([0-9]+(?:\.[0-9]+)?)%(?:\s+of\s+~?\s*([0-9.]+\s*[KMGT]?i?B))?(?:.*?\bat\s+([^\s]+))?(?:.*?\bETA\s+([0-9:]+))?/i);
          if (dlMatch) {
            const pct = parseFloat(dlMatch[1]);
            const totalSizeBytes = dlMatch[2] ? parseSizeToBytes(dlMatch[2]) : null;
            const speedStr = dlMatch[3] && dlMatch[3] !== 'Unknown' ? dlMatch[3] : null;
            const etaStr = dlMatch[4] && dlMatch[4] !== 'Unknown' ? dlMatch[4] : null;

            if (totalSizeBytes) {
              job.totalBytes = totalSizeBytes;
              job.downloadedBytes = Math.round((pct / 100) * totalSizeBytes);
            }
            if (speedStr) job.speed = speedStr;
            if (etaStr) job.eta = etaStr;

            if (format === 'mp4') {
              if (streamIndex === 0) {
                job.stage = 'downloading_video';
                job.progress = Math.min(55, Math.max(5, Math.round(5 + pct * 0.5)));
              } else {
                job.stage = 'downloading_audio';
                job.progress = Math.min(85, Math.max(55, Math.round(55 + pct * 0.3)));
              }
            } else {
              job.stage = 'downloading';
              job.progress = Math.min(80, Math.max(5, Math.round(5 + pct * 0.75)));
            }
          }

          if (line.includes('[ExtractAudio]') || line.includes('[Merger]') || line.includes('[Fixup') || line.includes('[VideoRemuxer]')) {
            job.stage = format === 'mp4' ? 'merging' : 'transcoding';
            job.speed = null;
            job.eta = null;
            job.progress = Math.max(job.progress, 88);
          }
        };

        const flushChunks = (chunk, isErr) => {
          const text = chunk.toString();
          if (isErr) {
            lineBufErr += text;
            const parts = lineBufErr.split(/\r\n|\n|\r/);
            lineBufErr = parts.pop() || '';
            for (const p of parts) processLine(p, true);
          } else {
            lineBufOut += text;
            const parts = lineBufOut.split(/\r\n|\n|\r/);
            lineBufOut = parts.pop() || '';
            for (const p of parts) processLine(p, false);
          }
        };

        child.stdout.on('data', (d) => flushChunks(d, false));
        child.stderr.on('data', (d) => flushChunks(d, true));

        const hardTimer = setTimeout(() => {
          timedOut = true;
          try { child.kill('SIGKILL'); } catch {}
        }, effectiveTimeoutMs);

        const stallInterval = setInterval(() => {
          if (Date.now() - lastActivityAt > STALL_TIMEOUT_MS && job.stage !== 'merging' && job.stage !== 'transcoding') {
            stalled = true;
            try { child.kill('SIGKILL'); } catch {}
          }
        }, 5000);

        child.on('error', (err) => {
          clearTimeout(hardTimer);
          clearInterval(stallInterval);
          cookieCtx.cleanup();
          job.activeChild = null;
          reject(err);
        });

        child.on('close', (code) => {
          clearTimeout(hardTimer);
          clearInterval(stallInterval);
          if (lineBufOut.trim()) processLine(lineBufOut, false);
          if (lineBufErr.trim()) processLine(lineBufErr, true);
          cookieCtx.cleanup();
          job.activeChild = null;
          resolve(code);
        });
      });

    let firstStderrTail = '';
    let retriedTransient = false;
    for (let strategyIndex = 0; strategyIndex < strategies.length; strategyIndex++) {
      const strategy = strategies[strategyIndex];
      timedOut = false;
      stalled = false;
      exitCode = await runYtDlpAttempt(strategy);
      if (job.cancelled || exitCode === 0) break;

      if (!firstStderrTail && stderrTail.trim()) {
        firstStderrTail = stderrTail;
      }

      if (!retriedTransient && (stalled || /timed out|connection|reset|429|503|fragment/i.test(stderrTail))) {
        retriedTransient = true;
        strategyIndex--;
      } else if (
        isYouTube &&
        strategyIndex + 1 < strategies.length &&
        /403|forbidden|failed to extract any player response|not a bot|unable to extract|cookies are no longer valid/i.test(stderrTail)
      ) {
        console.warn(
          `[yt-dlp] strategy "${strategy.name}" failed for ${url}, trying fallback "${strategies[strategyIndex + 1].name}":`,
          stderrTail.trim().slice(-400)
        );
      } else {
        break;
      }

      job.stage = 'initializing';
      job.progress = 2;
      job.speed = null;
      job.eta = null;
      extractedTitle = '';
      sawAudioStream = false;
      stderrTail = '';
    }

    if (job.cancelled) {
      job.status = 'failed';
      job.error = 'Download cancelled.';
      await scheduleFailedJobCleanup(id, cacheKey);
      return;
    }

    if (exitCode !== 0) {
      job.status = 'failed';
      if (timedOut || stalled) {
        if (url.includes('tiktok.com')) {
          job.error = "TikTok connection timed out. We couldn't connect to TikTok. Please try again.";
        } else if (isSocialMedia) {
          job.error = 'Could not download media from Facebook/Instagram. The post may be private or requires login.';
        } else {
          job.error = 'Download timed out or stalled due to slow connection. Please try again.';
        }
      } else {
        const diagnosticStderr = firstStderrTail || stderrTail;
        if (stderrTail.trim()) {
          console.warn(`[yt-dlp] conversion failed (code=${exitCode}) for ${url}:`, stderrTail.trim().slice(-600));
        }
        const restriction = classifyRestriction(diagnosticStderr, url, initialCookieInfo);
        if (restriction) {
          job.restricted = true;
          job.restriction = restriction;
          job.restrictionType = restriction.type;
          job.restrictionTitle = restriction.title;
          job.error = restriction.message;
        } else {
          job.error = friendlyError(diagnosticStderr, url, initialCookieInfo);
        }
      }
      await scheduleFailedJobCleanup(id, cacheKey);
      return;
    }

    const files = await fs.readdir(dir);
    const file = files.find((f) => f.startsWith('media.') && f.endsWith(`.${format}`))
      || files.find((f) => f.startsWith('media.'));

    if (!file) {
      job.status = 'failed';
      job.error = 'Conversion finished but no file was created.';
      await scheduleFailedJobCleanup(id, cacheKey);
      return;
    }

    const title = extractedTitle || job.title || 'tonedrop';
    const ext = path.extname(file).slice(1);
    const filePath = path.join(dir, file);

    if (ext === 'mp4') {
      job.stage = 'validating';
      job.progress = 96;
      const check = await validateMp4File(filePath, job, sawAudioStream);
      if (!check.valid) {
        job.status = 'failed';
        job.error = check.reason || 'Completed MP4 failed validation.';
        await scheduleFailedJobCleanup(id, cacheKey);
        return;
      }
      job.hasVideo = check.hasVideo;
      job.hasAudio = check.hasAudio;
      job.fileSize = check.size;
      job.totalBytes = check.size;
    } else {
      const fStat = await fs.stat(filePath).catch(() => null);
      if (fStat?.size) {
        job.fileSize = fStat.size;
        job.totalBytes = fStat.size;
      }
    }

    job.status = 'completed';
    job.stage = 'done';
    job.progress = 100;
    job.speed = null;
    job.eta = null;
    job.title = title;
    job.ext = ext;
    job.file = filePath;

    // Save to conversion cache for instant repeat downloads
    conversionCache.set(cacheKey, {
      id,
      title,
      ext,
      file: filePath,
      fileSize: job.fileSize || null,
      expiresAt: Date.now() + FILE_TTL_MS,
    });

  } catch (err) {
    job.status = 'failed';
    job.error = err.message || 'Server conversion error';
    if (!job.cancelled) await scheduleFailedJobCleanup(id, cacheKey);
  } finally {
    if (releaseSlot) releaseSlot();
  }
}

// ─── Express App ─────────────────────────────────────────────────────────────
const app = express();
app.use(cors());
app.use(express.json({ limit: '10kb' }));

// Health Check
app.get('/health', (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  const ytCookies = getCookieSourceConfig('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  res.json({
    ok: true,
    ytdlp: YTDLP,
    ytdlpVersion: ytdlpCapabilities.version,
    chromeImpersonate: ytdlpCapabilities.chromeImpersonate,
    proxyConfigured: Boolean(process.env.YTDLP_PROXY),
    uptime: Math.round(process.uptime()),
    time: Date.now(),
    youtubeCookies: {
      configured: ytCookies.configured,
      hasAuthCookies: ytCookies.hasAuthCookies,
      malformed: ytCookies.malformed,
      sourceType: ytCookies.sourceType,
    },
  });
});

// Image Proxy for Web/CORP-restricted CDN previews (Instagram / Facebook)
app.get('/api/image-proxy', async (req, res) => {
  const rawUrl = String(req.query.url || '').trim();
  if (!rawUrl) return res.status(400).send('Missing url');
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return res.status(400).send('Invalid url');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return res.status(400).send('Unsupported protocol');
  }
  const host = parsed.hostname.toLowerCase();
  const allowedHost =
    host.endsWith('cdninstagram.com') ||
    host.endsWith('fbcdn.net') ||
    host.endsWith('fbsbx.com') ||
    host.endsWith('instagram.com');
  if (isTikTokImageUrl(rawUrl)) {
    try {
      const { bytes, mimeType } = await fetchTikTokImage(rawUrl);
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      return res.send(bytes);
    } catch {
      return res.status(502).send('TikTok image preview unavailable');
    }
  }
  if (!allowedHost) {
    return res.status(403).send('Host not allowed');
  }

  try {
    const upstream = await fetch(rawUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Referer': (host.includes('instagram') || host.includes('cdninstagram'))
          ? 'https://www.instagram.com/'
          : 'https://www.facebook.com/',
        'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
    });
    if (!upstream.ok) {
      await upstream.body?.cancel?.().catch(() => {});
      return res.status(upstream.status).send('Upstream error');
    }
    const contentType = upstream.headers.get('content-type') || 'image/jpeg';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=1800');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    if (upstream.body) {
      await pipeline(Readable.fromWeb(upstream.body), res);
      return;
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    return res.send(buf);
  } catch {
    if (!res.headersSent) {
      return res.status(502).send('Proxy fetch failed');
    }
    res.end();
  }
});

// ── 1. FAST METADATA PREVIEW (Instant video & image info) ─────────────────────
app.post('/api/info', async (req, res) => {
  const { url } = req.body || {};
  if (!url || !isAllowedUrl(url)) {
    return res.status(400).json({ error: 'Please provide a valid media link.' });
  }

  const clean = normalizeUrl(url);

  // Fast path 1: Direct Image URL
  if (isDirectImageUrl(clean)) {
    try {
      const u = new URL(clean);
      const name = path.basename(u.pathname).replace(/\.[^/.]+$/, '') || 'HD Image';
      return res.json({
        ok: true,
        title: name,
        author: u.hostname,
        thumbnail: clean,
        isImage: true,
      });
    } catch {}
  }

  // Fast path 2: Facebook Media (Reels, Videos, Photos, Posts)
  if (isFacebookUrl(clean)) {
    try {
      const fb = await resolveFacebookMedia(clean);
      if (fb?.restricted) {
        return res.json({
          ok: false,
          restricted: true,
          restriction: {
            title: 'Restricted Content',
            subtitle: 'Login Required',
            message: fb.message,
          },
        });
      }
      const photoList = fb?.isImage && Array.isArray(fb.images) ? fb.images : [];
      if (fb && !fb.error && ((fb.isImage && photoList.length > 0) || fb.isVideo)) {
        const expectedCount = fb.expectedCount ?? photoList.length;
        console.log('[API/info] Facebook response:', {
          canonicalUrl: fb.canonicalUrl || clean,
          imageCount: photoList.length,
          expectedCount,
          partial: Boolean(fb.partial),
          mediaType: fb.mediaType,
        });
        return res.json({
          ok: true,
          title: fb.title && fb.title !== 'Facebook' ? fb.title : 'Facebook Media',
          author: fb.author || 'Facebook',
          canonicalUrl: fb.canonicalUrl || clean,
          thumbnail: fb.thumbnail || photoList[0] || null,
          imageUrl: fb.isImage ? (photoList[0] || fb.imageUrl || null) : null,
          images: photoList,
          imageCount: photoList.length,
          expectedCount,
          partial: Boolean(fb.partial),
          partialMessage: fb.partialMessage || null,
          mediaType: fb.mediaType || (fb.isMixed ? 'mixed' : fb.isVideo ? 'video' : photoList.length > 1 ? 'carousel' : 'single_image'),
          isMixed: Boolean(fb.isMixed),
          isImage: Boolean(fb.isImage),
          isVideo: Boolean(fb.isVideo),
        });
      }
      return res.json({
        ok: false,
        error:
          fb?.error ||
          'Could not extract photos or video from this Facebook post. Please make sure the post is public and try again.',
      });
    } catch {
      return res.json({
        ok: false,
        error: 'Could not extract media from this Facebook post. Please try again.',
      });
    }
  }

  // Fast path 3: Instagram Media (Reels, Videos, Photos)
  let igLoginRestriction = null;
  if (clean.includes('instagram.com') || clean.includes('instagr.am')) {
    try {
      const ig = await resolveInstagramMedia(clean);
      if (ig?.restricted) {
        const restriction = {
          title: ig.title || 'Restricted Content',
          subtitle: ig.subtitle || 'Content Unavailable',
          message: ig.message,
        };
        if (!ig.loginWallOnly) {
          return res.json({
            ok: false,
            restricted: true,
            restriction,
          });
        }
        // On cloud/datacenter IPs, Instagram can redirect anonymous requests to /accounts/login.
        // Fall through to yt-dlp (with optional server cookies) before reporting login required.
        igLoginRestriction = restriction;
      } else if (ig && (ig.videoUrl || ig.imageUrl || ig.thumbnail || (ig.images && ig.images.length > 0))) {
        const photoList = ig.isImage
          ? (ig.images && ig.images.length > 0 ? ig.images : (ig.imageUrl ? [ig.imageUrl] : []))
          : [];
        const isMixed = Boolean(ig.isMixed || (ig.isImage && ig.isVideo));
        const expectedCount = ig.expectedCount ?? photoList.length;
        console.log('[API/info] Instagram response:', {
          canonicalUrl: ig.canonicalUrl || clean,
          imageCount: photoList.length,
          expectedCount,
          partial: Boolean(ig.partial),
          mediaType: ig.mediaType,
        });
        return res.json({
          ok: true,
          title: ig.title,
          author: ig.author || 'Instagram',
          canonicalUrl: ig.canonicalUrl || clean,
          directVideoUrl: ig.videoUrl || null,
          thumbnail: ig.thumbnail || photoList[0] || ig.imageUrl || null,
          imageUrl: ig.isImage ? (photoList[0] || ig.imageUrl || null) : null,
          images: photoList,
          imageCount: photoList.length,
          expectedCount,
          partial: Boolean(ig.partial),
          partialMessage: ig.partialMessage || null,
          videoCount: ig.videoCount ?? (ig.isVideo ? 1 : 0),
          mediaType: ig.mediaType || (isMixed ? 'mixed' : ig.isVideo ? 'video' : photoList.length > 1 ? 'carousel' : 'single_image'),
          isMixed,
          isImage: Boolean(ig.isImage),
          isVideo: Boolean(ig.isVideo),
          metadataOnly: Boolean(ig.metadataOnly || (ig.isVideo && !ig.videoUrl)),
        });
      }
      if (!igLoginRestriction) {
        return res.json({
          ok: false,
          error: 'Could not extract downloadable photos or video from this Instagram post. Please make sure the post is public and try again.',
        });
      }
    } catch {
      return res.json({
        ok: false,
        error: 'Could not extract media from this Instagram post. Please try again.',
      });
    }
  }

  // Fast path 3: YouTube oEmbed (< 200ms)
  let youtubeOembedStatus = null;
  if (clean.includes('youtube.com') || clean.includes('youtu.be')) {
    try {
      const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(clean)}&format=json`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      const resp = await fetch(oembedUrl, { signal: controller.signal });
      clearTimeout(timer);
      youtubeOembedStatus = resp.status;

      if (resp.ok) {
        const data = await resp.json();
        return res.json({
          ok: true,
          title: data.title || '',
          author: data.author_name || 'YouTube',
          thumbnail: data.thumbnail_url || null,
          isImage: false,
          isVideo: true,
        });
      }
    } catch {}
  }

  if (isTikTokUrl(clean)) {
    try {
      const tt = await resolveTikTokMedia(clean, YTDLP);
      if (tt?.restricted) return res.json({ ok: false, restricted: true, restriction: tt.restriction });
      if (tt?.isImage && !tt.images.length) return res.json({ ok: false, error: TIKTOK_PHOTOS_UNAVAILABLE });
      if (tt?.isImage || tt?.isVideo) {
        const availableResolutions = tt.isVideo ? getTikTokDistinctResolutions(tt) : [];
        return res.json({
          ok: true,
          title: tt.title,
          author: tt.author,
          thumbnail: tt.thumbnail,
          canonicalUrl: tt.canonicalUrl,
          isImage: tt.isImage,
          isVideo: tt.isVideo,
          images: tt.images,
          imageCount: tt.images.length,
          duration: tt.duration || 0,
          watermarkFree: tt.watermarkFree ?? null,
          watermarkFreeReason: tt.watermarkFreeUnavailableReason || null,
          availableResolutions,
        });
      }
    } catch (err) {
      console.warn('TikTok metadata lookup failed:', err.message);
    }
    return res.json({ ok: false, error: 'Could not determine the TikTok post type. Please try again.' });
  }

  // Fast path 5: OpenGraph HTML metadata (Instagram, Twitter/X)
  if (!igLoginRestriction) {
    try {
      const og = await fetchOpenGraphMeta(clean);
      if (og && (og.title || og.thumbnail)) {
        let author = 'Social Media';
        let isIg = false;
        if (clean.includes('instagram.com')) { author = 'Instagram'; isIg = true; }

        const isIgVideo = isIg && clean.includes('/reel');
        const isVideo = isIgVideo;
        const isImage = !isVideo && Boolean(og.thumbnail);

        return res.json({
          ok: true,
          title: og.title || (isImage ? `${author} Photo` : `${author} Media`),
          author,
          thumbnail: og.thumbnail || null,
          imageUrl: og.thumbnail || null,
          images: og.thumbnail ? [og.thumbnail] : [],
          imageCount: og.thumbnail ? 1 : 0,
          isImage,
          isVideo,
          metadataOnly: Boolean(isVideo),
        });
      }
    } catch {}
  }

  // Fallback path 6: fast yt-dlp metadata query (YouTube & general video platforms)
  try {
    const isYouTube = isYouTubeUrl(clean);
    const initialCookieInfo = getCookieSourceConfig(clean);
    const result = await runYtDlpQueryWithFallback(
      clean,
      ['--skip-download', '--print', '%(title)s', '--print', '%(uploader)s', '--print', '%(thumbnail)s'],
      { isYouTube, cookieInfo: initialCookieInfo, timeoutMs: 15000 }
    );

    if (result.code === 0) {
      const lines = result.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
      return res.json({
        ok: true,
        title: lines[0] || 'Detected Media',
        author: lines[1] || 'Web Stream',
        thumbnail: lines[2]?.startsWith('http') ? lines[2] : null,
      });
    }

    const stderr = result.stderr || '';
    if (stderr.trim()) {
      console.warn(`[yt-dlp] /api/info failed (code=${result.code}) for ${clean}:`, stderr.trim().slice(-600));
    }

    // Check if yt-dlp stderr points to any restriction
    const restriction =
      classifyRestriction(stderr, clean, initialCookieInfo) ||
      (youtubeOembedStatus === 401
        ? classifyRestriction('sign in age-restricted', clean)
        : youtubeOembedStatus === 404
        ? classifyRestriction('removed by the uploader', clean)
        : youtubeOembedStatus === 403
        ? classifyRestriction('region-restricted', clean)
        : null);

    if (restriction) {
      return res.json({
        ok: false,
        restricted: true,
        restriction,
      });
    }

    if (igLoginRestriction) {
      return res.json({
        ok: false,
        restricted: true,
        restriction: igLoginRestriction,
      });
    }

    return res.json({ ok: false, error: friendlyError(stderr, clean, initialCookieInfo) });
  } catch {}

  if (igLoginRestriction) {
    return res.json({
      ok: false,
      restricted: true,
      restriction: igLoginRestriction,
    });
  }

  if (youtubeOembedStatus === 401) {
    return res.json({
      ok: false,
      restricted: true,
      restriction: classifyRestriction('sign in age-restricted', clean),
    });
  }
  if (youtubeOembedStatus === 404) {
    return res.json({
      ok: false,
      restricted: true,
      restriction: classifyRestriction('removed by the uploader', clean),
    });
  }
  if (youtubeOembedStatus === 403) {
    return res.json({
      ok: false,
      restricted: true,
      restriction: classifyRestriction('region-restricted', clean),
    });
  }

  res.json({ ok: false });
});

// ── 1b. FILE SIZE PREVIEW (Async non-blocking size lookup) ───────────────────
const fileSizeCache = new Map(); // key -> { data, expiresAt }

async function fetchRemoteContentLength(targetUrl, referer = '', cookies = '') {
  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) return null;
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), 2500);
  let r = null;
  try {
    const headers = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    };
    if (referer) headers.Referer = referer;
    if (cookies) headers.Cookie = cookies;
    r = await fetch(targetUrl, { method: 'HEAD', signal: c.signal, headers, redirect: 'follow' });
    if (!r.ok) return null;
    const len = Number(r.headers.get('content-length'));
    return Number.isFinite(len) && len > 0 ? len : null;
  } catch {
    return null;
  } finally {
    r?.body?.cancel?.().catch(() => {});
    clearTimeout(t);
  }
}

function getTikTokDistinctEntries(tt) {
  const heights = [...new Set((tt?.variants || []).map((v) => Number(v?.height) || 0).filter((h) => h > 0))].sort((a, b) => a - b);
  const byUrl = new Map();
  for (const h of heights) {
    const key = h >= 2160 ? '4k' : `${h}p`;
    const variant = pickTikTokVariantForQuality(tt, key);
    if (!variant?.url) continue;
    byUrl.set(variant.url, { height: h, key, variant });
  }
  let entries = [...byUrl.values()].sort((a, b) => a.height - b.height);
  if (entries.length > 4) {
    // Keep up to 4 evenly spread resolution steps including lowest and highest.
    entries = [entries[0], entries[1], entries[entries.length - 2], entries[entries.length - 1]]
      .filter((entry, idx, arr) => arr.indexOf(entry) === idx);
  }
  return entries;
}

function getTikTokDistinctResolutions(tt) {
  return getTikTokDistinctEntries(tt).map((e) => e.height);
}

function resolutionSubLabel(height) {
  if (height >= 2160) return 'Ultra HD';
  if (height >= 1080) return 'Full HD';
  if (height >= 720) return 'HD';
  return 'SD';
}

function estimateVideoBytesForHeight(formats, duration, targetHeight) {
  if (Array.isArray(formats) && formats.length > 0) {
    const vFormats = formats.filter(
      (f) => f && f.vcodec && f.vcodec !== 'none' && (f.height || 0) <= targetHeight && (f.filesize || f.filesize_approx)
    );
    vFormats.sort((a, b) => (b.height || 0) - (a.height || 0));
    const bestVideo = vFormats[0];
    const aFormats = formats.filter(
      (f) => f && f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none') && (f.filesize || f.filesize_approx)
    );
    aFormats.sort((a, b) => (b.abr || 0) - (a.abr || 0));
    const bestAudio = aFormats[0];
    if (bestVideo) {
      const vSize = bestVideo.filesize || bestVideo.filesize_approx || 0;
      const aSize = bestVideo.acodec && bestVideo.acodec !== 'none' ? 0 : (bestAudio?.filesize || bestAudio?.filesize_approx || 0);
      if (vSize > 0) return Math.round(vSize + aSize);
    }
  }
  if (duration && duration > 0) {
    const mbps = targetHeight >= 2160 ? 12 : targetHeight >= 1080 ? 5 : 2.5;
    return Math.round((mbps * 1000000 / 8) * duration);
  }
  return null;
}

app.post('/api/filesize', async (req, res) => {
  const { url, images, isImage } = req.body || {};
  if (!url || !isAllowedUrl(url)) {
    return res.status(400).json({ ok: false, error: 'Invalid URL.' });
  }
  const clean = normalizeUrl(url);
  const cacheKey = isImage && Array.isArray(images) && images.length > 0
    ? `${clean}::img::${images.length}::${hashImageList(images)}`
    : clean;

  const cached = fileSizeCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return res.json(cached.data);
  }

  let referer = '';
  if (isFacebookUrl(clean)) referer = 'https://www.facebook.com/';
  else if (clean.includes('instagram.com') || clean.includes('instagr.am')) referer = 'https://www.instagram.com/';
  else if (clean.includes('tiktok.com')) referer = 'https://www.tiktok.com/';

  if (isTikTokUrl(clean) && (isImage || isTikTokPhotoUrl(clean))) {
    return res.json({ ok: true, isImage: true });
  }
  if (!isTikTokUrl(clean) && (isImage || isDirectImageUrl(clean) || (Array.isArray(images) && images.length > 0))) {
    const targets = Array.isArray(images) && images.length > 0 ? images : [clean];
    const sizes = [];
    const BATCH_SIZE = IS_LOW_MEMORY ? 3 : 6;
    for (let i = 0; i < targets.length; i += BATCH_SIZE) {
      const chunk = targets.slice(i, i + BATCH_SIZE);
      const chunkSizes = await Promise.all(chunk.map((u) => fetchRemoteContentLength(u, referer)));
      sizes.push(...chunkSizes);
    }
    const valid = sizes.filter((s) => typeof s === 'number' && s > 0);
    const totalImageBytes = valid.reduce((a, b) => a + b, 0);
    const data = {
      ok: true,
      isImage: true,
      imageSizes: sizes,
      primaryImageBytes: sizes[0] || null,
      totalImageBytes: totalImageBytes > 0 ? totalImageBytes : null,
    };
    fileSizeCache.set(cacheKey, { data, expiresAt: Date.now() + 15 * 60 * 1000 });
    pruneMapCache(fileSizeCache, 30);
    return res.json(data);
  }

  if (isTikTokUrl(clean)) {
    try {
      const tt = await resolveTikTokMedia(clean, YTDLP);
      if (!tt?.isVideo) return res.json({ ok: false });
      if (tt && tt.isVideo) {
        const duration = Number(tt.duration) || 0;
        const entries = getTikTokDistinctEntries(tt);
        const mp4Options = await Promise.all(entries.map(async ({ height, key, variant }) => {
          const headBytes = await fetchRemoteContentLength(variant.url, referer, variant.cookies || tt.cookies || '');
          const bytes = headBytes || variant.size || null;
          return {
            key,
            label: height >= 2160 ? '4K' : `${height}p`,
            height,
            sub: resolutionSubLabel(height),
            bytes,
          };
        }));
        const mp4Sizes = Object.fromEntries(mp4Options.map((opt) => [opt.key, opt.bytes]));
        const data = {
          ok: true,
          isImage: false,
          duration,
          mp4Options,
          sizes: {
            mp3: duration > 0
              ? {
                  '128k': Math.round((128000 / 8) * duration),
                  '192k': Math.round((192000 / 8) * duration),
                  '320k': Math.round((320000 / 8) * duration),
                }
              : null,
            mp4: mp4Sizes,
          },
        };
        fileSizeCache.set(cacheKey, { data, expiresAt: Date.now() + 15 * 60 * 1000 });
        pruneMapCache(fileSizeCache, 30);
        return res.json(data);
      }
    } catch {}
  }

  // Fast native HEAD filesize check for cached Facebook / Instagram videos (avoids spawning heavy yt-dlp -J)
  if (isFacebookUrl(clean)) {
    try {
      const fb = await resolveFacebookMedia(clean);
      if (fb?.videoUrl) {
        const bytes = await fetchRemoteContentLength(fb.videoUrl, 'https://www.facebook.com/');
        if (bytes) {
          const data = {
            ok: true,
            isImage: false,
            sizes: { mp4: { '360p': bytes, '720p': bytes, '1080p': bytes } },
          };
          fileSizeCache.set(cacheKey, { data, expiresAt: Date.now() + 15 * 60 * 1000 });
          pruneMapCache(fileSizeCache, 30);
          return res.json(data);
        }
      }
    } catch {}
    return res.json({ ok: false });
  }

  if (clean.includes('instagram.com') || clean.includes('instagr.am')) {
    try {
      const ig = await resolveInstagramMedia(clean);
      if (ig?.videoUrl) {
        const bytes = await fetchRemoteContentLength(ig.videoUrl, 'https://www.instagram.com/');
        if (bytes) {
          const data = {
            ok: true,
            isImage: false,
            sizes: { mp4: { '360p': bytes, '720p': bytes, '1080p': bytes } },
          };
          fileSizeCache.set(cacheKey, { data, expiresAt: Date.now() + 15 * 60 * 1000 });
          pruneMapCache(fileSizeCache, 30);
          return res.json(data);
        }
      }
    } catch {}
    return res.json({ ok: false });
  }

  // On 512MB low-memory hosts, skip spawning a competing yt-dlp -J process just for optional size labels
  if (IS_LOW_MEMORY) {
    return res.json({ ok: false });
  }

  let sizeCookieCtx = null;
  try {
    sizeCookieCtx = prepareYtDlpCookies(clean, TMP_DIR);
    const info = await new Promise((resolve) => {
      const child = spawnYtDlp([
        '--no-playlist',
        '--no-warnings',
        '--no-cache-dir',
        ...getYtDlpJsRuntimeArgs(),
        ...getYtDlpProxyArgs(),
        ...sizeCookieCtx.args,
        '-J',
        '--',
        clean,
      ], { windowsHide: true, env: process.env });
      let stdout = '';
      let settled = false;
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        if (!settled) {
          settled = true;
          resolve(null);
        }
      }, 6000);
      child.stdout.on('data', (d) => (stdout += d.toString()));
      child.on('error', () => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          resolve(null);
        }
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (settled) return;
        settled = true;
        if (code === 0 && stdout.trim()) {
          try {
            return resolve(JSON.parse(stdout));
          } catch {}
        }
        resolve(null);
      });
    });

    if (info) {
      const duration = Number(info.duration) || 0;
      const formats = Array.isArray(info.formats) ? info.formats : [];
      const data = {
        ok: true,
        isImage: false,
        duration,
        sizes: {
          mp3: duration > 0
            ? {
                '128k': Math.round((128000 / 8) * duration),
                '192k': Math.round((192000 / 8) * duration),
                '320k': Math.round((320000 / 8) * duration),
              }
            : null,
          mp4: {
            '360p': estimateVideoBytesForHeight(formats, duration, 360),
            '720p': estimateVideoBytesForHeight(formats, duration, 720),
            '1080p': estimateVideoBytesForHeight(formats, duration, 1080),
            '4k': estimateVideoBytesForHeight(formats, duration, 2160),
          },
        },
      };
      fileSizeCache.set(cacheKey, { data, expiresAt: Date.now() + 15 * 60 * 1000 });
      pruneMapCache(fileSizeCache, 30);
      return res.json(data);
    }
  } catch {} finally {
    sizeCookieCtx?.cleanup();
  }

  return res.json({ ok: false });
});

// ── 2. ASYNCHRONOUS INITIALIZE (ytmp3 Phase 1: returns in < 50ms) ─────────────
// Never blocks the HTTP connection! Guarantees zero 502/504 gateway timeouts.
app.post('/api/convert', async (req, res) => {
  let { url, format, quality, selectedImageUrl, imageIndex, clientJobId, directMediaUrl, mediaTitle } = req.body || {};
  if (clientJobId != null && (typeof clientJobId !== 'string' || !UUID_RE.test(clientJobId))) {
    return res.status(400).json({ error: 'Invalid download ID.' });
  }

  if (typeof url !== 'string' || !isAllowedUrl(url)) {
    return res.status(400).json({ error: 'Please use a supported link (YouTube, TikTok, Facebook, Instagram, or direct image URL).' });
  }

  // Auto-detect format ONLY when format isn't explicitly video/audio or when a specific image URL was selected
  const isImageTarget =
    Boolean(selectedImageUrl) ||
    (!format && typeof imageIndex === 'number') ||
    url.includes('/share/p/') ||
    url.includes('/photo/') ||
    url.includes('/photos/') ||
    url.includes('story_fbid=') ||
    url.includes('/photo.php') ||
    url.includes('fbid=') ||
    isDirectImageUrl(url);

  if (isImageTarget && (!format || (format === 'mp4' && Boolean(selectedImageUrl)))) {
    format = 'jpg';
  }

  const validFormats = ['mp3', 'mp4', 'jpg', 'png', 'image'];
  if (!validFormats.includes(format)) {
    return res.status(400).json({ error: 'Format must be mp3, mp4, or jpg.' });
  }

  const cleanUrl = normalizeUrl(url);
  if (isTikTokUrl(cleanUrl)) {
    if (imageIndex != null && (!Number.isInteger(imageIndex) || imageIndex < 0)) {
      return res.status(400).json({ error: 'Invalid TikTok photo selection.' });
    }
    selectedImageUrl = null;
  }
  const cleanQuality = String(quality || '').toLowerCase().trim() ||
    (format === 'mp3' ? '320k' : format === 'mp4' ? '1080p' : 'original');
  const selectedHash = selectedImageUrl
    ? createHash('sha1').update(String(selectedImageUrl)).digest('hex').slice(0, 10)
    : '';
  const imgKey = typeof imageIndex === 'number'
    ? `::img_${imageIndex}${selectedHash ? `_${selectedHash}` : ''}`
    : selectedHash
    ? `::img_custom_${selectedHash}`
    : '';
  const cacheKey = `${cleanUrl}::${format}::${cleanQuality}${imgKey}`;

  // Check instant cache (if converted recently, deliver in 1ms!)
  const existing = clientJobId ? jobMap.get(clientJobId) : null;
  if (existing) {
    if (existing.cacheKey !== cacheKey || existing.selectedImageUrl !== (selectedImageUrl || null)) {
      return res.status(409).json({ error: 'This download ID belongs to a different request.' });
    }
    return res.json(jobResponse(existing));
  }

  const background = Boolean(clientJobId) || req.body?.background === true;
  const cached = background ? null : conversionCache.get(cacheKey);
  if (cached && fsSync.existsSync(cached.file)) {
    const cachedStat = fsSync.statSync(cached.file);
    return res.json({
      id: cached.id,
      status: 'completed',
      stage: 'done',
      progress: 100,
      title: cached.title,
      ext: cached.ext,
      quality: cached.quality,
      fileSize: cached.fileSize || cachedStat.size || null,
      watermarkFree: cached.watermarkFree ?? null,
      cached: true,
    });
  }

  const id = clientJobId || randomUUID();
  const dir = path.join(TMP_DIR, id);

  const validDirectMediaUrl =
    (cleanUrl.includes('instagram.com') || cleanUrl.includes('instagr.am')) &&
    isValidInstagramCdnUrl(directMediaUrl)
      ? String(directMediaUrl).trim()
      : null;
  const cleanMediaTitle =
    typeof mediaTitle === 'string' && mediaTitle.trim()
      ? mediaTitle.trim().slice(0, 120)
      : null;

  const job = {
    id,
    background,
    url: cleanUrl,
    format,
    quality: cleanQuality,
    selectedImageUrl: selectedImageUrl || null,
    directMediaUrl: validDirectMediaUrl,
    mediaTitle: cleanMediaTitle,
    imageIndex: typeof imageIndex === 'number' ? imageIndex : null,
    dir,
    cacheKey,
    status: 'processing',
    stage: 'starting',
    progress: 0,
    title: 'Processing media…',
    ext: format,
    file: null,
    error: null,
    createdAt: Date.now(),
  };

  jobMap.set(id, job);

  try {
    await jobStore.save(job);
  } catch (err) {
    jobMap.delete(id);
    logJournalError(err);
    return res.status(503).json({ error: 'Could not store this job. Please retry.' });
  }
  if (!job.cancelled) runConversion(job).catch(logJournalError);
  return res.json(jobResponse(job));
});

// ── 3. LIVE PROGRESS POLLING (ytmp3 Phase 2) ─────────────────────────────────
app.get('/api/progress/:id', (req, res) => {
  const { id } = req.params;
  const job = jobMap.get(id);

  if (!job) {
    return res.status(404).json({ error: 'Job expired or not found.' });
  }

  return res.json(jobResponse(job));
});

// ── 3b. CANCEL ACTIVE JOB ────────────────────────────────────────────────────
app.post('/api/cancel/:id', async (req, res) => {
  const { id } = req.params;
  if (!UUID_RE.test(id)) {
    return res.status(400).json({ error: 'Invalid job ID' });
  }
  const job = jobMap.get(id);
  if (!job) {
    return res.json({ ok: true, alreadyGone: true });
  }
  job.cancelled = true;
  job.status = 'cancelled';
  job.stage = 'cancelled';
  job.finishedAt = Date.now();
  const queuedIndex = jobQueue.findIndex((entry) => entry.id === id);
  if (queuedIndex !== -1) jobQueue.splice(queuedIndex, 1)[0].cancel();
  job.error = 'Download cancelled.';
  job.abortController?.abort();
  if (job.activeChild) {
    try { job.activeChild.kill('SIGKILL'); } catch {}
    job.activeChild = null;
  }
  if (job.background) {
    job.file = null;
    await scheduleFailedJobCleanup(id, job.cacheKey);
    await jobStore.save(job).catch(logJournalError);
  } else {
    await removeJob(id, job.cacheKey);
  }
  return res.json({ ok: true });
});

// ── 4. FILE DELIVERY (ytmp3 Phase 3) ─────────────────────────────────────────
const audioStreamCache = new Map(); // cleanUrl -> { streamUrl, expiresAt }

app.post('/api/audio-stream', async (req, res) => {
  const { url } = req.body || {};
  if (!url || !isAllowedUrl(url)) {
    return res.status(400).json({ error: 'Invalid URL.' });
  }
  const cleanUrl = normalizeUrl(url);

  if (isTikTokUrl(cleanUrl)) {
    const tt = await resolveTikTokMedia(cleanUrl, YTDLP);
    if (!tt?.isVideo) return res.status(422).json({ error: 'An audio stream is unavailable for this TikTok post.' });
  }

  // 1. Instant hit if already converted in conversionCache
  for (const q of ['320k', '192k', '128k']) {
    const cached = conversionCache.get(`${cleanUrl}::mp3::${q}`);
    if (cached && cached.file && fsSync.existsSync(cached.file)) {
      return res.json({ ok: true, id: cached.id, isLocalFile: true });
    }
  }

  // 2. Instant hit if resolved stream URL is still fresh
  const streamCached = audioStreamCache.get(cleanUrl);
  if (streamCached && streamCached.expiresAt > Date.now()) {
    return res.json({ ok: true, streamUrl: streamCached.streamUrl });
  }

  // 3. Fast yt-dlp -g resolution (~1.5 - 2.5s, no download or transcode)
  try {
    const initialCookieInfo = getCookieSourceConfig(cleanUrl);
    const result = await runYtDlpQueryWithFallback(
      cleanUrl,
      ['-f', 'bestaudio[ext=m4a]/bestaudio/best', '-g'],
      { isYouTube: isYouTubeUrl(cleanUrl), cookieInfo: initialCookieInfo, timeoutMs: 15000 }
    );
    const streamUrl = (result.stdout || '')
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.startsWith('http'));
    if (result.code === 0 && streamUrl) {
      audioStreamCache.set(cleanUrl, {
        streamUrl,
        expiresAt: Date.now() + 15 * 60 * 1000,
      });
      return res.json({ ok: true, streamUrl });
    }
    if (result.error) {
      return res.status(500).json({ ok: false, error: 'Stream lookup failed.' });
    }
    const stderr = result.stderr || '';
    if (stderr.trim()) {
      console.warn(`[yt-dlp] /api/audio-stream failed (code=${result.code}) for ${cleanUrl}:`, stderr.trim().slice(-600));
    }
    const message = stderr.trim() ? friendlyError(stderr, cleanUrl, initialCookieInfo) : 'Could not resolve audio stream.';
    return res.status(404).json({ ok: false, error: message });
  } catch {
    return res.status(500).json({ ok: false, error: 'Stream lookup failed.' });
  }
});

app.get('/api/file/:id', (req, res) => {
  const { id } = req.params;
  if (!UUID_RE.test(id)) {
    return res.status(400).json({ error: 'Invalid file ID' });
  }

  const job = jobMap.get(id);
  const cached = Array.from(conversionCache.values()).find((c) => c.id === id);
  const entry = job?.file ? job : cached;

  if (!entry || !entry.file || !fsSync.existsSync(entry.file)) {
    return res.status(404).json({ error: 'File expired or not found.' });
  }

  const filename = `${sanitizeFilename(entry.title)}.${entry.ext}`;
  const asciiFilename = filename.replace(/[^ -~]/gu, '_');
  res.setHeader('Content-Disposition', `attachment; filename="${asciiFilename}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
  res.setHeader('Accept-Ranges', 'bytes');

  const stat = fsSync.statSync(entry.file, { throwIfNoEntry: false });
  if (!stat?.size) return res.status(404).json({ error: 'File expired or not found.' });
  const contentType = IMAGE_MIME_TYPES[entry.ext] || (entry.ext === 'mp3' ? 'audio/mpeg' : 'video/mp4');
  res.setHeader('Content-Type', contentType);
  res.setHeader('ETag', `"${id}-${stat.size}-${Math.trunc(stat.mtimeMs)}"`);
  return res.sendFile(entry.file, { acceptRanges: true, cacheControl: false, lastModified: false });

});

// ── Legacy /api/prepare route (for backwards compatibility) ───────────────────
app.post('/api/prepare', async (req, res) => {
  const { url, format } = req.body || {};
  if (!url || !isAllowedUrl(url)) {
    return res.status(400).json({ error: 'Please use a valid video, music, or image link.' });
  }

  const cleanUrl = normalizeUrl(url);
  const cacheKey = `${cleanUrl}::${format || 'mp3'}`;
  const cached = conversionCache.get(cacheKey);

  if (cached && fsSync.existsSync(cached.file)) {
    return res.json({ id: cached.id, title: cached.title, ext: cached.ext });
  }

  const id = randomUUID();
  const dir = path.join(TMP_DIR, id);
  const job = {
    id,
    url: cleanUrl,
    format: format || 'mp3',
    dir,
    cacheKey,
    status: 'processing',
    stage: 'starting',
    progress: 0,
    title: 'Processing media…',
    ext: format || 'mp3',
    file: null,
    error: null,
    createdAt: Date.now(),
  };

  jobMap.set(id, job);
  await jobStore.save(job);
  await runConversion(job);

  if (job.status === 'completed') {
    return res.json({ id: job.id, title: job.title, ext: job.ext });
  }
  return res.status(422).json({ error: job.error || 'Conversion failed.' });
});

export {
  app,
  hasFaststartMoov,
  validateMp4File,
  buildArgs,
  restoreConversions,
  classifyRestriction,
  friendlyError,
  getCookieSourceConfig,
  prepareYtDlpCookies,
  getYtDlpJsRuntimeArgs,
  getYouTubeStrategies,
};

// ─── Clean Startup ───────────────────────────────────────────────────────────
if (!process.env.TONEDROP_NO_LISTEN) {
  await restoreConversions();

  runYtDlpVersion();

  const server = app.listen(PORT, '0.0.0.0', () =>
    console.log(`Tonedrop server running on http://0.0.0.0:${PORT}`)
  );
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`⚠️  Port ${PORT} is already in use by another process.`);
    } else {
      console.error('Server error:', err.message);
    }
  });
}

function runYtDlpVersion() {
  const versionChild = spawnYtDlp(['--version'], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  let out = '';
  versionChild.stdout?.on('data', (d) => (out += d));
  versionChild.on('close', () => {
    ytdlpCapabilities.version = out.trim() || null;
    const impChild = spawnYtDlp(['--list-impersonate-targets'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    let impOut = '';
    impChild.stdout?.on('data', (d) => (impOut += d));
    impChild.on('error', () => {});
    impChild.on('close', () => {
      ytdlpCapabilities.chromeImpersonate = impOut
        .split(/\r?\n/)
        .some((line) => /^\s*chrome\b/i.test(line) && !/unavailable/i.test(line));
      const ytCookies = getCookieSourceConfig('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
      const cookieLabel = ytCookies.malformed
        ? `malformed (${ytCookies.sourceType})`
        : ytCookies.configured
        ? `configured (${ytCookies.sourceType}, auth=${ytCookies.hasAuthCookies}, count=${ytCookies.cookieCount})`
        : 'none';
      console.log(
        `yt-dlp ${ytdlpCapabilities.version || 'unknown'} (using ${YTDLP}, chromeImpersonate=${ytdlpCapabilities.chromeImpersonate}) | ${CONCURRENT_FRAGMENTS} concurrent streams | YouTube cookies: ${cookieLabel} | ytmp3 async engine`
      );
    });
  });
}
