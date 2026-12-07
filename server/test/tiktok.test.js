import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createJobStore } from '../job-store.js';

const PHOTO = 'https://www.tiktok.com/@creator/photo/123';
const VIDEO = 'https://www.tiktok.com/@creator/video/456';
const MULTI_VIDEO = 'https://www.tiktok.com/@creator/video/789';
const SHORT = 'https://vm.tiktok.com/test/';
const FIRST_SLIDE = 'https://p16-sign.tiktokcdn.com/slide1~original.jpeg?token=first';
const SECOND_SLIDE = 'https://p16-sign.tiktokcdn.com/slide2.png';
const BAD_SLIDE = 'https://p16-sign.tiktokcdn.com/slide3.png';

function makeImage(codec, color) {
  return execFileSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', `color=${color}:size=32x16`,
    '-frames:v', '1', '-threads', '1', '-c:v', codec, '-f', 'image2pipe', '-',
  ]);
}

function postPage(itemStruct) {
  const scope = { 'webapp.video-detail': { itemInfo: { itemStruct } } };
  return new Response(`<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">${JSON.stringify({ __DEFAULT_SCOPE__: scope })}</script>`);
}

test('TikTok links initialize and download the selected original photo', async (t) => {
  process.env.TONEDROP_NO_LISTEN = '1';
  const jobDirectory = await mkdtemp(path.join(os.tmpdir(), 'tonedrop-test-'));
  process.env.TONEDROP_JOB_DIR = jobDirectory;
  const { app } = await import('../index.js');
  const jpeg = makeImage('mjpeg', 'red');
  const png = makeImage('png', 'blue');
  const shortRequests = [];
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url === SHORT) {
      shortRequests.push(url);
      return new Response(null, { status: 302, headers: { Location: `${PHOTO}?tracking=1` } });
    }
    if (url === PHOTO) {
      return postPage({
        id: '123', desc: '旅行', video: { playAddr: 'https://video.tiktokcdn.com/cover.mp4' },
        imagePost: { images: [
          { imageURL: { urlList: [FIRST_SLIDE] }, displayImage: { urlList: ['https://p16-sign.tiktokcdn.com/preview.jpg'] } },
          { imageURL: { urlList: [FIRST_SLIDE.replace('first', 'duplicate')] } },
          { imageURL: { urlList: [SECOND_SLIDE] } },
          { imageURL: { urlList: [BAD_SLIDE] } },
        ] },
      });
    }
    if (url === VIDEO) return postPage({ id: '456', desc: 'Video', video: { duration: 15, playAddr: 'https://video.tiktokcdn.com/video.mp4' } });
    if (url === MULTI_VIDEO) {
      return postPage({
        id: '789',
        desc: 'Multi-Res Portrait',
        video: {
          duration: 12,
          bitrateInfo: [
            { GearName: 'normal_540_0', Bitrate: 500000, CodecType: 'h264', PlayAddr: { Width: 540, Height: 960, DataSize: 750000, UrlList: ['https://video.tiktokcdn.com/540.mp4'] } },
            { GearName: 'normal_720_0', Bitrate: 900000, CodecType: 'h264', PlayAddr: { Width: 720, Height: 1280, DataSize: 1350000, UrlList: ['https://video.tiktokcdn.com/720.mp4'] } },
            { GearName: 'adapt_lowest_1080_1', Bitrate: 1200000, CodecType: 'bytevc1', PlayAddr: { Width: 1080, Height: 1920, DataSize: 1800000, UrlList: ['https://video.tiktokcdn.com/1080-hevc.mp4'] } },
            { GearName: 'normal_1080_0', Bitrate: 1600000, CodecType: 'h264', PlayAddr: { Width: 1080, Height: 1920, DataSize: 2400000, UrlList: ['https://video.tiktokcdn.com/1080.mp4'] } },
          ],
        },
      });
    }
    if (url === 'https://www.tikwm.com/api/') return Response.json({ code: 1 });
    if (url === 'https://video.tiktokcdn.com/540.mp4') return new Response(null, { status: 200, headers: { 'Content-Length': '780000' } });
    if (url === 'https://video.tiktokcdn.com/720.mp4') return new Response(null, { status: 200, headers: { 'Content-Length': '1420000' } });
    if (url === 'https://video.tiktokcdn.com/1080.mp4') return new Response(null, { status: 200, headers: { 'Content-Length': '2550000' } });
    if (url === FIRST_SLIDE) return new Response(jpeg, { headers: { 'Content-Type': 'image/jpeg', 'Content-Length': jpeg.length } });
    if (url === SECOND_SLIDE) return new Response(png, { headers: { 'Content-Type': 'image/png', 'Content-Length': png.length } });
    if (url === BAD_SLIDE) {
      const broken = Buffer.concat([png.subarray(0, 8), Buffer.alloc(28), png.subarray(-12)]);
      return new Response(broken, { headers: { 'Content-Type': 'image/png', 'Content-Length': broken.length } });
    }
    assert.fail(`Unexpected upstream request for ${url}`);
  };

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (route, data) => originalFetch(`${base}${route}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const jobs = new Set();
  t.after(async () => {
    await Promise.all([...jobs].map((id) => post(`/api/cancel/${id}`, {})));
    server.closeAllConnections();
    server.close();
    await rm(jobDirectory, { recursive: true, force: true });
  });

  const photo = await (await post('/api/info', { url: SHORT })).json();
  assert.equal(photo.canonicalUrl, PHOTO);
  assert.equal(photo.isImage, true);
  assert.equal(photo.isVideo, false);
  assert.deepEqual(photo.images, [FIRST_SLIDE, SECOND_SLIDE, BAD_SLIDE]);
  assert.equal(photo.imageCount, 3);
  const direct = await (await post('/api/info', { url: PHOTO })).json();
  assert.deepEqual(direct, photo);
  assert.equal(shortRequests.length, 1);

  const video = await (await post('/api/info', { url: VIDEO })).json();
  assert.equal(video.isVideo, true);
  assert.equal(video.isImage, false);

  const multiInfo = await (await post('/api/info', { url: MULTI_VIDEO })).json();
  assert.deepEqual(multiInfo.availableResolutions, [540, 720, 1080]);

  const multiSizes = await (await post('/api/filesize', { url: MULTI_VIDEO })).json();
  assert.equal(multiSizes.ok, true);
  assert.deepEqual(
    multiSizes.mp4Options.map((o) => ({ key: o.key, bytes: o.bytes })),
    [
      { key: '540p', bytes: 780000 },
      { key: '720p', bytes: 1420000 },
      { key: '1080p', bytes: 2550000 },
    ]
  );
  assert.deepEqual(multiSizes.sizes.mp4, {
    '540p': 780000,
    '720p': 1420000,
    '1080p': 2550000,
  });
  assert.equal(multiSizes.sizes.mp4['4k'], undefined);

  async function convert(fields) {
    const { id } = await (await post('/api/convert', { url: SHORT, ...fields })).json();
    assert.ok(id);
    jobs.add(id);
    for (let attempt = 0; attempt < 80; attempt++) {
      const result = await (await originalFetch(`${base}/api/progress/${id}`)).json();
      if (result.status !== 'processing') return { ...result, id };
      await delay(50);
    }
    assert.fail('Conversion never finished');
  }

  const preview = await originalFetch(`${base}/api/image-proxy?url=${encodeURIComponent(FIRST_SLIDE)}`);
  assert.equal(preview.headers.get('Content-Type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()), jpeg);

  for (const [imageIndex, ext, mime, bytes] of [[0, 'jpg', 'image/jpeg', jpeg], [1, 'png', 'image/png', png]]) {
    const result = await convert({ format: 'jpg', imageIndex, selectedImageUrl: BAD_SLIDE });
    assert.equal(result.status, 'completed');
    assert.equal(result.ext, ext);
    assert.equal(result.fileSize, bytes.length);
    const file = await originalFetch(`${base}/api/file/${result.id}`);
    assert.equal(file.headers.get('Content-Type'), mime);
    assert.match(file.headers.get('Content-Disposition'), /filename\*=UTF-8''%E6%97%85%E8%A1%8C/);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
  }

  const broken = await convert({ format: 'jpg', imageIndex: 2 });
  assert.equal(broken.status, 'failed');
  assert.match(broken.error, /could not be decoded/);
  assert.equal((await originalFetch(`${base}/api/file/${broken.id}`)).status, 404);

  const invalidIndex = await convert({ format: 'jpg', imageIndex: 3 });
  assert.match(invalidIndex.error, /selected TikTok photo is unavailable/);
  for (const format of ['mp4', 'mp3']) {
    const wrongFormat = await convert({ format });
    assert.match(wrongFormat.error, /contains photos/);
  }

  await t.test('native jobs keep their IDs and byte ranges across a backend restart', async () => {
    const clientJobId = randomUUID();
    const result = await convert({ format: 'jpg', imageIndex: 1, clientJobId });
    assert.equal(result.id, clientJobId);
    assert.equal(result.fileSize, png.length);
    const duplicate = await (await post('/api/convert', { url: SHORT, format: 'jpg', imageIndex: 1, clientJobId })).json();
    assert.equal(duplicate.id, clientJobId);
    assert.equal(duplicate.status, 'completed');
    assert.equal((await post('/api/convert', { url: SHORT, format: 'jpg', imageIndex: 0, clientJobId })).status, 409);

    const before = await originalFetch(`${base}/api/file/${clientJobId}`, { method: 'HEAD' });
    const etag = before.headers.get('etag');
    assert.ok(etag);
    assert.equal(before.headers.get('content-length'), String(png.length));

    const store = createJobStore(jobDirectory);
    let durableJob;
    for (let i = 0; i < 40 && !durableJob; i++) {
      durableJob = (await store.load()).find((job) => job.id === clientJobId && job.status === 'completed');
      if (!durableJob) await delay(25);
    }
    assert.ok(durableJob?.file);

    const child = spawn(process.execPath, ['--input-type=module', '-e', `
      const { app, restoreConversions } = await import(${JSON.stringify(new URL('../index.js', import.meta.url).href)});
      await restoreConversions();
      const listener = app.listen(0, '127.0.0.1', () => console.log(listener.address().port));
    `], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
    try {
      const [chunk] = await once(child.stdout, 'data');
      const reopened = `http://127.0.0.1:${Number(String(chunk).trim())}`;
      const status = await (await originalFetch(`${reopened}/api/progress/${clientJobId}`)).json();
      assert.equal(status.status, 'completed');
      const range = await originalFetch(`${reopened}/api/file/${clientJobId}`, { headers: { Range: 'bytes=12-', 'If-Range': etag } });
      assert.equal(range.status, 206);
      assert.equal(range.headers.get('content-range'), `bytes 12-${png.length - 1}/${png.length}`);
      assert.deepEqual(Buffer.from(await range.arrayBuffer()), png.subarray(12));
      const changed = await originalFetch(`${reopened}/api/file/${clientJobId}`, { headers: { Range: 'bytes=12-', 'If-Range': '"old"' } });
      assert.equal(changed.status, 200);
      assert.deepEqual(Buffer.from(await changed.arrayBuffer()), png);
    } finally {
      child.kill();
      await once(child, 'exit');
    }

    await post(`/api/cancel/${clientJobId}`, {});
    const cancelled = await (await originalFetch(`${base}/api/progress/${clientJobId}`)).json();
    assert.equal(cancelled.status, 'cancelled');
    assert.equal((await originalFetch(`${base}/api/file/${clientJobId}`)).status, 404);
  });
});
