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

  console.log('Searching for video objects in Relay/GraphQL...');
  // Find all occurrences of "video" or "playback_video" or "dash_manifest" or "playable_url"
  const lines = unescaped.split('\n');
  console.log('Total HTML lines:', lines.length);

  // Look for any script tags with JSON
  const scriptRegex = /<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/gi;
  let sm;
  let scriptCount = 0;
  while ((sm = scriptRegex.exec(unescaped)) !== null) {
    scriptCount++;
    const content = sm[1];
    if (content.includes('playable_url') || content.includes('video') || content.includes('image')) {
      console.log(`Script [${scriptCount}] has keywords, length: ${content.length}`);
      // Check for video streams
      const vMatch = content.match(/"(browser_native_hd_url|browser_native_sd_url|playable_url|playable_url_quality_hd)":"([^"]+)"/);
      if (vMatch) {
        console.log(`  -> Found direct stream [${vMatch[1]}]:`, vMatch[2].slice(0, 100));
      }
    }
  }

  // Look for any .mp4 URLs in the whole text
  const mp4Re = /https:\/\/[a-z0-9.\-_]*\.fbcdn\.net\/[^\s"'\\]+\.mp4[^\s"'\\]*/gi;
  const mp4s = unescaped.match(mp4Re) || [];
  console.log('All .mp4 matches in html:', mp4s.length);
  for (let i = 0; i < Math.min(5, mp4s.length); i++) {
    console.log(`MP4 [${i}]:`, mp4s[i].slice(0, 150));
  }

  // Look for all user image URLs (t39.30808-6 or p720x720 or s960x960 or large photos)
  const photoRe = /https:\/\/[a-z0-9.\-_]*scontent[a-z0-9.\-_]*\.fbcdn\.net\/v\/t39\.[0-9\-]+\/[^\s"'\\]+/gi;
  const photos = unescaped.match(photoRe) || [];
  console.log('t39 user photo matches in html:', photos.length);
  const cleanPhotos = [...new Set(photos)];
  console.log('Unique t39 photos:', cleanPhotos.length);
  cleanPhotos.forEach((p, i) => console.log(`Photo [${i}]:`, p.slice(0, 150)));

  // Also check t1.6435-9 or any t1. / t39.
  const generalPhotoRe = /https:\/\/[a-z0-9.\-_]*scontent[a-z0-9.\-_]*\.fbcdn\.net\/v\/t[0-9.]+\/[^\s"'\\]+/gi;
  const gPhotos = [...new Set(unescaped.match(generalPhotoRe) || [])];
  console.log('All /v/t* photos:', gPhotos.length);
  gPhotos.forEach((p, i) => console.log(`GPhoto [${i}]:`, p.slice(0, 150)));
})();
