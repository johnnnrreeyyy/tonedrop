// ─── Facebook Media Extractor (Post-Specific Photos, Carousels, Shared Posts, Videos) ─

import { createHash } from 'node:crypto';
import path from 'node:path';

const FB_CACHE_TTL_MS = 5 * 60 * 1000;
const FB_CACHE_MAX_ENTRIES = 20;
const IS_LOW_MEMORY = process.env.LOW_MEMORY_MODE === '1' || Boolean(process.env.RENDER);
const fbResolveCache = new Map();

const TWITTERBOT_UA = 'Twitterbot/1.0';
const WHATSAPP_UA = 'WhatsApp/2.21.12.21 A';
const FB_CRAWLER_UA = 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DESKTOP_NAVIGATION_HEADERS = {
  'User-Agent': DESKTOP_UA,
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'none',
  'Sec-Fetch-User': '?1',
  'Upgrade-Insecure-Requests': '1',
};

const FB_TRACKING_PARAMS = [
  'mibextid',
  'rdid',
  'ref',
  's',
  'fs',
  'app',
  '__tn__',
  'checkpoint_src',
  'sfnsn',
  'fbclid',
  'notif_id',
  'notif_t',
  'refsrc',
  'paipv',
  'eav',
];

// Subtrees that must NEVER be searched when extracting target post media.
const FORBIDDEN_SUBTREE_KEYS = new Set([
  'feedback',
  'comment_list_renderer',
  'comments',
  'display_comments',
  'comment_rendering_instance',
  'top_comments',
  'relevant_comments',
  'comment_composer',
  'comment_action_links',
  'ufi',
  'shareable_from_perspective_of_feed_ufi',
  'actor',
  'actors',
  'owning_profile',
  'profile_picture',
  'profile_photo',
  'cover_photo',
  'cover_image',
  'page_likers',
  'author',
  'user',
  'group_member_profiles',
  'context_layout',
  'related_posts',
  'suggested_posts',
  'more_from_page',
  'related_mediaset',
  'similar_posts',
  'ads',
  'sponsored_data',
  'ad_id',
  'upsell',
  'pymk',
  'jewel_items',
  'notifications',
  'rhc',
  'sidebar',
  'story_list',
  'news_feed',
  'feed_units',
  'profile_logged_out_permalink_secondary_column_cards',
  'related_discussions_stories',
  'profile_logged_out_permalink_cards',
  'recent_posts',
  'more_stories',
  'related_stories',
  'secondary_column_cards',
  'actor_photo',
  'reaction',
  'reactions',
  'top_reactions',
  'sticker',
  'emoji',
  'extensions',
]);

export function clearFacebookResolveCache() {
  fbResolveCache.clear();
}

export function isFacebookUrl(value) {
  try {
    const raw = String(value || '').trim().replace(/^\.+/, '');
    if (!raw) return false;
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    const host = u.hostname.toLowerCase();
    return (
      host === 'facebook.com' ||
      host.endsWith('.facebook.com') ||
      host === 'fb.watch' ||
      host.endsWith('.fb.watch') ||
      host === 'fb.com' ||
      host.endsWith('.fb.com') ||
      host === 'fb.me' ||
      host.endsWith('.fb.me')
    );
  } catch {
    return false;
  }
}

export function cleanFbString(s) {
  if (!s) return '';
  return String(s)
    .replace(/\\\\\//g, '/')
    .replace(/\\\//g, '/')
    .replace(/\\u0026/g, '&')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = parseInt(hex, 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .trim();
}

export function cleanFbUrl(raw, baseUrl = 'https://www.facebook.com') {
  if (!raw) return null;
  let cleaned = String(raw)
    .replace(/^['"]+|['"]+$/g, '')
    .replace(/\\\\\//g, '/')
    .replace(/\\\//g, '/')
    .replace(/\\u0026/g, '&')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
  if (cleaned.startsWith('/')) {
    cleaned = `${baseUrl.replace(/\/+$/, '')}${cleaned}`;
  }
  if (cleaned.includes('lookaside.fbsbx.com')) return null;
  if (cleaned.includes('rsrc.php')) return null;
  if (cleaned.includes('facebook_logo')) return null;
  if (/^https?:\/\//i.test(cleaned)) return cleaned;
  return null;
}

export function cleanFacebookInputUrl(inputUrl) {
  try {
    let str = String(inputUrl || '').trim().replace(/^\.+/, '');
    if (!str) return '';
    if (!/^https?:\/\//i.test(str)) {
      str = `https://${str}`;
    }
    let u = new URL(str);
    // Unwrap l.facebook.com/l.php?u=... when pointing to Facebook
    if (u.hostname.toLowerCase() === 'l.facebook.com' && u.searchParams.get('u')) {
      const inner = u.searchParams.get('u');
      if (isFacebookUrl(inner)) {
        u = new URL(inner);
      }
    }
    for (const p of FB_TRACKING_PARAMS) {
      u.searchParams.delete(p);
    }
    return u.toString();
  } catch {
    return String(inputUrl || '').trim();
  }
}

function toDesktopFacebookUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase();
    if (/^(?:m|mbasic|mobile|touch|web)\.facebook\.com$/i.test(host)) {
      u.hostname = 'www.facebook.com';
    }
    return u.toString();
  } catch {
    return urlStr;
  }
}

function isLoginOrHomeRedirect(urlStr) {
  if (!urlStr) return true;
  try {
    const u = new URL(urlStr);
    const p = u.pathname.toLowerCase();
    if (
      p === '/' ||
      p === '' ||
      p.includes('login.php') ||
      p.startsWith('/login') ||
      p.startsWith('/checkpoint') ||
      p === '/home.php' ||
      p.startsWith('/r.php')
    ) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

export function parseFacebookTarget(urlStr) {
  const target = {
    url: urlStr || '',
    pathname: '',
    shareKind: null,
    isSinglePhotoUrl: false,
    isVideoUrl: false,
    isAlbumUrl: false,
    fbid: null,
    storyFbid: null,
    pfbid: null,
    setId: null,
    pcbId: null,
    albumId: null,
    videoId: null,
  };
  if (!urlStr) return target;
  try {
    const u = new URL(urlStr);
    target.pathname = u.pathname;
    const p = u.pathname;
    const lower = p.toLowerCase();

    const shareMatch = p.match(/\/share\/([pvr])\/([^/?#]+)/i);
    if (shareMatch) {
      target.shareKind = shareMatch[1].toLowerCase();
    }

    const qFbid = u.searchParams.get('fbid');
    const qStoryFbid = u.searchParams.get('story_fbid');
    const qSet = u.searchParams.get('set');
    const qV = u.searchParams.get('v');

    if (qSet) {
      target.setId = qSet;
      const pcbMatch = qSet.match(/^pcb\.(\d+)$/i);
      if (pcbMatch) target.pcbId = pcbMatch[1];
      const albumMatch = qSet.match(/^a\.(\d+)$/i);
      if (albumMatch) target.albumId = albumMatch[1];
    }

    if (qFbid && /^\d+$/.test(qFbid)) {
      target.fbid = qFbid;
    } else {
      const photoPathMatch =
        p.match(/\/photos\/[^/]+\/(\d{6,})\/?$/i) ||
        p.match(/\/photo\/(\d{6,})\/?$/i);
      if (photoPathMatch) target.fbid = photoPathMatch[1];
    }

    if (qStoryFbid) {
      if (/^pfbid/i.test(qStoryFbid)) target.pfbid = qStoryFbid;
      else target.storyFbid = qStoryFbid;
    } else {
      const postMatch =
        p.match(/\/posts\/(pfbid[A-Za-z0-9]+)/i) ||
        p.match(/\/posts\/(?:[^/]+\/)?(\d{6,})/i) ||
        p.match(/\/groups\/[^/]+\/posts\/(?:[^/]+\/)?(\d{6,}|pfbid[A-Za-z0-9]+)/i) ||
        p.match(/\/groups\/[^/]+\/permalink\/(?:[^/]+\/)?(\d{6,}|pfbid[A-Za-z0-9]+)/i);
      if (postMatch) {
        if (/^pfbid/i.test(postMatch[1])) target.pfbid = postMatch[1];
        else target.storyFbid = postMatch[1];
      }
    }

    target.isSinglePhotoUrl = Boolean(
      target.fbid &&
        (lower.startsWith('/photo') ||
          lower.includes('/photo.php') ||
          /\/photos\/[^/]+\/\d{6,}\/?$/i.test(lower))
    );
    target.isAlbumUrl = Boolean(
      !target.isSinglePhotoUrl &&
        (target.albumId || (target.pcbId && lower.includes('/media/set')))
    );

    const vidMatch =
      p.match(/\/reel\/(\d+)/i) ||
      p.match(/\/videos\/(\d+)/i);
    if (vidMatch) target.videoId = vidMatch[1];
    else if (qV && /^\d+$/.test(qV)) target.videoId = qV;

    target.isVideoUrl = Boolean(
      target.shareKind === 'r' ||
        target.shareKind === 'v' ||
        lower.includes('/reel') ||
        lower.includes('/watch') ||
        lower.includes('/videos/') ||
        lower.includes('video.php')
    );
  } catch {}
  return target;
}

export function extractRedirectUrl(html, baseUrl = 'https://www.facebook.com') {
  if (!html) return null;
  const refreshMatch =
    html.match(/<meta[^>]*?http-equiv=["']?refresh["']?[^>]*?content=["']?[0-9]+;\s*url=([^"'>\s]+)/i) ||
    html.match(/<meta[^>]*?content=["']?[0-9]+;\s*url=([^"'>\s]+)[^>]*?http-equiv=["']?refresh/i);
  if (refreshMatch?.[1]) {
    const resolved = cleanFbUrl(refreshMatch[1], baseUrl);
    if (resolved && !isLoginOrHomeRedirect(resolved)) return resolved;
  }

  const jsMatch =
    html.match(/window\.location\.replace\(\s*["']([^"']+)["']\s*\)/i) ||
    html.match(/location\.href\s*=\s*["']([^"']+)["']/i);
  if (jsMatch?.[1]) {
    const resolved = cleanFbUrl(jsMatch[1], baseUrl);
    if (resolved && !isLoginOrHomeRedirect(resolved)) return resolved;
  }

  const ogUrlMatch =
    html.match(/<meta[^>]*?(?:property|name)=["']og:url["'][^>]*?content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]*?content=["']([^"']+)["'][^>]*?(?:property|name)=["']og:url["']/i);
  if (ogUrlMatch?.[1]) {
    const resolved = cleanFbUrl(ogUrlMatch[1], baseUrl);
    if (resolved && !resolved.includes('/share/') && !isLoginOrHomeRedirect(resolved)) {
      return resolved;
    }
  }

  const canMatch =
    html.match(/<link[^>]*?rel=["']canonical["'][^>]*?href=["']([^"']+)["']/i) ||
    html.match(/<link[^>]*?href=["']([^"']+)["'][^>]*?rel=["']canonical["']/i);
  if (canMatch?.[1]) {
    const resolved = cleanFbUrl(canMatch[1], baseUrl);
    if (resolved && !resolved.includes('/share/') && !isLoginOrHomeRedirect(resolved)) {
      return resolved;
    }
  }
  return null;
}

export function isUsefulFbImageUrl(u, { strictCrawler = false } = {}) {
  if (!u || !/^https?:\/\//i.test(u)) return false;
  const lower = u.toLowerCase();
  if (
    lower.includes('lookaside.fbsbx.com') ||
    lower.includes('rsrc.php') ||
    lower.includes('static.xx.fbcdn.net') ||
    lower.includes('facebook_logo') ||
    lower.includes('fb_logo') ||
    lower.includes('/images/emoji') ||
    lower.includes('/t39.1997-6/') ||
    lower.includes('p50x50') ||
    lower.includes('p64x64') ||
    lower.includes('p100x100') ||
    lower.includes('s24x24') ||
    lower.includes('s32x32') ||
    lower.includes('s40x40') ||
    lower.includes('s48x48') ||
    lower.includes('s50x50') ||
    lower.includes('s60x60') ||
    lower.includes('s64x64') ||
    lower.includes('s100x100')
  ) {
    return false;
  }
  if (strictCrawler) {
    if (
      lower.includes('/t1.30497-1/') ||
      lower.includes('/t39.30808-1/') ||
      lower.includes('p160x160') ||
      lower.includes('p200x200') ||
      lower.includes('p240x240') ||
      lower.includes('s150x150') ||
      lower.includes('s160x160') ||
      lower.includes('s200x200') ||
      lower.includes('s240x240')
    ) {
      return false;
    }
    if (/\/safe_image\.php/i.test(lower)) {
      return false;
    }
  }
  return true;
}

export function getFbImageDedupKey(urlStr, mediaId = null) {
  if (mediaId && /^\d{6,}$/.test(String(mediaId))) {
    return `id:${mediaId}`;
  }
  try {
    const u = new URL(urlStr);
    const base = path.basename(u.pathname);
    if (base && /\d+_\d+/.test(base)) {
      return `asset:${base}`;
    }
    return `path:${u.pathname}`;
  } catch {
    return String(urlStr);
  }
}

export function getFbImageSizeScore(urlStr) {
  if (!/[?&]ctp=/i.test(urlStr) && !/[?&]stp=[^&]*(?:s\d+x\d+|p\d+x\d+|cp0|c\d+\.\d+\.)/i.test(urlStr)) {
    return 10000000;
  }
  const m = urlStr.match(/[?&](?:ctp|stp)=[^&]*?[sp](\d+)x(\d+)/i);
  if (m) return Number(m[1]) * Number(m[2]);
  return 0;
}

function addFbImageCandidate(raw, results, keyIndexMap, options = {}) {
  const u = cleanFbUrl(raw);
  if (!isUsefulFbImageUrl(u, options)) return false;

  const idKey = options.mediaId ? getFbImageDedupKey(u, options.mediaId) : null;
  const assetKey = getFbImageDedupKey(u, null);

  let existingIdx = -1;
  if (idKey && keyIndexMap.has(idKey)) existingIdx = keyIndexMap.get(idKey);
  else if (keyIndexMap.has(assetKey)) existingIdx = keyIndexMap.get(assetKey);

  if (existingIdx !== -1) {
    const existing = results[existingIdx];
    if (getFbImageSizeScore(u) > getFbImageSizeScore(existing)) {
      results[existingIdx] = u;
    }
    if (idKey) keyIndexMap.set(idKey, existingIdx);
    keyIndexMap.set(assetKey, existingIdx);
    return true;
  }

  const idx = results.length;
  if (idKey) keyIndexMap.set(idKey, idx);
  keyIndexMap.set(assetKey, idx);
  results.push(u);
  return true;
}

function forEachJsonPayloadFromHtml(html, onPayload) {
  if (!html) return;

  const scriptRe = /<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let sm;
  while ((sm = scriptRe.exec(html)) !== null) {
    const body = sm[1]?.trim();
    if (!body || body.length < 20) continue;
    if (
      !body.includes('Story') &&
      !body.includes('Photo') &&
      !body.includes('attachments') &&
      !body.includes('all_subattachments') &&
      !body.includes('attached_story') &&
      !body.includes('currMedia') &&
      !body.includes('playable_url') &&
      !body.includes('browser_native') &&
      !body.includes('short_form_video_context') &&
      !body.includes('MediaContainerMediaSet') &&
      !body.includes('grid_media')
    ) {
      continue;
    }
    try {
      onPayload(JSON.parse(body));
    } catch {}
  }
}

function parseJsonPayloadsFromHtml(html) {
  const payloads = [];
  forEachJsonPayloadFromHtml(html, (payload) => {
    payloads.push(payload);
  });
  return payloads;
}

function getBestPhotoUriFromMedia(media) {
  if (!media || typeof media !== 'object') return null;
  const candidates = [
    media.full_size_image?.uri,
    media.viewer_image?.uri,
    media.photo_image?.uri,
    media.image?.uri,
    media.large_share_image?.uri,
  ].filter(Boolean);
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => getFbImageSizeScore(b) - getFbImageSizeScore(a));
  return candidates[0];
}

function isVideoMediaNode(media) {
  if (!media || typeof media !== 'object') return false;
  if (media.__typename === 'Video' || media.is_playable === true) return true;
  if (
    media.playable_url_quality_hd ||
    media.playable_url ||
    media.browser_native_hd_url ||
    media.browser_native_sd_url ||
    media.hd_src ||
    media.sd_src
  ) {
    return true;
  }
  return false;
}

function getVideoUrlFromMedia(media) {
  if (!media || typeof media !== 'object') return null;
  const raw =
    media.playable_url_quality_hd ||
    media.browser_native_hd_url ||
    media.hd_src_no_ratelimit ||
    media.hd_src ||
    media.playable_url ||
    media.browser_native_sd_url ||
    media.sd_src_no_ratelimit ||
    media.sd_src ||
    null;
  return raw ? cleanFbUrl(raw) : null;
}

function getVideoThumbnailFromMedia(media) {
  if (!media || typeof media !== 'object') return null;
  const thumb =
    media.preferred_thumbnail?.image?.uri ||
    media.thumbnailImage?.uri ||
    media.first_frame_thumbnail ||
    media.image?.uri;
  return thumb ? cleanFbUrl(thumb) : null;
}

function isPhotoMediaNode(media) {
  if (!media || typeof media !== 'object') return false;
  if (isVideoMediaNode(media)) return false;
  if (
    media.__typename === 'GenericAttachmentMedia' ||
    media.__typename === 'ExternalUrl' ||
    media.__typename === 'UnavailableAttachmentMedia'
  ) {
    return false;
  }
  if (media.__typename === 'Photo') return true;
  return Boolean(
    media.full_size_image?.uri ||
      media.viewer_image?.uri ||
      media.photo_image?.uri ||
      media.image?.uri
  );
}

function extractPcbIdFromUrl(urlStr) {
  if (!urlStr) return null;
  const m = String(urlStr).match(/[?&]set=pcb\.(\d+)/i);
  return m ? m[1] : null;
}

function extractPcbIdFromToken(tokenStr) {
  if (!tokenStr) return null;
  const m = String(tokenStr).match(/pcb\.(\d+)/i);
  return m ? m[1] : null;
}

function extractFbidFromUrl(urlStr) {
  if (!urlStr) return null;
  const m = String(urlStr).match(/(?:[?&]fbid=|\/photos\/[^/]+\/|\/photo\/)(\d{6,})/i);
  return m ? m[1] : null;
}

function extractMediaFromStoryNode(story, state, depth = 0) {
  if (!story || typeof story !== 'object' || depth > 2) return;

  const sfCtx = story.short_form_video_context;
  const nestedCometStory = story.comet_sections?.content?.story;
  const storyMessage = story.message?.text || nestedCometStory?.message?.text;
  if (!state.title && storyMessage) {
    state.title = cleanFbString(storyMessage).slice(0, 120);
  }
  if (!state.author) {
    const actorName =
      story.actors?.[0]?.name ||
      nestedCometStory?.actors?.[0]?.name ||
      sfCtx?.video_owner?.name ||
      story.video_owner?.name ||
      story.owning_profile?.name;
    if (actorName) {
      state.author = cleanFbString(actorName);
    }
  }

  if (sfCtx && typeof sfCtx === 'object') {
    const playbackMedia =
      sfCtx.playback_video?.videoDeliveryLegacyFields ||
      sfCtx.playback_video;
    if (playbackMedia && isVideoMediaNode(playbackMedia)) {
      const vUrl = getVideoUrlFromMedia(playbackMedia);
      if (vUrl && !state.videoUrl) state.videoUrl = vUrl;
      state.sawVideoAttachment = true;
    }
    if (!state.videoThumbnail) {
      state.videoThumbnail =
        getVideoThumbnailFromMedia(sfCtx.video) ||
        getVideoThumbnailFromMedia(sfCtx.playback_video);
    }
  }

  const attachments = Array.isArray(story.attachments) ? story.attachments : [];
  let extractedAnyDirect = false;

  for (const att of attachments) {
    if (!att || typeof att !== 'object') continue;
    const inner = att.styles?.attachment || att;
    const subConn =
      inner?.all_subattachments ||
      inner?.five_photos_subattachments ||
      inner?.subattachments ||
      att?.all_subattachments;
    const subNodes = Array.isArray(subConn?.nodes)
      ? subConn.nodes
      : Array.isArray(subConn?.edges)
      ? subConn.edges.map((e) => e?.node).filter(Boolean)
      : null;

    if (subNodes && subNodes.length > 0) {
      state.subattachmentCount = Math.max(state.subattachmentCount || 0, subNodes.length);
      const tokenPcb =
        extractPcbIdFromToken(inner?.mediaset_token || att?.mediaset_token || story.mediaset_token) ||
        extractPcbIdFromUrl(inner?.url || att?.url || '');
      if (tokenPcb && !state.pcbId) state.pcbId = tokenPcb;
      const declaredCount = Number(
        subConn?.count ?? inner?.subattachments_count ?? inner?.media_count ?? 0
      );
      if (declaredCount > state.expectedCount) {
        state.expectedCount = declaredCount;
      }
      if (!state.pcbId && (declaredCount >= 5 || subNodes.length >= 5) && story.post_id && /^\d{6,}$/.test(String(story.post_id))) {
        state.pcbId = String(story.post_id);
      }
      for (const sub of subNodes) {
        const media = sub?.media || sub;
        if (!media || typeof media !== 'object') continue;
        const subUrl = sub?.url || media?.url || '';
        const pcb = extractPcbIdFromUrl(subUrl);
        if (pcb && !state.pcbId) state.pcbId = pcb;

        if (isVideoMediaNode(media)) {
          extractedAnyDirect = true;
          const vUrl = getVideoUrlFromMedia(media);
          if (vUrl && !state.videoUrl) state.videoUrl = vUrl;
          if (!state.videoThumbnail) {
            state.videoThumbnail = getVideoThumbnailFromMedia(media);
          }
          state.sawVideoAttachment = true;
          continue;
        }

        if (isPhotoMediaNode(media)) {
          const uri = getBestPhotoUriFromMedia(media);
          const mediaId = media.id || extractFbidFromUrl(subUrl);
          if (mediaId && !state.knownFbids.includes(String(mediaId))) {
            state.knownFbids.push(String(mediaId));
          }
          if (uri && addFbImageCandidate(uri, state.images, state.keyIndexMap, { mediaId })) {
            extractedAnyDirect = true;
          }
        }
      }
      continue;
    }

    const singleMedia =
      inner?.media ||
      (Array.isArray(inner?.style_infos) ? inner.style_infos[0]?.media : null) ||
      att.media;
    if (singleMedia && typeof singleMedia === 'object') {
      const attUrl = inner?.url || singleMedia?.url || '';
      const pcb = extractPcbIdFromUrl(attUrl);
      if (pcb && !state.pcbId) state.pcbId = pcb;

      if (isVideoMediaNode(singleMedia)) {
        extractedAnyDirect = true;
        const vUrl = getVideoUrlFromMedia(singleMedia);
        if (vUrl && !state.videoUrl) state.videoUrl = vUrl;
        if (!state.videoThumbnail) {
          state.videoThumbnail = getVideoThumbnailFromMedia(singleMedia);
        }
        state.sawVideoAttachment = true;
      } else if (isPhotoMediaNode(singleMedia)) {
        const uri = getBestPhotoUriFromMedia(singleMedia);
        const mediaId = singleMedia.id || extractFbidFromUrl(attUrl);
        if (mediaId && !state.knownFbids.includes(String(mediaId))) {
          state.knownFbids.push(String(mediaId));
        }
        if (uri && addFbImageCandidate(uri, state.images, state.keyIndexMap, { mediaId })) {
          extractedAnyDirect = true;
        }
      }
    }

    if (inner?.target?.__typename === 'Story') {
      if (!extractedAnyDirect) {
        extractMediaFromStoryNode(inner.target, state, depth + 1);
      }
    }
  }

  // Shared posts put the original post inside attached_story
  if (!extractedAnyDirect && story.attached_story && typeof story.attached_story === 'object') {
    extractMediaFromStoryNode(story.attached_story, state, depth + 1);
  }

  // Comet stories sometimes nest the story fields under comet_sections.content.story
  if (
    !extractedAnyDirect &&
    story.comet_sections?.content?.story &&
    story.comet_sections.content.story !== story
  ) {
    extractMediaFromStoryNode(story.comet_sections.content.story, state, depth + 1);
  }
}

function storyContainsMedia(story, depth = 0) {
  if (!story || typeof story !== 'object' || depth > 2) return false;
  if (Array.isArray(story.attachments) && story.attachments.length > 0) return true;
  if (story.attached_story && storyContainsMedia(story.attached_story, depth + 1)) return true;
  if (story.comet_sections?.content?.story && storyContainsMedia(story.comet_sections.content.story, depth + 1)) {
    return true;
  }
  return false;
}

function decodeBase64Safe(str) {
  try {
    return Buffer.from(String(str), 'base64').toString('utf8');
  } catch {
    return '';
  }
}

function scoreStoryMatch(story, target, isPrimaryRoot) {
  if (!story || typeof story !== 'object') return -1;
  let score = isPrimaryRoot ? 30 : 0;

  const postId = story.post_id ? String(story.post_id) : '';
  const legacyId = story.legacy_story_hideable_id ? String(story.legacy_story_hideable_id) : '';
  const storyId = story.id ? String(story.id) : '';
  const decodedId = storyId ? decodeBase64Safe(storyId) : '';
  const att0 = story.attachments?.[0];
  const attUrl = String(att0?.styles?.attachment?.url || att0?.url || '');
  const cometStory = story.comet_sections?.content?.story;
  const cometUrl = String(cometStory?.wwwURL || cometStory?.url || cometStory?.permalink_url || '');
  const wwwUrl = [story.wwwURL, story.url, story.permalink_url, attUrl, cometUrl].filter(Boolean).join(' ');

  if (target.storyFbid) {
    if (postId === target.storyFbid || legacyId === target.storyFbid) score += 100;
    else if (decodedId.includes(target.storyFbid) || wwwUrl.includes(target.storyFbid)) score += 90;
    else if (postId && postId !== target.storyFbid) score -= 100;
  }
  if (target.pfbid) {
    if (wwwUrl.includes(target.pfbid) || storyId.includes(target.pfbid) || decodedId.includes(target.pfbid)) {
      score += 100;
    }
  }
  if (target.pcbId && JSON.stringify(story.attachments || []).includes(`pcb.${target.pcbId}`)) {
    score += 80;
  }
  if (target.videoId) {
    const attVideoId = story.attachments?.[0]?.media?.id ? String(story.attachments[0].media.id) : '';
    const sfVideoId = story.short_form_video_context?.video?.id
      ? String(story.short_form_video_context.video.id)
      : '';
    if (attVideoId === target.videoId || sfVideoId === target.videoId || wwwUrl.includes(target.videoId)) {
      score += 100;
    }
  }
  if (storyContainsMedia(story)) {
    score += 10;
  }
  return score;
}

function findStoryCandidates(root, target) {
  const candidates = [];
  const seenObjects = new WeakSet();

  function walk(node, keyName = '', isPrimaryRoot = false) {
    if (!node || typeof node !== 'object') return;
    if (seenObjects.has(node)) return;
    seenObjects.add(node);

    if (Array.isArray(node)) {
      for (const item of node) walk(item, keyName, false);
      return;
    }

    if (node.__typename === 'Story' || (Array.isArray(node.attachments) && (node.post_id || node.wwwURL || node.message || node.attached_story))) {
      candidates.push({
        story: node,
        score: scoreStoryMatch(node, target, isPrimaryRoot),
      });
      return; // Do not descend into child attached_story as an independent top-level story
    }

    for (const [k, v] of Object.entries(node)) {
      if (FORBIDDEN_SUBTREE_KEYS.has(k)) continue;
      if (!v || typeof v !== 'object') continue;
      const nextPrimary = isPrimaryRoot || k === 'node' || k === 'node_v2' || k === 'story';
      walk(v, k, nextPrimary);
    }
  }

  walk(
    root,
    '',
    Boolean(root?.data?.node || root?.result?.data?.node || root?.data?.node_v2 || root?.result?.data?.node_v2)
  );
  return candidates;
}

function findPhotoNodes(root, targetFbid) {
  const matches = [];
  const currMediaMatches = [];
  const seenObjects = new WeakSet();

  function walk(node, inCurrMedia = false) {
    if (!node || typeof node !== 'object') return;
    if (seenObjects.has(node)) return;
    seenObjects.add(node);

    if (Array.isArray(node)) {
      for (const item of node) walk(item, inCurrMedia);
      return;
    }

    if (isPhotoMediaNode(node)) {
      const nodeId = node.id ? String(node.id) : null;
      if (targetFbid && nodeId === targetFbid) {
        matches.push(node);
      } else if (inCurrMedia) {
        currMediaMatches.push(node);
      }
    }

    for (const [k, v] of Object.entries(node)) {
      if (FORBIDDEN_SUBTREE_KEYS.has(k)) continue;
      if (k === 'nextMedia' || k === 'prevMedia') continue;
      if (!v || typeof v !== 'object') continue;
      walk(v, inCurrMedia || k === 'currMedia');
    }
  }

  walk(root, false);
  return matches.length > 0 ? matches : currMediaMatches;
}

function extractMediasetAlbumFromHtml(html, expectedSetId = null, preParsedPayloads = null) {
  const album = {
    photos: [],
    title: '',
    author: '',
    hasNextPage: false,
    endCursor: null,
  };
  if (!html && !Array.isArray(preParsedPayloads)) return album;

  const seenObjects = new WeakSet();

  const collectEdges = (conn) => {
    if (!conn || typeof conn !== 'object') return;
    const rawList = conn.edges || conn.nodes;
    if (!Array.isArray(rawList) || rawList.length === 0) return;
    if (conn.page_info?.has_next_page) {
      album.hasNextPage = true;
    }
    if (conn.page_info?.end_cursor && !album.endCursor) {
      album.endCursor = String(conn.page_info.end_cursor);
    }
    for (const entry of rawList) {
      const n = entry?.node || entry;
      const media = n?.media || n;
      if (!isPhotoMediaNode(media)) continue;
      const uri = getBestPhotoUriFromMedia(media);
      const fbid = media.id || n?.id || extractFbidFromUrl(n?.url || media?.url || '');
      if (!album.author && n?.creation_story?.actors?.[0]?.name) {
        album.author = cleanFbString(n.creation_story.actors[0].name);
      }
      if (uri) {
        album.photos.push({ url: uri, fbid: fbid ? String(fbid) : null });
      }
    }
  };

  function walk(node) {
    if (!node || typeof node !== 'object' || seenObjects.has(node)) return;
    seenObjects.add(node);

    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }

    if (node.__typename === 'MediaContainerMediaSet' && node.media) {
      const dec = node.id ? decodeBase64Safe(node.id) : '';
      if (!expectedSetId || !dec.includes('mediaset:') || dec.includes(expectedSetId)) {
        if (!album.title && node.title?.text) {
          album.title = cleanFbString(node.title.text).slice(0, 120);
        }
        collectEdges(node.media);
      }
    }

    if (node.grid_media && typeof node.grid_media === 'object') {
      collectEdges(node.grid_media);
    }

    for (const [k, v] of Object.entries(node)) {
      if (FORBIDDEN_SUBTREE_KEYS.has(k)) continue;
      if (!v || typeof v !== 'object') continue;
      walk(v);
    }
  }

  if (Array.isArray(preParsedPayloads)) {
    for (const payload of preParsedPayloads) {
      walk(payload);
    }
  } else {
    forEachJsonPayloadFromHtml(html, walk);
  }

  return album;
}

function extractMediasetViewerStep(html, expectedFbid, setId, setPrefix = 'pcb') {
  const step = {
    photos: [],
    nextFbid: null,
    prevFbid: null,
    containerStoryId: null,
    outOfScope: false,
  };
  if (!html) return step;

  const seenObjects = new WeakSet();
  const fullSetToken = setId ? `${setPrefix}.${setId}` : null;

  const readNodeFbid = (node) => {
    if (!node || typeof node !== 'object') return null;
    const direct = node.id || node.fbid;
    if (direct && /^\d{6,}$/.test(String(direct))) return String(direct);
    const fromUrl = extractFbidFromUrl(node.url || node.wwwURL || '');
    return fromUrl ? String(fromUrl) : null;
  };

  const extractDirectionFbid = (rawDir) => {
    if (!rawDir || typeof rawDir !== 'object') return null;
    const dirNode = rawDir.edges?.[0]?.node || rawDir.nodes?.[0] || rawDir;
    const dirUrl = dirNode?.url || rawDir?.url || '';
    const urlSet = extractPcbIdFromUrl(dirUrl);
    if (setPrefix === 'pcb' && urlSet && setId && urlSet !== String(setId)) {
      return null;
    }
    const fid = readNodeFbid(dirNode);
    return fid && fid !== String(expectedFbid) ? fid : null;
  };

  function walk(node) {
    if (!node || typeof node !== 'object' || seenObjects.has(node)) return;
    seenObjects.add(node);

    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }

    if (node.currMedia && typeof node.currMedia === 'object') {
      const cs = node.currMedia.container_story;
      const csId = cs?.post_id || cs?.legacy_story_hideable_id;
      if (csId && !step.containerStoryId) {
        step.containerStoryId = String(csId);
      }
    }

    // Extract full mediaset photo list if embedded in viewer JSON and verified for this set / expectedFbid
    if (node.mediaset && typeof node.mediaset === 'object') {
      const ms = node.mediaset;
      const msRaw = ms.media?.edges || ms.edges || ms.nodes;
      const msNodes = Array.isArray(msRaw)
        ? msRaw.map((e) => e?.node || e).filter(Boolean)
        : [];
      const decId = ms.id ? decodeBase64Safe(ms.id) : '';
      const msMatchesSet =
        (fullSetToken && ((ms.id && String(ms.id).includes(fullSetToken)) || decId.includes(fullSetToken))) ||
        msNodes.some((n) => readNodeFbid(n) === String(expectedFbid));
      if (msNodes.length > 0 && msMatchesSet) {
        for (const n of msNodes) {
          const media = n.media || n;
          if (!isPhotoMediaNode(media)) continue;
          const uri = getBestPhotoUriFromMedia(media);
          const fbid = readNodeFbid(media) || readNodeFbid(n);
          if (uri) step.photos.push({ url: uri, fbid });
        }
      }
    }

    // Extract current photo node matching expectedFbid / currMedia
    if (isPhotoMediaNode(node)) {
      const nodeId = readNodeFbid(node);
      if (nodeId && nodeId === String(expectedFbid)) {
        const uri = getBestPhotoUriFromMedia(node);
        if (uri) step.photos.push({ url: uri, fbid: nodeId });
      }
    }

    if (!step.nextFbid) {
      step.nextFbid = extractDirectionFbid(node.nextMedia || node.next_media);
    }
    if (!step.prevFbid) {
      step.prevFbid = extractDirectionFbid(node.prevMedia || node.prev_media);
    }

    for (const [k, v] of Object.entries(node)) {
      if (FORBIDDEN_SUBTREE_KEYS.has(k)) continue;
      if (k === 'nextMedia' || k === 'next_media' || k === 'prevMedia' || k === 'prev_media') continue;
      if (!v || typeof v !== 'object') continue;
      walk(v);
    }
  }

  forEachJsonPayloadFromHtml(html, walk);

  // Strictly reject out-of-scope album spillover when container_story identifies a different post
  if (setPrefix === 'pcb' && setId && step.containerStoryId && step.containerStoryId !== String(setId)) {
    return {
      photos: [],
      nextFbid: null,
      prevFbid: null,
      containerStoryId: step.containerStoryId,
      outOfScope: true,
    };
  }

  if (step.photos.length === 0) {
    const fallbackParsed = extractFacebookPostFromHtml(html, {
      isSinglePhotoUrl: true,
      fbid: expectedFbid,
    });
    for (const u of fallbackParsed.images) {
      step.photos.push({ url: u, fbid: expectedFbid });
    }
  }

  return step;
}

export function extractFacebookPostFromHtml(html, target = {}) {
  const state = {
    images: [],
    keyIndexMap: new Map(),
    knownFbids: [],
    subattachmentCount: 0,
    videoUrl: null,
    videoThumbnail: null,
    sawVideoAttachment: false,
    expectedCount: 0,
    pcbId: target.pcbId || null,
    title: '',
    author: '',
    source: null,
  };

  if (!html) return state;

  const payloads = parseJsonPayloadsFromHtml(html);

  // 1. Target single-photo lookup when URL explicitly points to a specific fbid
  if (target.isSinglePhotoUrl && target.fbid && payloads.length > 0) {
    for (const payload of payloads) {
      const photoNodes = findPhotoNodes(payload, target.fbid);
      for (const pNode of photoNodes) {
        const uri = getBestPhotoUriFromMedia(pNode);
        if (uri) {
          addFbImageCandidate(uri, state.images, state.keyIndexMap, { mediaId: pNode.id || target.fbid });
        }
      }
      if (state.images.length > 0) {
        state.source = 'relay_photo';
        break;
      }
    }
  }

  // 1b. Target Album / MediaSet lookup when URL points directly to a media set
  if (target.isAlbumUrl && (target.setId || target.pcbId || target.albumId) && payloads.length > 0) {
    const album = extractMediasetAlbumFromHtml(
      html,
      target.setId || (target.pcbId ? `pcb.${target.pcbId}` : `a.${target.albumId}`),
      payloads
    );
    if (album.photos.length > 0) {
      for (const p of album.photos) {
        if (p.fbid && !state.knownFbids.includes(String(p.fbid))) {
          state.knownFbids.push(String(p.fbid));
        }
        addFbImageCandidate(p.url, state.images, state.keyIndexMap, { mediaId: p.fbid });
      }
      if (album.title && !state.title) state.title = album.title;
      if (album.author && !state.author) state.author = album.author;
      state.hasNextPage = Boolean(album.hasNextPage);
      state.source = 'relay_album';
    }
  }

  // 2. Target Story lookup (single photo, carousel, shared post, or video)
  if (state.images.length === 0 && !state.videoUrl && payloads.length > 0) {
    const allCandidates = [];
    for (const payload of payloads) {
      allCandidates.push(...findStoryCandidates(payload, target));
    }
    if (allCandidates.length > 0) {
      allCandidates.sort((a, b) => b.score - a.score);
      const bestStory = allCandidates[0].story;
      extractMediaFromStoryNode(bestStory, state, 0);
      if (state.images.length > 0 || state.videoUrl || state.sawVideoAttachment) {
        state.source = 'relay_story';
      }
    }
  }

  // 3. Video URL regex on inline JSON only when post is a video or Relay story found video
  if (!state.videoUrl && state.images.length === 0) {
    const unescaped = html
      .replace(/\\\\\//g, '/')
      .replace(/\\\//g, '/')
      .replace(/\\u0026/g, '&')
      .replace(/&amp;/g, '&');

    const hdMatch = unescaped.match(
      /"(?:playable_url_quality_hd|browser_native_hd_url|hd_src|hd_src_no_ratelimit)"\s*:\s*"(https:[^"]+)"/i
    );
    const sdMatch = unescaped.match(
      /"(?:playable_url|browser_native_sd_url|sd_src|sd_src_no_ratelimit)"\s*:\s*"(https:[^"]+)"/i
    );
    const ogVideoMatch =
      unescaped.match(/<meta[^>]*?(?:property|name)=["']og:video(?::secure_url|:url)?["'][^>]*?content=["']([^"']+)["']/i) ||
      unescaped.match(/<meta[^>]*?content=["']([^"']+)["'][^>]*?(?:property|name)=["']og:video(?::secure_url|:url)?["']/i) ||
      unescaped.match(/<meta[^>]*?name=["']twitter:player:stream["'][^>]*?content=["']([^"']+)["']/i);

    if (hdMatch) state.videoUrl = cleanFbUrl(hdMatch[1]);
    else if (sdMatch) state.videoUrl = cleanFbUrl(sdMatch[1]);
    else if (ogVideoMatch) state.videoUrl = cleanFbUrl(ogVideoMatch[1]);
  }

  // 4. Metadata title / description
  if (!state.title) {
    const titleMatch =
      html.match(/<meta[^>]*?(?:property|name)=["']og:title["'][^>]*?content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]*?content=["']([^"']+)["'][^>]*?(?:property|name)=["']og:title["']/i) ||
      html.match(/<title>([^<]+)<\/title>/i);
    let title = titleMatch ? cleanFbString(titleMatch[1]).replace(/\s*\|\s*Facebook$/i, '').trim() : '';
    if (!title || /^(?:facebook|log in|log into facebook|sign up)/i.test(title)) {
      const descMatch =
        html.match(/<meta[^>]*?(?:property|name)=["']og:description["'][^>]*?content=["']([^"']+)["']/i) ||
        html.match(/<meta[^>]*?content=["']([^"']+)["'][^>]*?(?:property|name)=["']og:description["']/i);
      title = descMatch ? cleanFbString(descMatch[1]).slice(0, 120).trim() : '';
    }
    state.title = title;
  }

  // 5. Crawler og:image / twitter:image:
  //    - For non-video posts with no Relay images: populate state.images (unless login/error page)
  //    - For video posts missing a thumbnail: populate state.videoThumbnail (never state.images!)
  const ogTitleRaw =
    (html.match(/<meta[^>]*?(?:property|name)=["']og:title["'][^>]*?content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]*?content=["']([^"']+)["'][^>]*?(?:property|name)=["']og:title["']/i) ||
      [])[1] || '';
  const isGenericLoginPage =
    /log in|log into facebook|sign up|content isn't available|page not found/i.test(ogTitleRaw) ||
    html.includes('must log in to continue') ||
    (html.includes('login_attempt') && !ogTitleRaw && !state.videoUrl && !state.sawVideoAttachment);

  if (!isGenericLoginPage) {
    const ogTags = [
      /<meta[^>]*?(?:property|name)=["']og:image(?::secure_url|:url)?["'][^>]*?content=["']([^"']+)["']/gi,
      /<meta[^>]*?content=["']([^"']+)["'][^>]*?(?:property|name)=["']og:image(?::secure_url|:url)?["']/gi,
      /<meta[^>]*?(?:property|name)=["']twitter:image(?::src)?["'][^>]*?content=["']([^"']+)["']/gi,
      /<meta[^>]*?content=["']([^"']+)["'][^>]*?(?:property|name)=["']twitter:image(?::src)?["']/gi,
    ];
    if (state.images.length === 0 && !state.videoUrl && !target.isVideoUrl && !state.sawVideoAttachment) {
      for (const re of ogTags) {
        let m;
        while ((m = re.exec(html)) !== null) {
          if (addFbImageCandidate(m[1], state.images, state.keyIndexMap, { strictCrawler: true })) {
            state.source = 'crawler_og';
          }
        }
      }
    } else if ((state.videoUrl || target.isVideoUrl || state.sawVideoAttachment) && !state.videoThumbnail) {
      for (const re of ogTags) {
        let m;
        while ((m = re.exec(html)) !== null) {
          const thumbCandidate = cleanFbUrl(m[1]);
          if (thumbCandidate && isUsefulFbImageUrl(thumbCandidate, { strictCrawler: true })) {
            state.videoThumbnail = thumbCandidate;
            break;
          }
        }
        if (state.videoThumbnail) break;
      }
    }
  }

  return state;
}

export function extractFacebookImages(html, target = {}) {
  return extractFacebookPostFromHtml(html, target).images;
}

function collectScopedPcbFbids(html, pcbId) {
  if (!html || !pcbId) return [];
  const unescaped = html
    .replace(/\\\\\//g, '/')
    .replace(/\\\//g, '/')
    .replace(/\\u0026/g, '&')
    .replace(/&amp;/g, '&');

  const fbids = [];
  const seen = new Set();
  // Match ONLY photo links that explicitly belong to set=pcb.<pcbId>
  const scopedRe1 = new RegExp(
    `(?:photo\\.php\\?|\\/photo\\/\\?)[^"'\\s<>]*?fbid=(\\d{6,})[^"'\\s<>]*?set=pcb\\.${pcbId}(?:[&#"'\\s<>]|$)`,
    'gi'
  );
  const scopedRe2 = new RegExp(
    `(?:photo\\.php\\?|\\/photo\\/\\?)[^"'\\s<>]*?set=pcb\\.${pcbId}[^"'\\s<>]*?fbid=(\\d{6,})(?:[&#"'\\s<>]|$)`,
    'gi'
  );

  for (const re of [scopedRe1, scopedRe2]) {
    let m;
    while ((m = re.exec(unescaped)) !== null) {
      if (m[1] && !seen.has(m[1])) {
        seen.add(m[1]);
        fbids.push(m[1]);
      }
    }
  }
  return fbids;
}

async function fetchHtml(url, headers, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      signal: controller.signal,
      headers,
      redirect: 'follow',
    });
    if (!resp.ok) return { ok: false, status: resp.status, url: resp.url || url, html: '' };
    const html = await resp.text();
    return { ok: true, status: resp.status, url: resp.url || url, html };
  } catch {
    return { ok: false, status: 0, url, html: '' };
  } finally {
    clearTimeout(timer);
  }
}

function isLoginShellHtml(html) {
  if (!html) return true;
  const titleMatch =
    html.match(/<meta[^>]*?(?:property|name)=["']og:title["'][^>]*?content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]*?content=["']([^"']+)["'][^>]*?(?:property|name)=["']og:title["']/i) ||
    html.match(/<title>([^<]+)<\/title>/i);
  const rawTitle = titleMatch ? cleanFbString(titleMatch[1]).trim() : '';
  return (
    /^(?:log in|log into facebook|sign up|error)$/i.test(rawTitle) ||
    /must log in to continue|log in or sign up to view/i.test(html)
  );
}

async function resolveSharedAndCanonicalUrl(startUrl) {
  let currentUrl = startUrl;
  let bestHtml = '';
  let bestUa = TWITTERBOT_UA;

  const crawlerHeaders = (ua) => ({
    'User-Agent': ua,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
  });

  // Follow up to 3 redirect hops (HTTP 3xx + meta refresh / JS / og:url / canonical)
  for (let hop = 0; hop < 3; hop++) {
    const res = await fetchHtml(currentUrl, crawlerHeaders(TWITTERBOT_UA), 8000);
    if (res.ok && res.html) {
      if (res.url && !isLoginOrHomeRedirect(res.url)) {
        currentUrl = cleanFacebookInputUrl(res.url);
      }
      bestHtml = res.html;
      const nextUrl = extractRedirectUrl(res.html, currentUrl);
      if (nextUrl && cleanFacebookInputUrl(nextUrl) !== currentUrl && !isLoginOrHomeRedirect(nextUrl)) {
        currentUrl = cleanFacebookInputUrl(nextUrl);
        continue;
      }
    }
    break;
  }

  // Fallback to WhatsApp / Facebook externalhit crawler if Twitterbot returned empty,
  // failed to resolve a /share/ link, or hit a login/error shell
  const stillShareUrl = /\/share\/[pvr]\//i.test(currentUrl);
  if (
    !bestHtml ||
    stillShareUrl ||
    isLoginShellHtml(bestHtml) ||
    (!bestHtml.includes('scontent') && !bestHtml.includes('og:video') && !bestHtml.includes('og:title'))
  ) {
    for (const ua of [WHATSAPP_UA, FB_CRAWLER_UA]) {
      const res = await fetchHtml(currentUrl, crawlerHeaders(ua), 8000);
      if (res.ok && res.html && res.html.length > 500) {
        if (res.url && !isLoginOrHomeRedirect(res.url)) {
          currentUrl = cleanFacebookInputUrl(res.url);
        }
        const nextUrl = extractRedirectUrl(res.html, currentUrl);
        if (nextUrl && cleanFacebookInputUrl(nextUrl) !== currentUrl && !isLoginOrHomeRedirect(nextUrl)) {
          currentUrl = cleanFacebookInputUrl(nextUrl);
        }
        if (!isLoginShellHtml(res.html) && (res.html.includes('scontent') || res.html.includes('og:video') || res.html.includes('og:title'))) {
          bestHtml = res.html;
          bestUa = ua;
          break;
        }
      }
    }
  }

  return { canonicalUrl: currentUrl, crawlerHtml: bestHtml, crawlerUa: bestUa };
}

function cacheFbResult(keys, result) {
  if (!result || result.restricted || result.error) return result;
  if (!result.videoUrl && (!Array.isArray(result.images) || result.images.length === 0)) return result;
  const now = Date.now();
  for (const [k, v] of fbResolveCache) {
    if (!v || v.expiresAt <= now) fbResolveCache.delete(k);
  }
  const entry = { data: result, expiresAt: now + FB_CACHE_TTL_MS };
  for (const k of keys) {
    if (k) fbResolveCache.set(k, entry);
  }
  while (fbResolveCache.size > FB_CACHE_MAX_ENTRIES) {
    const oldestKey = fbResolveCache.keys().next().value;
    if (oldestKey === undefined) break;
    fbResolveCache.delete(oldestKey);
  }
  return result;
}

export async function resolveFacebookMedia(rawUrl) {
  const inputUrl = cleanFacebookInputUrl(rawUrl);
  if (!inputUrl || !isFacebookUrl(inputUrl)) return null;

  const cachedInput = fbResolveCache.get(inputUrl);
  if (cachedInput && cachedInput.expiresAt > Date.now()) {
    return cachedInput.data;
  }

  let { canonicalUrl, crawlerHtml } = await resolveSharedAndCanonicalUrl(inputUrl);
  if (canonicalUrl !== inputUrl) {
    const cachedCanonical = fbResolveCache.get(canonicalUrl);
    if (cachedCanonical && cachedCanonical.expiresAt > Date.now()) {
      return cachedCanonical.data;
    }
  }

  const target = parseFacebookTarget(canonicalUrl);
  const crawlerExtracted = crawlerHtml ? extractFacebookPostFromHtml(crawlerHtml, target) : null;

  // Fetch Desktop HTML when:
  // - Video/Reel URLs lack a direct playable video URL from crawler HTML (crawlers omit or use lookaside URLs)
  // - OR we are resolving a post/permalink/shared post (not a single photo page with an already-resolved photo)
  // - OR crawler returned 0 images / only 1 og:image that might be the first photo of a carousel
  let resolvedCanonicalUrl = canonicalUrl;
  let desktopHtml = '';
  let desktopExtracted = null;
  let desktopRedirectedToLogin = false;

  const shouldFetchDesktop =
    (target.isVideoUrl && !crawlerExtracted?.videoUrl) ||
    (!target.isVideoUrl && (!target.isSinglePhotoUrl || !crawlerExtracted?.images?.length));

  if (shouldFetchDesktop) {
    const desktopUrl = toDesktopFacebookUrl(canonicalUrl);
    const desktopRes = await fetchHtml(desktopUrl, DESKTOP_NAVIGATION_HEADERS, 12000);
    if (desktopRes.ok && desktopRes.html) {
      desktopHtml = desktopRes.html;
      desktopRedirectedToLogin = Boolean(desktopRes.url && isLoginOrHomeRedirect(desktopRes.url));
      const finalUrl = desktopRes.url && !desktopRedirectedToLogin
        ? cleanFacebookInputUrl(desktopRes.url)
        : resolvedCanonicalUrl;
      if (finalUrl && !/\/share\/[pvr]\//i.test(finalUrl)) {
        resolvedCanonicalUrl = finalUrl;
      }
      const desktopTarget = parseFacebookTarget(resolvedCanonicalUrl);
      desktopExtracted = extractFacebookPostFromHtml(desktopHtml, desktopTarget);
    }
  }

  const finalTarget = parseFacebookTarget(resolvedCanonicalUrl);
  console.log('[FB] Target post identified:', {
    inputUrl,
    canonicalUrl: resolvedCanonicalUrl,
    storyFbid: finalTarget.storyFbid,
    pfbid: finalTarget.pfbid,
    pcbId: desktopExtracted?.pcbId || crawlerExtracted?.pcbId || finalTarget.pcbId,
    albumId: finalTarget.albumId,
  });

  // Choose the highest-precision extraction:
  // Relay Story/Photo/Album JSON > Crawler OG (never merge unrelated sources!)
  let chosen = null;
  if (
    desktopExtracted &&
    (desktopExtracted.source === 'relay_story' ||
      desktopExtracted.source === 'relay_photo' ||
      desktopExtracted.source === 'relay_album') &&
    (desktopExtracted.images.length > 0 || desktopExtracted.videoUrl)
  ) {
    chosen = desktopExtracted;
  } else if (
    crawlerExtracted &&
    (crawlerExtracted.source === 'relay_story' ||
      crawlerExtracted.source === 'relay_photo' ||
      crawlerExtracted.source === 'relay_album') &&
    (crawlerExtracted.images.length > 0 || crawlerExtracted.videoUrl)
  ) {
    chosen = crawlerExtracted;
  } else if (crawlerExtracted && (crawlerExtracted.images.length > 0 || crawlerExtracted.videoUrl)) {
    chosen = crawlerExtracted;
  } else if (desktopExtracted && (desktopExtracted.images.length > 0 || desktopExtracted.videoUrl)) {
    chosen = desktopExtracted;
  } else {
    chosen = crawlerExtracted || desktopExtracted || {
      images: [],
      keyIndexMap: new Map(),
      knownFbids: [],
      subattachmentCount: 0,
      videoUrl: null,
      videoThumbnail: null,
      expectedCount: 0,
      pcbId: target.pcbId || null,
      title: '',
      author: '',
    };
  }

  // Precompute login-wall hints and pcb.<id> refs, then release raw HTML strings to save memory
  const hasLoginWallText = (h) =>
    Boolean(
      h &&
        (/must log in to continue|log in or sign up to view|you must log in/i.test(h) ||
          /<title[^>]*>\s*Log in(?:to)? Facebook\s*<\/title>/i.test(h) ||
          /<meta[^>]*?(?:property|name)=["']og:title["'][^>]*?content=["']Log in(?:to)? Facebook["']/i.test(h))
    );
  const sawExplicitLoginWallHtml = hasLoginWallText(crawlerHtml) || hasLoginWallText(desktopHtml);
  const sawLoginAttemptHtml = Boolean(
    (crawlerHtml && (crawlerHtml.includes('login.php') || crawlerHtml.includes('login_attempt'))) ||
      (desktopHtml && (desktopHtml.includes('login.php') || desktopHtml.includes('login_attempt')))
  );
  const baseScopedPcbFbids = chosen.pcbId
    ? [...new Set([...collectScopedPcbFbids(crawlerHtml, chosen.pcbId), ...collectScopedPcbFbids(desktopHtml, chosen.pcbId)])]
    : [];
  crawlerHtml = '';
  desktopHtml = '';

  // Helper to fetch full-resolution viewer pages in parallel batches for known fbids
  const VIEWER_BATCH_SIZE = IS_LOW_MEMORY ? 2 : 4;
  const upgradeFbidsViaViewer = async (fbidsToUpgrade, setToken, setPrefix, setIdVal, seenSet) => {
    for (let i = 0; i < fbidsToUpgrade.length; i += VIEWER_BATCH_SIZE) {
      const batch = fbidsToUpgrade.slice(i, i + VIEWER_BATCH_SIZE);
      const pages = await Promise.allSettled(
        batch.map(async (fbid) => {
          const viewerUrl = setToken
            ? `https://www.facebook.com/photo/?fbid=${fbid}&set=${setToken}`
            : `https://www.facebook.com/photo.php?fbid=${fbid}`;
          const vRes = await fetchHtml(viewerUrl, DESKTOP_NAVIGATION_HEADERS, 7000);
          if (!vRes.ok || !vRes.html) return null;
          const step = extractMediasetViewerStep(vRes.html, fbid, setIdVal, setPrefix);
          if (step.outOfScope) return null;
          return { fbid, step };
        })
      );
      for (const pr of pages) {
        if (pr.status === 'fulfilled' && pr.value) {
          for (const photo of pr.value.step.photos) {
            if (photo.fbid) seenSet.add(String(photo.fbid));
            addFbImageCandidate(photo.url, chosen.images, chosen.keyIndexMap, { mediaId: photo.fbid });
          }
        }
      }
    }
  };

  const runViewerWalk = async (seenSet, setToken, setPrefix, setIdVal, hasMorePages = false) => {
    const startList = [...seenSet];
    const frontier = startList.length > 0 ? [startList[startList.length - 1]] : [];
    if (startList.length > 1 && startList[0] !== startList[startList.length - 1]) {
      frontier.push(startList[0]);
    }
    const visitedViewerFbids = new Set();
    const walkStartAt = Date.now();
    const MAX_WALK_MS = 25000;

    while (frontier.length > 0) {
      if (chosen.expectedCount > 0 && !hasMorePages && chosen.images.length >= chosen.expectedCount) break;
      if (Date.now() - walkStartAt > MAX_WALK_MS) break;

      const currentFbid = frontier.shift();
      if (!currentFbid || visitedViewerFbids.has(currentFbid)) continue;
      visitedViewerFbids.add(currentFbid);

      const viewerUrl = `https://www.facebook.com/photo/?fbid=${currentFbid}&set=${setToken}`;
      const vRes = await fetchHtml(viewerUrl, DESKTOP_NAVIGATION_HEADERS, 6000);
      if (!vRes.ok || !vRes.html) continue;

      const step = extractMediasetViewerStep(vRes.html, currentFbid, setIdVal, setPrefix);
      if (step.outOfScope) continue;

      for (const photo of step.photos) {
        if (photo.fbid) seenSet.add(String(photo.fbid));
        addFbImageCandidate(photo.url, chosen.images, chosen.keyIndexMap, { mediaId: photo.fbid });
      }

      const candidates = [step.nextFbid, step.prevFbid].filter(Boolean).map(String);
      for (const cand of candidates) {
        if (!visitedViewerFbids.has(cand) && (!seenSet.has(cand) || !startList.includes(cand))) {
          if (!frontier.includes(cand)) frontier.push(cand);
        }
      }
    }
  };

  // Facebook's Relay all_subattachments often caps inline collage nodes at 5 even on 10+/20+/30+ photo posts.
  // Expand the full set scoped strictly to this post's pcb.<id> via:
  // 1) MediaContainerMediaSet page (/media/set/?set=pcb.<id>) which exposes the post's full photo list
  // 2) any additional scoped pcb.<id> photo links in crawler/desktop HTML
  // 3) parallel viewer resolution for full-resolution image URLs
  // 4) scoped pcb.<id> photo viewer walk when has_next_page or more photos remain
  const mayHaveMorePcbPhotos =
    !target.isSinglePhotoUrl &&
    Boolean(chosen.pcbId) &&
    (chosen.expectedCount > chosen.images.length || chosen.subattachmentCount >= 5);

  if (mayHaveMorePcbPhotos) {
    const seenFbids = new Set((chosen.knownFbids || []).map(String));
    const fbidsToUpgrade = [];
    let mediasetFound = false;
    let mediasetHasNext = false;

    const msUrl = `https://www.facebook.com/media/set/?set=pcb.${chosen.pcbId}`;
    const msRes = await fetchHtml(msUrl, DESKTOP_NAVIGATION_HEADERS, 8000);
    if (msRes.ok && msRes.html) {
      const msAlbum = extractMediasetAlbumFromHtml(msRes.html, `pcb.${chosen.pcbId}`);
      if (msAlbum.photos.length > 0) {
        mediasetFound = true;
        mediasetHasNext = msAlbum.hasNextPage;
        if (!chosen.title && msAlbum.title) chosen.title = msAlbum.title;
        if (!chosen.author && msAlbum.author) chosen.author = msAlbum.author;
        if (msAlbum.photos.length > (chosen.expectedCount || 0)) {
          chosen.expectedCount = msAlbum.photos.length;
        }
        for (const photo of msAlbum.photos) {
          const fid = photo.fbid ? String(photo.fbid) : null;
          if (fid && !seenFbids.has(fid)) {
            seenFbids.add(fid);
          }
          addFbImageCandidate(photo.url, chosen.images, chosen.keyIndexMap, { mediaId: fid });
          if (fid && !fbidsToUpgrade.includes(fid)) {
            fbidsToUpgrade.push(fid);
          }
        }
      }
    }

    const pcbFbids = baseScopedPcbFbids.filter((id) => !seenFbids.has(String(id)));

    if (pcbFbids.length > 0) {
      for (let i = 0; i < pcbFbids.length; i += VIEWER_BATCH_SIZE) {
        const batch = pcbFbids.slice(i, i + VIEWER_BATCH_SIZE);
        const pages = await Promise.allSettled(
          batch.map(async (fbid) => {
            seenFbids.add(String(fbid));
            const pUrl = `https://www.facebook.com/photo.php?fbid=${fbid}`;
            const pRes = await fetchHtml(
              pUrl,
              {
                'User-Agent': TWITTERBOT_UA,
                'Accept': 'text/html,application/xhtml+xml',
              },
              6000
            );
            if (!pRes.ok || !pRes.html) return [];
            const pParsed = extractFacebookPostFromHtml(pRes.html, {
              isSinglePhotoUrl: true,
              fbid,
            });
            return pParsed.images.map((u) => ({ url: u, fbid }));
          })
        );
        for (const pr of pages) {
          if (pr.status === 'fulfilled') {
            for (const item of pr.value) {
              addFbImageCandidate(item.url, chosen.images, chosen.keyIndexMap, { mediaId: item.fbid });
            }
          }
        }
      }
    }

    // Upgrade MediaSet 960px thumbnails to full resolution when needed
    const cappedUpgradeList = fbidsToUpgrade.filter((fid) => {
      const idx = chosen.keyIndexMap.get(`id:${fid}`);
      const currentUri = typeof idx === 'number' ? chosen.images[idx] : '';
      return currentUri && getFbImageSizeScore(currentUri) < 1536 * 1536;
    });
    if (cappedUpgradeList.length > 0) {
      await upgradeFbidsViaViewer(
        cappedUpgradeList,
        `pcb.${chosen.pcbId}`,
        'pcb',
        chosen.pcbId,
        seenFbids
      );
    }

    // Walk pcb.<id> mediaset viewer if MediaContainerMediaSet didn't complete or has more pages
    const needViewerWalk =
      (!mediasetFound || mediasetHasNext || chosen.expectedCount > chosen.images.length) &&
      (chosen.expectedCount > chosen.images.length || (!mediasetFound && chosen.subattachmentCount >= 5 && seenFbids.size > 0));

    if (needViewerWalk) {
      await runViewerWalk(seenFbids, `pcb.${chosen.pcbId}`, 'pcb', chosen.pcbId, mediasetHasNext);
    }
  } else if (finalTarget.isAlbumUrl && finalTarget.albumId && chosen.knownFbids?.length > 0) {
    const seenAlbumFbids = new Set(chosen.knownFbids.map(String));
    const cappedAlbumFbids = chosen.knownFbids.filter((fid) => {
      const idx = chosen.keyIndexMap.get(`id:${fid}`);
      const currentUri = typeof idx === 'number' ? chosen.images[idx] : '';
      return currentUri && getFbImageSizeScore(currentUri) < 1536 * 1536;
    });
    if (cappedAlbumFbids.length > 0) {
      await upgradeFbidsViaViewer(
        cappedAlbumFbids,
        `a.${finalTarget.albumId}`,
        'a',
        finalTarget.albumId,
        seenAlbumFbids
      );
    }
    if (chosen.hasNextPage) {
      await runViewerWalk(seenAlbumFbids, `a.${finalTarget.albumId}`, 'a', finalTarget.albumId, true);
    }
  }

  if (!chosen.title) {
    chosen.title = desktopExtracted?.title || crawlerExtracted?.title || '';
  }
  if (!chosen.author) {
    chosen.author = desktopExtracted?.author || crawlerExtracted?.author || '';
  }
  if (!chosen.videoThumbnail) {
    chosen.videoThumbnail = desktopExtracted?.videoThumbnail || crawlerExtracted?.videoThumbnail || null;
  }

  const hasExplicitLoginWall =
    desktopRedirectedToLogin ||
    sawExplicitLoginWallHtml ||
    /log in(?:to)? facebook/i.test(chosen.title || '') ||
    (sawLoginAttemptHtml &&
      !chosen.title &&
      !chosen.sawVideoAttachment);

  const isLoginWall =
    hasExplicitLoginWall &&
    !chosen.videoUrl &&
    chosen.images.length === 0;

  if (isLoginWall) {
    return {
      restricted: true,
      title: 'Restricted Content',
      message: 'Facebook requires an account login to view this post. The post may be private or friends-only.',
    };
  }

  const isMixed = Boolean(chosen.videoUrl && chosen.images.length > 0);
  const isVideo = Boolean(chosen.videoUrl || (target.isVideoUrl && chosen.images.length === 0));
  const isImage = Boolean(chosen.images.length > 0 && (!isVideo || isMixed));

  if (!isImage && !isVideo) {
    return {
      error: 'Could not extract downloadable photos or video from this Facebook post. Please make sure the post is public.',
    };
  }

  const resolvedImages = isImage ? chosen.images : [];
  const primaryImage = resolvedImages[0] || null;
  const mediaType = isMixed
    ? 'mixed'
    : isVideo
    ? 'video'
    : resolvedImages.length > 1
    ? 'carousel'
    : 'single_image';
  const expectedCount = isImage
    ? Math.max(Number(chosen.expectedCount || 0), resolvedImages.length)
    : 0;
  const partial = Boolean(isImage && expectedCount > resolvedImages.length);
  const partialMessage = partial
    ? `Showing ${resolvedImages.length} of ${expectedCount} images (some images in this post could not be accessed).`
    : null;

  console.log('[FB] Extracted & validated images:', {
    canonicalUrl: resolvedCanonicalUrl,
    source: chosen.source || null,
    extractedCount: resolvedImages.length,
    expectedCount,
    partial,
    mediaType,
  });

  const result = {
    title: chosen.title || (isImage ? 'Facebook Photo' : 'Facebook Video'),
    author: chosen.author || 'Facebook',
    canonicalUrl: resolvedCanonicalUrl,
    videoUrl: isImage && !isMixed ? null : chosen.videoUrl || null,
    imageUrl: primaryImage,
    thumbnail: primaryImage || chosen.videoThumbnail || null,
    images: resolvedImages,
    imageCount: resolvedImages.length,
    expectedCount,
    partial,
    partialMessage,
    mediaType,
    isMixed,
    isImage,
    isVideo,
  };

  return cacheFbResult([inputUrl, resolvedCanonicalUrl], result);
}

export function hashImageList(images) {
  return createHash('sha1').update((images || []).join('|')).digest('hex').slice(0, 12);
}
