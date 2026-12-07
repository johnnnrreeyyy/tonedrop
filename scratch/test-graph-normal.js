(async () => {
  const fbids = ['1712641853565402', '122258476700091080', '122325688220065089'];
  for (const fbid of fbids) {
    console.log(`\n=== Testing Graph API type=normal / album for FBID: ${fbid} ===`);
    for (const t of ['normal', 'album']) {
      try {
        const gDirect = `https://graph.facebook.com/${fbid}/picture?type=${t}`;
        const gdRes = await fetch(gDirect, { redirect: 'manual' });
        console.log(`[${t}] status:`, gdRes.status, 'Location:', gdRes.headers.get('location'));
        if (gdRes.status === 302 || gdRes.status === 301) {
          const loc = gdRes.headers.get('location');
          const testFetch = await fetch(loc, { method: 'HEAD' });
          console.log(`  -> Final image Status: ${testFetch.status}, Type: ${testFetch.headers.get('content-type')}, Len: ${testFetch.headers.get('content-length')}`);
        }
      } catch (e) {
        console.log(`[${t}] failed:`, e.message);
      }
    }
  }
})();
