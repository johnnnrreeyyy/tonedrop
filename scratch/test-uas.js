(async () => {
  const uas = [
    { name: 'Googlebot', ua: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' },
    { name: 'Bingbot', ua: 'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)' },
    { name: 'Twitterbot', ua: 'Twitterbot/1.0' },
    { name: 'WhatsApp', ua: 'WhatsApp/2.21.12.21 A' },
    { name: 'fbexternalhit', ua: 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)' },
  ];

  const targets = [
    'https://www.facebook.com/share/p/1QxhXsLrPB/',
    'https://www.facebook.com/photo.php?fbid=1712641853565402',
    'https://www.facebook.com/photo.php?fbid=122258476700091080',
  ];

  for (const target of targets) {
    console.log(`\n=================== Target: ${target} ===================`);
    for (const item of uas) {
      try {
        const res = await fetch(target, {
          headers: {
            'User-Agent': item.ua,
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
          },
          redirect: 'follow',
        });
        const html = await res.text();
        const unescaped = html.replace(/\\\//g, '/').replace(/\\u0026/g, '&');
        
        // Check og:image
        const ogImg = unescaped.match(/<meta[^>]*?property=["']og:image["'][^>]*?content=["']([^"']+)["']/i) ||
                      unescaped.match(/<meta[^>]*?content=["']([^"']+)["'][^>]*?property=["']og:image["']/i);

        // Check scontent user images
        const scontentMatches = unescaped.match(/https:\/\/[a-z0-9.\-_]*scontent[a-z0-9.\-_]*\.fbcdn\.net\/[^\s"'\\]+/gi) || [];
        const cleanScontent = [...new Set(scontentMatches)].filter(u => 
          !u.includes('rsrc.php') && !u.includes('p50x50') && !u.includes('s32x32') && !u.includes('s24x24') && !u.includes('s40x40')
        );

        console.log(`[${item.name}] Status: ${res.status}, Len: ${html.length}, og:image: ${ogImg ? ogImg[1].slice(0, 70) : 'NONE'}, scontent count: ${cleanScontent.length}`);
        if (cleanScontent.length > 0) {
          console.log(`  -> First scontent:`, cleanScontent[0].slice(0, 100));
        }
      } catch (e) {
        console.log(`[${item.name}] Failed:`, e.message);
      }
    }
  }
})();
