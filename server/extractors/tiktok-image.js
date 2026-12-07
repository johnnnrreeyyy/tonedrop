import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isTikTokImageUrl } from './tiktok.js';

const run = promisify(execFile);
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const PNG_START = Buffer.from('89504e470d0a1a0a', 'hex');
const PNG_END = Buffer.from('0000000049454e44ae426082', 'hex');

export const IMAGE_MIME_TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
};

function getImageExtension(bytes) {
  if (bytes.length < 20) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff && bytes.readUInt16BE(bytes.length - 2) === 0xffd9) return 'jpg';
  if (bytes.subarray(0, 8).equals(PNG_START) && bytes.subarray(-12).equals(PNG_END)) return 'png';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' && bytes.readUInt32LE(4) + 8 === bytes.length) return 'webp';
  if (['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6)) && bytes.at(-1) === 0x3b) return 'gif';
  return null;
}

export async function fetchTikTokImage(url, signal = AbortSignal.timeout(15000)) {
  for (let hop = 0; hop < 5 && isTikTokImageUrl(url); hop++) {
    const response = await fetch(url, {
      redirect: 'manual', signal,
      headers: {
        'User-Agent': 'Mozilla/5.0',
        Referer: 'https://www.tiktok.com/',
        Accept: 'image/jpeg,image/png,image/webp,image/gif',
      },
    });
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel();
      url = new URL(location, url).href;
      continue;
    }

    const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    const mimeType = contentType === 'image/apng' ? 'image/png' : contentType;
    const expectedBytes = Number(response.headers.get('content-length')) || 0;
    if (response.status !== 200 || !Object.values(IMAGE_MIME_TYPES).includes(mimeType) || expectedBytes > MAX_IMAGE_BYTES || !response.body) {
      await response.body?.cancel();
      throw new Error('TikTok returned an unavailable, oversized, or unsupported image.');
    }

    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > MAX_IMAGE_BYTES) throw new Error('This TikTok image exceeds the download size limit.');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks, size);
    const ext = getImageExtension(bytes);
    const encoding = response.headers.get('content-encoding');
    if (!ext || IMAGE_MIME_TYPES[ext] !== mimeType || (expectedBytes && (!encoding || encoding === 'identity') && size !== expectedBytes)) {
      throw new Error('TikTok returned an incomplete or invalid image.');
    }
    return { bytes, ext, mimeType };
  }
  throw new Error('Could not reach the TikTok image source.');
}

export async function validateTikTokImageFile(file, signal) {
  try {
    await run('ffmpeg', ['-v', 'error', '-xerror', '-err_detect', 'explode', '-threads', '1', '-i', file, '-f', 'null', '-'], {
      timeout: 15000, windowsHide: true, signal,
    });
  } catch (err) {
    if (err.code === 'ENOENT' || signal?.aborted) throw err;
    throw new Error('The TikTok image could not be decoded.');
  }
}
