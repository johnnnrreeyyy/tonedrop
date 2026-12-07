(async () => {
  const ogImgUrl = 'https://lookaside.fbsbx.com/lookaside/crawler/media/?media_id=122325688220065089';
  console.log('Testing lookaside URL:', ogImgUrl);
  const res = await fetch(ogImgUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
    },
    redirect: 'follow'
  });
  console.log('Status:', res.status, 'Final URL:', res.url);
  console.log('Content-Type:', res.headers.get('content-type'));
  const buf = await res.arrayBuffer();
  console.log('Byte length:', buf.byteLength);
  if (buf.byteLength < 500) {
    console.log('Text content:', Buffer.from(buf).toString('utf8'));
  }
})();
