(async () => {
  const fbids = ['1712641853565402', '122258476700091080', '122325688220065089'];
  for (const fbid of fbids) {
    console.log(`\n=== Testing Graph API for FBID: ${fbid} ===`);
    try {
      // Test graph picture redirect
      const graphUrl = `https://graph.facebook.com/${fbid}/picture?type=large&redirect=false`;
      const gRes = await fetch(graphUrl);
      console.log('Graph API status:', gRes.status);
      const gJson = await gRes.json();
      console.log('Graph API json:', gJson);
    } catch (e) {
      console.log('Graph API failed:', e.message);
    }

    try {
      // Test graph picture direct redirect
      const gDirect = `https://graph.facebook.com/${fbid}/picture?type=large`;
      const gdRes = await fetch(gDirect, { redirect: 'manual' });
      console.log('Direct graph status:', gdRes.status, 'Location:', gdRes.headers.get('location'));
    } catch (e) {
      console.log('Direct graph failed:', e.message);
    }
  }
})();
