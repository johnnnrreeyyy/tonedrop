// ─── TikTok Media Extractor (Watermark-Free HD/SD Videos, Audio, Slideshows) ─

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const TT_CACHE_TTL_MS = 5 * 60 * 1000;
const ttResolveCache = new Map();
const ttPending = new Map();
const TIKTOK_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const POST_PATH = /^\/@[\w.-]+\/(video|photo)\/(\d+)\/?$/i;
export const TIKTOK_PHOTOS_UNAVAILABLE = 'Could not extract the photos from this TikTok post. Please try again.';

function parseTikTokUrl(value) {
  try {
    const raw = String(value || '').trim();
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.username || url.password || url.port) return null;
    return /^(?:(?:www|m|vm|vt)\.)?tiktok\.com$/i.test(url.hostname) ? url : null;
  } catch {
    return null;
  }
}

export function isTikTokUrl(value) {
  return Boolean(parseTikTokUrl(value));
}

export function isTikTokPhotoUrl(value) {
  return parseTikTokUrl(value)?.pathname.match(POST_PATH)?.[1]?.toLowerCase() === 'photo';
}

function getCanonicalPost(value) {
  const match = parseTikTokUrl(value)?.pathname.match(POST_PATH);
  return match ? `https://www.tiktok.com${match[0].replace(/\/$/, '')}` : null;
}

export function isTikTokImageUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      /(?:^|\.)(?:tiktokcdn(?:-us|-eu|-sg|-in)?\.com|tiktokcdn\.net|tiktokv\.com|byteoversea\.com|ibytedtos\.com|byteimg\.com|tikwm\.com)$/i.test(url.hostname);
  } catch {
    return false;
  }
}

function getPhotoUrls(urls) {
  const photos = new Map();
  for (const url of urls.filter(isTikTokImageUrl)) {
    const { pathname } = new URL(url);
    const asset = pathname.replace(/~[^/]*$/, '');
    if (!photos.has(asset)) photos.set(asset, url);
  }
  return [...photos.values()];
}

function photoResult(targetUrl, images, metadata = {}) {
  return {
    ...metadata,
    canonicalUrl: targetUrl,
    title: metadata.title || 'TikTok Photo Post',
    author: metadata.author || 'TikTok Creator',
    thumbnail: images[0] || null,
    images,
    isImage: true,
    isVideo: false,
  };
}

export async function unrollTikTokUrl(rawUrl) {
  let current = parseTikTokUrl(rawUrl);
  if (!current) return '';
  const signal = AbortSignal.timeout(8000);
  try {
    for (let hop = 0; hop < 5; hop++) {
      const canonical = getCanonicalPost(current);
      if (canonical) return canonical;
      const res = await fetch(current, { redirect: 'manual', signal, headers: { 'User-Agent': TIKTOK_UA } });
      if (res.ok && res.headers.get('content-type')?.includes('text/html')) {
        const html = await res.text();
        const canonicalTag = html.match(/<link\b[^>]*\brel=["']canonical["'][^>]*>/i)?.[0];
        return getCanonicalPost(canonicalTag?.match(/\bhref=["']([^"']+)["']/i)?.[1]) || '';
      }
      await res.body?.cancel();
      const location = res.headers.get('location');
      if (res.status < 300 || res.status >= 400 || !location) break;
      current = parseTikTokUrl(new URL(location, current));
      if (!current) break;
    }
  } catch {}
  return getCanonicalPost(current) || '';
}

function getTikTokCacheKey(url) {
  const parsed = parseTikTokUrl(url);
  const match = parsed?.pathname.match(POST_PATH);
  return match ? `id:${match[2]}` : `${parsed?.hostname}${parsed?.pathname}`;
}

function cacheTikTokResult(url, canonicalUrl, data) {
  if (!data || data.restricted || (data.isImage && !data.images.length)) return data;
  if (ttResolveCache.size > 512) {
    for (const [key, entry] of ttResolveCache) {
      if (entry.expiresAt <= Date.now()) ttResolveCache.delete(key);
    }
    while (ttResolveCache.size > 512) ttResolveCache.delete(ttResolveCache.keys().next().value);
  }
  const entry = { data, expiresAt: Date.now() + TT_CACHE_TTL_MS };
  ttResolveCache.set(getTikTokCacheKey(url), entry);
  if (canonicalUrl) ttResolveCache.set(getTikTokCacheKey(canonicalUrl), entry);
  return data;
}

function extractHeightFromGear(gearName, fallback = 720) {
  const g = String(gearName || '').toLowerCase();
  if (g.includes('2160') || g.includes('4k')) return 2160;
  if (g.includes('1080')) return 1080;
  if (g.includes('720')) return 720;
  if (g.includes('540')) return 540;
  if (g.includes('480')) return 480;
  if (g.includes('360')) return 360;
  return fallback;
}

export function pickTikTokVariantForQuality(tt, quality = '1080p') {
  if (!tt) return null;
  const variants = Array.isArray(tt.variants) ? tt.variants.filter((v) => v?.url) : [];
  if (variants.length === 0) {
    return tt.videoUrl ? { url: tt.videoUrl, watermarkFree: Boolean(tt.watermarkFree), cookies: tt.cookies || '' } : null;
  }

  const q = String(quality || '').toLowerCase();
  const pMatch = q.match(/(\d{3,4})p/);
  let maxHeight = 1080;
  if (q.includes('4k') || q.includes('2160')) maxHeight = 2160;
  else if (pMatch) maxHeight = Number(pMatch[1]);

  const isH264 = (v) => {
    const c = String(v?.codec || '').toLowerCase();
    return c === 'h264' || (!c.includes('bytevc') && !c.includes('hevc') && !c.includes('h265'));
  };

  // Sort descending by height, preferring H.264 over HEVC/ByteVC1 at equal height, then bitrate/size.
  const sortedDesc = [...variants].sort((a, b) => {
    const hDiff = (b.height || 0) - (a.height || 0);
    if (hDiff !== 0) return hDiff;
    const h264Diff = Number(isH264(b)) - Number(isH264(a));
    if (h264Diff !== 0) return h264Diff;
    return (b.bitrate || b.size || 0) - (a.bitrate || a.size || 0);
  });

  const matching = sortedDesc.find((v) => (v.height || 0) <= maxHeight);
  if (matching) return matching;

  // When requested height is below the lowest variant, pick the smallest available stream.
  return sortedDesc[sortedDesc.length - 1];
}

function normalizeTikTokRestriction(msg) {
  const lower = String(msg || '').toLowerCase();
  if (/\bprivate\b/.test(lower) || lower.includes('10222')) {
    return {
      restricted: true,
      restriction: {
        title: 'Private TikTok Post',
        subtitle: 'Account Privacy Restriction',
        message: 'This TikTok post is private or restricted by its creator and cannot be downloaded.',
      },
    };
  }
  if (lower.includes('not found') || lower.includes('deleted') || lower.includes("doesn't exist") || lower.includes('10204') || lower.includes('10216')) {
    return {
      restricted: true,
      restriction: {
        title: 'Content Unavailable',
        subtitle: 'Post Removed or Unavailable',
        message: 'This TikTok post has been deleted or is unavailable.',
      },
    };
  }
  if (lower.includes('region') || lower.includes('country')) {
    return {
      restricted: true,
      restriction: {
        title: 'Region Restricted',
        subtitle: 'Geo-Blocked Content',
        message: 'This TikTok post is restricted in this region.',
      },
    };
  }
  return null;
}

async function resolveTikTokProvider(targetUrl) {
  const canonicalKey = getTikTokCacheKey(targetUrl);
  for (let attempt = 1; attempt <= 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const resp = await fetch('https://www.tikwm.com/api/', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Accept': 'application/json',
        },
        body: new URLSearchParams({ url: targetUrl, hd: '1' }),
      });

      if (resp.ok) {
        const json = await resp.json();
        if (json?.code === 0 && json?.data) {
          const d = json.data;
          const rawImages = Array.isArray(d.images) ? d.images : [];
          const images = getPhotoUrls(rawImages);
          const isImage = isTikTokPhotoUrl(targetUrl) || rawImages.length > 0;
          const derivedCanonical =
            getCanonicalPost(targetUrl) ||
            (d.id && d.author?.unique_id
              ? getCanonicalPost(`https://www.tiktok.com/@${d.author.unique_id}/${isImage ? 'photo' : 'video'}/${d.id}`)
              : null) ||
            targetUrl;
          if (isImage) {
            clearTimeout(timer);
            return photoResult(derivedCanonical, images, {
              id: d.id,
              title: d.title,
              author: d.author?.nickname || d.author?.unique_id,
            });
          }

          const variants = [];
          if (d.hdplay) {
            variants.push({
              url: d.hdplay,
              quality: 'hd',
              height: 720,
              size: Number(d.hd_size) || null,
              watermarkFree: true,
              cookies: '',
            });
          }
          if (d.play && d.play !== d.hdplay) {
            variants.push({
              url: d.play,
              quality: 'sd',
              height: 576,
              size: Number(d.size) || null,
              watermarkFree: true,
              cookies: '',
            });
          }

          const hasCleanVideo = variants.length > 0;
          const wmVideoUrl = !hasCleanVideo && d.wmplay ? d.wmplay : null;
          const watermarkFree = hasCleanVideo;
          const bestCleanUrl = variants[0]?.url || null;

          if ((hasCleanVideo || wmVideoUrl) && (Number(d.duration) > 0 || !isImage)) {
            const result = {
              id: d.id || canonicalKey.replace(/^id:/, ''),
              title: d.title || 'TikTok Media',
              author: d.author?.nickname || (d.author?.unique_id ? `@${d.author.unique_id}` : 'TikTok Creator'),
              canonicalUrl: derivedCanonical,
              thumbnail: d.origin_cover || d.cover || null,
              images: [],
              isImage: false,
              isVideo: true,
              duration: Number(d.duration) || 0,
              videoUrl: bestCleanUrl || wmVideoUrl || null,
              hdVideoUrl: d.hdplay || d.play || null,
              sdVideoUrl: d.play || null,
              wmVideoUrl,
              variants,
              watermarkFree,
              watermarkFreeUnavailableReason:
                !watermarkFree
                  ? 'A clean watermark-free stream is unavailable for this video.'
                  : null,
              audioUrl: d.music || d.music_info?.play || null,
              hdSize: Number(d.hd_size) || null,
              sdSize: Number(d.size) || null,
              cookies: '',
            };
            clearTimeout(timer);
            return result;
          }
        } else if (json?.msg) {
          const rest = normalizeTikTokRestriction(json.msg);
          if (rest) {
            clearTimeout(timer);
            return rest;
          }
        }
      }
    } catch {
      if (attempt === 1) {
        clearTimeout(timer);
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
    } finally {
      clearTimeout(timer);
    }
    break;
  }

  return null;
}

async function resolveTikTokPage(targetUrl) {
  const canonicalKey = getTikTokCacheKey(targetUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const resp = await fetch(targetUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      redirect: 'manual',
    });

    if (resp.ok) {
      const setCookies = resp.headers.getSetCookie?.() || [];
      const cookieHeader = setCookies.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
      const html = await resp.text();
      const match = html.match(/<script\b[^>]*\bid=["']__UNIVERSAL_DATA_FOR_REHYDRATION__["'][^>]*>([\s\S]*?)<\/script>/i);
      if (match?.[1]) {
        const json = JSON.parse(match[1]);
        const scope = json?.__DEFAULT_SCOPE__;
        const detail = scope?.['webapp.video-detail'];
        if (!detail && isTikTokPhotoUrl(targetUrl)) {
          const canonical = getCanonicalPost(scope?.['seo.abtest']?.canonical);
          if (canonical && !isTikTokPhotoUrl(canonical) && getTikTokCacheKey(canonical) === canonicalKey) {
            const result = await resolveTikTokPage(canonical);
            return result?.isImage || result?.restricted ? result : null;
          }
        }
        if (detail?.statusCode && detail.statusCode !== 0) {
          const rest = normalizeTikTokRestriction(`${detail.statusCode} ${detail.statusMsg || ''}`);
          if (rest) return rest;
        }
        const item = detail?.itemInfo?.itemStruct;
        if (item) {
          if (item.privateItem) {
            return normalizeTikTokRestriction('private');
          }

          const isImage = Boolean(item.imagePost) || isTikTokPhotoUrl(targetUrl);
          if (isImage) {
            const slides = item.imagePost?.images || [];
            const originalUrls = slides.map((img) => [
              ...(img.imageURL?.urlList || []),
              ...(img.displayImage?.urlList || []),
            ].find(isTikTokImageUrl));
            const images = originalUrls.every(Boolean) ? getPhotoUrls(originalUrls) : [];
            return photoResult(targetUrl, images, {
              id: item.id,
              title: item.desc,
              author: item.author?.nickname || item.author?.uniqueId,
            });
          }

          const variants = [];
          const seenUrls = new Set();
          if (Array.isArray(item.video?.bitrateInfo)) {
            for (const b of item.video.bitrateInfo) {
              const u = b?.PlayAddr?.UrlList?.[0];
              if (!u || seenUrls.has(u)) continue;
              seenUrls.add(u);
              const w = Number(b?.PlayAddr?.Width || item.video?.width || 0);
              const rawH = Number(b?.PlayAddr?.Height || item.video?.height || 0);
              const h = (w > 0 && rawH > 0 ? Math.min(w, rawH) : rawH) || extractHeightFromGear(b?.GearName);
              variants.push({
                url: u,
                quality: h >= 1080 ? 'hd' : h >= 720 ? '720p' : 'sd',
                height: h,
                codec: String(b?.CodecType || '').toLowerCase(),
                bitrate: Number(b?.Bitrate) || 0,
                size: Number(b?.PlayAddr?.DataSize) || null,
                watermarkFree: true,
                cookies: cookieHeader,
              });
            }
          }
          if (typeof item.video?.playAddr === 'string' && item.video.playAddr && !seenUrls.has(item.video.playAddr)) {
            const pw = Number(item.video?.width || 0);
            const ph = Number(item.video?.height || 0);
            const fallbackH = (pw > 0 && ph > 0 ? Math.min(pw, ph) : ph) || 720;
            variants.push({
              url: item.video.playAddr,
              quality: fallbackH >= 720 ? 'hd' : 'sd',
              height: fallbackH,
              codec: '',
              bitrate: Number(item.video?.bitrate || 0),
              size: Number(item.video?.size || 0) || null,
              watermarkFree: true,
              cookies: cookieHeader,
            });
          }

          variants.sort((a, b) => (b.height || 0) - (a.height || 0) || (b.bitrate || 0) - (a.bitrate || 0));
          const hasCleanVideo = variants.length > 0;
          const wmVideoUrl = !hasCleanVideo && item.video?.downloadAddr ? item.video.downloadAddr : null;
          const watermarkFree = hasCleanVideo;

          const result = {
            id: item.id || canonicalKey.replace(/^id:/, ''),
            title: item.desc || 'TikTok Media',
            author: item.author?.nickname || (item.author?.uniqueId ? `@${item.author.uniqueId}` : 'TikTok Creator'),
            canonicalUrl: resp.url || targetUrl,
            thumbnail: item.video?.cover || item.video?.originCover || null,
            images: [],
            isImage: false,
            isVideo: true,
            duration: Number(item.video?.duration || 0),
            videoUrl: variants[0]?.url || wmVideoUrl || null,
            hdVideoUrl: variants[0]?.url || null,
            sdVideoUrl: variants[variants.length - 1]?.url || null,
            wmVideoUrl,
            variants,
            watermarkFree,
            watermarkFreeUnavailableReason:
              !watermarkFree
                ? 'A clean watermark-free stream is unavailable for this video.'
                : null,
            audioUrl: item.music?.playUrl || null,
            hdSize: variants[0]?.size || null,
            sdSize: variants[variants.length - 1]?.size || null,
            cookies: cookieHeader,
          };
          return result.videoUrl || result.duration > 0 ? result : null;
        }
      }
    }
  } catch {
  } finally {
    clearTimeout(timer);
  }

  return null;
}

async function resolveGalleryPost(targetUrl) {
  const cli = process.env.GALLERY_DL_PATH || 'gallery-dl';
  const options = { timeout: 16000, maxBuffer: 8 * 1024 * 1024, windowsHide: true, encoding: 'utf8' };
  const args = [
    '--config-ignore', '--dump-json',
    '-o', 'extractor.tiktok.videos=false',
    '-o', 'extractor.tiktok.audio=false',
    '-o', 'extractor.tiktok.covers=false',
    '--', targetUrl,
  ];
  try {
    const { stdout, stderr } = await run(cli, args, options).catch((err) => {
      if (err.code !== 'ENOENT' || process.env.GALLERY_DL_PATH) throw err;
      return run(process.platform === 'win32' ? 'python' : 'python3', ['-m', 'gallery_dl', ...args], options);
    });
    const restriction = normalizeTikTokRestriction(stderr);
    if (restriction) return restriction;
    const records = JSON.parse(stdout);
    // gallery-dl emits one Directory message followed by ordered URL messages.
    const metadata = records.find(([type]) => type === 2)?.[1];
    if (metadata?.privateItem) return normalizeTikTokRestriction('private');
    if (metadata?.post_type === 'video') {
      return {
        canonicalUrl: targetUrl, title: metadata.desc || 'TikTok Video', author: metadata.author?.nickname || metadata.user,
        thumbnail: metadata.video?.cover, duration: metadata.video?.duration,
        isVideo: true, isImage: false, images: [], watermarkFree: false,
      };
    }
    const slides = records.filter(([type, , item]) => type === 3 && item?.type === 'image');
    if (metadata?.post_type !== 'image' && !slides.length) return null;
    const urls = slides.map(([, url]) => url);
    const expectedCount = metadata?.imagePost?.images?.length;
    const images = urls.every(isTikTokImageUrl) && (!expectedCount || expectedCount === urls.length) ? getPhotoUrls(urls) : [];
    return photoResult(targetUrl, images, {
      id: metadata?.id,
      title: metadata?.desc || slides[0]?.[2]?.title,
      author: metadata?.author?.nickname || metadata?.user,
    });
  } catch (err) {
    return normalizeTikTokRestriction(err.stderr) || null;
  }
}

async function resolveTikTokPost(targetUrl, ytdlp) {
  const knownPhotoUrl = isTikTokPhotoUrl(targetUrl);
  let page = await resolveTikTokPage(targetUrl);
  if (!page && knownPhotoUrl) {
    page = await resolveTikTokPage(targetUrl.replace('/photo/', '/video/'));
    if (page?.isImage) page.canonicalUrl = targetUrl;
  }
  if (page?.restricted || page?.images?.length) return page;

  const knownPhoto = knownPhotoUrl || page?.isImage;
  const gallery = knownPhoto ? await resolveGalleryPost(targetUrl) : null;
  if (gallery?.restricted || gallery?.images?.length) return gallery;

  const provider = await resolveTikTokProvider(targetUrl);
  if (provider?.restricted || provider?.images?.length) return provider;
  if (knownPhoto) return photoResult(targetUrl, [], page || gallery || provider || {});
  if (page?.isVideo && !provider?.isImage) {
    if (!provider?.isVideo) return page;
    const pageHeights = new Set((page.variants || []).map((v) => v.height).filter(Boolean));
    if (pageHeights.size >= 2 || (page.variants?.[0]?.height || 0) >= 1080) {
      return {
        ...page,
        fallbackVariants: provider.variants || [],
      };
    }
    return {
      ...provider,
      fallbackVariants: page.variants || [],
    };
  }

  const fallbackGallery = await resolveGalleryPost(targetUrl);
  if (fallbackGallery?.restricted || fallbackGallery?.isImage) return fallbackGallery;
  if (provider?.isImage) return provider;
  if (fallbackGallery?.isVideo) return provider?.isVideo ? provider : fallbackGallery;

  // The installed yt-dlp exposes slideshow music as an audio-only format.
  try {
    const { stdout } = await run(ytdlp, ['--ignore-config', '--no-playlist', '-J', '--', targetUrl], {
      timeout: 9000, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
    });
    const info = JSON.parse(stdout);
    if (info.formats?.some((format) => format.vcodec && format.vcodec !== 'none')) {
      if (provider?.isVideo) return provider;
      return {
        canonicalUrl: targetUrl,
        title: info.title || 'TikTok Video',
        author: info.uploader || 'TikTok Creator',
        thumbnail: info.thumbnail,
        duration: info.duration,
        isVideo: true,
        isImage: false,
        images: [],
        watermarkFree: false,
      };
    }
    if (info.formats?.length) return photoResult(targetUrl, []);
  } catch (err) {
    const restriction = normalizeTikTokRestriction(err.stderr);
    if (restriction) return restriction;
  }
  return provider?.isVideo ? provider : null;
}

export async function resolveTikTokMedia(rawUrl, ytdlp = 'yt-dlp') {
  if (!isTikTokUrl(rawUrl)) return null;
  const initialKey = getTikTokCacheKey(rawUrl);
  const cached = ttResolveCache.get(initialKey);
  const canUseCache = (entry, url) => entry?.expiresAt > Date.now() && (!isTikTokPhotoUrl(url) || entry.data.isImage);
  if (canUseCache(cached, rawUrl)) return cached.data;

  let targetUrl = await unrollTikTokUrl(rawUrl);
  if (!targetUrl) {
    const parsedInitial = parseTikTokUrl(rawUrl);
    if (!parsedInitial) return null;
    const provider = await resolveTikTokProvider(parsedInitial.href);
    if (provider?.restricted || provider?.images?.length || provider?.isVideo) {
      return cacheTikTokResult(rawUrl, provider.canonicalUrl || parsedInitial.href, provider);
    }
    targetUrl = provider?.canonicalUrl && getCanonicalPost(provider.canonicalUrl) ? provider.canonicalUrl : parsedInitial.href;
  }

  const canonicalKey = getTikTokCacheKey(targetUrl);
  const resolved = ttResolveCache.get(canonicalKey);
  if (canUseCache(resolved, targetUrl)) {
    return cacheTikTokResult(rawUrl, targetUrl, resolved.data);
  }

  let pending = ttPending.get(targetUrl);
  if (!pending) {
    pending = resolveTikTokPost(targetUrl, ytdlp).finally(() => ttPending.delete(targetUrl));
    ttPending.set(targetUrl, pending);
  }
  const result = await pending;
  return cacheTikTokResult(rawUrl, result?.canonicalUrl || targetUrl, result);
}
