// Picture matching: looks at each picture and says how well it fits the search term. Everything runs on this computer;
// the model (OpenAI's CLIP) is downloaded once and kept by Chrome. No picture or search term is sent anywhere.
import { bitmap, sizeOf } from './pictures.js';

// A fixed revision, and each file is checked against its fingerprint before use
const FROM = 'https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/d15189d7028b43f1d3e65039190477f6af591c2a/onnx/';
const FILES = {
  text: { name: 'text_model_quantized.onnx', size: 64504507, sha: '73baab855d406190da9faa498cfedf65f15cf309f4cc7385b7b032e6d08e5c3a' },
  image: { name: 'vision_model_quantized.onnx', size: 89117001, sha: '583fd1110a514667812fee7d684952aaf82a99b959760c8d7dca7e0ab9839299' }
};
const TOTAL = FILES.text.size + FILES.image.size;
export const MEGABYTES = Math.round(TOTAL / 1e6);
const STORE = 'sozin-picture-matching';

export async function installed() {
  const c = await caches.open(STORE);
  for (const f of Object.values(FILES)) if (!await c.match(FROM + f.name)) return false;
  return true;
}

async function file(f, progress) {
  const c = await caches.open(STORE), hit = await c.match(FROM + f.name);
  if (hit) { progress(f.size); return hit.arrayBuffer(); }
  const r = await fetch(FROM + f.name, { credentials: 'omit' });
  if (!r.ok) throw new Error('the download site answered ' + r.status);
  const all = new Uint8Array(f.size), reader = r.body.getReader();
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (n + value.length > f.size) throw new Error("the downloaded file isn't the right one");
    all.set(value, n); n += value.length; progress(n);
  }
  const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', all))].map(x => x.toString(16).padStart(2, '0')).join('');
  if (sha !== f.sha) throw new Error("the downloaded file isn't complete");
  await c.put(FROM + f.name, new Response(all));
  return all.buffer;
}

// ---------------- workers ----------------
let nextId = 1;
function worker() {
  const w = new Worker(new URL('./ai/worker.js', import.meta.url), { type: 'module' }), waiting = new Map();
  w.onmessage = ({ data }) => { const p = waiting.get(data.id); waiting.delete(data.id); data.error ? p[1](new Error(data.error)) : p[0](data.vec); };
  w.onerror = e => { for (const p of waiting.values()) p[1](new Error(e.message || "the matching engine didn't start")); waiting.clear(); };
  return { ask: (m, move = []) => new Promise((ok, no) => { const id = nextId++; waiting.set(id, [ok, no]); w.postMessage({ ...m, id }, move); }), stop: () => w.terminate() };
}

let lookers = [];
export async function start(progress) {
  const got = { text: 0, image: 0 }, step = k => n => { got[k] = n; progress((got.text + got.image) / TOTAL); };
  const text = await file(FILES.text, step('text')), image = await file(FILES.image, step('image'));
  navigator.storage?.persist?.();
  const team = Array.from({ length: (navigator.hardwareConcurrency || 2) >= 6 ? 2 : 1 }, worker);
  try {
    await Promise.all([team[0].ask({ cmd: 'load', kind: 'text', buf: text }, [text]), ...team.map(w => w.ask({ cmd: 'load', kind: 'image', buf: image }))]);
    await words();
  } catch (e) { team.forEach(w => w.stop()); throw e; }
  lookers = team;
  return team.length;
}

// ---------------- search term → numbers ----------------
let dict;
async function words() {
  if (dict) return dict;
  const r = await fetch(new URL('./ai/clip-words.txt.gz', import.meta.url));
  const lines = (await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).text()).split('\n').slice(1, 49152 - 256 - 2 + 1);
  const bytes = []; const range = (a, b) => { for (let i = a; i <= b; i++) bytes.push(i); };
  range(33, 126); range(161, 172); range(174, 255);
  const chars = bytes.map(b => String.fromCharCode(b));
  for (let b = 0, n = 0; b < 256; b++) if (!bytes.includes(b)) { bytes.push(b); chars.push(String.fromCharCode(256 + n++)); }
  const ids = new Map(); let i = 0;
  for (const c of chars) ids.set(c, i++);
  for (const c of chars) ids.set(c + '</w>', i++);
  const rank = new Map(lines.map((l, n) => [l, n]));
  for (const l of lines) ids.set(l.replace(' ', ''), i++);
  return dict = { ids, rank, byte: new Map(bytes.map((b, n) => [b, chars[n]])) };
}

export async function tokens(text) {
  const { ids, rank, byte } = await words(), out = [];
  for (const [word] of text.toLowerCase().replace(/\s+/g, ' ').trim().matchAll(/'s|'t|'re|'ve|'m|'ll|'d|\p{L}+|\p{N}|[^\s\p{L}\p{N}]+/gu)) {
    let parts = [...new TextEncoder().encode(word)].map(b => byte.get(b));
    parts[parts.length - 1] += '</w>';
    while (parts.length > 1) {
      let best = Infinity, at = -1;
      for (let i = 0; i < parts.length - 1; i++) { const r = rank.get(parts[i] + ' ' + parts[i + 1]); if (r < best) { best = r; at = i; } }
      if (at < 0) break;
      const a = parts[at], b = parts[at + 1], next = [];
      for (let i = 0; i < parts.length; i++) if (parts[i] === a && parts[i + 1] === b) { next.push(a + b); i++; } else next.push(parts[i]);
      parts = next;
    }
    out.push(...parts.map(p => ids.get(p)));
  }
  return out;
}

const cut = v => { let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1; return v.map(x => x / n); };
export async function lookFor(term) {
  const vecs = [];
  for (const t of [`a photo of ${term}`, term]) vecs.push(await lookers[0].ask({ cmd: 'text', ids: [49406, ...(await tokens(t)).slice(0, 75), 49407] }));
  return cut(vecs[0].map((x, i) => x + vecs[1][i]));
}

// ---------------- picture → numbers ----------------
const MEAN = [.48145466, .4578275, .40821073], STD = [.26862954, .26130258, .27577711];
export async function lookAt(pic, n) {
  for (const url of [...new Set([pic.thumb, pic.url, ...[...pic.urls].reverse()])].filter(Boolean)) {
    let src;
    try {
      const r = await fetch(url, { credentials: url.startsWith('data:') ? 'omit' : 'include', signal: AbortSignal.timeout(20000) });
      if (!r.ok) continue;
      src = await bitmap(await r.blob());
    } catch { continue; }
    const s = sizeOf(src), k = 224 / Math.min(s.w, s.h), g = new OffscreenCanvas(224, 224).getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff'; g.fillRect(0, 0, 224, 224); g.imageSmoothingQuality = 'high';
    g.drawImage(src, (224 - s.w * k) / 2, (224 - s.h * k) / 2, s.w * k, s.h * k);
    src.close?.();
    const px = g.getImageData(0, 0, 224, 224).data, data = new Float32Array(3 * 50176);
    for (let i = 0; i < 50176; i++) for (let c = 0; c < 3; c++) data[c * 50176 + i] = (px[i * 4 + c] / 255 - MEAN[c]) / STD[c];
    return lookers[n].ask({ cmd: 'image', data }, [data.buffer]);
  }
  return null;
}
export const fit = (a, b) => { let n = 0; for (let i = 0; i < a.length; i++) n += a[i] * b[i]; return n; };
