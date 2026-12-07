export const IMAGE_MIME_TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
};

export function isImageExtension(ext) {
  return Object.hasOwn(IMAGE_MIME_TYPES, ext);
}

export function getWebUrl(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return null;
  if (/\s/.test(value)) return null;
  try {
    const parsed = new URL(value);
    return parsed.hostname && !parsed.username && !parsed.password ? value : null;
  } catch {
    return null;
  }
}

export function getLinkHost(value) {
  const input = String(value || '').trim().replace(/^\.+/, '');
  const url = getWebUrl(/^https?:\/\//i.test(input) ? input : `https://${input}`);
  return url ? new URL(url).hostname.toLowerCase() : '';
}

export function hasImageSignature(ext, head, tail, size) {
  if (size < 20) return false;
  if (ext === 'jpg' || ext === 'jpeg') return head.startsWith('\xff\xd8\xff') && tail.endsWith('\xff\xd9');
  if (ext === 'png') return head.startsWith('\x89PNG\r\n\x1a\n') && tail.endsWith('\x00\x00\x00\x00IEND\xae\x42\x60\x82');
  if (ext === 'gif') return /^GIF8[79]a/.test(head) && tail.endsWith(';');
  if (ext === 'webp' && head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') {
    const riffSize = head.charCodeAt(4) + head.charCodeAt(5) * 256 + head.charCodeAt(6) * 65536 + head.charCodeAt(7) * 16777216;
    return riffSize + 8 === size;
  }
  return false;
}
