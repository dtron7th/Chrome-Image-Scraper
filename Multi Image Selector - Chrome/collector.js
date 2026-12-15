// Sozin - X · Multi Image Selector — the collector window
import { resolve, fetchPicture, cropTo, Zip, TYPES } from './pictures.js';
import { check, ask, version } from './updater.js';
import { APP } from './config.js';
import { MAX, closeness, forClaude, sheet } from './claude-export.js';
import * as ai from './ai.js';

const $ = s => document.querySelector(s);
const sizeBtns = document.querySelectorAll('#sizes button');
const pics = [];                 // every collected picture, in page order
const byKey = new Map();
const selected = new Set();
let tab = 0, source = null, active = null, anchor = null, picking = false;
let size = 'all', type = 'all';
let probing = null, job = null;
let crop = null;                 // { w, h } while every picture is cropped to one size

const store = chrome.storage.local;
const opts = { saveAs: 'folder', maxPictures: 500, tile: 160, ...await store.get(['saveAs', 'maxPictures', 'tile', 'cropSize']) };

// ---------------- helpers ----------------
const svg = id => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', '#i-' + id); s.append(u); return s; };
const el = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...kids); return e; };
const plural = (n, w = 'picture') => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;
const bytes = n => !n ? '' : n < 1048576 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
const sizeOf = p => { const m = Math.max(p.w, p.h); return !m ? '' : m >= 1200 ? 'large' : m >= 500 ? 'medium' : 'small'; };
const shows = p => (size === 'all' || sizeOf(p) === size) && (type === 'all' || p.type === type);
const shown = () => pics.filter(shows);
const facts = p => (crop ? [`Cropped to ${crop.w} × ${crop.h}`, p.w && `original ${p.w} × ${p.h}`] : [p.w && `${p.w} × ${p.h}`, TYPES[p.type], bytes(p.bytes)]).filter(Boolean).join('  ·  ');
const label = p => crop ? `${crop.w} × ${crop.h}` : p.w ? `${p.w} × ${p.h}` : TYPES[p.type] || '';
const getPicture = async (p, signal) => { const c = crop, f = await fetchPicture(p, signal); return f && c ? cropTo(f, c.w, c.h) : f; };

let toastTimer;
function toast(text, label, act) {
  const t = $('#toast'), b = t.querySelector('button');
  t.querySelector('span').textContent = text;
  b.hidden = !label; b.textContent = label || ''; b.onclick = () => { t.hidden = true; act(); };
  t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, label ? 9000 : 5000);
}

function empty(title, text, busy) {
  const e = $('#empty');
  e.hidden = !title; e.querySelector('.spin').hidden = !busy;
  e.querySelector('h1').textContent = title || ''; e.querySelector('p').textContent = text || '';
}

// ---------------- loading a scan ----------------
async function load(params) {
  if (params.error) {
    if (pics.length) return toast("Chrome doesn't let extensions read that page. Your pictures here are unchanged.");
    tab = 0; refresh();
    return empty("This page can't be scanned", "Chrome doesn't let extensions read its own pages or the Web Store. Open a website with pictures and press the toolbar button there.");
  }
  const id = +params.tab;
  let res = null;
  if (id) {
    empty('Loading pictures…', '', true);
    try { [{ result: res }] = await chrome.scripting.executeScript({ target: { tabId: id }, func: () => globalThis.__sozinScan?.result || null }); } catch { }
  }
  empty('');
  if (!res) {
    if (id && !pics.length && await chrome.tabs.get(id).catch(() => null)) {   // after an update: the page is still there
      tab = id; refresh();
      return empty('Ready to scan again', 'Press Rescan to collect the pictures from your page again.');
    }
    refresh();
    if (!pics.length) empty('Pick a page to collect from', `Go to Google Images, Pinterest, Flickr or any page with pictures, then press the ${APP} button in Chrome's toolbar.`);
    return;
  }
  const page = u => u.split('#')[0];   // Google adds a #… while scrolling
  const again = source && page(source.url) === page(res.url);
  if (!again) {
    job?.abort(); probing?.abort();
    pics.length = 0; byKey.clear(); selected.clear(); active = anchor = null;
    $('#grid').replaceChildren(); size = type = 'all';
    $('#name').value = res.name; $('#exTerm').value = res.query || '';
    exPicks = []; exRandom = false; $('#exMatch').value = 0; aim();
  }
  tab = id; source = res;
  const before = pics.length;
  const frag = document.createDocumentFragment();
  for (const r of res.pictures) {
    if (byKey.has(r.key)) continue;
    const p = { ...r, type: '', bytes: 0, url: '', done: false };
    byKey.set(p.key, p); pics.push(p); frag.append(card(p));
  }
  $('#grid').append(frag);
  if (again) toast(pics.length > before ? `${plural(pics.length - before, 'new picture')} added` : 'No new pictures on that page');
  if (!again) $('#stage').scrollTop = 0;
  refresh(); look();
  if (!pics.length) empty('No pictures found', 'This page has no pictures big enough to collect. If it was still loading, press Rescan.');
  probeAll();
}

// Reads the real size and type of each picture, eight at a time
async function probeAll() {
  probing?.abort();
  const ctl = probing = new AbortController();
  const queue = pics.filter(p => !p.done), total = queue.length;
  let n = 0;
  const bar = $('#probe');
  const tick = () => { bar.hidden = n >= total; bar.lastElementChild.textContent = `Reading sizes ${n} of ${total}`; if ($('#crop').open) cropView(); };
  tick();
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let p; (p = queue.shift());) {
      let r = null;
      try { r = await resolve(p, ctl.signal); } catch { }
      if (ctl.signal.aborted) return;
      p.done = true; n++;
      if (r) {
        p.url = r.url; p.type = r.type; p.bytes = r.bytes;
        // a header that couldn't be read keeps the size the page gave, but only for the link the page gave it for
        if (r.w) { p.w = r.w; p.h = r.h; } else if (r.url !== p.urls[0]) p.w = p.h = 0;
        p.card.querySelector('.px').textContent = label(p);
      } else drop(p);
      if (p === active) detail();
      tick(); soon();
    }
  }));
  if (!ctl.signal.aborted) { bar.hidden = true; refresh(); if (!pics.length && total) empty('No pictures found', "The pictures on this page couldn't be loaded. Press Rescan to try again."); }
}

function drop(p) {   // nothing behind any of its links
  p.card.remove(); byKey.delete(p.key); selected.delete(p);
  const i = pics.indexOf(p); if (i >= 0) pics.splice(i, 1);
  if (active === p) { active = null; detail(); }
  if (anchor === p) anchor = null;
}

// ---------------- cards ----------------
function card(p) {
  const img = el('img'); img.loading = 'lazy'; img.decoding = 'async'; img.alt = ''; img.draggable = false; img.src = p.thumb || p.urls[p.urls.length - 1];
  img.onerror = () => { const next = [p.url, ...p.urls].find(u => u && u !== img.src); img.onerror = null; if (next) img.src = next; };
  const see = el('button', '', svg('full')), down = el('button', '', svg('down'));
  see.title = 'Preview'; down.title = 'Download this picture';
  see.setAttribute('aria-label', 'Preview'); down.setAttribute('aria-label', 'Download this picture');
  see.onclick = () => preview(p); down.onclick = () => download([p], true);
  const c = el('div', 'card', img, el('span', 'tick', svg('check')), el('div', 'acts', see, down), el('span', 'px'), el('span', 'num'));
  c.tabIndex = 0; c.setAttribute('role', 'checkbox'); c.setAttribute('aria-checked', 'false'); c.setAttribute('aria-label', p.alt || 'Picture');
  c.title = p.alt; c.pic = p; p.card = c;
  return c;
}

function click(p, shift) {
  setActive(p);
  if (picking) { pick(false); return download([p], true); }
  if (shift && anchor) {
    const list = shown(), a = list.indexOf(anchor), b = list.indexOf(p);
    if (a >= 0) { for (const q of list.slice(Math.min(a, b), Math.max(a, b) + 1)) selected.add(q); return refresh(); }
  }
  selected.has(p) ? selected.delete(p) : selected.add(p);
  anchor = p; refresh();
}

function setActive(p) { active = p; detail(); }
function detail() {
  $('#detail').hidden = !active;
  if (!active) return;
  const i = $('#detail img'); i.style.objectFit = crop ? 'cover' : ''; i.style.aspectRatio = crop ? crop.w / crop.h : '';
  i.style.width = crop && crop.w / crop.h < 84 / 64 ? 'auto' : ''; i.style.height = crop && crop.w / crop.h >= 84 / 64 ? 'auto' : ''; if (i.src !== active.thumb) i.src = active.thumb || active.urls.at(-1);
  $('#dName').textContent = active.alt || 'Untitled';
  $('#dMeta').textContent = active.done ? facts(active) : 'Reading size…';
}

function pick(on) {
  picking = on; $('#stage').classList.toggle('picking', on);
  if (on) toast('Click the picture you want to download', 'Cancel', () => pick(false));
}

// ---------------- redraw ----------------
let queued = false;
const soon = () => { if (!queued) { queued = true; setTimeout(() => { queued = false; refresh(); }, 120); } };

function refresh() {
  const counts = { all: 0, large: 0, medium: 0, small: 0 }, types = {};
  let visible = 0;
  for (const p of pics) {
    const s = sizeOf(p), v = shows(p);
    if (type === 'all' || p.type === type) { counts.all++; if (s) counts[s]++; }
    if (p.type && (size === 'all' || s === size)) types[p.type] = (types[p.type] || 0) + 1;
    p.card.hidden = !v; if (v) visible++;
    p.card.setAttribute('aria-checked', selected.has(p));
  }
  for (const b of sizeBtns) { b.setAttribute('aria-checked', b.dataset.size === size); b.querySelector('i').textContent = counts[b.dataset.size]; }
  const menu = $('#typeMenu');
  const all = Object.values(types).reduce((a, b) => a + b, 0);
  const keys = Object.keys(TYPES).filter(k => types[k] || k === type);
  const sig = JSON.stringify([keys, types, type, all]);
  if (menu.dataset.sig !== sig) {
    menu.dataset.sig = sig;
    menu.replaceChildren(...['all', ...keys].map(k => {
      const b = el('button', '', el('span', '', k === 'all' ? 'All image files' : TYPES[k]), Object.assign(el('i'), { textContent: k === 'all' ? all : types[k] || 0 }));
      b.setAttribute('role', 'menuitemradio'); b.setAttribute('aria-checked', k === type);
      b.onclick = () => { type = k; closeMenus(); refresh(); };
      return b;
    }));
  }
  $('#typeBtn span').textContent = type === 'all' ? 'All image files' : TYPES[type];
  $('#typeBtn').classList.toggle('on', type !== 'all');

  exportGroup();
  $('#setName').textContent = source ? source.name : 'No pictures yet';
  $('#setInfo').textContent = source ? `${plural(pics.length)} from ${source.host}` + (selected.size ? `, ${selected.size} selected` : '') : '';
  $('#dlAll i').textContent = pics.length; $('#dlSel i').textContent = selected.size;
  $('#dlBtn').disabled = $('#cropBtn').disabled = !pics.length || !!job;
  $('#dlAll').disabled = !pics.length; $('#dlSel').disabled = !selected.size;
  $('#selAll').disabled = $('#selFlip').disabled = !visible; $('#selNone').disabled = !selected.size; $('#more').disabled = !tab;
  if (pics.length) visible ? empty('') : empty('Nothing matches these filters', $('#probe').hidden ? 'Try another size or file type.' : 'Sizes are still being read, so pictures may appear here in a moment.');
}

// ---------------- crop ----------------
// The originals are kept. Cards show the crop right away, and files are cut when they are downloaded or copied.
const cw = $('#cropW'), ch = $('#cropH');
const side = i => { const n = Number(i.value); return i.value.trim() && Number.isInteger(n) && n >= 1 && n <= 8000 ? n : 0; };

function cropView() {
  const w = side(cw), h = side(ch), img = $('#sample img'), p = active || shown()[0] || pics[0];
  $('#cropYes').disabled = !w || !h || !!job;
  for (const b of $('#presets').children) b.classList.toggle('on', +b.dataset.w === w && +b.dataset.h === h);
  img.hidden = !p || !w || !h;
  if (!img.hidden) {
    const k = Math.min(370 / w, 174 / h), src = p.url || p.thumb || p.urls.at(-1);
    img.style.width = Math.max(2, w * k) + 'px'; img.style.height = Math.max(2, h * k) + 'px';
    if (img.src !== src) img.src = src;
  }
  const wrong = [cw, ch].some(i => i.value.trim() && !side(i)) || cw.validity.badInput || ch.validity.badInput;
  const small = w && h ? pics.filter(p => p.w && (p.w < w || p.h < h)).length : 0;
  const m = $('#cropMsg'); m.classList.toggle('bad', wrong);
  m.textContent = wrong ? 'Use whole numbers from 1 to 8000.'
    : !w || !h ? 'Type a width and a height, or pick a size.'
    : `All ${plural(pics.length)} will be ${w} × ${h}, cut evenly from the edges.` + (small ? ` ${small} ${small === 1 ? 'is smaller than that and' : 'are smaller than that and'} will be enlarged, so ${small === 1 ? 'it' : 'they'} may look soft.` : '');
}

function setCrop(to) {
  crop = to;
  const root = document.documentElement.style;
  crop ? root.setProperty('--crop', crop.w / crop.h) : root.removeProperty('--crop');
  $('#cropBtn').classList.toggle('on', !!crop);
  $('#cropBtn span').textContent = crop ? `${crop.w} × ${crop.h}` : 'Crop';
  for (const p of pics) p.card.querySelector('.px').textContent = p.done || crop ? label(p) : '';
  detail(); refresh();
}

$('#cropBtn').onclick = () => {
  if (job) return toast('Wait for the download to finish first');
  const last = crop || opts.cropSize;
  cw.value = last?.w || ''; ch.value = last?.h || '';
  $('#cropOff').hidden = !crop;
  cropView(); $('#crop').showModal(); cw.focus(); cw.select();
};
cw.oninput = ch.oninput = cropView;
for (const b of $('#presets').children) b.onclick = () => { cw.value = b.dataset.w; ch.value = b.dataset.h; cropView(); };
$('#cropForm').onsubmit = e => {
  e.preventDefault();
  const w = side(cw), h = side(ch);
  if (!w || !h || job) return;
  opts.cropSize = { w, h }; store.set({ cropSize: opts.cropSize });
  setCrop({ w, h }); $('#crop').close();
  toast(`${plural(pics.length)} cropped to ${w} × ${h}`, 'Undo', () => { if (!job) setCrop(null); });
};
$('#cropOff').onclick = () => { setCrop(null); $('#crop').close(); };
$('#cropNo').onclick = $('#cropX').onclick = () => $('#crop').close();

// ---------------- Claude Export ----------------
let exPicks = [], exRandom = false, exStrip = '';

// Picture matching: 'off' | 'getting' | 'starting' | 'on' | 'failed'
let aiState = 'off', aiTeam = 0, aiTarget = null, aiAimed = 0, aiWhy = '', aiPart = 0;

async function startAi() {
  if (aiState === 'getting' || aiState === 'starting' || aiState === 'on') return;
  aiState = 'getting'; aiPart = 0; aiView();
  try {
    aiTeam = await ai.start(p => { aiPart = p; if (p >= 1) aiState = 'starting'; aiView(); });
    aiState = 'on'; aim(); look();
  } catch (e) { aiState = 'failed'; aiWhy = e.message; console.warn('Picture matching:', e); }
  exportGroup();
}

// The term changed: every picture already looked at is re-ranked at once
async function aim() {
  const mine = ++aiAimed, term = $('#exTerm').value.trim();
  aiTarget = null;
  if (aiState !== 'on' || !term) return exportGroup();
  const t = await ai.lookFor(term).catch(() => null);
  if (mine === aiAimed) { aiTarget = t; exportGroup(); }
}

// Looks at every picture, selected ones first, and updates the group as it goes
let looking = 0, lastDraw = 0;
async function look() {
  if (aiState !== 'on') return;
  const draw = now => { if (now || performance.now() - lastDraw > 250) { lastDraw = performance.now(); exportGroup(); } };
  for (; looking < aiTeam; looking++) (async n => {
    for (let p; (p = pics.find(p => !p.look && selected.has(p)) || pics.find(p => !p.look));) {
      p.look = 'now';
      p.vec = await ai.lookAt(p, n).catch(() => null);
      p.look = 'done'; draw();
    }
    looking--; draw(true);
  })(looking);
}

function aiView() {
  const text = $('#aiText'), bar = $('#aiBar'), btn = $('#aiBtn');
  const group = selected.size ? pics.filter(p => selected.has(p)) : pics, seen = group.filter(p => p.look === 'done').length;
  const busy = aiState === 'on' && seen < group.length;
  bar.hidden = aiState !== 'getting' && !busy;
  bar.firstElementChild.style.width = (busy ? seen / group.length : aiPart) * 100 + '%';
  btn.hidden = aiState !== 'off' && aiState !== 'failed';
  btn.textContent = aiState === 'failed' ? 'Try again' : 'Turn on picture matching';
  text.textContent = aiState === 'off' ? `Right now this only reads picture titles. Picture matching looks at the pictures themselves. It's a one-time ${ai.MEGABYTES} MB download.`
    : aiState === 'getting' ? `Downloading picture matching… ${Math.floor(aiPart * 100)}%`
    : aiState === 'starting' ? 'Starting picture matching…'
    : aiState === 'failed' ? `Picture matching didn't start: ${aiWhy}. Using titles for now.`
    : !pics.length ? '' : busy ? `Looking at pictures… ${seen} of ${group.length}`
    : $('#exTerm').value.trim() ? 'Matched by looking at each picture' : 'Type a search term to match pictures';
}
$('#aiBtn').onclick = startAi;

function exportGroup(shuffle) {
  const term = $('#exTerm').value.trim(), match = +$('#exMatch').value;
  const last = Math.max(1, pics.length - 1);
  // closest first; the slider keeps fewer and fewer of them
  const ranked = [];
  // what the picture shows counts for most; its title and place on the site settle close calls
  let lo = Infinity, hi = -Infinity;
  if (aiTarget) for (const p of pics) if (p.vec) { p.fit = ai.fit(p.vec, aiTarget); lo = Math.min(lo, p.fit); hi = Math.max(hi, p.fit); }
  pics.forEach((p, i) => {
    if (!selected.has(p)) return;
    const title = closeness(p, term, i / last);
    ranked.push([p, !aiTarget ? title : .85 * (p.vec && hi > lo ? (p.fit - lo) / (hi - lo) : .5) + .15 * title]);
  });
  ranked.sort((a, b) => b[1] - a[1]);
  const pool = ranked.slice(0, Math.max(1, Math.ceil(ranked.length * (1 - match / 100)))).map(r => r[0]);
  const inPool = new Set(pool);
  if (!exRandom) exPicks = pool.slice(0, MAX);
  else {
    exPicks = shuffle ? [] : exPicks.filter(p => inPool.has(p));
    const rest = pool.filter(p => !exPicks.includes(p));
    while (exPicks.length < MAX && rest.length) exPicks.push(rest.splice(Math.floor(Math.random() * rest.length), 1)[0]);
  }
  for (const p of pics) {
    const n = exPicks.indexOf(p);
    p.card.querySelector('.num').textContent = n < 0 ? '' : n + 1;
    p.card.classList.toggle('out', selected.has(p) && !inPool.has(p));
  }
  aiView();
  const n = exPicks.length, total = ranked.length;
  $('#exN').textContent = `${n} / ${MAX}`;
  $('#exInfo').textContent = !total ? 'Select pictures in the picture area to use them here.'
    : exRandom && n > 1 ? `${n} random from ${match ? `the ${pool.length} closest` : `${total} selected`}`
    : n === total ? total === 1 ? 'Using the 1 you selected' : `Using all ${total} selected` : `Using the ${n === 1 ? '' : n + ' '}closest of ${total} selected`;
  $('#exRandom').disabled = $('#exMatch').disabled = !total;
  $('#exCopy').disabled = $('#exDown').disabled = !total || !!job;
  $('#exClosest').hidden = !exRandom || !total;
  const sig = exPicks.map(p => p.key).join('|');
  if (sig !== exStrip) {
    exStrip = sig;
    $('#exStrip').replaceChildren(...exPicks.map((p, i) => {
      const b = p.mini ||= el('button', '', Object.assign(el('img'), { src: p.thumb || p.urls.at(-1), alt: '' }));
      b.title = `${i + 1}. ${p.alt || 'Untitled'}`; b.setAttribute('aria-label', `Show picture ${i + 1}`);
      b.onclick = () => { if (!shows(p)) { size = type = 'all'; refresh(); } setActive(p); p.card.scrollIntoView({ block: 'center' }); };
      return b;
    }));
  }
}

// Fetches the chosen pictures in order, showing the loader. Pictures that fail come back as null.
async function gather(list, ctl, word, each) {
  const out = new Array(list.length).fill(null), queue = list.map((p, i) => [p, i]), total = list.length;
  let n = 0;
  const step = () => { $('#jobText').textContent = `${word} ${n} of ${total}`; $('#job .track i').style.width = n / total * 100 + '%'; };
  $('#job').hidden = false; step(); refresh();
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (let q; (q = queue.shift());) {
      try { const f = await getPicture(q[0], ctl.signal); if (f) out[q[1]] = await each(f, q[1]); } catch { if (ctl.signal.aborted) return; }
      n++; step();
    }
  }));
  if (ctl.signal.aborted) throw new DOMException('', 'AbortError');
  return out;
}
const endJob = () => { job = null; $('#job').hidden = true; refresh(); };

async function copyForClaude() {
  if (job || !exPicks.length) return;
  const ctl = job = new AbortController(), list = [...exPicks];
  let count = 0;
  const made = (async () => {
    const got = (await gather(list, ctl, 'Preparing', async f => f.blob)).filter(Boolean);
    count = got.length;
    if (!count) throw new Error("the pictures couldn't be loaded");
    return sheet(got, crop);
  })();
  try {
    // handing Chrome the promise right away keeps this tied to the click, which copying needs
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': made })]);
    const lost = list.length - count;
    toast((count === 1 ? 'Picture copied.' : `${count} pictures copied as one numbered sheet.`) + ' Paste it into Claude with Ctrl+V.' + (lost ? ` ${lost} couldn't be loaded.` : ''));
  } catch (e) {
    const why = await made.then(() => e, x => x);
    toast(ctl.signal.aborted ? 'Copy stopped' : `Couldn't copy: ${why.message}. Keep this window in front while it copies.`);
  } finally { endJob(); }
}

async function downloadForClaude() {
  if (job || !exPicks.length) return;
  const ctl = job = new AbortController(), list = [...exPicks], d = new Date(), two = n => String(n).padStart(2, '0');
  const set = safe($('#name').value, safe(source?.name, 'Pictures'));
  const folder = `Multi Image Selector/${set}${cropTag()} - Claude Export ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.${two(d.getSeconds())}`;
  try {
    const ids = (await gather(list, ctl, 'Downloading', async (f, i) => {
      const out = await forClaude(f);
      return save(out.blob, `${folder}/${set} ${two(i + 1)}.${out.type}`);
    })).filter(Boolean);
    if (!ids.length) toast("Nothing was saved. The site didn't send the pictures.");
    else toast(`${plural(ids.length)} ready. Drag them from the folder into Claude.` + (ids.length < list.length ? ` ${list.length - ids.length} didn't download.` : ''), 'Show in folder', () => chrome.downloads.show(ids[0]));
  } catch { toast('Download stopped'); }
  finally { endJob(); }
}

let aimTimer;   // changing the term or the slider always goes back to the closest pictures
$('#exTerm').oninput = () => { exRandom = false; exportGroup(); clearTimeout(aimTimer); aimTimer = setTimeout(aim, 300); };
$('#exMatch').oninput = () => { exRandom = false; exportGroup(); };
$('#exRandom').onclick = () => {
  if (selected.size <= MAX && !+$('#exMatch').value) return toast(`Everything you selected already fits. Select more than ${MAX} to get a random mix.`);
  exRandom = true; exportGroup(true);
};
$('#exClosest').onclick = () => { exRandom = false; exportGroup(); };
$('#exCopy').onclick = copyForClaude;
$('#exDown').onclick = downloadForClaude;

// ---------------- downloads ----------------
const clean = s => (s || '').replace(/[\\/:*?"<>|~%\x00-\x1f​-‏‪-‮]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+|[. ]+$/g, '').slice(0, 80).trim().replace(/[. ]+$/, '');
const safe = (s, or) => { const c = clean(s); return !c || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(c) ? or : c; };

const cropTag = () => crop ? ` ${crop.w}x${crop.h}` : '';   // keeps cropped files apart from the originals

async function save(blob, filename) {   // resolves with the download id once the file is on disk
  const url = URL.createObjectURL(blob);
  try {
    const id = await chrome.downloads.download({ url, filename, conflictAction: 'uniquify', saveAs: false });
    for (;;) {
      const [d] = await chrome.downloads.search({ id });
      if (!d || d.state === 'interrupted') throw new Error(d?.error || 'stopped');
      if (d.state === 'complete') return id;
      await new Promise(r => {
        const done = x => { if (x.id === id) { chrome.downloads.onChanged.removeListener(done); r(); } };
        chrome.downloads.onChanged.addListener(done); setTimeout(() => done({ id }), 1000);
      });
    }
  } finally { URL.revokeObjectURL(url); }
}

async function download(list, single) {
  if (job) return toast('A download is already running');
  if (!list.length) return;
  const ctl = job = new AbortController();
  const set = safe($('#name').value, safe(source?.name, 'Pictures')) + cropTag();
  const zipped = !single && opts.saveAs === 'zip', digits = Math.max(3, String(pics.length).length);
  const place = new Map(pics.map((p, i) => [p, i + 1]));   // the number is the picture's place in the set, so it never changes
  const queue = [...list], total = list.length;
  let n = 0, ok = 0, failed = 0, smaller = 0, lastId = 0, zip = new Zip(), part = 0, chain = Promise.resolve();
  const step = t => { $('#jobText').textContent = t || `Downloading ${n} of ${total}`; $('#job .track i').style.width = n / total * 100 + '%'; };
  $('#job').hidden = false; step(); refresh();
  const flush = async last => {
    if (!zip.dir.length) return;
    const z = zip; zip = new Zip(); part++;
    lastId = await save(z.finish(), `Multi Image Selector/${set}${last && part === 1 ? '' : ' part ' + part}.zip`);
  };
  let wrong = '';
  await Promise.all(Array.from({ length: zipped ? 4 : 5 }, async () => {
    for (let p; (p = queue.shift());) {
      try {
        const f = await getPicture(p, ctl.signal);
        if (!f) throw new Error('missing');
        const title = single && clean(p.alt).slice(0, 60).trim();
        const name = safe(title && title + cropTag(), `${set} ${String(place.get(p) || 1).padStart(digits, '0')}`) + '.' + f.type;
        if (zipped) await (chain = chain.catch(() => { }).then(async () => { if (zip.size + f.blob.size > 1.5e9) await flush(); await zip.add(name, f.blob); }));
        else lastId = await save(f.blob, single ? `Multi Image Selector/${name}` : `Multi Image Selector/${set}/${name}`);
        ok++; if (!f.full) smaller++;
      } catch (e) { if (ctl.signal.aborted) return; failed++; if (e.message !== 'missing') wrong = e.message; }
      n++; if (!ctl.signal.aborted) step();
    }
  }));
  if (zipped && !ctl.signal.aborted && ok) {
    step('Saving the ZIP…');
    try { await flush(true); } catch (e) { failed = total; ok = 0; wrong = e.message; }
  }
  job = null; $('#job').hidden = true; refresh();
  const show = lastId ? ['Show in folder', () => chrome.downloads.show(lastId)] : [];
  if (ctl.signal.aborted) return toast(ok && !zipped ? `Stopped. ${plural(ok)} already saved` : 'Download stopped', ...show);
  if (!ok) return toast(`Nothing was saved. ${wrong ? 'Chrome said: ' + wrong : "The site didn't send the " + (total === 1 ? 'picture' : 'pictures')}`);
  toast(plural(ok) + ' saved' + (smaller ? `, ${smaller} in a smaller size` : '') + (failed ? `. ${failed} didn't download` : ''), ...show);
}

// ---------------- preview ----------------
let viewing = null;
function preview(p) {
  viewing = p; setActive(p);
  const d = $('#view'), img = d.querySelector('img');
  img.src = p.thumb || p.urls.at(-1); img.alt = p.alt;
  const full = p.url || p.urls[0], pre = new Image();
  img.classList.toggle('cropped', !!crop);
  const k = crop && Math.min(1, (innerWidth - 144) / crop.w, (innerHeight - 104) / crop.h);
  img.style.width = crop ? crop.w * k + 'px' : ''; img.style.height = crop ? crop.h * k + 'px' : '';
  pre.onload = () => { if (viewing === p) img.src = full; };
  pre.src = full;
  d.querySelector('p').textContent = [p.alt, facts(p)].filter(Boolean).join('  ·  ');
  viewSel();
  if (!d.open) d.showModal();
}
const viewSel = () => { const on = selected.has(viewing); $('#vSel').textContent = on ? 'Selected' : 'Select'; $('#vSel').classList.toggle('on', on); $('#vSel').setAttribute('aria-pressed', on); };
const turn = by => { const l = shown(), i = l.indexOf(viewing); if (l.length) preview(l[(i + by + l.length) % l.length]); };
$('#vPrev').onclick = () => turn(-1);
$('#vNext').onclick = () => turn(1);
$('#vClose').onclick = () => $('#view').close();
$('#vSel').onclick = () => { selected.has(viewing) ? selected.delete(viewing) : selected.add(viewing); viewSel(); refresh(); };
$('#vOpen').onclick = () => { const u = viewing.url || viewing.urls[0]; if (/^https?:/.test(u)) chrome.windows.create({ url: u }); else toast('This picture has no link of its own'); };
$('#vDown').onclick = () => { const p = viewing; $('#view').close(); download([p], true); };
$('#view').onclose = () => { viewing?.card.scrollIntoView({ block: 'nearest' }); viewing = null; };
$('#dView').onclick = () => active && preview(active);

// ---------------- clicking and drag-selecting ----------------
const stage = $('#stage'), box = $('#marquee');
let drag = null;
stage.addEventListener('pointerdown', e => {
  if (e.button || e.target.closest('button') || e.offsetX > stage.clientWidth && e.target === stage) return;
  const r = stage.getBoundingClientRect();
  drag = { x: e.clientX - r.left, y: e.clientY - r.top + stage.scrollTop, cx: e.clientX, cy: e.clientY, on: false, base: new Set(e.ctrlKey || e.shiftKey ? selected : []) };
});
function marquee() {
  const r = stage.getBoundingClientRect();
  const x = Math.min(Math.max(drag.cx - r.left, 0), stage.clientWidth), y = Math.min(Math.max(drag.cy - r.top, 0), stage.clientHeight) + stage.scrollTop;
  const L = Math.min(x, drag.x), T = Math.min(y, drag.y), R = Math.max(x, drag.x), B = Math.max(y, drag.y);
  Object.assign(box.style, { left: L + 'px', top: T + 'px', width: R - L + 'px', height: B - T + 'px' });
  selected.clear(); for (const p of drag.base) selected.add(p);
  for (const p of shown()) {
    const c = p.card;   // .stage is the offset parent
    if (c.offsetLeft < R && c.offsetLeft + c.offsetWidth > L && c.offsetTop < B && c.offsetTop + c.offsetHeight > T) selected.add(p);
  }
  refresh();
}
addEventListener('pointermove', e => {
  if (!drag) return;
  drag.cx = e.clientX; drag.cy = e.clientY;
  const r = stage.getBoundingClientRect();
  if (!drag.on) {
    if (Math.hypot(e.clientX - r.left - drag.x, e.clientY - r.top + stage.scrollTop - drag.y) < 6 || picking) return;
    drag.on = true; box.hidden = false;
    (function edge() {   // keep scrolling while the mouse is held at the top or bottom edge
      if (!drag?.on) return;
      const q = stage.getBoundingClientRect(), by = drag.cy > q.bottom - 30 ? 14 : drag.cy < q.top + 30 ? -14 : 0;
      if (by) { stage.scrollTop += by; marquee(); }
      requestAnimationFrame(edge);
    })();
  }
  marquee();
});
let swallow = false;
addEventListener('pointerup', () => { if (drag?.on) { swallow = true; setTimeout(() => { swallow = false; }); } drag = null; box.hidden = true; });
addEventListener('pointercancel', () => { drag = null; box.hidden = true; });
stage.addEventListener('click', e => {
  if (swallow || e.target.closest('button')) return;
  const c = e.target.closest('.card');
  if (c) click(c.pic, e.shiftKey);
});
stage.addEventListener('dblclick', e => { const c = e.target.closest('.card'); if (c && !e.target.closest('button')) preview(c.pic); });

// ---------------- tool bar ----------------
function closeMenus() { for (const [b, m] of [['#typeBtn', '#typeMenu'], ['#dlBtn', '#dlMenu']]) { $(m).hidden = true; $(b).setAttribute('aria-expanded', 'false'); } }
for (const [b, m] of [['#typeBtn', '#typeMenu'], ['#dlBtn', '#dlMenu']]) {
  $(b).onclick = () => { const open = $(m).hidden; closeMenus(); if (open) { $(m).hidden = false; $(b).setAttribute('aria-expanded', 'true'); $(m).querySelector('button:not(:disabled)')?.focus({ focusVisible: false }); } };
  $(m).addEventListener('keydown', e => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const l = [...$(m).querySelectorAll('button:not(:disabled)')], i = l.indexOf(document.activeElement);
    l[(i + (e.key === 'ArrowDown' ? 1 : -1) + l.length) % l.length]?.focus();
  });
}
addEventListener('pointerdown', e => { if (!e.target.closest('.drop')) closeMenus(); }, true);

$('#dlAll').onclick = () => { closeMenus(); download([...pics]); };
$('#dlSel').onclick = () => { closeMenus(); download(pics.filter(p => selected.has(p))); };
$('#dlOne').onclick = () => { closeMenus(); active ? download([active], true) : pick(true); };
$('#jobStop').onclick = () => job?.abort();
for (const b of sizeBtns) b.onclick = () => { size = b.dataset.size; refresh(); };
const selectAll = () => { for (const p of shown()) selected.add(p); refresh(); };
$('#selAll').onclick = selectAll;
$('#selNone').onclick = () => { selected.clear(); refresh(); };
$('#selFlip').onclick = () => { for (const p of shown()) selected.has(p) ? selected.delete(p) : selected.add(p); refresh(); };
$('#more').onclick = async () => {
  const r = await chrome.runtime.sendMessage({ type: 'collect-more', tab }).catch(() => null);
  if (!r?.ok) toast('That page is closed. Open it again and press the toolbar button.');
};

const tile = v => document.documentElement.style.setProperty('--tile', v + 'px');
$('#tile').value = opts.tile; tile(opts.tile);
$('#tile').oninput = e => tile(e.target.value);
$('#tile').onchange = e => store.set({ tile: +e.target.value });
$('#max').value = opts.maxPictures;
$('#max').onchange = e => store.set({ maxPictures: +e.target.value });
const seg = () => { for (const b of $('#saveAs').children) b.setAttribute('aria-checked', b.dataset.v === opts.saveAs); };
for (const b of $('#saveAs').children) b.onclick = () => { opts.saveAs = b.dataset.v; store.set({ saveAs: opts.saveAs }); seg(); };
seg();

// Filling the screen hides Chrome's own title bar, so the window's buttons are ours then
const filled = async () => {
  const on = (await chrome.windows.getCurrent()).state === 'fullscreen';
  document.body.classList.toggle('filled', on);
  $('#full').title = on ? 'Show in a normal window' : 'Fill the screen';
  $('#full').setAttribute('aria-label', $('#full').title);
};
async function fullScreen() {
  const w = await chrome.windows.getCurrent(), on = w.state !== 'fullscreen';
  store.set({ filled: on });
  await chrome.windows.update(w.id, { state: on ? 'fullscreen' : 'maximized' });
  setTimeout(filled, 150);
}
$('#wMin').onclick = async () => chrome.windows.update((await chrome.windows.getCurrent()).id, { state: 'minimized' });
$('#wClose').onclick = async () => chrome.windows.remove((await chrome.windows.getCurrent()).id);
addEventListener('resize', filled);
addEventListener('focus', filled);
filled();
$('#full').onclick = fullScreen;

addEventListener('keydown', e => {
  if (e.key === 'F11') { e.preventDefault(); return fullScreen(); }
  if ($('#update').open || $('#crop').open) return;
  if ($('#view').open) { if (e.key === 'ArrowLeft') turn(-1); if (e.key === 'ArrowRight') turn(1); return; }
  if (e.target.matches('input[type=text], select')) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); selectAll(); }
  else if (e.key === 'Escape') {
    if (!$('#typeMenu').hidden || !$('#dlMenu').hidden) closeMenus();
    else if (picking) { pick(false); $('#toast').hidden = true; }
    else { selected.clear(); refresh(); }
  }
  else if (document.activeElement?.pic && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); e.key === ' ' ? click(document.activeElement.pic, e.shiftKey) : preview(document.activeElement.pic); }
});

// ---------------- updates ----------------
$('#checkUpd').textContent = `Version ${version}, check for updates`;
$('#checkUpd').onclick = async () => {
  toast('Checking for updates…');
  const r = await check();
  if (r.state === 'new') { $('#toast').hidden = true; ask(r, () => tab); }
  else toast(r.state === 'latest' ? `You're up to date. ${version} is the newest version.` : r.state === 'norepo' ? "There's no update page on GitHub yet." : "Couldn't reach GitHub. It checks again next time this window opens.");
};

// ---------------- start ----------------
ai.installed().then(yes => { if (yes) startAi(); }).catch(() => { });
chrome.runtime.onMessage.addListener((m, sender) => {
  if (sender.id !== chrome.runtime.id) return;
  if (m.type === 'load') load(m);
});
const start = Object.fromEntries(new URLSearchParams(location.search));
await load(start);
if (start.updated) toast(`${APP} updated. You're now on version ${start.updated}.`);
else check().then(r => { if (r.state === 'new') ask(r, () => tab); });
