function decodeSnapSave(p, a, c, k, e, d) {
  while (c--) {
    if (k[c]) {
      p = p.replace(new RegExp('\\b' + c.toString(a) + '\\b', 'g'), k[c]);
    }
  }
  return p;
}

(async () => {
  const url = 'https://www.facebook.com/share/p/1QxhXsLrPB/';
  const ssRes = await fetch('https://snapsave.app/action.php?lang=en', {
    method: 'POST',
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      'Content-Type': 'application/x-www-form-urlencoded',
      'Referer': 'https://snapsave.app/'
    },
    body: new URLSearchParams({ url })
  });
  const rawText = await ssRes.text();

  // Find the eval(function(h,u,n,t,e,r)...) pattern
  const evalMatch = rawText.match(/eval\(function\([^)]*\)\s*\{([\s\S]*?)\}\(([\s\S]*?)\)\)/);
  if (evalMatch) {
    console.log('Found eval wrapper, executing unpacker...');
    const unpacked = eval('(' + rawText.replace(/^[\s\S]*?(eval\()/, '(').replace(/\);?[\s\S]*$/, ')') + ')');
    console.log('Unpacked HTML snippet:\n', typeof unpacked === 'string' ? unpacked.slice(0, 1000) : unpacked);
  } else {
    // Try regex for args: (h,u,n,t,e,r) or (p,a,c,k,e,d)
    const argsMatch = rawText.match(/\}\s*\(\s*(".*?"|'.*?'),\s*([0-9]+),\s*(".*?"|'.*?'),\s*([0-9]+),\s*([0-9]+),\s*([0-9]+)\s*\)/);
    if (argsMatch) {
      console.log('Found args match!');
    } else {
      console.log('Raw text:', rawText.slice(0, 500));
    }
  }
})();
