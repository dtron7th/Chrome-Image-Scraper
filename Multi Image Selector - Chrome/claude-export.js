// "Claude Export": ranks pictures by how close they are to the search, and prepares up to 20 for Claude
import { bitmap, sizeOf as size } from './pictures.js';

export const MAX = 20;               // Claude takes up to 20 files in one chat
const SIDE = 8000;                   // and pictures up to 8000 × 8000
const ACCEPTED = ['jpg', 'png', 'gif', 'webp'];

// ---------------- closeness to the search ----------------
const SMALL = new Set('a an and at by for from in of on or the to with'.split(' '));
const stem = w => w.length < 4 ? w : w.replace(/ies$/, 'y').replace(/(ss|sh|ch|x)es$/, '$1').replace(/([^s])s$/, '$1');
const words = s => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(stem);
const decode = u => { try { return decodeURIComponent(u); } catch { return u; } };

// Share of the search words found; a word inside a longer one ("steamtrain") counts for most of a match
function share(terms, have) {
  let n = 0;
  for (const t of terms) n += have.includes(t) ? 1 : t.length > 3 && have.some(w => w.includes(t)) ? .7 : 0;
  return n / terms.length;
}

// place: 0 for the site's first result, 1 for its last
export function closeness(pic, query, place) {
  const all = words(query), terms = all.filter(w => !SMALL.has(w));
  const rank = 1 - place;
  if (!terms.length) return rank;
  const title = words(pic.alt), file = /^https?:/.test(pic.urls[0]) ? words(decode(new URL(pic.urls[0]).pathname)) : [];
  const exact = title.join(' ').includes(all.join(' ')) ? 1 : 0;
  const named = title.length ? share(terms, title) : .5;   // no title says nothing either way
  return .6 * named + .1 * exact + .1 * share(terms, file) + .2 * rank;
}

// ---------------- preparing pictures ----------------
async function draw(src, max, type) {
  const s = size(src), k = Math.min(1, max / Math.max(s.w, s.h));
  const c = new OffscreenCanvas(Math.max(1, Math.round(s.w * k)), Math.max(1, Math.round(s.h * k))), g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, c.width, c.height);
  return c.convertToBlob({ type });
}

// A file Claude accepts: unchanged when it already is one, otherwise converted to PNG or shrunk
export async function forClaude({ blob, type }) {
  const src = await bitmap(blob), s = size(src), big = Math.max(s.w, s.h) > SIDE;
  if (ACCEPTED.includes(type) && !big) return { blob, type };
  const out = type === 'jpg' ? 'jpg' : 'png';
  return { blob: await draw(src, SIDE, out === 'jpg' ? 'image/jpeg' : 'image/png'), type: out };
}

// The clipboard holds one picture, so several are laid out on one numbered sheet
export async function sheet(blobs, crop) {
  if (blobs.length === 1) return draw(await bitmap(blobs[0]), crop ? SIDE : 2000, 'image/png');
  const n = blobs.length, cols = n <= 3 ? n : n === 4 ? 2 : n <= 9 ? 3 : n <= 16 ? 4 : 5;
  const rows = Math.ceil(n / cols), cell = cols <= 3 ? 560 : 400, gap = 12;
  const ratio = crop ? Math.min(4, Math.max(.25, crop.w / crop.h)) : 1;   // cropped pictures fill their cells
  const cw = Math.round(cell * Math.min(1, ratio)), ch = Math.round(cell / Math.max(1, ratio));
  const c = new OffscreenCanvas(cols * (cw + gap) + gap, rows * (ch + gap) + gap), g = c.getContext('2d');
  g.imageSmoothingQuality = 'high'; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.font = '600 26px "Segoe UI", system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (let i = 0; i < n; i++) {
    const b = await bitmap(blobs[i]), s = size(b), k = Math.min(cw / s.w, ch / s.h), w = s.w * k, h = s.h * k;
    const x = gap + i % cols * (cw + gap), y = gap + Math.floor(i / cols) * (ch + gap);
    g.fillStyle = '#ececec'; g.fillRect(x, y, cw, ch);
    g.drawImage(b, x + (cw - w) / 2, y + (ch - h) / 2, w, h);
    g.fillStyle = '#121212'; g.beginPath(); g.roundRect(x + 8, y + 8, 48, 38, 8); g.fill();
    g.fillStyle = '#f90'; g.fillText(i + 1, x + 32, y + 28);
    b.close?.();
  }
  return c.convertToBlob({ type: 'image/png' });
}
