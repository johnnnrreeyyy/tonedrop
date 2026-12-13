// ─── Instagram Media Extractor (Single Photos, Carousels, Videos, Reels, Mixed) ─
import fsSync from 'node:fs';

const IG_CACHE_TTL_MS = 5 * 60 * 1000;
const IG_CACHE_MAX_ENTRIES = 20;
const igResolveCache = new Map();

function parseCookieHeaderFromText(rawText) {
  if (!rawText || typeof rawText !== 'string') return '';
  const trimmed = rawText.trim();
  if (!trimmed) return '';
  // Netscape cookies.txt format (tab-separated)
  if (trimmed.includes('\t')) {
    const pairs = [];
    for (const line of trimmed.split(/\r?\n/)) {
      const clean = line.trim();
      if (!clean || clean.startsWith('#')) continue;
      const cols = clean.split('\t');
      if (cols.length >= 7 && cols[0].toLowerCase().includes('instagram.com') && cols[5]) {
        pairs.push(`${cols[5]}=${cols[6] ?? ''}`);
      }
    }
    return pairs.join('; ');
  }
  return trimmed.replace(/\r?\n/g, '; ');
}

export function getInstagramCookieHeader() {
  const inline = process.env.INSTAGRAM_COOKIES || process.env.IG_COOKIES;
  if (inline && inline.trim()) {
    return parseCookieHeaderFromText(inline);
  }
  const candidates = [
    process.env.INSTAGRAM_COOKIES_FILE,
    process.env.IG_COOKIES_FILE,
    '/etc/secrets/instagram_cookies.txt',
  ].filter(Boolean);
  for (const filePath of candidates) {
    try {
      if (fsSync.existsSync(filePath)) {
        const parsed = parseCookieHeaderFromText(fsSync.readFileSync(filePath, 'utf8'));
        if (parsed) return parsed;
      }
    } catch {}
  }
  return '';
}

function buildIgHeaders(baseHeaders = {}, cookieHeader = '') {
  if (!cookieHeader) return baseHeaders;
  return { ...baseHeaders, Cookie: cookieHeader };
}

const IG_DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const IG_NAVIGATION_HEADERS = {
  'User-Agent': IG_DESKTOP_UA,
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'none',
  'Sec-Fetch-User': '?1',
  'Upgrade-Insecure-Requests': '1',
};

const IG_FORBIDDEN_SUBTREE_KEYS = new Set([
  'polaris_ordered_timeline_connection',
  'comments_connection',
  'edge_media_to_parent_comment',
  'edge_media_to_comment',
  'edge_media_to_tagged_user',
  'related_topic_pills',
  'chaining',
  'edge_web_media_to_related_media',
  'edge_related_profiles',
  'coauthor_producers',
]);

export function clearInstagramResolveCache() {
  igResolveCache.clear();
}

function decodeHtmlEntities(s) {
  if (!s) return '';
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : _;
    })
    .replace(/&#([0-9]+);/g, (_, dec) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : _;
    })
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function unescapeIgString(s) {
  if (!s) return '';
  return decodeHtmlEntities(
    String(s)
      .replace(/\\\\\//g, '/')
      .replace(/\\\//g, '/')
      .replace(/\\u0026/g, '&')
  ).trim();
}

function isUsefulIgImage(u) {
  if (!u || !/^https?:\/\//i.test(u)) return false;
  const lower = u.toLowerCase();
  if (
    lower.includes('p50x50') ||
    lower.includes('p64x64') ||
    lower.includes('p150x150') ||
    lower.includes('p160x160') ||
    lower.includes('p240x240') ||
    lower.includes('p320x320') ||
    lower.includes('s64x64') ||
    lower.includes('s100x100') ||
    lower.includes('s150x150') ||
    lower.includes('s240x240') ||
    lower.includes('s320x320') ||
    lower.includes('/t51.2885-19/') ||
    lower.includes('profile_pic') ||
    lower.includes('static.cdninstagram.com') ||
    lower.includes('rsrc.php')
  ) {
    return false;
  }
  return true;
}

export function getIgImageSizeScore(urlStr, width = 0, height = 0) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (w > 0 && h > 0) return w * h;
  if (!urlStr) return 0;
  const isCropped = /[?&]stp=[^&]*c\d+\.\d+\./i.test(urlStr);
  const dimMatch = urlStr.match(/[?&]stp=[^&]*?[sp](\d+)x(\d+)/i);
  if (dimMatch) {
    const area = Number(dimMatch[1]) * Number(dimMatch[2]);
    return isCropped ? Math.max(1, area - 1) : area;
  }
  if (!/[?&]stp=[^&]*(?:s\d+x\d+|p\d+x\d+|c\d+\.\d+\.)/i.test(urlStr)) {
    return 10000000;
  }
  return 0;
}

function getBestIgImageUrl(node) {
  if (!node || typeof node !== 'object') return null;
  const candidates = [];
  if (Array.isArray(node.image_versions2?.candidates)) {
    for (const c of node.image_versions2.candidates) {
      if (c?.url) {
        candidates.push({
          url: unescapeIgString(c.url),
          score: getIgImageSizeScore(c.url, c.width, c.height),
        });
      }
    }
  }
  if (Array.isArray(node.display_resources)) {
    for (const d of node.display_resources) {
      if (d?.src) {
        candidates.push({
          url: unescapeIgString(d.src),
          score: getIgImageSizeScore(d.src, d.config_width, d.config_height),
        });
      }
    }
  }
  for (const fallback of [node.display_url, node.display_uri]) {
    if (fallback) {
      candidates.push({
        url: unescapeIgString(fallback),
        score: getIgImageSizeScore(fallback, node.original_width, node.original_height),
      });
    }
  }
  const useful = candidates.filter((c) => isUsefulIgImage(c.url));
  if (useful.length === 0) return null;
  useful.sort((a, b) => b.score - a.score);
  return useful[0].url;
}

function getBestIgVideoUrl(node) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node.video_versions) && node.video_versions.length > 0) {
    const sorted = [...node.video_versions]
      .filter((v) => v?.url)
      .sort((a, b) => ((Number(b.width) || 0) * (Number(b.height) || 0)) - ((Number(a.width) || 0) * (Number(a.height) || 0)));
    if (sorted[0]?.url) return unescapeIgString(sorted[0].url);
  }
  return node.video_url ? unescapeIgString(node.video_url) : null;
}

function addIgImage(raw, list, keyIndexMap, options = {}) {
  const u = unescapeIgString(raw).replace(/["'>\\]+$/, '');
  if (!isUsefulIgImage(u)) return false;

  const mediaId = options.mediaId ? `id:${options.mediaId}` : null;
  let assetKey = u;
  try {
    const parsed = new URL(u);
    assetKey = `asset:${parsed.pathname.split('/').pop() || parsed.pathname}`;
  } catch {}

  let existingIdx = -1;
  if (mediaId && keyIndexMap.has(mediaId)) existingIdx = keyIndexMap.get(mediaId);
  else if (keyIndexMap.has(assetKey)) existingIdx = keyIndexMap.get(assetKey);

  if (existingIdx !== -1) {
    const existing = list[existingIdx];
    if (getIgImageSizeScore(u) > getIgImageSizeScore(existing)) {
      list[existingIdx] = u;
    }
    if (mediaId) keyIndexMap.set(mediaId, existingIdx);
    keyIndexMap.set(assetKey, existingIdx);
    return true;
  }

  const idx = list.length;
  if (mediaId) keyIndexMap.set(mediaId, idx);
  keyIndexMap.set(assetKey, idx);
  list.push(u);
  return true;
}

function extractImagesFromMediaNode(item, shortcode, targetUrl) {
  if (!item || typeof item !== 'object') return null;
  const itemCode = item.code || item.shortcode;
  if (shortcode && itemCode && String(itemCode) !== String(shortcode)) {
    return null;
  }

  let videoUrl = getBestIgVideoUrl(item);
  const imageUrl = getBestIgImageUrl(item);
  const caption = decodeHtmlEntities(
    item.caption?.text ||
    item.edge_media_to_caption?.edges?.[0]?.node?.text ||
    (videoUrl ? 'Instagram Reel' : 'Instagram Post')
  ).trim();
  const author = item.user?.username
    ? `@${item.user.username}`
    : item.owner?.username
    ? `@${item.owner.username}`
    : 'Instagram';

  const carouselItems =
    item.carousel_media ||
    item.edge_sidecar_to_children?.edges?.map((e) => e?.node).filter(Boolean) ||
    [];
  const carouselImages = [];
  const carouselVideos = [];
  const keyIndexMap = new Map();
  let videoSlideCount = 0;
  let imageSlideCount = 0;

  for (const c of carouselItems) {
    if (!c || typeof c !== 'object') continue;
    const cVideoUrl = getBestIgVideoUrl(c);
    const isChildVideo = Boolean(cVideoUrl || c.is_video === true || c.media_type === 2);
    if (isChildVideo) {
      videoSlideCount++;
      if (cVideoUrl) {
        carouselVideos.push(cVideoUrl);
        if (!videoUrl) videoUrl = cVideoUrl;
      }
      continue;
    }
    imageSlideCount++;
    const cUrl = getBestIgImageUrl(c);
    if (cUrl) {
      addIgImage(cUrl, carouselImages, keyIndexMap, { mediaId: c.id || c.pk });
    }
  }

  if (carouselItems.length === 0 && carouselImages.length === 0 && imageUrl && !videoUrl && item.media_type !== 2) {
    addIgImage(imageUrl, carouselImages, keyIndexMap, { mediaId: item.id || item.pk });
  }

  const isMixed = Boolean(carouselImages.length > 0 && (videoSlideCount > 0 || videoUrl));
  const isVideo = Boolean(isMixed || (videoUrl && carouselImages.length === 0) || (videoSlideCount > 0 && carouselImages.length === 0));
  const isPhoto = Boolean(isMixed || (!isVideo && carouselImages.length > 0));
  if (!isVideo && !isPhoto) return null;

  const declaredSlideCount = Math.max(Number(item.carousel_media_count || 0), carouselItems.length);
  const extractedSlideCount = carouselItems.length > 0
    ? carouselImages.length + videoSlideCount
    : carouselImages.length || (isVideo ? 1 : 0);
  const missingSlides = declaredSlideCount > carouselItems.length
    ? declaredSlideCount - carouselItems.length
    : 0;
  const expectedImageCount = carouselImages.length + missingSlides;
  const partial = Boolean(missingSlides > 0);
  const partialMessage = partial
    ? `Showing ${carouselImages.length} of ${expectedImageCount} accessible images (some carousel slides could not be accessed).`
    : null;

  const mediaType = isMixed
    ? 'mixed'
    : isVideo
    ? 'video'
    : carouselImages.length > 1
    ? 'carousel'
    : 'single_image';

  console.log('[IG] Extracted & validated images:', {
    shortcode,
    mediaType,
    extractedCount: carouselImages.length,
    expectedCount: isPhoto ? expectedImageCount : 0,
    videoCount: videoSlideCount || (isVideo ? 1 : 0),
    partial,
  });

  return {
    id: shortcode,
    title: String(caption).slice(0, 120),
    author,
    canonicalUrl: targetUrl,
    videoUrl,
    videos: carouselVideos,
    videoCount: videoSlideCount || (isVideo ? 1 : 0),
    imageUrl: isPhoto ? (carouselImages[0] || imageUrl) : null,
    thumbnail: carouselImages[0] || imageUrl || null,
    images: isPhoto ? carouselImages : [],
    imageCount: isPhoto ? carouselImages.length : 0,
    expectedCount: isPhoto ? expectedImageCount : 0,
    partial,
    partialMessage,
    mediaType,
    isMixed,
    isImage: isPhoto,
    isVideo,
  };
}

function extractLoginNextUrl(redirectUrl) {
  try {
    const parsed = new URL(redirectUrl);
    if (!parsed.pathname.includes('/accounts/login')) return null;
    const next = parsed.searchParams.get('next');
    if (!next) return null;
    const resolved = new URL(next, 'https://www.instagram.com');
    if (resolved.hostname.includes('instagram.com') && /\/(?:p|reel|reels|tv)\/[A-Za-z0-9_-]+/i.test(resolved.pathname)) {
      return resolved.toString();
    }
  } catch {}
  return null;
}

async function unrollInstagramUrl(rawUrl, cookieHeader = '') {
  let targetUrl = String(rawUrl || '').trim().replace(/^\.+/, '');
  if (!/^https?:\/\//i.test(targetUrl)) {
    targetUrl = `https://${targetUrl}`;
  }
  if (targetUrl.includes('instagr.am') || targetUrl.includes('/share/')) {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), 5000);
    try {
      const r = await fetch(targetUrl, {
        signal: c.signal,
        redirect: 'follow',
        headers: buildIgHeaders(IG_NAVIGATION_HEADERS, cookieHeader),
      });
      if (r.url && !r.url.includes('/accounts/login')) {
        targetUrl = r.url;
      } else if (r.url) {
        const nextUrl = extractLoginNextUrl(r.url);
        if (nextUrl) targetUrl = nextUrl;
      }
      if (targetUrl.includes('/share/') && r.ok) {
        const html = await r.text().catch(() => '');
        const canonical =
          html.match(/<link[^>]*rel=["']canonical["'][^>]*href=["'](https:\/\/www\.instagram\.com\/(?:[^"'/]+\/)?(?:p|reel|reels|tv)\/[A-Za-z0-9_-]+[^"']*)["']/i)?.[1] ||
          html.match(/https:\/\/www\.instagram\.com\/(?:p|reel|reels|tv)\/[A-Za-z0-9_-]+/i)?.[0];
        if (canonical) targetUrl = canonical;
      }
    } catch {} finally {
      clearTimeout(t);
    }
  }
  return targetUrl;
}

function cacheIgResult(shortcode, result) {
  if (shortcode && result && !result.restricted && !result.partial) {
    const now = Date.now();
    for (const [k, v] of igResolveCache) {
      if (!v || v.expiresAt <= now) igResolveCache.delete(k);
    }
    igResolveCache.set(shortcode, { data: result, expiresAt: now + IG_CACHE_TTL_MS });
    while (igResolveCache.size > IG_CACHE_MAX_ENTRIES) {
      const oldestKey = igResolveCache.keys().next().value;
      if (oldestKey === undefined) break;
      igResolveCache.delete(oldestKey);
    }
  }
  return result;
}

export function extractEmbeddedMediaFromHtml(rawHtml, shortcode, targetUrl) {
  if (!rawHtml) return null;

  // 1. Try parsing contextJSON (Instagram embed pages embed gql_data as a JSON-encoded string)
  const ctxMatch = rawHtml.match(/"contextJSON"\s*:\s*"((?:\\.|[^"\\])*)"/);
  if (ctxMatch?.[1]) {
    try {
      const ctxStr = JSON.parse(`"${ctxMatch[1]}"`);
      const ctxObj = JSON.parse(ctxStr);
      const media =
        ctxObj?.gql_data?.shortcode_media ||
        ctxObj?.gql_data?.xdt_shortcode_media ||
        ctxObj?.shortcode_media ||
        ctxObj?.xdt_shortcode_media;
      const parsed = extractImagesFromMediaNode(media, shortcode, targetUrl);
      if (parsed) return parsed;
    } catch {}
  }

  // 2. Try parsing inline <script type="application/json"> blocks (Polaris SSR pages)
  const scriptRe = /<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let sm;
  let restrictedNotice = null;
  while ((sm = scriptRe.exec(rawHtml)) !== null) {
    const body = sm[1];
    if (
      !body ||
      (!body.includes('xig_polaris_media') &&
        !body.includes('shortcode_media') &&
        !body.includes('xdt_api__v1__media__shortcode__web_info') &&
        !body.includes('carousel_media'))
    ) {
      continue;
    }
    try {
      const json = JSON.parse(body);
      const seen = new WeakSet();
      const stack = [json];
      while (stack.length > 0) {
        const cur = stack.pop();
        if (!cur || typeof cur !== 'object' || seen.has(cur)) continue;
        seen.add(cur);

        if (Array.isArray(cur)) {
          for (let i = cur.length - 1; i >= 0; i--) {
            if (cur[i] && typeof cur[i] === 'object') stack.push(cur[i]);
          }
          continue;
        }

        if (cur.xig_polaris_media && typeof cur.xig_polaris_media === 'object') {
          const pm = cur.xig_polaris_media;
          if (pm.if_not_gated_logged_out) {
            const parsed = extractImagesFromMediaNode(pm.if_not_gated_logged_out, shortcode, targetUrl);
            if (parsed) return parsed;
          } else if (pm.gating_ruling) {
            restrictedNotice = {
              restricted: true,
              title: 'Restricted Content',
              subtitle: 'Gated or Restricted Post',
              message: 'This Instagram post is age-restricted, private, or requires an account login.',
            };
          }
        }

        if (cur.xdt_shortcode_media || cur.shortcode_media) {
          const parsed = extractImagesFromMediaNode(
            cur.xdt_shortcode_media || cur.shortcode_media,
            shortcode,
            targetUrl
          );
          if (parsed) return parsed;
        }
        if (cur.xdt_api__v1__media__shortcode__web_info?.items?.[0]) {
          const parsed = extractImagesFromMediaNode(
            cur.xdt_api__v1__media__shortcode__web_info.items[0],
            shortcode,
            targetUrl
          );
          if (parsed) return parsed;
        }
        if (
          (Array.isArray(cur.carousel_media) || cur.edge_sidecar_to_children) &&
          (!shortcode || !cur.code || cur.code === shortcode || cur.shortcode === shortcode)
        ) {
          const parsed = extractImagesFromMediaNode(cur, shortcode, targetUrl);
          if (parsed) return parsed;
        }

        for (const [k, val] of Object.entries(cur)) {
          if (IG_FORBIDDEN_SUBTREE_KEYS.has(k)) continue;
          if (val && typeof val === 'object') stack.push(val);
        }
      }
    } catch {}
  }

  return restrictedNotice;
}

function parseEmbedHtmlFallback(rawHtml, shortcode, targetUrl) {
  if (!rawHtml) return null;
  const html = unescapeIgString(rawHtml).replace(/\\+"/g, '"');

  const hasAnyMedia = html.includes('cdninstagram.com') || html.includes('fbcdn.net');
  if (!hasAnyMedia && (html.includes('Page Not Found') || html.includes("isn't available"))) {
    return {
      restricted: true,
      title: 'Content Unavailable',
      subtitle: 'Private or Deleted Post',
      message: 'This Instagram post is private, deleted, or unavailable.',
    };
  }

  let videoUrl = null;
  let imageUrl = null;
  let caption = '';
  let author = 'Instagram';
  const embedImages = [];
  const keyIndexMap = new Map();

  const videoMatch =
    html.match(/"video_url"\s*:\s*"(https:[^"]+)"/i) ||
    html.match(/<video[^>]*src=["'](https:[^"']+)["']/i) ||
    html.match(/<meta[^>]*property=["']og:video(?::secure_url)?["'][^>]*content=["'](https:[^"']+)["']/i);
  if (videoMatch) {
    videoUrl = unescapeIgString(videoMatch[1]);
  }

  const displayUrlRe = /"display_url"\s*:\s*"(https:[^"]+)"/gi;
  let dm;
  while ((dm = displayUrlRe.exec(html)) !== null) {
    addIgImage(dm[1], embedImages, keyIndexMap);
  }

  const imgMatch =
    html.match(/<img[^>]*class=["'][^"']*EmbeddedMediaImage[^"']*["'][^>]*src=["'](https:[^"']+)["']/i) ||
    html.match(/<meta[^>]*property=["']og:image["'][^>]*content=["'](https:[^"']+)["']/i);
  if (imgMatch) {
    imageUrl = unescapeIgString(imgMatch[1]);
    addIgImage(imageUrl, embedImages, keyIndexMap);
  }

  if (!videoUrl && embedImages.length === 0) return null;

  const authorMatch =
    html.match(/class=["']CaptionUsername["'][^>]*>([^<]+)<\/a>/i) ||
    html.match(/"username"\s*:\s*"([A-Za-z0-9_.-]+)"/i) ||
    html.match(/by\s+@([A-Za-z0-9_.-]+)/i);
  if (authorMatch) author = `@${authorMatch[1].replace(/^@/, '')}`;

  const captionMatch =
    html.match(/class=["']Caption["'][^>]*>([\s\S]*?)<\/div>/i) ||
    html.match(/<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i);
  if (captionMatch) {
    caption = captionMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  }

  const isMixed = Boolean(videoUrl && embedImages.length > 0);
  const isVideo = Boolean(videoUrl);
  const isPhoto = Boolean(isMixed || (!isVideo && embedImages.length > 0));
  const mediaType = isMixed
    ? 'mixed'
    : isVideo
    ? 'video'
    : embedImages.length > 1
    ? 'carousel'
    : 'single_image';

  return {
    id: shortcode,
    title: caption || (isPhoto ? 'Instagram Photo' : 'Instagram Reel'),
    author,
    canonicalUrl: targetUrl,
    videoUrl,
    imageUrl: isPhoto ? (embedImages[0] || imageUrl) : null,
    thumbnail: embedImages[0] || imageUrl || null,
    images: isPhoto ? embedImages : [],
    imageCount: isPhoto ? embedImages.length : 0,
    expectedCount: isPhoto ? embedImages.length : 0,
    partial: false,
    partialMessage: null,
    mediaType,
    isMixed,
    isImage: isPhoto,
    isVideo,
  };
}

export async function resolveInstagramMedia(rawUrl) {
  const envCookieHeader = getInstagramCookieHeader();
  const targetUrl = await unrollInstagramUrl(rawUrl, envCookieHeader);
  const isUnresolvedShare = /instagram\.com\/share\//i.test(targetUrl);
  const shortcodeMatch = isUnresolvedShare
    ? null
    : targetUrl.match(/instagram\.com\/(?!share\/)(?:[^/]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i);
  const shortcode = shortcodeMatch ? shortcodeMatch[1] : null;
  if (!shortcode) {
    if (isUnresolvedShare) {
      return {
        restricted: true,
        loginWallOnly: true,
        title: 'Restricted Content',
        subtitle: 'Unavailable or Login Required',
        message: 'This Instagram share link requires a login or could not be resolved on the server.',
      };
    }
    if (targetUrl.includes('instagram.com/')) {
      return {
        restricted: true,
        title: 'Unsupported Instagram Link',
        subtitle: 'Post Link Required',
        message: 'Please paste a direct Instagram post, photo, carousel, or Reel link (e.g. instagram.com/p/... or /reel/...).',
      };
    }
    return null;
  }

  console.log('[IG] Target post identified:', { inputUrl: rawUrl, targetUrl, shortcode });

  const cached = igResolveCache.get(shortcode);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 14000);
  let bestResult = null;
  let embeddedLsd = null;
  let sawGatedOrLogin = false;
  let confirmedRestricted = false;

  const pickBetter = (candidate) => {
    if (!candidate || candidate.restricted) return;
    if (!bestResult) {
      bestResult = candidate;
      return;
    }
    const candCount = (candidate.images?.length || 0) + (candidate.videoCount || (candidate.videoUrl ? 1 : 0));
    const bestCount = (bestResult.images?.length || 0) + (bestResult.videoCount || (bestResult.videoUrl ? 1 : 0));
    if (
      candCount > bestCount ||
      (candidate.isMixed && !bestResult.isMixed && candCount >= bestCount) ||
      (candidate.isVideo && !bestResult.isVideo && candCount >= bestCount)
    ) {
      bestResult = candidate;
    }
  };

  try {
    // Method 1: Direct post/reel page SSR HTML (Polaris xig_polaris_media returns full carousels, videos, and mixed posts in ~700ms)
    const isReelUrl = /\/reels?\//i.test(targetUrl);
    const ssrUrls = isReelUrl
      ? [`https://www.instagram.com/reel/${shortcode}/`, `https://www.instagram.com/p/${shortcode}/`]
      : [`https://www.instagram.com/p/${shortcode}/`];

    for (const ssrUrl of ssrUrls) {
      try {
        const ssrResp = await fetch(ssrUrl, {
          signal: controller.signal,
          headers: buildIgHeaders(IG_NAVIGATION_HEADERS, envCookieHeader),
          redirect: 'follow',
        });
        if (ssrResp.ok) {
          if (ssrResp.url?.includes('/accounts/login')) {
            sawGatedOrLogin = true;
          } else {
            const ssrHtml = await ssrResp.text();
            embeddedLsd =
              ssrHtml.match(/"LSD",\[\],\{"token":"([^"]+)"\}/)?.[1] ||
              ssrHtml.match(/name="lsd"\s+value="([^"]+)"/)?.[1] ||
              null;
            const structured = extractEmbeddedMediaFromHtml(ssrHtml, shortcode, targetUrl);
            if (structured?.restricted) {
              sawGatedOrLogin = true;
              confirmedRestricted = true;
            } else if (structured) {
              pickBetter(structured);
              if (!structured.partial) {
                clearTimeout(timer);
                return cacheIgResult(shortcode, bestResult);
              }
            }
            if (/isn't available|page not found|sorry, this page/i.test(ssrHtml) && !bestResult) {
              sawGatedOrLogin = true;
              confirmedRestricted = true;
            }
            break;
          }
        }
      } catch {}
    }

    // Method 2: Public Embed Pages (/embed/captioned/ and /embed/)
    const embedEndpoints = isReelUrl
      ? [
          `https://www.instagram.com/reel/${shortcode}/embed/captioned/`,
          `https://www.instagram.com/p/${shortcode}/embed/captioned/`,
          `https://www.instagram.com/reel/${shortcode}/embed/`,
          `https://www.instagram.com/p/${shortcode}/embed/`,
        ]
      : [
          `https://www.instagram.com/p/${shortcode}/embed/captioned/`,
          `https://www.instagram.com/p/${shortcode}/embed/`,
        ];
    for (const embedUrl of embedEndpoints) {
      try {
        const resp = await fetch(embedUrl, {
          signal: controller.signal,
          headers: buildIgHeaders({
            'User-Agent': IG_DESKTOP_UA,
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
          }, envCookieHeader),
          redirect: 'follow',
        });

        if (resp.ok) {
          if (resp.url?.includes('/accounts/login')) {
            sawGatedOrLogin = true;
            continue;
          }
          const rawHtml = await resp.text();
          if (!embeddedLsd) {
            embeddedLsd =
              rawHtml.match(/"LSD",\[\],\{"token":"([^"]+)"\}/)?.[1] ||
              rawHtml.match(/name="lsd"\s+value="([^"]+)"/)?.[1] ||
              null;
          }

          const structured = extractEmbeddedMediaFromHtml(rawHtml, shortcode, targetUrl);
          if (structured?.restricted) {
            sawGatedOrLogin = true;
            confirmedRestricted = true;
          } else if (structured) {
            pickBetter(structured);
            if (structured.images.length > 1 || (structured.isVideo && !structured.isImage)) {
              clearTimeout(timer);
              return cacheIgResult(shortcode, bestResult);
            }
          }

          const parsed = parseEmbedHtmlFallback(rawHtml, shortcode, targetUrl);
          if (parsed?.restricted) {
            clearTimeout(timer);
            return parsed;
          }
          if (parsed) {
            pickBetter(parsed);
            if (parsed.images.length > 1) {
              clearTimeout(timer);
              return cacheIgResult(shortcode, bestResult);
            }
          }
        }
      } catch {}
    }

    // Method 3: Instagram Public GraphQL Endpoint
    try {
      let lsdToken = embeddedLsd;
      let csrfToken = envCookieHeader.match(/(?:^|;\s*)csrftoken=([^;]+)/i)?.[1] || null;
      let cookieHeader = envCookieHeader;
      if (!lsdToken) {
        try {
          const homeResp = await fetch('https://www.instagram.com/', {
            signal: controller.signal,
            headers: buildIgHeaders(IG_NAVIGATION_HEADERS, envCookieHeader),
          });
          if (homeResp.ok) {
            const setCookies = homeResp.headers.getSetCookie?.() || [];
            const cookiePairs = envCookieHeader ? [envCookieHeader] : [];
            for (const sc of setCookies) {
              const kv = sc.split(';')[0];
              if (kv) cookiePairs.push(kv);
              const cm = kv.match(/^csrftoken=([^;]+)/i);
              if (cm && !csrfToken) csrfToken = cm[1];
            }
            if (cookiePairs.length > 0) cookieHeader = cookiePairs.join('; ');

            const homeHtml = await homeResp.text();
            lsdToken =
              homeHtml.match(/"LSD",\[\],\{"token":"([^"]+)"\}/)?.[1] ||
              homeHtml.match(/name="lsd"\s+value="([^"]+)"/)?.[1] ||
              null;
          }
        } catch {}
      }

      if (lsdToken) {
        const docIds = ['8845758582119845', '10015901848480474'];
        for (const docId of docIds) {
          try {
            const gqlBody = new URLSearchParams({
              lsd: lsdToken,
              variables: JSON.stringify({ shortcode }),
              doc_id: docId,
            });
            const headers = {
              'User-Agent': IG_DESKTOP_UA,
              'Content-Type': 'application/x-www-form-urlencoded',
              'X-IG-App-ID': '936619743392459',
              'X-FB-LSD': lsdToken,
              'X-ASBD-ID': '129477',
              'Sec-Fetch-Site': 'same-origin',
              'Origin': 'https://www.instagram.com',
              'Referer': `https://www.instagram.com/p/${shortcode}/`,
              'Accept': '*/*',
            };
            if (csrfToken) headers['X-CSRFToken'] = csrfToken;
            if (cookieHeader) headers['Cookie'] = cookieHeader;

            const gqlResp = await fetch('https://www.instagram.com/graphql/query', {
              method: 'POST',
              signal: controller.signal,
              headers,
              body: gqlBody.toString(),
            });
            if (gqlResp.ok) {
              const ct = gqlResp.headers.get('content-type') || '';
              if (ct.includes('application/json')) {
                const gData = await gqlResp.json();
                const media =
                  gData?.data?.xdt_shortcode_media ||
                  gData?.data?.shortcode_media ||
                  gData?.data?.xdt_api__v1__media__shortcode__web_info?.items?.[0];
                const parsed = extractImagesFromMediaNode(media, shortcode, targetUrl);
                if (parsed) {
                  pickBetter(parsed);
                  if (parsed.images.length > 1 || (parsed.isVideo && !parsed.isImage)) {
                    clearTimeout(timer);
                    return cacheIgResult(shortcode, bestResult);
                  }
                }
              }
            }
          } catch {}
        }
      }
    } catch {}

    // Method 4: Instagram Web API (?__a=1&__d=dis)
    const webApiUrls = isReelUrl
      ? [
          `https://www.instagram.com/reel/${shortcode}/?__a=1&__d=dis`,
          `https://www.instagram.com/p/${shortcode}/?__a=1&__d=dis`,
        ]
      : [`https://www.instagram.com/p/${shortcode}/?__a=1&__d=dis`];
    for (const webApiUrl of webApiUrls) {
      try {
        const apiResp = await fetch(webApiUrl, {
          signal: controller.signal,
          headers: buildIgHeaders({
            'User-Agent': 'Mozilla/5.0 (Linux; Android 13; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
            'X-IG-App-ID': '936619743392459',
            'Accept': 'application/json',
          }, envCookieHeader),
        });

        if (apiResp.ok) {
          const contentType = apiResp.headers.get('content-type') || '';
          if (contentType.includes('application/json')) {
            const data = await apiResp.json();
            const item =
              data?.items?.[0] ||
              data?.graphql?.shortcode_media ||
              data?.data?.xdt_shortcode_media;
            const parsed = extractImagesFromMediaNode(item, shortcode, targetUrl);
            if (parsed) {
              pickBetter(parsed);
              if (parsed.images.length > 1 || (parsed.isVideo && !parsed.isImage)) {
                clearTimeout(timer);
                return cacheIgResult(shortcode, bestResult);
              }
            }
          }
        }
      } catch {}
    }

    if (bestResult) {
      clearTimeout(timer);
      return cacheIgResult(shortcode, bestResult);
    }

    // Method 5: Crawler UA OG fallback (only when structured methods yielded nothing)
    const crawlerUAs = ['Twitterbot/1.0', 'WhatsApp/2.23.20.0', 'facebookexternalhit/1.1'];
    for (const ua of crawlerUAs) {
      try {
        const ogResp = await fetch(`https://www.instagram.com/p/${shortcode}/`, {
          signal: controller.signal,
          headers: {
            'User-Agent': ua,
            'Accept': 'text/html,application/xhtml+xml',
          },
          redirect: 'follow',
        });
        if (ogResp.ok) {
          const html = unescapeIgString(await ogResp.text());
          const ogVideo = html.match(/<meta[^>]*property=["']og:video(?::secure_url)?["'][^>]*content=["']([^"']+)["']/i)?.[1] || null;
          const ogImage = html.match(/<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i)?.[1] || null;
          const ogTitle = html.match(/<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i)?.[1] || '';

          if (ogVideo || (ogImage && isUsefulIgImage(ogImage))) {
            const isVideo = Boolean(ogVideo) || targetUrl.includes('/reel');
            const isPhoto = !isVideo && Boolean(ogImage);
            clearTimeout(timer);
            return cacheIgResult(shortcode, {
              id: shortcode,
              title: ogTitle ? ogTitle.slice(0, 120) : (isPhoto ? 'Instagram Photo' : 'Instagram Reel'),
              author: 'Instagram',
              canonicalUrl: targetUrl,
              videoUrl: ogVideo,
              videos: ogVideo ? [ogVideo] : [],
              videoCount: isVideo ? 1 : 0,
              imageUrl: isPhoto ? ogImage : null,
              thumbnail: ogImage || null,
              images: isPhoto && ogImage ? [ogImage] : [],
              imageCount: isPhoto && ogImage ? 1 : 0,
              expectedCount: isPhoto && ogImage ? 1 : 0,
              partial: false,
              partialMessage: null,
              mediaType: isVideo ? 'video' : 'single_image',
              isMixed: false,
              isImage: isPhoto,
              isVideo,
              metadataOnly: Boolean(isVideo && !ogVideo),
            });
          }
        }
      } catch {}
    }

    clearTimeout(timer);
    if (sawGatedOrLogin) {
      return {
        restricted: true,
        loginWallOnly: !confirmedRestricted,
        title: 'Restricted Content',
        subtitle: 'Unavailable or Login Required',
        message: 'This Instagram post is private, unavailable, or requires an account login.',
      };
    }
    return bestResult ? cacheIgResult(shortcode, bestResult) : null;
  } catch {
    clearTimeout(timer);
    return bestResult ? cacheIgResult(shortcode, bestResult) : null;
  }
}
