import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { clearFacebookResolveCache } from '../extractors/facebook.js';

function makeImage(codec, color) {
  // Produce a >500B valid JPEG/PNG buffer with distinct content per color
  return execFileSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=160x160:rate=1,drawbox=color=${color}:w=80:h=80:t=fill`,
    '-frames:v', '1', '-threads', '1', '-c:v', codec, '-f', 'image2pipe', '-',
  ]);
}

function relayHtml(payloads, title = 'Facebook Post') {
  const scripts = payloads
    .map((p) => `<script type="application/json" data-sjs>${JSON.stringify(p)}</script>`)
    .join('\n');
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

test('Facebook extractor: single, multi (>12), shared, comment-filtered, consecutive, and failed posts', async (t) => {
  process.env.TONEDROP_NO_LISTEN = '1';
  const jobDirectory = await mkdtemp(path.join(os.tmpdir(), 'tonedrop-fb-test-'));
  process.env.TONEDROP_JOB_DIR = jobDirectory;
  clearFacebookResolveCache();

  const { app } = await import('../index.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const redJpg = makeImage('mjpeg', 'red');
  const blueJpg = makeImage('mjpeg', 'blue');
  const greenPng = makeImage('png', 'green');

  // Post URLs
  const SINGLE_POST = 'https://www.facebook.com/creator/posts/pfbid0Single123';
  const MULTI_POST = 'https://www.facebook.com/creator/posts/pfbid0Multi15';
  const SHARE_LINK = 'https://www.facebook.com/share/p/ShareTokenABC/';
  const SHARED_TARGET = 'https://www.facebook.com/originalPage/posts/pfbid0OrigShared99';
  const COMMENTS_POST = 'https://www.facebook.com/creator/posts/pfbid0Comments77';
  const TEXT_ONLY_POST = 'https://www.facebook.com/creator/posts/pfbid0TextOnly';
  const PRIVATE_POST = 'https://www.facebook.com/creator/posts/pfbid0PrivateWall';

  // Target vs Noise CDN URLs
  const SINGLE_IMG = 'https://scontent.fmnl4-1.fna.fbcdn.net/v/t39.30808-6/111111_222222_n.jpg?oe=AAA';
  const NOISE_PROFILE = 'https://scontent.fmnl4-1.fna.fbcdn.net/v/t39.30808-1/999001_111_n.jpg?stp=dst-jpg_s200x200';
  const NOISE_COVER = 'https://scontent.fmnl4-1.fna.fbcdn.net/v/t39.30808-6/999002_111_n.jpg?oe=COVER';
  const NOISE_COMMENT_IMG = 'https://scontent.fmnl4-1.fna.fbcdn.net/v/t39.30808-6/999003_111_n.jpg?oe=COMMENT';
  const NOISE_SUGGESTED_IMG = 'https://scontent.fmnl4-1.fna.fbcdn.net/v/t39.30808-6/999004_111_n.jpg?oe=SUGGESTED';
  const NOISE_AD_IMG = 'https://scontent.fmnl4-1.fna.fbcdn.net/v/t39.30808-6/999005_111_n.jpg?oe=AD';
  const NOISE_LOGO = 'https://static.xx.fbcdn.net/rsrc.php/v3/y/facebook_logo.png';

  const MULTI_IMGS = Array.from({ length: 15 }, (_, i) =>
    `https://scontent.fmnl4-1.fna.fbcdn.net/v/t39.30808-6/5000${i}_8888${i}_n.jpg?oe=M${i}`
  );
  const MULTI_IMG_0_CROPPED =
    'https://scontent.fmnl4-1.fna.fbcdn.net/v/t39.30808-6/50000_88880_n.jpg?stp=dst-jpg_s600x600';

  const SHARED_ORIG_IMG = 'https://scontent.fmnl4-1.fna.fbcdn.net/v/t39.30808-6/777777_333333_n.jpg?oe=SHARED';
  const COMMENT_POST_MAIN_IMG = 'https://scontent.fmnl4-1.fna.fbcdn.net/v/t39.30808-6/888888_444444_n.jpg?oe=MAIN';

  const originalFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    server.close();
    await rm(jobDirectory, { recursive: true, force: true });
  });

  globalThis.fetch = async (input, init) => {
    const reqUrl = String(input);
    const ua = String(init?.headers?.['User-Agent'] || '');

    // Allow local test HTTP calls to our Express server
    if (reqUrl.startsWith(baseUrl)) {
      return originalFetch(input, init);
    }

    // 1. Single-image post with heavy noise (profile, cover, comments, suggested posts, ads, logos)
    if (reqUrl === SINGLE_POST) {
      if (ua.includes('Twitterbot')) {
        return new Response(
          `<html><head>
            <meta property="og:title" content="Single Sunset Photo | Facebook" />
            <meta property="og:image" content="${SINGLE_IMG}" />
          </head></html>`,
          { status: 200, headers: { 'Content-Type': 'text/html' } }
        );
      }
      return new Response(
        relayHtml([
          {
            require: [['ScheduledServerJS', 'handle', null, [{
              __bbox: {
                result: {
                  data: {
                    node: {
                      __typename: 'Story',
                      wwwURL: SINGLE_POST,
                      message: { text: 'Single Sunset Photo' },
                      actors: [{ name: 'Creator One', profile_picture: { uri: NOISE_PROFILE } }],
                      cover_photo: { photo: { image: { uri: NOISE_COVER } } },
                      attachments: [{
                        styles: {
                          attachment: {
                            media: {
                              __typename: 'Photo',
                              id: '111111',
                              viewer_image: { uri: SINGLE_IMG },
                            },
                          },
                        },
                      }],
                      feedback: {
                        display_comments: {
                          edges: [{
                            node: {
                              author: { profile_picture: { uri: NOISE_PROFILE } },
                              attachments: [{ media: { __typename: 'Photo', image: { uri: NOISE_COMMENT_IMG } } }],
                            },
                          }],
                        },
                      },
                      related_posts: [
                        { __typename: 'Story', attachments: [{ media: { __typename: 'Photo', image: { uri: NOISE_SUGGESTED_IMG } } }] },
                      ],
                      sponsored_data: {
                        ads: [{ image: { uri: NOISE_AD_IMG } }],
                      },
                    },
                  },
                },
              },
            }]]],
          },
          { logo: NOISE_LOGO },
        ]),
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }

    // 2. Multi-image post with 15 distinct photos + cropped duplicate + unrelated page noise
    if (reqUrl === MULTI_POST) {
      if (ua.includes('Twitterbot')) {
        return new Response(
          `<html><head>
            <meta property="og:title" content="Trip Album 15 Photos | Facebook" />
            <meta property="og:image" content="${MULTI_IMG_0_CROPPED}" />
          </head></html>`,
          { status: 200, headers: { 'Content-Type': 'text/html' } }
        );
      }
      return new Response(
        relayHtml([
          {
            data: {
              node: {
                __typename: 'Story',
                wwwURL: MULTI_POST,
                message: { text: 'Trip Album 15 Photos' },
                actors: [{ name: 'Traveler', profile_picture: { uri: NOISE_PROFILE } }],
                attachments: [{
                  styles: {
                    attachment: {
                      all_subattachments: {
                        count: 15,
                        nodes: [
                          // Include cropped variant first + full-res variant to test resolution preference & dedup
                          { media: { __typename: 'Photo', id: '50000', photo_image: { uri: MULTI_IMG_0_CROPPED }, full_size_image: { uri: MULTI_IMGS[0] } } },
                          ...MULTI_IMGS.slice(1).map((uri, idx) => ({
                            media: { __typename: 'Photo', id: `5000${idx + 1}`, viewer_image: { uri } },
                          })),
                        ],
                      },
                    },
                  },
                }],
                feedback: {
                  comment_list_renderer: {
                    comments: [{ image: { uri: NOISE_COMMENT_IMG } }],
                  },
                },
              },
            },
          },
          {
            suggested_posts: {
              nodes: [{ __typename: 'Story', attachments: [{ media: { __typename: 'Photo', image: { uri: NOISE_SUGGESTED_IMG } } }] }],
            },
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }

    // 3. Shared link (/share/p/...) redirecting via meta-refresh to SHARED_TARGET with attached_story
    if (reqUrl === SHARE_LINK) {
      return new Response(
        `<html><head><meta http-equiv="refresh" content="0;url=${SHARED_TARGET}"></head></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }

    if (reqUrl === SHARED_TARGET) {
      if (ua.includes('Twitterbot')) {
        return new Response(
          `<html><head>
            <meta property="og:title" content="Shared Original Post | Facebook" />
            <meta property="og:image" content="${SHARED_ORIG_IMG}" />
          </head></html>`,
          { status: 200, headers: { 'Content-Type': 'text/html' } }
        );
      }
      return new Response(
        relayHtml([{
          data: {
            node: {
              __typename: 'Story',
              wwwURL: SHARED_TARGET,
              message: { text: 'Shared Original Post' },
              actors: [{ name: 'Sharer', profile_picture: { uri: NOISE_PROFILE } }],
              attachments: [],
              attached_story: {
                __typename: 'Story',
                message: { text: 'Original Creator Post' },
                actors: [{ name: 'Original Creator', profile_picture: { uri: NOISE_PROFILE } }],
                attachments: [{
                  styles: {
                    attachment: {
                      media: {
                        __typename: 'Photo',
                        id: '777777',
                        full_size_image: { uri: SHARED_ORIG_IMG },
                      },
                    },
                  },
                }],
                feedback: {
                  comments: [{ media: { __typename: 'Photo', image: { uri: NOISE_COMMENT_IMG } } }],
                },
              },
            },
          },
        }]),
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }

    // 4. Post with comments containing images
    if (reqUrl === COMMENTS_POST) {
      return new Response(
        relayHtml([{
          data: {
            node: {
              __typename: 'Story',
              wwwURL: COMMENTS_POST,
              message: { text: 'Main Post With Photo Comments' },
              attachments: [{
                styles: {
                  attachment: {
                    media: {
                      __typename: 'Photo',
                      id: '888888',
                      image: { uri: COMMENT_POST_MAIN_IMG },
                    },
                  },
                },
              }],
              feedback: {
                top_comments: {
                  edges: [
                    { node: { attachments: [{ media: { __typename: 'Photo', image: { uri: NOISE_COMMENT_IMG } } }] } },
                  ],
                },
              },
            },
          },
        }]),
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }

    // 5. Text-only post with only profile/cover/logo assets on page (must NOT return any random image!)
    if (reqUrl === TEXT_ONLY_POST) {
      return new Response(
        `<html><head>
          <meta property="og:title" content="Just a text status" />
          <meta property="og:image" content="${NOISE_PROFILE}" />
        </head><body>
          <img src="${NOISE_LOGO}" />
          <img src="${NOISE_COVER}" />
        </body></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }

    // 6. Login-walled private post
    if (reqUrl === PRIVATE_POST) {
      return new Response(
        `<html><head><title>Log into Facebook</title></head><body>You must log in to continue. login.php</body></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }

    // Image asset responses
    if (reqUrl === SINGLE_IMG) {
      return new Response(redJpg, { status: 200, headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(redJpg.length) } });
    }
    if (reqUrl === MULTI_IMGS[13]) {
      return new Response(greenPng, { status: 200, headers: { 'Content-Type': 'image/png', 'Content-Length': String(greenPng.length) } });
    }
    if (MULTI_IMGS.includes(reqUrl)) {
      return new Response(blueJpg, { status: 200, headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(blueJpg.length) } });
    }
    if (reqUrl === SHARED_ORIG_IMG || reqUrl === COMMENT_POST_MAIN_IMG) {
      return new Response(blueJpg, { status: 200, headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(blueJpg.length) } });
    }

    return new Response('Not found', { status: 404 });
  };

  // --- Test 1: Single-image post ---
  const singleInfoRes = await fetch(`${baseUrl}/api/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: SINGLE_POST }),
  });
  const singleInfo = await singleInfoRes.json();
  assert.equal(singleInfo.ok, true);
  assert.equal(singleInfo.isImage, true);
  assert.equal(singleInfo.isVideo, false);
  assert.equal(singleInfo.mediaType, 'single_image');
  assert.deepEqual(singleInfo.images, [SINGLE_IMG]);
  assert.equal(singleInfo.imageCount, 1);

  // Download single image & verify exact bytes
  const singleConvRes = await fetch(`${baseUrl}/api/convert`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: SINGLE_POST, format: 'jpg', selectedImageUrl: SINGLE_IMG, imageIndex: 0 }),
  });
  const singleConv = await singleConvRes.json();
  const singleJob = await pollUntilDone(baseUrl, singleConv.id);
  assert.equal(singleJob.status, 'completed');
  const singleFile = Buffer.from(await (await fetch(`${baseUrl}/api/file/${singleConv.id}`)).arrayBuffer());
  assert.equal(Buffer.compare(singleFile, redJpg), 0);

  // --- Test 2: Multi-image post (15 photos, no arbitrary 12-photo limit, dedup + best resolution) ---
  const multiInfoRes = await fetch(`${baseUrl}/api/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: MULTI_POST }),
  });
  const multiInfo = await multiInfoRes.json();
  assert.equal(multiInfo.ok, true);
  assert.equal(multiInfo.isImage, true);
  assert.equal(multiInfo.mediaType, 'carousel');
  assert.equal(multiInfo.imageCount, 15);
  assert.deepEqual(multiInfo.images, MULTI_IMGS);

  const multiSizeRes = await fetch(`${baseUrl}/api/filesize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: MULTI_POST, isImage: true, images: multiInfo.images }),
  });
  const multiSizes = await multiSizeRes.json();
  assert.equal(multiSizes.ok, true);
  assert.equal(multiSizes.imageSizes.length, 15);

  // Download slide 14 (index 13, PNG) and verify it matches greenPng, not slide 0
  const slide14Conv = await (await fetch(`${baseUrl}/api/convert`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url: MULTI_POST,
      format: 'jpg',
      selectedImageUrl: multiInfo.images[13],
      imageIndex: 13,
    }),
  })).json();
  const slide14Job = await pollUntilDone(baseUrl, slide14Conv.id);
  assert.equal(slide14Job.status, 'completed');
  assert.equal(slide14Job.ext, 'png');
  const slide14Bytes = Buffer.from(await (await fetch(`${baseUrl}/api/file/${slide14Conv.id}`)).arrayBuffer());
  assert.equal(Buffer.compare(slide14Bytes, greenPng), 0);

  // --- Test 3: Shared post link resolution + attached_story ---
  const shareInfo = await (await fetch(`${baseUrl}/api/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: SHARE_LINK }),
  })).json();
  assert.equal(shareInfo.ok, true);
  assert.equal(shareInfo.canonicalUrl, SHARED_TARGET);
  assert.equal(shareInfo.mediaType, 'single_image');
  assert.deepEqual(shareInfo.images, [SHARED_ORIG_IMG]);

  // --- Test 4: Post with comment images excludes comment attachments ---
  const commentsInfo = await (await fetch(`${baseUrl}/api/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: COMMENTS_POST }),
  })).json();
  assert.equal(commentsInfo.ok, true);
  assert.deepEqual(commentsInfo.images, [COMMENT_POST_MAIN_IMG]);
  assert.equal(commentsInfo.images.includes(NOISE_COMMENT_IMG), false);

  // --- Test 5: Consecutive links + cache isolation + mismatch rejection ---
  // Calling convert on MULTI_POST with a mismatched selectedImageUrl from SINGLE_POST must fail, not return SINGLE_IMG!
  const mismatchConv = await (await fetch(`${baseUrl}/api/convert`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: MULTI_POST, format: 'jpg', selectedImageUrl: SINGLE_IMG }),
  })).json();
  const mismatchJob = await pollUntilDone(baseUrl, mismatchConv.id);
  assert.equal(mismatchJob.status, 'failed');

  // --- Test 6: Text-only / profile-pic-only post returns error, NOT profile/cover/logo image ---
  const textOnlyInfo = await (await fetch(`${baseUrl}/api/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: TEXT_ONLY_POST }),
  })).json();
  assert.equal(textOnlyInfo.ok, false);
  assert.ok(textOnlyInfo.error);

  // --- Test 7: Private / login-walled post returns restricted ---
  const privateInfo = await (await fetch(`${baseUrl}/api/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: PRIVATE_POST }),
  })).json();
  assert.equal(privateInfo.ok, false);
  assert.equal(privateInfo.restricted, true);
});

test('Facebook extractor: target Story ID matching, scoped pcb expansion, and conversionCache isolation', async (t) => {
  process.env.TONEDROP_NO_LISTEN = '1';
  const jobDirectory = await mkdtemp(path.join(os.tmpdir(), 'tonedrop-fb-edge-'));
  process.env.TONEDROP_JOB_DIR = jobDirectory;
  clearFacebookResolveCache();

  const { app } = await import('../index.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server.address() ? server : server, 'listening');
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const jpgA = makeImage('mjpeg', 'yellow');
  const jpgB = makeImage('mjpeg', 'purple');

  const TARGET_POST = 'https://www.facebook.com/user/posts/777888999';
  const PCB_URL = 'https://www.facebook.com/user/posts/333444555';
  const TARGET_IMG = 'https://scontent.fmnl4-1.fna.fbcdn.net/v/t39.30808-6/777888_1_n.jpg?oe=T1';
  const WRONG_STORY_IMG = 'https://scontent.fmnl4-1.fna.fbcdn.net/v/t39.30808-6/999999_9_n.jpg?oe=W1';
  const PCB_IMG_1 = 'https://scontent.fmnl4-1.fna.fbcdn.net/v/t39.30808-6/101010_1_n.jpg?oe=P1';
  const PCB_IMG_2 = 'https://scontent.fmnl4-1.fna.fbcdn.net/v/t39.30808-6/202020_2_n.jpg?oe=P2';
  const UNRELATED_PCB_IMG = 'https://scontent.fmnl4-1.fna.fbcdn.net/v/t39.30808-6/303030_3_n.jpg?oe=U3';

  const originalFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    server.close();
    await rm(jobDirectory, { recursive: true, force: true });
  });

  globalThis.fetch = async (input, init) => {
    const reqUrl = String(input);
    if (reqUrl.startsWith(baseUrl)) return originalFetch(input, init);

    if (reqUrl === TARGET_POST) {
      return new Response(
        relayHtml([
          {
            data: {
              node: {
                __typename: 'Story',
                post_id: '111222333',
                attachments: [{ media: { __typename: 'Photo', id: '999999', image: { uri: WRONG_STORY_IMG } } }],
              },
            },
          },
          {
            data: {
              node: {
                __typename: 'Story',
                post_id: '777888999',
                attachments: [{ media: { __typename: 'Photo', id: '777888', image: { uri: TARGET_IMG } } }],
              },
            },
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }

    if (reqUrl === PCB_URL) {
      return new Response(
        `${relayHtml([{
          data: {
            node: {
              __typename: 'Story',
              post_id: '333444555',
              attachments: [{
                styles: {
                  attachment: {
                    all_subattachments: {
                      count: 2,
                      nodes: [
                        {
                          url: 'https://www.facebook.com/photo/?fbid=101010&set=pcb.555111',
                          media: { __typename: 'Photo', id: '101010', image: { uri: PCB_IMG_1 } },
                        },
                      ],
                    },
                  },
                },
              }],
            },
          },
        }])}
        <a href="https://www.facebook.com/photo.php?fbid=202020&set=pcb.555111">next</a>
        <a href="https://www.facebook.com/photo.php?fbid=303030&set=pcb.999000">unrelated</a>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }

    if (reqUrl === 'https://www.facebook.com/photo.php?fbid=101010') {
      return new Response(
        `<html><head><meta property="og:image" content="${PCB_IMG_1}" /></head></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (reqUrl === 'https://www.facebook.com/photo.php?fbid=202020') {
      return new Response(
        `<html><head><meta property="og:image" content="${PCB_IMG_2}" /></head></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (reqUrl === 'https://www.facebook.com/photo.php?fbid=303030') {
      return new Response(
        `<html><head><meta property="og:image" content="${UNRELATED_PCB_IMG}" /></head></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (reqUrl === PCB_IMG_1) return new Response(jpgA, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
    if (reqUrl === PCB_IMG_2) return new Response(jpgB, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
    if (reqUrl === TARGET_IMG) return new Response(jpgA, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
    return new Response('Not found', { status: 404 });
  };

  // 1. Multiple Story objects -> picks only the Story matching post_id 777888999
  const targetInfo = await (await fetch(`${baseUrl}/api/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: TARGET_POST }),
  })).json();
  assert.equal(targetInfo.ok, true);
  assert.deepEqual(targetInfo.images, [TARGET_IMG]);

  // 2. Scoped pcb expansion resolves only set=pcb.555111 photos, excluding set=pcb.999000
  const pcbInfo = await (await fetch(`${baseUrl}/api/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: PCB_URL }),
  })).json();
  assert.equal(pcbInfo.ok, true);
  assert.deepEqual(pcbInfo.images, [PCB_IMG_1, PCB_IMG_2]);

  // 3. conversionCache keys distinct selectedImageUrl values separately even without imageIndex
  const conv1 = await (await fetch(`${baseUrl}/api/convert`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: PCB_URL, format: 'jpg', selectedImageUrl: PCB_IMG_1 }),
  })).json();
  await pollUntilDone(baseUrl, conv1.id);
  const bytes1 = Buffer.from(await (await fetch(`${baseUrl}/api/file/${conv1.id}`)).arrayBuffer());
  assert.equal(Buffer.compare(bytes1, jpgA), 0);

  const conv2 = await (await fetch(`${baseUrl}/api/convert`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: PCB_URL, format: 'jpg', selectedImageUrl: PCB_IMG_2 }),
  })).json();
  await pollUntilDone(baseUrl, conv2.id);
  const bytes2 = Buffer.from(await (await fetch(`${baseUrl}/api/file/${conv2.id}`)).arrayBuffer());
  assert.equal(Buffer.compare(bytes2, jpgB), 0);
});

test('Facebook extractor: expands 5-photo Relay collage cap to all 12+ photos via pcb mediaset walk', async (t) => {
  process.env.TONEDROP_NO_LISTEN = '1';
  const jobDirectory = await mkdtemp(path.join(os.tmpdir(), 'tonedrop-fb-12-'));
  process.env.TONEDROP_JOB_DIR = jobDirectory;
  clearFacebookResolveCache();

  const { app } = await import('../index.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const POST_5CAP = 'https://www.facebook.com/user/posts/pfbid0TwelvePhotos';
  const PCB_ID = '987654321';
  const TWELVE_IMGS = Array.from({ length: 12 }, (_, i) => ({
    fbid: `80000${i}`,
    uri: `https://scontent.fmnl4-1.fna.fbcdn.net/v/t39.30808-6/80000${i}_111_n.jpg?oe=TW${i}`,
  }));

  const originalFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    server.close();
    await rm(jobDirectory, { recursive: true, force: true });
  });

  globalThis.fetch = async (input, init) => {
    const reqUrl = String(input);
    if (reqUrl.startsWith(baseUrl)) return originalFetch(input, init);

    if (reqUrl === POST_5CAP) {
      // Simulate Facebook's 5-item collage truncation (only first 5 nodes embedded, no count field)
      return new Response(
        relayHtml([{
          data: {
            node: {
              __typename: 'Story',
              wwwURL: POST_5CAP,
              message: { text: '12 Photos Album' },
              attachments: [{
                styles: {
                  attachment: {
                    all_subattachments: {
                      nodes: TWELVE_IMGS.slice(0, 5).map((item) => ({
                        url: `https://www.facebook.com/photo/?fbid=${item.fbid}&set=pcb.${PCB_ID}`,
                        media: { __typename: 'Photo', id: item.fbid, viewer_image: { uri: item.uri } },
                      })),
                    },
                  },
                },
              }],
            },
          },
        }]),
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }

    const viewerMatch = reqUrl.match(/https:\/\/www\.facebook\.com\/photo\/\?fbid=(\d+)&set=pcb\.(\d+)/);
    if (viewerMatch && viewerMatch[2] === PCB_ID) {
      const idx = TWELVE_IMGS.findIndex((x) => x.fbid === viewerMatch[1]);
      if (idx !== -1) {
        const cur = TWELVE_IMGS[idx];
        const next = TWELVE_IMGS[(idx + 1) % TWELVE_IMGS.length];
        return new Response(
          relayHtml([{
            data: {
              currMedia: { __typename: 'Photo', id: cur.fbid, full_size_image: { uri: cur.uri } },
              nextMedia: {
                id: next.fbid,
                url: `https://www.facebook.com/photo/?fbid=${next.fbid}&set=pcb.${PCB_ID}`,
              },
            },
          }]),
          { status: 200, headers: { 'Content-Type': 'text/html' } }
        );
      }
    }

    return new Response('Not found', { status: 404 });
  };

  const info = await (await fetch(`${baseUrl}/api/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: POST_5CAP }),
  })).json();

  assert.equal(info.ok, true);
  assert.equal(info.mediaType, 'carousel');
  assert.equal(info.imageCount, 12);
  assert.deepEqual(info.images, TWELVE_IMGS.map((x) => x.uri));
});

test('Facebook extractor: /share/r/ reel falls back to Desktop Relay despite logged-out navbar login.php', async (t) => {
  process.env.TONEDROP_NO_LISTEN = '1';
  const jobDirectory = await mkdtemp(path.join(os.tmpdir(), 'tonedrop-fb-reel-'));
  process.env.TONEDROP_JOB_DIR = jobDirectory;
  clearFacebookResolveCache();

  const { app } = await import('../index.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const SHARE_REEL = 'https://www.facebook.com/share/r/ReelToken123/';
  const CANONICAL_REEL = 'https://www.facebook.com/reel/2653690051721071/';
  const PRIVATE_SHARE_REEL = 'https://www.facebook.com/share/r/PrivateReel999/';
  const PRIVATE_REEL = 'https://www.facebook.com/reel/999999999999999/';
  const REEL_THUMB = 'https://scontent.fmnl4-1.fna.fbcdn.net/v/t51.71878-10/reel_thumb.jpg?oe=REEL';
  const REEL_MP4 = 'https://video.fdvo2-2.fna.fbcdn.net/o1/v/t2/f2/m367/reel_hd.mp4?oe=REEL';

  const realFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = realFetch;
    server.close();
    await rm(jobDirectory, { recursive: true, force: true });
  });

  globalThis.fetch = async (input, init = {}) => {
    const reqUrl = typeof input === 'string' ? input : input.url;
    if (reqUrl.startsWith(baseUrl)) {
      return realFetch(input, init);
    }

    const headers = init?.headers || {};
    const ua = String(headers['User-Agent'] || headers['user-agent'] || '');
    const isDesktop = ua.includes('Chrome/');

    if (reqUrl === SHARE_REEL) {
      return new Response(
        `<html><head>
          <meta property="og:url" content="${CANONICAL_REEL}" />
          <meta property="og:title" content="Cute Cat Reel | Cat Channel" />
          <meta property="og:image" content="${REEL_THUMB}" />
        </head></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }

    if (reqUrl === CANONICAL_REEL) {
      if (!isDesktop) {
        // Crawler receives logged-out HTML with navbar login.php and no playable video URL
        return new Response(
          `<html><head>
            <meta property="og:title" content="Cute Cat Reel | Cat Channel" />
            <meta property="og:image" content="${REEL_THUMB}" />
          </head><body><a href="/login.php">Log In</a><form action="/login/device-based/regular/login/?login_attempt=1"></form></body></html>`,
          { status: 200, headers: { 'Content-Type': 'text/html' } }
        );
      }

      // Desktop requires browser navigation headers (Sec-Fetch-User: ?1) or Facebook returns 400
      if (headers['Sec-Fetch-User'] !== '?1') {
        return new Response('<html><head><title>Error</title></head></html>', { status: 400 });
      }

      return new Response(
        relayHtml([{
          data: {
            video: {
              creation_story: {
                __typename: 'Story',
                message: { text: 'Cute Cat Reel' },
                attachments: [{
                  media: { __typename: 'Video', id: '2653690051721071', video_delivery_response: { id: '2653690051721071' } },
                }],
                short_form_video_context: {
                  video: {
                    __typename: 'Video',
                    id: '2653690051721071',
                    first_frame_thumbnail: REEL_THUMB,
                  },
                  video_owner: {
                    __typename: 'User',
                    id: '61596821591892',
                    name: 'Cat Channel',
                  },
                  playback_video: {
                    videoDeliveryLegacyFields: {
                      browser_native_hd_url: REEL_MP4,
                      id: '2653690051721071',
                    },
                  },
                },
              },
            },
          },
        }], 'Facebook') + '<a href="/login.php">Log in</a><input name="login_attempt" />',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }

    if (reqUrl === PRIVATE_SHARE_REEL) {
      return new Response(
        `<html><head><meta property="og:url" content="${PRIVATE_REEL}" /></head></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }

    if (reqUrl === PRIVATE_REEL) {
      return new Response(
        `<html><head><title>Log into Facebook</title></head><body>You must log in to continue. login.php</body></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }

    return new Response('Not found', { status: 404 });
  };

  const info = await (await fetch(`${baseUrl}/api/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: SHARE_REEL }),
  })).json();

  assert.equal(info.ok, true);
  assert.equal(info.restricted, undefined);
  assert.equal(info.isVideo, true);
  assert.equal(info.isImage, false);
  assert.equal(info.mediaType, 'video');
  assert.equal(info.canonicalUrl, CANONICAL_REEL);
  assert.equal(info.title, 'Cute Cat Reel');
  assert.equal(info.author, 'Cat Channel');
  assert.equal(info.thumbnail, REEL_THUMB);

  const privateInfo = await (await fetch(`${baseUrl}/api/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: PRIVATE_SHARE_REEL }),
  })).json();

  assert.equal(privateInfo.ok, false);
  assert.equal(privateInfo.restricted, true);
});

test('Facebook extractor: node_v2 + mediaset_token expands 5, 10, 20, and 30+ images and ignores sidebar/album spillover', async (t) => {
  process.env.TONEDROP_NO_LISTEN = '1';
  const jobDirectory = await mkdtemp(path.join(os.tmpdir(), 'tonedrop-fb-32-'));
  process.env.TONEDROP_JOB_DIR = jobDirectory;
  clearFacebookResolveCache();

  const { app } = await import('../index.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const POST_PFBID = 'https://www.facebook.com/esa/posts/pfbid0SlugMulti32';
  const POST_CANONICAL = 'https://www.facebook.com/esa/posts/week-in-images/1601193468709400/';
  const PCB_ID = '1601193468709400';
  const ALBUM_SET_URL = 'https://www.facebook.com/media/set/?set=a.628019736026783';
  const SIDEBAR_IMG = 'https://scontent.fmnl4-1.fna.fbcdn.net/v/t39.30808-6/999000_sidebar_n.jpg?oe=SIDE';
  const UNRELATED_ALBUM_IMG = 'https://scontent.fmnl4-1.fna.fbcdn.net/v/t39.30808-6/999001_otherpost_n.jpg?oe=OTHER';

  const THIRTY_TWO = Array.from({ length: 32 }, (_, i) => ({
    fbid: `9000${String(i + 1).padStart(2, '0')}`,
    thumb: `https://scontent.fmnl4-1.fna.fbcdn.net/v/t39.30808-6/9000${i + 1}_n.jpg?stp=dst-jpg_tt6&ctp=s960x960&oe=T${i}`,
    full: `https://scontent.fmnl4-1.fna.fbcdn.net/v/t39.30808-6/9000${i + 1}_n.jpg?stp=dst-jpg_tt6&cstp=mx1536x2048&ctp=s1536x2048&oe=F${i}`,
  }));

  const ALBUM_EIGHT = Array.from({ length: 8 }, (_, i) => ({
    fbid: `71000${i + 1}`,
    thumb: `https://scontent.fmnl4-1.fna.fbcdn.net/v/t39.30808-6/71000${i + 1}_n.jpg?ctp=s417x417&oe=AT${i}`,
    full: `https://scontent.fmnl4-1.fna.fbcdn.net/v/t39.30808-6/71000${i + 1}_n.jpg?ctp=s1640x720&oe=AF${i}`,
  }));

  const realFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = realFetch;
    server.close();
    await rm(jobDirectory, { recursive: true, force: true });
  });

  globalThis.fetch = async (input, init = {}) => {
    const reqUrl = typeof input === 'string' ? input : input.url;
    if (reqUrl.startsWith(baseUrl)) return realFetch(input, init);

    if (reqUrl === POST_PFBID) {
      return new Response(
        `<html><head>
          <meta property="og:url" content="${POST_CANONICAL}" />
          <meta property="og:title" content="ESA" />
          <meta property="og:image" content="${THIRTY_TWO[0].thumb}" />
        </head></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }

    if (reqUrl === POST_CANONICAL) {
      // Simulate modern Desktop node_v2 + sidebar related_discussions_stories + set=a. on subUrls + mediaset_token: pcb.<id>
      return new Response(
        relayHtml([
          {
            result: {
              data: {
                profile_logged_out_permalink_secondary_column_cards: [{
                  related_discussions_stories: {
                    edges: [{
                      node: {
                        __typename: 'Story',
                        post_id: '1263050945589048',
                        message: { text: 'Unrelated Sidebar Story' },
                        attachments: [{
                          media: { __typename: 'Photo', id: '126305000001', image: { uri: SIDEBAR_IMG } },
                        }],
                      },
                    }],
                  },
                }],
              },
            },
          },
          {
            result: {
              data: {
                node_v2: {
                  __typename: 'Story',
                  post_id: PCB_ID,
                  comet_sections: {
                    content: {
                      story: {
                        message: { text: 'ESA 32-Image Mission Gallery' },
                        actors: [{ name: 'ESA - European Space Agency' }],
                      },
                    },
                  },
                  attachments: [{
                    styles: {
                      attachment: {
                        mediaset_token: `pcb.${PCB_ID}`,
                        url: POST_PFBID,
                        all_subattachments: {
                          count: 32,
                          nodes: THIRTY_TWO.slice(0, 5).map((item) => ({
                            url: `https://www.facebook.com/photo.php?fbid=${item.fbid}&set=a.628019736026783&type=3`,
                            media: { __typename: 'Photo', id: item.fbid, image: { uri: item.thumb } },
                          })),
                        },
                      },
                    },
                  }],
                },
              },
            },
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }

    if (reqUrl === `https://www.facebook.com/media/set/?set=pcb.${PCB_ID}`) {
      // Simulate MediaContainerMediaSet returning first 20 of 32 with has_next_page: true
      return new Response(
        relayHtml([{
          result: {
            data: {
              album: {
                __typename: 'MediaContainerMediaSet',
                id: Buffer.from(`mediaset:pcb.${PCB_ID}`).toString('base64'),
                title: { text: 'Photos from ESA post' },
                media: {
                  page_info: { has_next_page: true, end_cursor: 'CURSOR_20' },
                  edges: THIRTY_TWO.slice(0, 20).map((item) => ({
                    node: {
                      __typename: 'Photo',
                      id: item.fbid,
                      image: { uri: item.thumb },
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

    if (reqUrl === ALBUM_SET_URL) {
      return new Response(
        relayHtml([{
          result: {
            data: {
              grid_media: {
                page_info: { has_next_page: false },
                edges: ALBUM_EIGHT.map((item) => ({
                  node: {
                    __typename: 'Photo',
                    id: item.fbid,
                    image: { uri: item.thumb },
                  },
                })),
              },
            },
          },
        }]),
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }

    const pcbViewerMatch = reqUrl.match(/https:\/\/www\.facebook\.com\/photo\/\?fbid=(\d+)&set=pcb\.(\d+)/);
    if (pcbViewerMatch && pcbViewerMatch[2] === PCB_ID) {
      const fbid = pcbViewerMatch[1];
      const idx = THIRTY_TWO.findIndex((x) => x.fbid === fbid);
      if (idx !== -1) {
        const cur = THIRTY_TWO[idx];
        const next = idx + 1 < THIRTY_TWO.length ? THIRTY_TWO[idx + 1] : null;
        // Inject an unrelated album spillover ID on the last slide that has a different container_story!
        const nextId = next ? next.fbid : '999999999';
        return new Response(
          relayHtml([{
            data: {
              currMedia: {
                __typename: 'Photo',
                id: cur.fbid,
                container_story: { post_id: PCB_ID },
                image: { uri: cur.full, width: 1536, height: 2048 },
                default_mediaset: {
                  nextMedia: { edges: [{ node: { id: nextId } }] },
                },
              },
            },
          }]),
          { status: 200, headers: { 'Content-Type': 'text/html' } }
        );
      }
      if (fbid === '999999999') {
        // Out-of-scope photo from another post in the same Timeline album
        return new Response(
          relayHtml([{
            data: {
              currMedia: {
                __typename: 'Photo',
                id: '999999999',
                container_story: { post_id: '888888888888' },
                image: { uri: UNRELATED_ALBUM_IMG },
              },
            },
          }]),
          { status: 200, headers: { 'Content-Type': 'text/html' } }
        );
      }
    }

    const albumViewerMatch = reqUrl.match(/https:\/\/www\.facebook\.com\/photo\/\?fbid=(\d+)&set=a\.628019736026783/);
    if (albumViewerMatch) {
      const idx = ALBUM_EIGHT.findIndex((x) => x.fbid === albumViewerMatch[1]);
      if (idx !== -1) {
        return new Response(
          relayHtml([{
            data: {
              currMedia: {
                __typename: 'Photo',
                id: ALBUM_EIGHT[idx].fbid,
                image: { uri: ALBUM_EIGHT[idx].full },
              },
            },
          }]),
          { status: 200, headers: { 'Content-Type': 'text/html' } }
        );
      }
    }

    return new Response('Not found', { status: 404 });
  };

  const info = await (await fetch(`${baseUrl}/api/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: POST_PFBID }),
  })).json();

  assert.equal(info.ok, true);
  assert.equal(info.mediaType, 'carousel');
  assert.equal(info.imageCount, 32);
  assert.equal(info.expectedCount, 32);
  assert.equal(info.partial, false);
  assert.equal(info.title, 'ESA 32-Image Mission Gallery');
  assert.equal(info.author, 'ESA - European Space Agency');
  assert.deepEqual(info.images, THIRTY_TWO.map((x) => x.full));
  assert.equal(info.images.includes(SIDEBAR_IMG), false);
  assert.equal(info.images.includes(UNRELATED_ALBUM_IMG), false);

  const albumInfo = await (await fetch(`${baseUrl}/api/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: ALBUM_SET_URL }),
  })).json();

  assert.equal(albumInfo.ok, true);
  assert.equal(albumInfo.imageCount, 8);
  assert.deepEqual(albumInfo.images, ALBUM_EIGHT.map((x) => x.full));
});
