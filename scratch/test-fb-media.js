(async () => {
  const shareUrl = 'https://www.facebook.com/share/p/1QxhXsLrPB/';
  const res = await fetch(shareUrl, {
    headers: {
      'User-Agent': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
    },
    redirect: 'follow'
  });
  const html = await res.text();
  const unescaped = html.replace(/\\\//g, '/').replace(/\\u0026/g, '&');

  console.log('--- Checking video URLs in HTML ---');
  // Check browser_native_hd_url, browser_native_sd_url, playable_url, etc.
  const videoUrls = [];
  const videoRe = /"(?:browser_native_hd_url|browser_native_sd_url|playable_url|playable_url_quality_hd|hd_src|sd_src)"\s*:\s*"([^"]+)"/gi;
  let vm;
  while ((vm = videoRe.exec(unescaped)) !== null) {
    if (!videoUrls.includes(vm[1])) videoUrls.push(vm[1]);
  }
  console.log('Extracted video URLs from JSON fields:', videoUrls.length);
  videoUrls.forEach((u, i) => console.log(`Video [${i}]:`, u.slice(0, 120)));

  // Check DASH / BaseURL video stream
  const baseUrls = [];
  const baseRe = /<BaseURL>([^<]+)<\/BaseURL>/gi;
  let bm;
  while ((bm = baseRe.exec(unescaped)) !== null) {
    const u = bm[1].replace(/&amp;/g, '&');
    if (!baseUrls.includes(u)) baseUrls.push(u);
  }
  console.log('Extracted BaseURLs:', baseUrls.length);
  baseUrls.forEach((u, i) => console.log(`BaseURL [${i}]:`, u.slice(0, 120)));

  console.log('--- Checking all scontent image URLs ---');
  const imgRe = /https:\/\/[a-z0-9.\-_]*scontent[a-z0-9.\-_]*\.fbcdn\.net\/[^\s"'\\]+/gi;
  const rawImgs = unescaped.match(imgRe) || [];
  const cleanImgs = [...new Set(rawImgs)]
    .map(u => u.replace(/&amp;/g, '&').replace(/[",;]+$/, ''))
    .filter(u => !u.includes('rsrc.php') && !u.includes('p50x50') && !u.includes('s32x32') && !u.includes('s24x24') && !u.includes('s40x40') && !u.includes('s60x60'));

  console.log('High-res candidate image URLs count:', cleanImgs.length);
  for (let i = 0; i < Math.min(5, cleanImgs.length); i++) {
    console.log(`Image [${i}]:`, cleanImgs[i]);
    // Test fetch head
    try {
      const h = await fetch(cleanImgs[i], { method: 'HEAD', headers: { 'User-Agent': 'Mozilla/5.0' } });
      console.log(`  -> Status: ${h.status}, Content-Type: ${h.headers.get('content-type')}, Content-Length: ${h.headers.get('content-length')}`);
    } catch (e) {
      console.log(`  -> Head failed:`, e.message);
    }
  }
})();
