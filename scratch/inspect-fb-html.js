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
  console.log('HTML length:', html.length);

  // Look for og:video
  const ogVid = html.match(/<meta[^>]*?(?:property|name)=["']og:video(?::secure_url)?["'][^>]*?content=["']([^"']+)["']/i) ||
                html.match(/<meta[^>]*?content=["']([^"']+)["'][^>]*?(?:property|name)=["']og:video(?::secure_url)?["']/i);
  console.log('og:video:', ogVid ? ogVid[1] : 'NONE');

  // Look for og:type
  const ogType = html.match(/<meta[^>]*?(?:property|name)=["']og:type["'][^>]*?content=["']([^"']+)["']/i) ||
                 html.match(/<meta[^>]*?content=["']([^"']+)["'][^>]*?(?:property|name)=["']og:type["']/i);
  console.log('og:type:', ogType ? ogType[1] : 'NONE');

  // Find all scontent URLs in the HTML
  const unescaped = html.replace(/\\\//g, '/').replace(/\\u0026/g, '&');
  const cdnRegex = /https:\/\/[a-z0-9.\-_]*scontent[a-z0-9.\-_]*\.fbcdn\.net\/[^\s"'\\]+/gi;
  const matches = unescaped.match(cdnRegex) || [];
  console.log('Total scontent matches:', matches.length);

  // Deduplicate and filter
  const uniqueCdn = [...new Set(matches)].filter(u => !u.includes('rsrc.php') && !u.includes('p50x50') && !u.includes('s32x32'));
  console.log('Unique non-static scontent count:', uniqueCdn.length);
  for (let i = 0; i < Math.min(5, uniqueCdn.length); i++) {
    console.log(`[${i}]:`, uniqueCdn[i]);
  }

  // Also check GraphQL image fields: "uri":"https://scontent..."
  const uriRe = /"(?:uri|image|full_size_image|photo_image)"\s*:\s*\{[^}]*?"uri"\s*:\s*"([^"]+)"/gi;
  let um;
  const uriMatches = [];
  while ((um = uriRe.exec(unescaped)) !== null) {
    if (um[1].includes('scontent') && !uriMatches.includes(um[1])) {
      uriMatches.push(um[1]);
    }
  }
  console.log('GraphQL URI matches count:', uriMatches.length);
  if (uriMatches.length > 0) {
    console.log('First GraphQL URI:', uriMatches[0]);
  }

  // Also check what lookaside redirect URL gives if we fetch with a mobile user agent
  const fbid = '122325688220065089';
  console.log('--- Checking mbasic for fbid:', fbid);
  const mres = await fetch(`https://mbasic.facebook.com/photo.php?fbid=${fbid}`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Linux; Android 10; SM-G981B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/116.0.0.0 Mobile Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-US,en;q=0.9',
    }
  });
  console.log('mbasic status:', mres.status, 'final url:', mres.url);
  const mhtml = await mres.text();
  console.log('mbasic html length:', mhtml.length);
  const mCdns = mhtml.replace(/\\\//g, '/').match(/https:\/\/[a-z0-9.\-_]*scontent[a-z0-9.\-_]*\.fbcdn\.net\/[^\s"'\\]+/gi) || [];
  console.log('mbasic scontent matches:', mCdns.length);
  if (mCdns.length > 0) {
    console.log('mbasic first scontent:', mCdns[0]);
  }
})();
