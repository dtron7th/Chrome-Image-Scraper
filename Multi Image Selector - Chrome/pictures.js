// Reads a picture's real type and size from its first few KB, finds the best link that works, and downloads it

export const TYPES = { jpg: 'JPG', png: 'PNG', webp: 'WebP', gif: 'GIF', avif: 'AVIF', svg: 'SVG', bmp: 'BMP' };

// bytes → { type, w, h } ; w/h are 0 while the header isn't complete yet; null if it isn't a picture
export function sniff(b) {
  if (b.length < 16) return undefined;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const str = (o, n) => String.fromCharCode(...b.subarray(o, o + n));
  if (b[0] === 0xff && b[1] === 0xd8) {
    let o = 2;
    while (o + 9 < b.length) {
      if (b[o] !== 0xff) { o++; continue; }
      const m = b[o + 1];
      if (m === 0xff) { o++; continue; }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { type: 'jpg', w: dv.getUint16(o + 7), h: dv.getUint16(o + 5) };
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd9)) { o += 2; continue; }
      o += 2 + dv.getUint16(o + 2);
    }
    return { type: 'jpg', w: 0, h: 0 };
  }
  if (str(1, 3) === 'PNG') return b.length < 24 ? { type: 'png', w: 0, h: 0 } : { type: 'png', w: dv.getUint32(16), h: dv.getUint32(20) };
  if (str(0, 4) === 'GIF8') return { type: 'gif', w: dv.getUint16(6, true), h: dv.getUint16(8, true) };
  if (str(0, 2) === 'BM') return b.length < 26 ? { type: 'bmp', w: 0, h: 0 } : { type: 'bmp', w: Math.abs(dv.getInt32(18, true)), h: Math.abs(dv.getInt32(22, true)) };
  if (str(0, 4) === 'RIFF' && str(8, 4) === 'WEBP') {
    if (b.length < 30) return { type: 'webp', w: 0, h: 0 };
    const k = str(12, 4);
    if (k === 'VP8X') return { type: 'webp', w: 1 + (b[24] | b[25] << 8 | b[26] << 16), h: 1 + (b[27] | b[28] << 8 | b[29] << 16) };
    if (k === 'VP8L') { const n = dv.getUint32(21, true); return { type: 'webp', w: 1 + (n & 0x3fff), h: 1 + ((n >>> 14) & 0x3fff) }; }
    return { type: 'webp', w: dv.getUint16(26, true) & 0x3fff, h: dv.getUint16(28, true) & 0x3fff };
  }
  if (str(4, 4) === 'ftyp' && /avi[fs]/.test(str(8, Math.min(40, b.length - 8)))) {
    let w = 0, h = 0;
    for (let i = 16; i + 16 <= b.length && i < 20000; i++)
      if (b[i] === 0x69 && str(i, 4) === 'ispe') { const x = dv.getUint32(i + 8), y = dv.getUint32(i + 12); if (x * y > w * h) { w = x; h = y; } }
    return { type: 'avif', w, h };
  }
  const head = new TextDecoder().decode(b.subarray(0, 4000));
  const tag = head.match(/^\s*(?:<\?xml[^>]*>|<!--[\s\S]*?-->|<!DOCTYPE svg[^>]*>|\s)*<svg\b[^>]*/i);
  if (tag) {
    const n = a => parseFloat((tag[0].match(new RegExp('\\s' + a + '="([\\d.]+)(?:px)?"')) || [])[1]) || 0;
    const vb = (tag[0].match(/viewBox="[\d.-]+[\s,]+[\d.-]+[\s,]+([\d.]+)[\s,]+([\d.]+)"/) || []);
    return { type: 'svg', w: Math.round(n('width') || +vb[1] || 0), h: Math.round(n('height') || +vb[2] || 0) };
  }
  return null;
}

const get = (url, signal) => fetch(url, { signal, credentials: url.startsWith('data:') ? 'omit' : 'include' });

// Only the first part of the file is read, then the connection is dropped
async function peek(url, signal) {
  const ctl = new AbortController();
  const off = () => ctl.abort();
  if (signal.aborted) off();
  signal.addEventListener('abort', off);
  const timer = setTimeout(off, 15000);
  try {
    const res = await get(url, ctl.signal);
    if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
    const reader = res.body.getReader();
    let buf = new Uint8Array(0), info, done = false;
    while (!done && buf.length < 600000) {
      const r = await reader.read();
      done = r.done;
      if (r.value) { const n = new Uint8Array(buf.length + r.value.length); n.set(buf); n.set(r.value, buf.length); buf = n; }
      info = sniff(buf);
      if (info === null || (info && info.w)) break;
    }
    reader.cancel().catch(() => { });
    if (!info) throw new Error('not a picture');
    const packed = res.headers.get('content-encoding');
    return { url, ...info, bytes: done ? buf.length : packed ? 0 : +res.headers.get('content-length') || 0 };
  } finally { clearTimeout(timer); signal.removeEventListener('abort', off); }
}

// Finds the largest version that really loads, trying each link in order
export async function resolve(pic, signal) {
  for (const url of [...new Set([...pic.urls, pic.thumb])]) {
    if (!url) continue;
    try { return await peek(url, signal); }
    catch (e) { if (signal.aborted) throw e; }
  }
  return null;
}

// Whole file, falling back to the other links. Returns { blob, type, full } ; full = false when only a smaller copy was left
export async function fetchPicture(pic, signal) {
  const urls = [...new Set([pic.url, ...pic.urls, pic.thumb].filter(Boolean))];
  for (const url of urls) {
    const ctl = new AbortController(), off = () => ctl.abort();
    if (signal.aborted) off();
    signal.addEventListener('abort', off);
    const timer = setTimeout(off, 120000);
    try {
      const res = await get(url, ctl.signal);
      if (!res.ok) continue;
      const blob = await res.blob();
      const info = sniff(new Uint8Array(await blob.slice(0, 600000).arrayBuffer()));
      if (!info) continue;
      return { blob, type: info.type, full: !pic.url || url === pic.url };
    } catch (e) { if (signal.aborted) throw e; }
    finally { clearTimeout(timer); signal.removeEventListener('abort', off); }
  }
  return null;
}

// ---------------- cropping ----------------
export async function bitmap(blob) {
  try { return await createImageBitmap(blob); }
  catch {                                         // SVG needs an <img>
    const url = URL.createObjectURL(blob), img = new Image();
    try { img.src = url; await img.decode(); return img; } finally { setTimeout(() => URL.revokeObjectURL(url), 10000); }
  }
}
export const sizeOf = b => ({ w: b.naturalWidth || b.width || 1000, h: b.naturalHeight || b.height || 1000 });

// Exactly w × h: the picture is scaled until it fills that size, then the overhang is cut off evenly from both sides
export async function cropTo(file, w, h) {
  const src = await bitmap(file.blob), s = sizeOf(src), k = Math.max(w / s.w, h / s.h);
  const c = new OffscreenCanvas(w, h), g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, (w - s.w * k) / 2, (h - s.h * k) / 2, s.w * k, s.h * k);
  src.close?.();
  const type = { jpg: 'jpg', webp: 'webp', avif: 'webp' }[file.type] || 'png';
  const blob = await c.convertToBlob({ type: 'image/' + (type === 'jpg' ? 'jpeg' : type), quality: .93 });
  return { ...file, blob, type };
}

// ---------------- ZIP (stored, pictures are already compressed) ----------------
const CRC = new Uint32Array(256).map((_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
const crc32 = b => { let c = ~0; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return ~c >>> 0; };

export class Zip {
  parts = []; dir = []; size = 0;
  async add(name, blob) {
    const data = new Uint8Array(await blob.arrayBuffer()), crc = crc32(data), n = new TextEncoder().encode(name);
    const d = new Date(), time = d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1, date = (d.getFullYear() - 1980) << 9 | (d.getMonth() + 1) << 5 | d.getDate();
    const common = v => { let o = 0; return (dv, at) => { o = at; for (const [x, s] of v) { s === 2 ? dv.setUint16(o, x, true) : dv.setUint32(o, x, true); o += s; } }; };
    const fields = [[20, 2], [0x800, 2], [0, 2], [time, 2], [date, 2], [crc, 4], [data.length, 4], [data.length, 4], [n.length, 2], [0, 2]];
    const local = new DataView(new ArrayBuffer(30)); local.setUint32(0, 0x04034b50, true); common(fields)(local, 4);
    const cen = new DataView(new ArrayBuffer(46)); cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); common(fields)(cen, 6); cen.setUint32(42, this.size, true);
    this.parts.push(local, n, blob); this.dir.push(cen, n);
    this.size += 30 + n.length + data.length;
  }
  finish() {
    const len = this.dir.reduce((s, p) => s + p.byteLength, 0), end = new DataView(new ArrayBuffer(22)), c = this.dir.length / 2;
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, c, true); end.setUint16(10, c, true); end.setUint32(12, len, true); end.setUint32(16, this.size, true);
    return new Blob([...this.parts, ...this.dir, end], { type: 'application/zip' });
  }
}
