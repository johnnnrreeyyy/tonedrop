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

  const mp4Re = /https:\/\/[a-z0-9.\-_]*\.fbcdn\.net\/[^\s"'\\]+\.mp4[^\s"'\\]*/gi;
  const rawMp4s = unescaped.match(mp4Re) || [];
  const cleanMp4s = [...new Set(rawMp4s)].map(u => u.replace(/[<>"'\\]+.*$/, ''));

  console.log('Unique MP4s count:', cleanMp4s.length);
  for (let i = 0; i < cleanMp4s.length; i++) {
    const u = cleanMp4s[i];
    console.log(`\nTesting MP4 [${i}]:`, u.slice(0, 100));
    try {
      const h = await fetch(u, {
        method: 'HEAD',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          'Referer': 'https://www.facebook.com/'
        }
      });
      console.log(`  -> Status: ${h.status}`);
      console.log(`  -> Content-Type: ${h.headers.get('content-type')}`);
      console.log(`  -> Content-Length: ${h.headers.get('content-length')} bytes (~${Math.round(Number(h.headers.get('content-length')) / 1024 / 1024 * 10) / 10} MB)`);
    } catch (e) {
      console.log('  -> Error:', e.message);
    }
  }
})();
