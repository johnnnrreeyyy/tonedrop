const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { transformSync } = require('@babel/core');

function loadModule(relPath, mocks) {
  const file = path.join(__dirname, '..', relPath);
  const { code } = transformSync(readFileSync(file, 'utf8'), {
    babelrc: false,
    configFile: false,
    presets: [require.resolve('babel-preset-expo')],
    filename: file,
  });
  const mod = { exports: {} };
  new Function('require', 'exports', 'module', code)((id) => {
    if (id.startsWith('@babel/runtime/')) return require(id);
    assert.ok(Object.hasOwn(mocks, id), `Unexpected import ${id}`);
    return mocks[id];
  }, mod.exports, mod);
  return mod.exports;
}

test('client Instagram resolver extracts public reel when server is login-walled and respects login next= unrolling', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  const SHARE_URL = 'https://www.instagram.com/share/reel/ShareTok123/';
  const LOGIN_REDIRECT = 'https://www.instagram.com/accounts/login/?next=%2Freel%2FRealReel99%2F';
  const REEL_URL = 'https://www.instagram.com/reel/RealReel99/';
  const VIDEO_CDN = 'https://scontent-lax3-1.cdninstagram.com/v/t50.2886-16/reel_clip.mp4';
  const THUMB_CDN = 'https://scontent-lax3-1.cdninstagram.com/v/t51.2885-15/reel_thumb.jpg';

  globalThis.fetch = async (url) => {
    const reqUrl = String(url);
    if (reqUrl === SHARE_URL) {
      return {
        ok: true,
        url: LOGIN_REDIRECT,
        text: async () => '',
      };
    }
    if (reqUrl === REEL_URL) {
      const payload = {
        result: {
          data: {
            xig_polaris_media: {
              code: 'RealReel99',
              if_not_gated_logged_out: {
                code: 'RealReel99',
                media_type: 2,
                user: { username: 'creator_handle' },
                caption: { text: 'Test Reel Caption' },
                video_versions: [{ url: VIDEO_CDN, width: 720, height: 1280 }],
                image_versions2: { candidates: [{ url: THUMB_CDN, width: 720, height: 1280 }] },
              },
            },
          },
        },
      };
      return new Response(
        `<!doctype html><html><body><script type="application/json">${JSON.stringify(payload)}</script></body></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    return new Response('Not found', { status: 404 });
  };

  const ig = loadModule('src/instagram.js', {
    'react-native': { Platform: { OS: 'android' } },
  });

  assert.equal(ig.isInstagramUrl(SHARE_URL), true);
  assert.equal(ig.isInstagramCdnUrl(VIDEO_CDN), true);
  assert.equal(ig.isInstagramCdnUrl('https://evil.example.com/reel.mp4'), false);

  const resolved = await ig.resolveInstagramMediaClient(SHARE_URL);
  assert.equal(resolved.ok, true);
  assert.equal(resolved.clientResolved, true);
  assert.equal(resolved.author, '@creator_handle');
  assert.equal(resolved.title, 'Test Reel Caption');
  assert.equal(resolved.directVideoUrl, VIDEO_CDN);
  assert.equal(resolved.thumbnail, THUMB_CDN);
  assert.equal(resolved.isVideo, true);
  assert.equal(resolved.canonicalUrl, 'https://www.instagram.com/reel/RealReel99/');
});

test('client Instagram resolver uses GraphQL fallback and decodes numeric HTML entities', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  const REEL_URL = 'https://www.instagram.com/reel/GraphReel77/';
  const VIDEO_CDN = 'https://scontent-lax3-1.cdninstagram.com/v/t50.2886-16/graphql_reel.mp4';
  const THUMB_CDN = 'https://scontent-lax3-1.cdninstagram.com/v/t51.2885-15/graphql_thumb.jpg';

  globalThis.fetch = async (url, init) => {
    const reqUrl = String(url);
    if (reqUrl === 'https://www.instagram.com/') {
      return new Response('<html><script>{"LSD",[],{"token":"lsd_tok_123"}}</script></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    }
    if (reqUrl.includes('/graphql/query') && init?.method === 'POST') {
      return new Response(JSON.stringify({
        data: {
          xdt_shortcode_media: {
            shortcode: 'GraphReel77',
            video_url: VIDEO_CDN,
            display_url: THUMB_CDN,
            owner: { username: 'sonu_visuals' },
            edge_media_to_caption: { edges: [{ node: { text: 'Sonu Visuals &#x2601;&#xfe0f; Reel' } }] },
          },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (reqUrl.includes('/accounts/login') || reqUrl.includes('/reel/') || reqUrl.includes('/p/')) {
      return { ok: true, url: 'https://www.instagram.com/accounts/login/', text: async () => '' };
    }
    return new Response('Not found', { status: 404 });
  };

  const ig = loadModule('src/instagram.js', {
    'react-native': { Platform: { OS: 'android' } },
  });

  const resolved = await ig.resolveInstagramMediaClient(REEL_URL);
  assert.equal(resolved.ok, true);
  assert.equal(resolved.directVideoUrl, VIDEO_CDN);
  assert.equal(resolved.author, '@sonu_visuals');
  assert.equal(resolved.title, 'Sonu Visuals ☁️ Reel');
});

test('App.js falls back to client Instagram resolver on mobile when server returns login wall or metadata-only', () => {
  const appSource = readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8');
  assert.match(appSource, /resolveInstagramMediaClient\(link/);
  assert.match(appSource, /needsClientIgVideo/);
  assert.match(appSource, /downloadDirectInstagramMedia\(/);
  assert.match(appSource, /directMediaUrl/);
});
