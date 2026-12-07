(async () => {
  const shareUrl = 'https://www.facebook.com/share/p/1QxhXsLrPB/';
  console.log('--- 1. Fetching Share URL with facebookexternalhit ---');
  try {
    const res1 = await fetch(shareUrl, {
      headers: {
        'User-Agent': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      },
      redirect: 'follow'
    });
    const text1 = await res1.text();
    console.log('Status 1:', res1.status, 'Final URL 1:', res1.url);
    console.log('Length 1:', text1.length);
    console.log('Sample 1:', text1.slice(0, 600));

    // Check og:image directly in text1
    const ogImg1 = text1.match(/<meta[^>]*?(?:property|name)=["']og:image(?::url|:secure_url)?["'][^>]*?content=["']([^"']+)["']/i) ||
                   text1.match(/<meta[^>]*?content=["']([^"']+)["'][^>]*?(?:property|name)=["']og:image(?::url|:secure_url)?["']/i);
    console.log('og:image in text1:', ogImg1 ? ogImg1[1] : 'NONE');

    // Extract redirect
    const match = text1.match(/location\.href\s*=\s*["']([^"']+)["']/i) ||
                  text1.match(/content=["'][0-9]+;\s*url=([^"'>\s]+)/i);
    let photoUrl = match ? match[1].replace(/\\\//g, '/').replace(/\\u0026/g, '&').replace(/&amp;/g, '&') : null;
    console.log('Extracted redirect photoUrl:', photoUrl);

    if (photoUrl) {
      console.log('--- 2. Fetching Photo URL with facebookexternalhit ---');
      const res2 = await fetch(photoUrl, {
        headers: {
          'User-Agent': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
        },
        redirect: 'follow'
      });
      const text2 = await res2.text();
      console.log('Status 2:', res2.status, 'Final URL 2:', res2.url);
      console.log('Length 2:', text2.length);
      const ogImg2 = text2.match(/<meta[^>]*?(?:property|name)=["']og:image(?::url|:secure_url)?["'][^>]*?content=["']([^"']+)["']/i) ||
                     text2.match(/<meta[^>]*?content=["']([^"']+)["'][^>]*?(?:property|name)=["']og:image(?::url|:secure_url)?["']/i);
      console.log('og:image in text2:', ogImg2 ? ogImg2[1] : 'NONE');

      // Also check if any scontent URLs exist in text2
      const cdnMatches = text2.match(/https:\/\/[a-z0-9.\-_]*scontent[a-z0-9.\-_]*\.fbcdn\.net\/[^\s"']+/gi) || [];
      console.log('scontent matches in text2:', cdnMatches.length);
      if (cdnMatches.length > 0) {
        console.log('First 3 scontent URLs:', cdnMatches.slice(0, 3));
      }

      // Check Twitterbot UA
      console.log('--- 3. Fetching Photo URL with Twitterbot ---');
      const res3 = await fetch(photoUrl, {
        headers: {
          'User-Agent': 'Twitterbot/1.0',
          'Accept': 'text/html,application/xhtml+xml'
        },
        redirect: 'follow'
      });
      const text3 = await res3.text();
      console.log('Status 3:', res3.status, 'Length 3:', text3.length);
      const ogImg3 = text3.match(/<meta[^>]*?(?:property|name)=["']og:image(?::url|:secure_url)?["'][^>]*?content=["']([^"']+)["']/i) ||
                     text3.match(/<meta[^>]*?content=["']([^"']+)["'][^>]*?(?:property|name)=["']og:image(?::url|:secure_url)?["']/i);
      console.log('og:image in text3 (Twitterbot):', ogImg3 ? ogImg3[1] : 'NONE');
      const cdnMatches3 = text3.match(/https:\/\/[a-z0-9.\-_]*scontent[a-z0-9.\-_]*\.fbcdn\.net\/[^\s"']+/gi) || [];
      console.log('scontent matches in text3:', cdnMatches3.length);
      if (cdnMatches3.length > 0) {
        console.log('First 3 scontent URLs with Twitterbot:', cdnMatches3.slice(0, 3));
      }
    }
  } catch (err) {
    console.error('Test error:', err);
  }
})();
