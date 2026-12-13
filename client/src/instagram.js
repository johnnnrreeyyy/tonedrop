import { Platform } from 'react-native';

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

export function isInstagramUrl(value) {
  const s = String(value || '').toLowerCase();
  return s.includes('instagram.com') || s.includes('instagr.am');
}

export function isInstagramCdnUrl(value) {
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

function getIgImageSizeScore(urlStr, width = 0, height = 0) {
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
  const keyIndexMap = new Map();
  let videoSlideCount = 0;

  for (const c of carouselItems) {
    if (!c || typeof c !== 'object') continue;
    const cVideoUrl = getBestIgVideoUrl(c);
    const isChildVideo = Boolean(cVideoUrl || c.is_video === true || c.media_type === 2);
    if (isChildVideo) {
      videoSlideCount++;
      if (cVideoUrl && !videoUrl) videoUrl = cVideoUrl;
      continue;
    }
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
  const missingSlides = declaredSlideCount > carouselItems.length
    ? declaredSlideCount - carouselItems.length
    : 0;
  const expectedImageCount = carouselImages.length + missingSlides;
  const partial = Boolean(missingSlides > 0);

  return {
    ok: true,
    title: String(caption).slice(0, 120),
    author,
    canonicalUrl: targetUrl,
    directVideoUrl: videoUrl || null,
    imageUrl: isPhoto ? (carouselImages[0] || imageUrl) : null,
    thumbnail: carouselImages[0] || imageUrl || null,
    images: isPhoto ? carouselImages : [],
    imageCount: isPhoto ? carouselImages.length : 0,
    expectedCount: isPhoto ? expectedImageCount : 0,
    partial,
    partialMessage: partial
      ? `Showing ${carouselImages.length} of ${expectedImageCount} accessible images (some carousel slides could not be accessed).`
      : null,
    videoCount: videoSlideCount || (isVideo ? 1 : 0),
    mediaType: isMixed
      ? 'mixed'
      : isVideo
      ? 'video'
      : carouselImages.length > 1
      ? 'carousel'
      : 'single_image',
    isMixed,
    isImage: isPhoto,
    isVideo,
    clientResolved: true,
  };
}

function extractEmbeddedMediaFromHtml(rawHtml, shortcode, targetUrl) {
  if (!rawHtml) return null;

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
              ok: false,
              restricted: true,
              restriction: {
                title: 'Restricted Content',
                subtitle: 'Gated or Restricted Post',
                message: 'This Instagram post is age-restricted, private, or requires an account login.',
              },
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
      ok: false,
      restricted: true,
      restriction: {
        title: 'Content Unavailable',
        subtitle: 'Private or Deleted Post',
        message: 'This Instagram post is private, deleted, or unavailable.',
      },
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

  return {
    ok: true,
    title: caption || (isPhoto ? 'Instagram Photo' : 'Instagram Reel'),
    author,
    canonicalUrl: targetUrl,
    directVideoUrl: videoUrl || null,
    imageUrl: isPhoto ? (embedImages[0] || imageUrl) : null,
    thumbnail: embedImages[0] || imageUrl || null,
    images: isPhoto ? embedImages : [],
    imageCount: isPhoto ? embedImages.length : 0,
    expectedCount: isPhoto ? embedImages.length : 0,
    partial: false,
    partialMessage: null,
    videoCount: isVideo ? 1 : 0,
    mediaType: isMixed ? 'mixed' : isVideo ? 'video' : embedImages.length > 1 ? 'carousel' : 'single_image',
    isMixed,
    isImage: isPhoto,
    isVideo,
    clientResolved: true,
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

async function unrollInstagramUrlClient(rawUrl, signal) {
  let targetUrl = String(rawUrl || '').trim().replace(/^\.+/, '');
  if (!/^https?:\/\//i.test(targetUrl)) {
    targetUrl = `https://${targetUrl}`;
  }
  if (targetUrl.includes('instagr.am') || targetUrl.includes('/share/')) {
    try {
      const r = await fetch(targetUrl, {
        signal,
        redirect: 'follow',
        headers: {
          'User-Agent': IG_DESKTOP_UA,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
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
    } catch {}
  }
  return targetUrl;
}

/**
 * Resolves a public Instagram post/Reel directly from the mobile device when
 * the cloud server IP is login-walled by Instagram.
 */
export async function resolveInstagramMediaClient(rawUrl, { signal } = {}) {
  if (Platform.OS === 'web' || !isInstagramUrl(rawUrl)) return null;

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) return { aborted: true };
    signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), 16000);

  try {
    const targetUrl = await unrollInstagramUrlClient(rawUrl, controller.signal);
    if (signal?.aborted) return { aborted: true };

    const isUnresolvedShare = /instagram\.com\/share\//i.test(targetUrl);
    const shortcodeMatch = isUnresolvedShare
      ? null
      : targetUrl.match(/instagram\.com\/(?!share\/)(?:[^/]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i);
    const shortcode = shortcodeMatch ? shortcodeMatch[1] : null;
    if (!shortcode) return null;

    let bestResult = null;
    let embeddedLsd = null;
    const pickBetter = (candidate) => {
      if (!candidate || candidate.restricted || !candidate.ok) return;
      if (!bestResult) {
        bestResult = candidate;
        return;
      }
      const candCount = (candidate.images?.length || 0) + (candidate.videoCount || (candidate.directVideoUrl ? 1 : 0));
      const bestCount = (bestResult.images?.length || 0) + (bestResult.videoCount || (bestResult.directVideoUrl ? 1 : 0));
      if (
        candCount > bestCount ||
        (candidate.isMixed && !bestResult.isMixed && candCount >= bestCount) ||
        (candidate.isVideo && !bestResult.isVideo && candCount >= bestCount)
      ) {
        bestResult = candidate;
      }
    };

    const isReelUrl = /\/reels?\//i.test(targetUrl);
    const ssrUrls = isReelUrl
      ? [`https://www.instagram.com/reel/${shortcode}/`, `https://www.instagram.com/p/${shortcode}/`]
      : [`https://www.instagram.com/p/${shortcode}/`];

    for (const ssrUrl of ssrUrls) {
      try {
        const resp = await fetch(ssrUrl, {
          signal: controller.signal,
          redirect: 'follow',
          headers: IG_NAVIGATION_HEADERS,
        });
        if (resp.ok && !resp.url?.includes('/accounts/login')) {
          const html = await resp.text();
          if (!embeddedLsd) {
            embeddedLsd =
              html.match(/"LSD",\[\],\{"token":"([^"]+)"\}/)?.[1] ||
              html.match(/name="lsd"\s+value="([^"]+)"/)?.[1] ||
              null;
          }
          const structured = extractEmbeddedMediaFromHtml(html, shortcode, targetUrl);
          if (structured?.restricted) return structured;
          if (structured?.ok) {
            pickBetter(structured);
            if (!structured.partial) return bestResult;
          }
        }
      } catch {}
    }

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
          redirect: 'follow',
          headers: {
            'User-Agent': IG_DESKTOP_UA,
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
          },
        });
        if (resp.ok && !resp.url?.includes('/accounts/login')) {
          const rawHtml = await resp.text();
          if (!embeddedLsd) {
            embeddedLsd =
              rawHtml.match(/"LSD",\[\],\{"token":"([^"]+)"\}/)?.[1] ||
              rawHtml.match(/name="lsd"\s+value="([^"]+)"/)?.[1] ||
              null;
          }
          const structured = extractEmbeddedMediaFromHtml(rawHtml, shortcode, targetUrl);
          if (structured?.restricted) return structured;
          if (structured?.ok) {
            pickBetter(structured);
            if (structured.images.length > 1 || (structured.isVideo && !structured.isImage)) {
              return bestResult;
            }
          }
          const parsed = parseEmbedHtmlFallback(rawHtml, shortcode, targetUrl);
          if (parsed?.restricted) return parsed;
          if (parsed?.ok) {
            pickBetter(parsed);
            if (parsed.images.length > 1) return bestResult;
          }
        }
      } catch {}
    }

    // Method 3: Instagram Public GraphQL Endpoint
    try {
      let lsdToken = embeddedLsd;
      if (!lsdToken) {
        try {
          const homeResp = await fetch('https://www.instagram.com/', {
            signal: controller.signal,
            headers: IG_NAVIGATION_HEADERS,
          });
          if (homeResp.ok) {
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
            const gqlResp = await fetch('https://www.instagram.com/graphql/query', {
              method: 'POST',
              signal: controller.signal,
              headers: {
                'User-Agent': IG_DESKTOP_UA,
                'Content-Type': 'application/x-www-form-urlencoded',
                'X-IG-App-ID': '936619743392459',
                'X-FB-LSD': lsdToken,
                'X-ASBD-ID': '129477',
                'Sec-Fetch-Site': 'same-origin',
                'Origin': 'https://www.instagram.com',
                'Referer': `https://www.instagram.com/p/${shortcode}/`,
                'Accept': '*/*',
              },
              body: gqlBody.toString(),
            });
            if (gqlResp.ok && (gqlResp.headers.get('content-type') || '').includes('application/json')) {
              const gData = await gqlResp.json();
              const media =
                gData?.data?.xdt_shortcode_media ||
                gData?.data?.shortcode_media ||
                gData?.data?.xdt_api__v1__media__shortcode__web_info?.items?.[0];
              const parsed = extractImagesFromMediaNode(media, shortcode, targetUrl);
              if (parsed?.ok) {
                pickBetter(parsed);
                if (parsed.images.length > 1 || (parsed.isVideo && !parsed.isImage)) {
                  return bestResult;
                }
              }
            }
          } catch {}
        }
      }
    } catch {}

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
          headers: {
            'User-Agent': 'Mozilla/5.0 (Linux; Android 13; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
            'X-IG-App-ID': '936619743392459',
            'Accept': 'application/json',
          },
        });
        if (apiResp.ok && (apiResp.headers.get('content-type') || '').includes('application/json')) {
          const data = await apiResp.json();
          const item = data?.items?.[0] || data?.graphql?.shortcode_media || data?.data?.xdt_shortcode_media;
          const parsed = extractImagesFromMediaNode(item, shortcode, targetUrl);
          if (parsed?.ok) {
            pickBetter(parsed);
            if (parsed.images.length > 1 || (parsed.isVideo && !parsed.isImage)) return bestResult;
          }
        }
      } catch {}
    }

    if (bestResult) return bestResult;

    for (const ua of ['WhatsApp/2.23.20.0', 'Twitterbot/1.0']) {
      try {
        const ogResp = await fetch(`https://www.instagram.com/p/${shortcode}/`, {
          signal: controller.signal,
          redirect: 'follow',
          headers: {
            'User-Agent': ua,
            'Accept': 'text/html,application/xhtml+xml',
          },
        });
        if (ogResp.ok) {
          const html = unescapeIgString(await ogResp.text());
          const ogVideo = html.match(/<meta[^>]*property=["']og:video(?::secure_url)?["'][^>]*content=["']([^"']+)["']/i)?.[1] || null;
          const ogImage = html.match(/<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i)?.[1] || null;
          const ogTitle = html.match(/<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i)?.[1] || '';

          if (ogVideo || (ogImage && isUsefulIgImage(ogImage))) {
            const isVideo = Boolean(ogVideo) || isReelUrl;
            const isPhoto = !isVideo && Boolean(ogImage);
            return {
              ok: true,
              title: ogTitle ? ogTitle.slice(0, 120) : (isPhoto ? 'Instagram Photo' : 'Instagram Reel'),
              author: 'Instagram',
              canonicalUrl: targetUrl,
              directVideoUrl: ogVideo,
              imageUrl: isPhoto ? ogImage : null,
              thumbnail: ogImage || null,
              images: isPhoto && ogImage ? [ogImage] : [],
              imageCount: isPhoto && ogImage ? 1 : 0,
              expectedCount: isPhoto && ogImage ? 1 : 0,
              partial: false,
              partialMessage: null,
              videoCount: isVideo ? 1 : 0,
              mediaType: isVideo ? 'video' : 'single_image',
              isMixed: false,
              isImage: isPhoto,
              isVideo,
              metadataOnly: Boolean(isVideo && !ogVideo),
              clientResolved: true,
            };
          }
        }
      } catch {}
    }

    return null;
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') return { aborted: true };
    return null;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}
