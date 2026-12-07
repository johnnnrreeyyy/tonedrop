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

  // Check title & description
  const ogTitle = html.match(/<meta[^>]*?property=["']og:title["'][^>]*?content=["']([^"']+)["']/i);
  const ogDesc = html.match(/<meta[^>]*?property=["']og:description["'][^>]*?content=["']([^"']+)["']/i);
  console.log('Title:', ogTitle ? ogTitle[1] : 'NONE');
  console.log('Description:', ogDesc ? ogDesc[1] : 'NONE');

  // Check for video streams
  const hdMatch = unescaped.match(/"(?:playable_url_quality_hd|browser_native_hd_url|hd_src|hd_src_no_ratelimit)":"(https:[^"]+)"/i);
  const sdMatch = unescaped.match(/"(?:playable_url|browser_native_sd_url|sd_src|sd_src_no_ratelimit)":"(https:[^"]+)"/i);
  console.log('HD stream match:', hdMatch ? hdMatch[1] : 'NONE');
  console.log('SD stream match:', sdMatch ? sdMatch[1] : 'NONE');

  // Check any video or mp4 URLs in the whole HTML
  const mp4Matches = unescaped.match(/https:\/\/[^"'\s]+\.mp4[^"'\s]*/gi) || [];
  console.log('MP4 matches count:', mp4Matches.length);
  if (mp4Matches.length > 0) {
    console.log('First MP4:', mp4Matches[0]);
  }

  // Check lookaside URL: What if we follow lookaside redirect to see what is on photo.php?
  const photoPhp = 'https://www.facebook.com/photo.php?fbid=122325688220065089&set=a.122093321042065089&type=3&from_lookaside=1';
  console.log('--- Fetching photo.php with facebookexternalhit ---');
  const resPhoto = await fetch(photoPhp, {
    headers: {
      'User-Agent': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
    redirect: 'follow'
  });
  console.log('photo.php status:', resPhoto.status, 'final URL:', resPhoto.url);
  const photoHtml = await resPhoto.text();
  console.log('photo.php html length:', photoHtml.length);
  const photoOgImg = photoHtml.match(/<meta[^>]*?property=["']og:image["'][^>]*?content=["']([^"']+)["']/i);
  console.log('photo.php og:image:', photoOgImg ? photoOgImg[1] : 'NONE');

  // Look for any image over 500px in photo.php or unescaped
  const pUnescaped = photoHtml.replace(/\\\//g, '/').replace(/\\u0026/g, '&');
  const pMatches = pUnescaped.match(/https:\/\/[a-z0-9.\-_]*scontent[a-z0-9.\-_]*\.fbcdn\.net\/[^\s"'\\]+/gi) || [];
  console.log('photo.php scontent count:', pMatches.length);
  const pUnique = [...new Set(pMatches)].filter(u => !u.includes('rsrc.php') && !u.includes('p50x50') && !u.includes('s32x32'));
  console.log('photo.php unique scontent count:', pUnique.length);
  for (let i = 0; i < Math.min(5, pUnique.length); i++) {
    console.log(`photo.php [${i}]:`, pUnique[i]);
  }
})();
