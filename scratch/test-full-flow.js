(async () => {
  const testUrls = [
    'https://www.facebook.com/share/p/1QxhXsLrPB/',
    'https://www.facebook.com/photo.php?fbid=1712641853565402',
    'https://www.facebook.com/photo.php?fbid=122258476700091080',
  ];

  function cleanFbUrl(raw, baseUrl = 'https://www.facebook.com') {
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
    if (/^https?:\/\//i.test(cleaned)) return cleaned;
    return null;
  }

  function extractFacebookImages(html) {
    if (!html) return [];
    const unescaped = html
      .replace(/\\\\\//g, '/')
      .replace(/\\\//g, '/')
      .replace(/\\u0026/g, '&')
      .replace(/&amp;/g, '&');

    const results = [];

    // 1. og:image
    const ogMatch =
      unescaped.match(/<meta[^>]*?(?:property|name)=["']og:image(?::secure_url|:url)?["'][^>]*?content=["']([^"']+)["']/i) ||
      unescaped.match(/<meta[^>]*?content=["']([^"']+)["'][^>]*?(?:property|name)=["']og:image(?::secure_url|:url)?["']/i);
    if (ogMatch && ogMatch[1]) {
      const u = cleanFbUrl(ogMatch[1]);
      if (u) results.push(u);
    }

    // 2. twitter:image
    const twMatch =
      unescaped.match(/<meta[^>]*?(?:property|name)=["']twitter:image(?::src)?["'][^>]*?content=["']([^"']+)["']/i) ||
      unescaped.match(/<meta[^>]*?content=["']([^"']+)["'][^>]*?(?:property|name)=["']twitter:image(?::src)?["']/i);
    if (twMatch && twMatch[1]) {
      const u = cleanFbUrl(twMatch[1]);
      if (u && !results.includes(u)) results.push(u);
    }

    // 3. User photo CDN regex: scontent... /v/t[0-9.]+/...
    const cdnRe = /https:\/\/[a-z0-9.\-_]*scontent[a-z0-9.\-_]*\.fbcdn\.net\/v\/t[0-9.]+\/[^\s"'\\]+/gi;
    let cm;
    while ((cm = cdnRe.exec(unescaped)) !== null) {
      const raw = cm[0].replace(/["'>\\]+$/, '');
      const u = cleanFbUrl(raw);
      if (
        u &&
        !u.includes('p50x50') &&
        !u.includes('s32x32') &&
        !u.includes('s24x24') &&
        !u.includes('s40x40') &&
        !u.includes('s60x60') &&
        !results.includes(u)
      ) {
        results.push(u);
      }
    }

    return results;
  }

  async function resolveFacebook(targetUrl) {
    console.log(`\n================ Resolving: ${targetUrl} ================`);
    const uas = [
      'Twitterbot/1.0',
      'WhatsApp/2.21.12.21 A',
      'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
    ];

    let finalHtml = '';
    let canonical = targetUrl;
    let images = [];

    for (const ua of uas) {
      try {
        const resp = await fetch(canonical, {
          headers: {
            'User-Agent': ua,
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
          },
          redirect: 'follow',
        });
        if (resp.ok) {
          const text = await resp.text();
          const imgs = extractFacebookImages(text);
          if (imgs.length > 0) {
            console.log(`[${ua}] Found ${imgs.length} images!`);
            images = imgs;
            finalHtml = text;
            break;
          }
        }
      } catch (e) {
        console.log(`[${ua}] Failed:`, e.message);
      }
    }

    console.log('Resolved images count:', images.length);
    if (images.length > 0) {
      console.log('First image URL:', images[0].slice(0, 100));
      // Test downloading the image
      const imgRes = await fetch(images[0], {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          'Referer': 'https://www.facebook.com/',
          'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
        }
      });
      console.log('Download Status:', imgRes.status);
      console.log('Content-Type:', imgRes.headers.get('content-type'));
      const buf = await imgRes.arrayBuffer();
      console.log('Downloaded bytes:', buf.byteLength, 'bytes (~' + Math.round(buf.byteLength / 1024) + ' KB)');
      const isJpeg = buf.byteLength > 1000 && Buffer.from(buf)[0] === 0xff && Buffer.from(buf)[1] === 0xd8;
      console.log('Verified valid JPEG image?:', isJpeg);
    }
  }

  for (const u of testUrls) {
    await resolveFacebook(u);
  }
})();
