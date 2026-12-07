(async () => {
  const imgUrl = 'https://scontent.fmnl40-1.fna.fbcdn.net/v/t39.30808-6/916226735_122325688754065089_8128058688776909565_n.jpg?_nc_cat=1&ccb=1-7&_nc_sid=127cfc&_nc_ohc=2Nn9Qn4f5xAQ7kNvwG58YqX&_nc_oc=Adp8_9CjZqE4o0k7m8-z6B8nJ_2H_1q4n3v9l5k6j8k3h2j1l4k7n8m9j0k1l2m3n4&_nc_zt=23&_nc_ht=scontent.fmnl40-1.fna&_nc_ss=7c389&oh=00_AYQ_xxx&oe=6B2C8916';
  
  // Let's get the full actual og:image from Twitterbot right now
  const res = await fetch('https://www.facebook.com/share/p/1QxhXsLrPB/', {
    headers: { 'User-Agent': 'Twitterbot/1.0', 'Accept': 'text/html' }
  });
  const html = await res.text();
  const unescaped = html.replace(/\\\//g, '/').replace(/\\u0026/g, '&');
  const ogImg = unescaped.match(/<meta[^>]*?property=["']og:image["'][^>]*?content=["']([^"']+)["']/i);
  console.log('Real og:image from Twitterbot:', ogImg ? ogImg[1] : 'NONE');

  if (ogImg) {
    const imgFetch = await fetch(ogImg[1], {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Referer': 'https://www.facebook.com/',
        'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8'
      }
    });
    console.log('Image download status:', imgFetch.status);
    console.log('Image Content-Type:', imgFetch.headers.get('content-type'));
    const buf = await imgFetch.arrayBuffer();
    console.log('Image Byte Size:', buf.byteLength, 'bytes (~' + Math.round(buf.byteLength / 1024) + ' KB)');
    console.log('First 4 bytes (Magic Bytes):', Buffer.from(buf).slice(0, 4));
    // JPEG magic bytes: FF D8 FF
    const isJpeg = buf.byteLength > 1000 && Buffer.from(buf)[0] === 0xff && Buffer.from(buf)[1] === 0xd8;
    console.log('Is valid JPEG image?:', isJpeg);
  }
})();
