// Runs on the page being scanned: scrolls through it, collects every picture, and works out where the
// full-size version of each one lives. The collector window then reads the result from here.
(async () => {
  if (globalThis.__sozinScan?.running) return;

  const { maxPictures = 500 } = await chrome.storage.local.get('maxPictures');
  const limit = maxPictures || Infinity;
  const host = location.hostname;
  const isGoogle = /(^|\.)google\.[a-z.]+$/.test(host);
  const found = new Map();       // key → picture
  const flickrBig = new Map();   // Flickr photo id → { size: url } for sizes above 1024
  const flickrTitle = new Map();
  let googleCount = 0;
  const state = globalThis.__sozinScan = { running: true, result: null };

  // ---------------- full-size links ----------------
  const abs = u => { try { return new URL(u, document.baseURI).href; } catch { return ''; } };
  const usable = u => /^https?:/.test(u) || (/^data:image\//.test(u) && u.length > 400);
  const IMG_EXT = /\.(jpe?g|png|webp|gif|avif|bmp|svg)($|[?#])/i;

  // Best guess first, the link itself last. The collector tries them in order, so a wrong guess costs nothing.
  function bigger(u) {
    let m;
    if ((m = u.match(/^https?:\/\/i\.pinimg\.com\/[^/]+\/(.+)\.(\w+)$/)))
      return [...new Set([`originals/${m[1]}.${m[2]}`, `originals/${m[1]}.png`, `originals/${m[1]}.jpg`, `1200x/${m[1]}.${m[2]}`, `736x/${m[1]}.${m[2]}`]
        .map(p => 'https://i.pinimg.com/' + p)), u];
    if (/staticflickr\.com\/.+_(o|[3-6]k|k|h)\.\w+$/.test(u)) return [u];
    if ((m = u.match(/^(https?:\/\/\w+\.staticflickr\.com\/\w+\/(\d+)_\w+?)(?:_[a-z0-9]{1,2})?\.(\w+)(?:\?.*)?$/)))
      return ['_b', '_c', '_z'].map(s => m[1] + s + '.' + m[3]).concat(u);
    if ((m = u.match(/^(https?:\/\/upload\.wikimedia\.org\/wikipedia\/\w+\/)thumb\/(\w\/\w\w\/[^/]+)\//)))
      return [m[1] + m[2], u];
    if (/^https?:\/\/(lh\d|blogger)\.(googleusercontent|ggpht)\.com\//.test(u) && /=[wsh]\d+[^/]*$/.test(u))
      return [u.replace(/=[wsh]\d+[^/]*$/, '=s0'), u];
    if ((m = u.match(/^(.+\/wp-content\/.+)-\d+x\d+(\.\w+)$/)))
      return [m[1] + m[2], u];
    return [u];
  }

  function keyOf(u) {
    let m;
    if ((m = u.match(/pinimg\.com\/[^/]+\/(.+)\.\w+$/))) return 'pin:' + m[1];
    if ((m = u.match(/staticflickr\.com\/\w+\/(\d+)_/))) return 'flickr:' + m[1];
    return bigger(u)[0].replace(/#.*$/, '');
  }

  function add(urls, info) {
    urls = [...new Set(urls.map(abs).filter(usable))];
    if (!urls.length || found.size >= limit) return;
    const key = keyOf(urls[0]);
    const old = found.get(key);
    if (old) { if (!old.alt && info.alt) old.alt = info.alt; return; }
    found.set(key, { key, urls: [...new Set(urls.flatMap(bigger))], thumb: info.thumb || urls[urls.length - 1], alt: (info.alt || '').trim().slice(0, 200), w: info.w || 0, h: info.h || 0 });
  }

  // ---------------- pictures in the page ----------------
  const srcsetBest = set => (set || '').split(/,\s+(?=\S)/).map(p => {
    const [u, d = '1x'] = p.trim().split(/\s+/);
    return { u, n: parseFloat(d) || 1 };
  }).filter(x => x.u).sort((a, b) => b.n - a.n).map(x => x.u)[0];

  function* roots(root) {
    yield root;
    for (const el of root.querySelectorAll('*')) {
      const sr = el.tagName.includes('-') && chrome.dom?.openOrClosedShadowRoot(el);
      if (sr) yield* roots(sr);
    }
  }

  const LAZY = ['data-src', 'data-original', 'data-lazy-src', 'data-full', 'data-full-src', 'data-large_image', 'data-zoom-image', 'data-hi-res', 'data-image'];

  function collect(thorough) {
    if (isGoogle && googleCount) return;   // the results data already has every picture at full size
    for (const root of roots(document)) {
      for (const img of root.querySelectorAll('img')) {
        const r = img.getBoundingClientRect();
        const side = Math.max(r.width, r.height) || Math.max(img.naturalWidth, img.naturalHeight);
        if (side < 60) continue;           // avatars, logos, buttons
        const shown = img.currentSrc || img.src;
        const urls = [];
        const link = img.closest('a[href]');
        if (link && IMG_EXT.test(link.pathname || '') && !/\/(wiki|File:)/.test(link.pathname)) urls.push(link.href);
        for (const s of img.closest('picture')?.querySelectorAll('source') || []) urls.push(srcsetBest(s.srcset || s.dataset.srcset));
        urls.push(srcsetBest(img.srcset || img.dataset.srcset));
        for (const a of LAZY) { const v = img.getAttribute(a); if (v && /^(https?:|\/|\.)/.test(v)) urls.push(v); }
        urls.push(shown);
        add(urls.filter(Boolean), { thumb: usable(shown) ? shown : '', alt: img.alt || img.title || link?.getAttribute('aria-label') || link?.title });
      }
      for (const v of root.querySelectorAll('video[poster]')) add([v.poster], {});
      const els = root.querySelectorAll(thorough ? '*' : '[style*="background"]');
      for (let i = 0; i < els.length && i < 20000; i++) {
        const bg = (thorough ? getComputedStyle(els[i]).backgroundImage : els[i].style.backgroundImage) || '';
        const m = bg.match(/url\(["']?(.+?)["']?\)/);
        if (!m) continue;
        const r = els[i].getBoundingClientRect();
        if (r.width >= 100 && r.height >= 100) add([m[1]], { alt: els[i].getAttribute('aria-label') || els[i].title });
      }
    }
  }

  // ---------------- pictures in the page's data (Google Images, Flickr) ----------------
  const plain = t => t.replace(/\\+"/g, '"').replace(/\\+u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\+\//g, '/');

  function readData(raw) {
    const text = plain(raw);
    if (isGoogle) {
      const re = /\[0,"([\w-]{6,30})",\["(https:\/\/encrypted-tbn[^"]+)",\d+,\d+\],\["(https?:[^"]+)",(\d+),(\d+)\]/g;
      let m;
      while ((m = re.exec(text))) {
        if (found.size >= limit) break;
        if (found.has('g:' + m[1])) continue;
        const t = text.slice(re.lastIndex, re.lastIndex + 1500).match(/"2003":\[null,"[^"]*","[^"]*","([^"]*)"/);
        found.set('g:' + m[1], { key: 'g:' + m[1], urls: [m[3], m[2]], thumb: m[2], alt: t ? t[1] : '', w: +m[5], h: +m[4] });
        googleCount++;
      }
    }
    if (/flickr\.com$/.test(host)) {            // a photo's title comes just before its links
      let title = '';
      for (const m of text.matchAll(/"title":"([^"]*)"|staticflickr\.com\/\w+\/(\d+)_/g)) {
        if (m[2] === undefined) title = m[1];
        else { if (title && !flickrTitle.has(m[2])) flickrTitle.set(m[2], title); title = ''; }
      }
    }
    for (const m of text.matchAll(/(live\.staticflickr\.com\/\w+\/(\d+)_\w+?_(o|6k|5k|4k|3k|k|h)\.\w+)/g)) {
      const sizes = flickrBig.get(m[2]) || {};
      sizes[m[3]] = 'https://' + m[1];
      flickrBig.set(m[2], sizes);
    }
  }

  const onNet = e => { if (typeof e.detail === 'string') readData(e.detail); };
  document.addEventListener('sozin-mis-net', onNet);

  // ---------------- "Collecting…" card on the page ----------------
  const box = document.createElement('div');
  box.style.cssText = 'all:initial;position:fixed;z-index:2147483647;top:20px;left:50%;transform:translateX(-50%)';
  const ui = box.attachShadow({ mode: 'closed' });
  ui.innerHTML = `<style>
    .card{display:flex;align-items:center;gap:16px;background:linear-gradient(rgba(196,212,255,.1),rgba(196,212,255,.02)),rgba(11,16,34,.94);color:#f2f5ff;border:1px solid rgba(214,224,255,.24);border-radius:14px;
      padding:14px 14px 14px 18px;font:14px "Segoe UI",system-ui,sans-serif;box-shadow:0 18px 50px rgba(2,4,12,.6)}
    .spin{width:22px;height:22px;border-radius:50%;border:3px solid rgba(255,255,255,.14);border-top-color:#b0acff;animation:s .8s linear infinite;box-sizing:border-box}
    @keyframes s{to{transform:rotate(360deg)}}
    b{font-weight:600;display:block}small{color:#a3aecc;font-size:12px}
    button{font:600 13px "Segoe UI",system-ui,sans-serif;border:0;border-radius:10px;height:36px;padding:0 16px;cursor:pointer;background:rgba(255,255,255,.1);color:#f2f5ff}
    button:hover{background:rgba(255,255,255,.18)}button.go{background:linear-gradient(#7a74ff,#4e45e0);color:#fff}button.go:hover{background:linear-gradient(#8a84ff,#635bff)}
    button:focus-visible{outline:2px solid #b0acff;outline-offset:2px}
    @media (prefers-reduced-motion:reduce){.spin{animation-duration:3s}}
  </style><div class="card" role="status"><div class="spin"></div><div><b></b><small>Keep this page in front while it scrolls</small></div>
  <button class="stop">Cancel</button><button class="go">Open now</button></div>`;
  const label = ui.querySelector('b');
  let cancelled = false, finish = false;
  ui.querySelector('.stop').onclick = () => { cancelled = true; };
  ui.querySelector('.go').onclick = () => { finish = true; };
  document.documentElement.append(box);
  const show = () => { label.textContent = `Collecting pictures… ${found.size}`; };

  // ---------------- scroll to the end ----------------
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const doc = document.scrollingElement || document.documentElement;
  let scroller = doc;
  if (doc.scrollHeight <= innerHeight + 10) {   // some sites scroll a panel instead of the page
    let best = 0;
    for (const el of document.querySelectorAll('body *')) {
      if (el.scrollHeight <= el.clientHeight + 100 || el.clientHeight < innerHeight / 2) continue;
      if (!/auto|scroll/.test(getComputedStyle(el).overflowY)) continue;
      const a = el.clientWidth * el.clientHeight;
      if (a > best) { best = a; scroller = el; }
    }
  }
  const startTop = scroller.scrollTop, began = Date.now();
  const stop = () => cancelled || finish || found.size >= limit || Date.now() - began > 5 * 60000;
  const jump = y => scroller.scrollTo({ top: y, behavior: 'instant' });

  let stuck = 0;   // a page can be unable to scroll yet because its next batch is only just arriving
  try {
    for (const s of document.scripts) if (!s.src) readData(s.textContent);
    collect(true); show();
    while (!stop()) {
      const before = scroller.scrollTop;
      jump(before + scroller.clientHeight * 0.8);
      await wait(300);
      collect(false); show();
      if (scroller.scrollTop > before + 2 || scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 4 && ++stuck < 5) continue;
      stuck = 0;
      // at the bottom: give the site a few seconds to load more
      const h = scroller.scrollHeight, n = found.size;
      let more = false;
      for (let i = 0; i < 12 && !more && !stop(); i++) { await wait(250); collect(false); show(); more = scroller.scrollHeight > h + 10 || found.size > n; }
      if (!more) break;
    }
    if (!cancelled) collect(true);
  } catch (e) { console.warn('Multi Image Selector:', e); }

  jump(startTop);
  box.remove();
  document.removeEventListener('sozin-mis-net', onNet);
  document.dispatchEvent(new CustomEvent('sozin-mis-stop'));
  state.running = false;
  if (cancelled) { chrome.runtime.sendMessage({ type: 'scan-cancelled' }); return; }

  const order = ['o', '6k', '5k', '4k', '3k', 'k', 'h'];
  for (const p of found.values()) {
    if (!p.alt && p.key.startsWith('flickr:')) p.alt = (flickrTitle.get(p.key.slice(7)) || '').slice(0, 200);
    const sizes = p.key.startsWith('flickr:') && flickrBig.get(p.key.slice(7));
    if (sizes) p.urls = [...order.filter(s => sizes[s]).map(s => sizes[s]), ...p.urls];
  }
  const q = new URLSearchParams(location.search);
  // what was searched for: from the address, else from the page's search bar
  const inAddress = ['q', 'text', 'query', 'search', 'search_query', 'keyword', 'keywords', 's', 'k', 'term', 'p'].map(k => q.get(k)).find(v => v && /\p{L}/u.test(v));
  const bar = document.querySelector('input[type=search], [role=search] input, [role=search] textarea, input[name=q], textarea[name=q]');
  const query = (inAddress || bar?.value || '').trim().slice(0, 80);
  state.result = {
    query,
    url: location.href, host: host.replace(/^www\./, ''),
    name: (q.get('q') || q.get('text') || document.title || host).trim().slice(0, 80),
    pictures: [...found.values()].slice(0, limit)
  };
  chrome.runtime.sendMessage({ type: 'scan-done' });
})();
