(async () => {
  const url = 'https://www.facebook.com/share/p/1QxhXsLrPB/';
  console.log('Testing extraction with multiple methods for:', url);

  // Method A: Unroll permalink
  const res1 = await fetch(url, {
    headers: { 'User-Agent': 'facebookexternalhit/1.1' },
    redirect: 'follow'
  });
  const canonical = res1.url;
  console.log('Canonical URL:', canonical);

  // Method B: Embed plugin post
  const pluginUrl = `https://www.facebook.com/plugins/post.php?href=${encodeURIComponent(canonical)}&show_text=true`;
  console.log('Fetching plugin URL:', pluginUrl);
  const pRes = await fetch(pluginUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    }
  });
  const pHtml = await pRes.text();
  console.log('Plugin status:', pRes.status, 'len:', pHtml.length);
  const pUnescaped = pHtml.replace(/\\\//g, '/').replace(/\\u0026/g, '&');
  
  // Find all images in plugin
  const imgTags = pUnescaped.match(/<img[^>]+src="([^"]+)"/gi) || [];
  console.log('Plugin img tags:', imgTags.length);
  imgTags.forEach((t, i) => console.log(`  Img [${i}]:`, t.slice(0, 150)));

  // Method C: Snapsave / public Facebook parsers
  // Check if there are public APIs for Facebook downloader
  console.log('--- Testing SnapSave style parser ---');
  try {
    const ssRes = await fetch('https://snapsave.app/action.php?lang=en', {
      method: 'POST',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        'Content-Type': 'application/x-www-form-urlencoded',
        'Referer': 'https://snapsave.app/'
      },
      body: new URLSearchParams({ url })
    });
    console.log('SnapSave status:', ssRes.status);
    const ssText = await ssRes.text();
    console.log('SnapSave text len:', ssText.length, 'sample:', ssText.slice(0, 200));
  } catch (e) {
    console.log('SnapSave failed:', e.message);
  }

  // Method D: Cobalt
  try {
    const cobRes = await fetch('https://co.wuk.sh/api/json', {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ url })
    });
    console.log('Cobalt status:', cobRes.status);
    const cobJson = await cobRes.json();
    console.log('Cobalt response:', cobJson);
  } catch (e) {
    console.log('Cobalt failed:', e.message);
  }
})();
