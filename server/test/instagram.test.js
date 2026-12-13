import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { clearInstagramResolveCache } from '../extractors/instagram.js';

function makeImage(codec, color) {
  return execFileSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=160x160:rate=1,drawbox=color=${color}:w=80:h=80:t=fill`,
    '-frames:v', '1', '-threads', '1', '-c:v', codec, '-f', 'image2pipe', '-',
  ]);
}

function polarisHtml(payloads, title = 'Instagram') {
  // Pad >400 non-target objects before xig_polaris_media to verify BFS/stack cutoff bug does not recur
  const filler = Array.from({ length: 450 }, (_, i) => ({ fillerIdx: i, nested: { key: `val-${i}` } }));
  const scripts = [
    `<script type="application/json" data-sjs>${JSON.stringify({ filler })}</script>`,
    ...payloads.map((p) => `<script type="application/json" data-sjs>${JSON.stringify(p)}</script>`),
  ].join('\n');
  return `<!doctype html><html><head><title>${title}</title></head><body>${scripts}</body></html>`;
}

async function pollUntilDone(baseUrl, jobId) {
  for (let i = 0; i < 40; i++) {
    const res = await fetch(`${baseUrl}/api/progress/${jobId}`);
    const data = await res.json();
    if (data.status === 'completed' || data.status === 'failed') return data;
    await delay(30);
  }
  throw new Error('Timed out polling job');
}

test('Instagram extractor: single, pure carousel, mixed carousel, gated restriction, and batch image download', async (t) => {
  process.env.TONEDROP_NO_LISTEN = '1';
  const jobDirectory = await mkdtemp(path.join(os.tmpdir(), 'tonedrop-ig-test-'));
  process.env.TONEDROP_JOB_DIR = jobDirectory;
  clearInstagramResolveCache();

  const { app } = await import('../index.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const redJpg = makeImage('mjpeg', 'red');
  const blueJpg = makeImage('mjpeg', 'blue');

  const SINGLE_SC = 'IgSingle01';
  const CAROUSEL_SC = 'IgCarou12';
  const MIXED_SC = 'IgMixed08';
  const PARTIAL_SC = 'IgPartial06';
  const GATED_SC = 'IgGated99';
  const MISSING_SC = 'IgMissing00';

  const SINGLE_URL = `https://www.instagram.com/p/${SINGLE_SC}/`;
  const CAROUSEL_URL = `https://www.instagram.com/p/${CAROUSEL_SC}/`;
  const MIXED_URL = `https://www.instagram.com/p/${MIXED_SC}/`;
  const PARTIAL_URL = `https://www.instagram.com/p/${PARTIAL_SC}/`;
  const GATED_URL = `https://www.instagram.com/p/${GATED_SC}/`;
  const MISSING_URL = `https://www.instagram.com/p/${MISSING_SC}/`;

  const SINGLE_IMG = 'https://instagram.fdvo2-2.fna.fbcdn.net/v/t51.82787-15/single_01_n.jpg?stp=dst-jpg_e35_tt6';
  const PARTIAL_IMGS = Array.from({ length: 4 }, (_, i) =>
    `https://instagram.fdvo2-2.fna.fbcdn.net/v/t51.82787-15/p_${i}_n.jpg?stp=dst-jpg_e35_tt6`
  );
  const CAROUSEL_IMGS = Array.from({ length: 12 }, (_, i) => ({
    small: `https://instagram.fdvo2-2.fna.fbcdn.net/v/t51.82787-15/c_${i}_n.jpg?stp=dst-jpg_e35_s640x640_tt6`,
    full: `https://instagram.fdvo2-2.fna.fbcdn.net/v/t51.82787-15/c_${i}_n.jpg?stp=dst-jpg_e35_tt6`,
  }));
  const MIXED_IMGS = Array.from({ length: 5 }, (_, i) =>
    `https://instagram.fdvo2-2.fna.fbcdn.net/v/t51.82787-15/m_${i}_n.jpg?stp=dst-jpg_e35_tt6`
  );
  const MIXED_VIDEO = 'https://instagram.fdvo2-2.fna.fbcdn.net/o1/v/t2/f2/mixed_slide.mp4';
  const UNRELATED_TIMELINE_IMG = 'https://instagram.fdvo2-2.fna.fbcdn.net/v/t51.82787-15/other_timeline_n.jpg?stp=dst-jpg_e35_tt6';
  const PROFILE_AVATAR = 'https://instagram.fdvo2-2.fna.fbcdn.net/v/t51.2885-19/avatar_s150x150.jpg';

  const originalFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    server.close();
    await rm(jobDirectory, { recursive: true, force: true });
  });

  globalThis.fetch = async (input, init) => {
    const reqUrl = String(input);
    if (reqUrl.startsWith(baseUrl)) return originalFetch(input, init);

    if (reqUrl === SINGLE_URL) {
      return new Response(
        polarisHtml([{
          fillerArray: Array.from({ length: 450 }, (_, idx) => ({ idx })),
          result: {
            data: {
              xig_polaris_media: {
                code: SINGLE_SC,
                if_not_gated_logged_out: {
                  code: SINGLE_SC,
                  media_type: 1,
                  user: {
                    username: 'nasa',
                    profile_pic_url: PROFILE_AVATAR,
                    polaris_ordered_timeline_connection: {
                      edges: [{ node: { code: 'OtherPost', display_uri: UNRELATED_TIMELINE_IMG } }],
                    },
                  },
                  caption: { text: 'Single NASA Photo' },
                  image_versions2: {
                    candidates: [
                      { url: 'https://instagram.fdvo2-2.fna.fbcdn.net/v/t51.82787-15/single_01_n.jpg?stp=dst-jpg_e35_s320x320' },
                      { url: SINGLE_IMG },
                    ],
                  },
                },
              },
            },
          },
        }]),
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }

    if (reqUrl === CAROUSEL_URL) {
      return new Response(
        polarisHtml([{
          result: {
            data: {
              xig_polaris_media: {
                code: CAROUSEL_SC,
                if_not_gated_logged_out: {
                  code: CAROUSEL_SC,
                  media_type: 8,
                  carousel_media_count: 12,
                  user: {
                    username: 'natgeo',
                    polaris_ordered_timeline_connection: {
                      edges: [{ node: { code: 'SiblingCarousel', carousel_media: [{ image_versions2: { candidates: [{ url: UNRELATED_TIMELINE_IMG }] } }] } }],
                    },
                  },
                  caption: { text: 'NatGeo 12-Slide Gallery' },
                  carousel_media: CAROUSEL_IMGS.map((item, idx) => ({
                    id: `slide_id_${idx}`,
                    media_type: 1,
                    // Intentionally list smaller crop BEFORE full resolution to verify highest-res upgrade
                    image_versions2: {
                      candidates: [
                        { url: item.small },
                        { url: item.full },
                      ],
                    },
                  })),
                },
              },
            },
          },
        }]),
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }

    if (reqUrl === MIXED_URL) {
      return new Response(
        polarisHtml([{
          result: {
            data: {
              xig_polaris_media: {
                code: MIXED_SC,
                if_not_gated_logged_out: {
                  code: MIXED_SC,
                  media_type: 8,
                  carousel_media_count: 8,
                  user: { username: 'instagram' },
                  caption: { text: 'Mixed Carousel Post' },
                  carousel_media: [
                    { id: 'mx_0', media_type: 1, image_versions2: { candidates: [{ url: MIXED_IMGS[0] }] } },
                    { id: 'mx_1', media_type: 2, video_versions: [{ url: MIXED_VIDEO, width: 720, height: 1280 }], image_versions2: { candidates: [{ url: UNRELATED_TIMELINE_IMG }] } },
                    { id: 'mx_2', media_type: 1, image_versions2: { candidates: [{ url: MIXED_IMGS[1] }] } },
                    { id: 'mx_3', media_type: 2, video_versions: [{ url: MIXED_VIDEO, width: 720, height: 1280 }] },
                    { id: 'mx_4', media_type: 1, image_versions2: { candidates: [{ url: MIXED_IMGS[2] }] } },
                    { id: 'mx_5', media_type: 1, image_versions2: { candidates: [{ url: MIXED_IMGS[3] }] } },
                    { id: 'mx_6', media_type: 2, video_versions: [{ url: MIXED_VIDEO, width: 720, height: 1280 }] },
                    { id: 'mx_7', media_type: 1, image_versions2: { candidates: [{ url: MIXED_IMGS[4] }] } },
                  ],
                },
              },
            },
          },
        }]),
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }

    if (reqUrl === PARTIAL_URL) {
      return new Response(
        polarisHtml([{
          result: {
            data: {
              xig_polaris_media: {
                code: PARTIAL_SC,
                if_not_gated_logged_out: {
                  code: PARTIAL_SC,
                  media_type: 8,
                  carousel_media_count: 6,
                  user: { username: 'partial_user' },
                  caption: { text: 'Partial Accessible Carousel' },
                  carousel_media: PARTIAL_IMGS.map((url, idx) => ({
                    id: `pt_${idx}`,
                    media_type: 1,
                    image_versions2: { candidates: [{ url }] },
                  })),
                },
              },
            },
          },
        }]),
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }

    if (reqUrl === GATED_URL) {
      return new Response(
        polarisHtml([{
          result: {
            data: {
              xig_polaris_media: {
                code: GATED_SC,
                if_not_gated_logged_out: null,
                gating_ruling: { title: 'Age-restricted' },
              },
            },
          },
        }]),
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }

    if (reqUrl === MISSING_URL) {
      return new Response('<html><head><title>Instagram</title></head><body></body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    }

    if (reqUrl === SINGLE_IMG) {
      return new Response(redJpg, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
    }
    if (
      CAROUSEL_IMGS.some((x) => x.full === reqUrl) ||
      MIXED_IMGS.includes(reqUrl) ||
      PARTIAL_IMGS.includes(reqUrl)
    ) {
      return new Response(init?.method === 'HEAD' ? null : blueJpg, {
        status: 200,
        headers: {
          'Content-Type': 'image/jpeg',
          'Content-Length': String(blueJpg.length),
        },
      });
    }

    return new Response('Not found', { status: 404 });
  };

  // 1. Single-image Instagram post (picks highest-res candidate even when listed second)
  const singleInfo = await (await fetch(`${baseUrl}/api/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: SINGLE_URL }),
  })).json();
  assert.equal(singleInfo.ok, true);
  assert.equal(singleInfo.mediaType, 'single_image');
  assert.equal(singleInfo.author, '@nasa');
  assert.deepEqual(singleInfo.images, [SINGLE_IMG]);

  // 2. Pure 12-image Instagram carousel (upgrades small crops to full-res, ignores sibling timeline)
  const carInfo = await (await fetch(`${baseUrl}/api/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: CAROUSEL_URL }),
  })).json();
  assert.equal(carInfo.ok, true);
  assert.equal(carInfo.mediaType, 'carousel');
  assert.equal(carInfo.imageCount, 12);
  assert.deepEqual(carInfo.images, CAROUSEL_IMGS.map((x) => x.full));
  assert.equal(carInfo.images.includes(UNRELATED_TIMELINE_IMG), false);

  // Batch download selected image #4 and #11
  for (const idx of [3, 10]) {
    const conv = await (await fetch(`${baseUrl}/api/convert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: CAROUSEL_URL,
        format: 'jpg',
        selectedImageUrl: CAROUSEL_IMGS[idx].full,
        imageIndex: idx,
      }),
    })).json();
    const job = await pollUntilDone(baseUrl, conv.id);
    assert.equal(job.status, 'completed');
    const bytes = Buffer.from(await (await fetch(`${baseUrl}/api/file/${conv.id}`)).arrayBuffer());
    assert.equal(Buffer.compare(bytes, blueJpg), 0);
  }

  // 3. Mixed carousel (5 images + 3 videos)
  const mixedInfo = await (await fetch(`${baseUrl}/api/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: MIXED_URL }),
  })).json();
  assert.equal(mixedInfo.ok, true);
  assert.equal(mixedInfo.mediaType, 'mixed');
  assert.equal(mixedInfo.isMixed, true);
  assert.equal(mixedInfo.isImage, true);
  assert.equal(mixedInfo.isVideo, true);
  assert.equal(mixedInfo.imageCount, 5);
  assert.equal(mixedInfo.videoCount, 3);
  assert.deepEqual(mixedInfo.images, MIXED_IMGS);

  // 4. Gated post returns restricted instead of fake placeholder
  const gatedInfo = await (await fetch(`${baseUrl}/api/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: GATED_URL }),
  })).json();
  assert.equal(gatedInfo.ok, false);
  assert.equal(gatedInfo.restricted, true);

  // 5. Missing/unavailable post returns ok: false (never fabricates dummy preview)
  const missingInfo = await (await fetch(`${baseUrl}/api/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: MISSING_URL }),
  })).json();
  assert.equal(missingInfo.ok, false);
  assert.ok(missingInfo.error);

  // 6. Partial carousel accessibility reports partial: true + partialMessage + expectedCount
  const partialInfo = await (await fetch(`${baseUrl}/api/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: PARTIAL_URL }),
  })).json();
  assert.equal(partialInfo.ok, true);
  assert.equal(partialInfo.partial, true);
  assert.equal(partialInfo.imageCount, 4);
  assert.equal(partialInfo.expectedCount, 6);
  assert.match(String(partialInfo.partialMessage || ''), /Showing 4 of 6 accessible images/);
  assert.deepEqual(partialInfo.images, PARTIAL_IMGS);

  // 7. Consecutive /api/info switching does not leak previous carousel images, and /api/filesize handles carousel jpg
  const consecutiveSingle = await (await fetch(`${baseUrl}/api/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: SINGLE_URL }),
  })).json();
  assert.equal(consecutiveSingle.ok, true);
  assert.equal(consecutiveSingle.imageCount, 1);
  assert.equal(consecutiveSingle.partial, false);
  assert.deepEqual(consecutiveSingle.images, [SINGLE_IMG]);

  const carSizeRes = await fetch(`${baseUrl}/api/filesize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: CAROUSEL_URL, isImage: true, images: carInfo.images }),
  });
  const carSizes = await carSizeRes.json();
  assert.equal(carSizeRes.ok, true);
  assert.equal(carSizes.ok, true);
  assert.equal(carSizes.imageSizes.length, 12);

  // 8. Login-wall redirect on /share/ link unrolls ?next= and client-resolved directMediaUrl works for MP4
  const { readFile } = await import('node:fs/promises');
  const SHARE_URL = 'https://www.instagram.com/share/reel/ShareKey1/';
  const REAL_REEL = 'https://www.instagram.com/reel/UnrolledReel7/';
  const REEL_MP4_CDN = 'https://scontent.cdninstagram.com/v/t50.2886-16/unrolled_reel.mp4';
  const tempMp4Path = path.join(jobDirectory, 'fixture.mp4');
  execFileSync('ffmpeg', [
    '-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x160:rate=5:duration=0.4',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart',
    tempMp4Path,
  ]);
  const REAL_MP4_BYTES = await readFile(tempMp4Path);
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const reqUrl = String(input);
    if (reqUrl === SHARE_URL) {
      return {
        ok: true,
        url: 'https://www.instagram.com/accounts/login/?next=%2Freel%2FUnrolledReel7%2F',
        text: async () => '',
      };
    }
    if (reqUrl === REAL_REEL) {
      return new Response(
        polarisHtml([{
          result: {
            data: {
              xig_polaris_media: {
                code: 'UnrolledReel7',
                if_not_gated_logged_out: {
                  code: 'UnrolledReel7',
                  media_type: 2,
                  user: { username: 'ig_video' },
                  caption: { text: 'Unrolled Reel Video' },
                  video_versions: [{ url: REEL_MP4_CDN, width: 160, height: 160 }],
                },
              },
            },
          },
        }]),
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (reqUrl === REEL_MP4_CDN) {
      return new Response(REAL_MP4_BYTES, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
    }
    return prevFetch(input, init);
  };

  const unrolledInfo = await (await fetch(`${baseUrl}/api/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: SHARE_URL }),
  })).json();
  assert.equal(unrolledInfo.ok, true);
  assert.equal(unrolledInfo.isVideo, true);
  assert.equal(unrolledInfo.author, '@ig_video');
  assert.equal(unrolledInfo.directVideoUrl, REEL_MP4_CDN);
  assert.equal(unrolledInfo.metadataOnly, false);

  // OG-only Instagram Reel (no og:video) marks metadataOnly=true and decodes numeric HTML entities
  const OG_ONLY_REEL = 'https://www.instagram.com/reel/OgOnlyReel5/';
  const OG_THUMB = 'https://scontent.cdninstagram.com/v/t51.2885-15/og_only_thumb.jpg';
  const beforeOgMock = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const reqUrl = String(input);
    if (reqUrl.startsWith(baseUrl) || reqUrl === REEL_MP4_CDN) return beforeOgMock(input, init);
    const ua = String(init?.headers?.['User-Agent'] || '');
    if (ua.includes('Twitterbot') || ua.includes('WhatsApp')) {
      return new Response(
        `<html><head><meta property="og:title" content="Sonu Visuals &#x2601;&#xfe0f; on Instagram:" /><meta property="og:image" content="${OG_THUMB}" /></head></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    return { ok: true, url: 'https://www.instagram.com/accounts/login/', text: async () => '' };
  };

  const ogOnlyInfo = await (await fetch(`${baseUrl}/api/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: OG_ONLY_REEL }),
  })).json();
  globalThis.fetch = beforeOgMock;
  assert.equal(ogOnlyInfo.ok, true);
  assert.equal(ogOnlyInfo.isVideo, true);
  assert.equal(ogOnlyInfo.directVideoUrl, null);
  assert.equal(ogOnlyInfo.metadataOnly, true);
  assert.equal(ogOnlyInfo.title, 'Sonu Visuals ☁️ on Instagram:');

  const directConv = await (await fetch(`${baseUrl}/api/convert`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url: 'https://www.instagram.com/reel/ClientResolved99/',
      format: 'mp4',
      directMediaUrl: REEL_MP4_CDN,
      mediaTitle: 'Client Resolved Reel',
    }),
  })).json();
  const directJob = await pollUntilDone(baseUrl, directConv.id);
  assert.equal(directJob.status, 'completed');
  assert.equal(directJob.title, 'Client Resolved Reel');
  assert.equal(directJob.ext, 'mp4');
});
