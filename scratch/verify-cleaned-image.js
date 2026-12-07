(async () => {
  const res = await fetch('https://www.facebook.com/share/p/1QxhXsLrPB/', {
    headers: { 'User-Agent': 'Twitterbot/1.0', 'Accept': 'text/html' }
  });
  const html = await res.text();
  const ogImg = html.match(/<meta[^>]*?property=["']og:image["'][^>]*?content=["']([^"']+)["']/i);
  if (!ogImg) {
    console.log('og:image not found');
    return;
  }

  // Clean the URL: decode &amp; and quotes
  const cleanUrl = ogImg[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
  console.log('Cleaned URL (first 100 chars):', cleanUrl.slice(0, 100));

  const imgFetch = await fetch(cleanUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8'
    }
  });
  console.log('Image download status:', imgFetch.status);
  console.log('Image Content-Type:', imgFetch.headers.get('content-type'));
  const buf = await imgFetch.arrayBuffer();
  console.log('Image Byte Size:', buf.byteLength, 'bytes (~' + Math.round(buf.byteLength / 1024) + ' KB)');
  console.log('First 4 bytes (Magic Bytes):', Buffer.from(buf).slice(0, 4));
  const isJpeg = buf.byteLength > 1000 && Buffer.from(buf)[0] === 0xff && Buffer.from(buf)[1] === 0xd8;
  console.log('Is valid JPEG image?:', isJpeg);
})();
