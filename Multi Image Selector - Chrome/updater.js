// Sozin - X · Multi Image Selector — self-updater (same idea as Snippet Tool)
//   Each time the window opens it reads version.txt from the GitHub repo. If that version is newer, it asks to
//   update. "Update" downloads the new files, writes them into this extension's folder and restarts the extension.
//   version.txt: first line = version, any further lines = what's new
import { REPO, BRANCH, FOLDER, APP } from './config.js';

const ROOT = FOLDER ? FOLDER + '/' : '';
const webPath = p => (ROOT + p).split('/').map(encodeURIComponent).join('/');
const API = `https://api.github.com/repos/${REPO}/`;
const RAW = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/`;
const MINE = /^(?:manifest\.json|version\.txt|README\.md|LICENSE|[\w-]+\.(?:js|css|html)|icons\/[\w-]+\.png|ai\/[\w.-]+\.(?:js|mjs|wasm|txt|gz))$/;   // the only files an update may write
export const version = chrome.runtime.getManifest().version;

const newer = (a, b) => {
  if (!/^\d+(\.\d+){0,3}$/.test(a)) return false;
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 4; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};

async function grab(url, accept) {
  const r = await fetch(url, { cache: 'no-store', credentials: 'omit', headers: accept ? { Accept: accept } : {} });
  if (!r.ok) throw Object.assign(new Error('GitHub answered ' + r.status), { status: r.status });
  return r;
}

// What's in the extension's folder right now. It can be newer than what Chrome is running: files that were replaced
// by hand or by git only need a restart, not a download.
async function inFolder() {
  const get = async f => (await fetch(chrome.runtime.getURL(f), { cache: 'no-store' })).text();
  try {
    const v = JSON.parse(await get('manifest.json')).version;
    if (!newer(v, version)) return null;
    const [first, ...rest] = (await get('version.txt')).replace(/\r/g, '').split('\n').map(l => l.trim());
    return { state: 'new', version: v, notes: first === v ? rest.filter(Boolean) : [], ready: true };
  } catch { return null; }
}

// → { state: 'new', version, notes, ready } | { state: 'latest' } | { state: 'norepo' } | { state: 'offline' }
export async function check() {
  const here = await inFolder();
  let text;
  try { text = await (await grab(`${API}contents/${webPath('version.txt')}?ref=${BRANCH}`, 'application/vnd.github.raw')).text(); }
  catch {
    try { text = await (await grab(RAW + webPath('version.txt') + '?t=' + Date.now())).text(); }
    catch (e) { return here || { state: e.status === 404 ? 'norepo' : 'offline' }; }
  }
  const [first, ...rest] = text.replace(/\r/g, '').split('\n').map(l => l.trim());
  const v = first.replace(/^v/i, '');
  return newer(v, here ? here.version : version) ? { state: 'new', version: v, notes: rest.filter(Boolean) } : here || { state: 'latest' };
}

// Downloads every file of the new version and checks each against the fingerprint GitHub lists for it
async function download(want, progress, signal) {
  const tree = await (await grab(`${API}git/trees/${BRANCH}?recursive=1`)).json();
  const list = tree.tree.filter(f => f.type === 'blob' && f.path.startsWith(ROOT))
    .map(f => ({ ...f, path: f.path.slice(ROOT.length) })).filter(f => MINE.test(f.path));
  const total = list.reduce((s, f) => s + f.size, 0) || 1;
  let got = 0;
  const files = [];
  for (const f of list) {
    let data;
    for (const [url, accept] of [[`${API}git/blobs/${f.sha}`, 'application/vnd.github.raw'], [RAW + webPath(f.path) + '?t=' + Date.now()]]) {
      if (signal.aborted) throw new DOMException('', 'AbortError');
      try {
        const d = new Uint8Array(await (await grab(url, accept)).arrayBuffer());
        const head = new TextEncoder().encode(`blob ${d.length}\0`), all = new Uint8Array(head.length + d.length);
        all.set(head); all.set(d, head.length);
        const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-1', all))].map(x => x.toString(16).padStart(2, '0')).join('');
        if (sha === f.sha) { data = d; break; }
      } catch (e) { if (e.name === 'AbortError') throw e; }
    }
    if (!data) throw new Error(`${f.path} didn't download properly.`);
    files.push({ path: f.path, data });
    got += f.size; progress(Math.round(got / total * 100));
  }
  const man = files.find(f => f.path === 'manifest.json');
  if (!man) throw new Error('The update has no manifest.json.');
  if (JSON.parse(new TextDecoder().decode(man.data)).version !== want) throw new Error(`GitHub is still publishing version ${want}. Try again in a few minutes.`);
  return files.filter(f => f !== man).concat(man);   // manifest last
}

// ---------------- this extension's folder ----------------
const db = () => new Promise((ok, no) => {
  const r = indexedDB.open('sozin-mis', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
const kv = async (mode, fn) => { const d = await db(); return new Promise((ok, no) => { const q = fn(d.transaction('kv', mode).objectStore('kv')); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); }); };
const savedFolder = () => kv('readonly', s => s.get('folder')).catch(() => null);

async function put(dir, path, data) {
  const bits = path.split('/'), name = bits.pop();
  for (const b of bits) dir = await dir.getDirectoryHandle(b, { create: true });
  const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await w.write(data); await w.close();
}
async function read(dir, path) {
  try {
    const bits = path.split('/'), name = bits.pop();
    for (const b of bits) dir = await dir.getDirectoryHandle(b);
    return new Uint8Array(await (await (await dir.getFileHandle(name)).getFile()).arrayBuffer());
  } catch { return null; }
}

// Writes a small test file and reads it back through Chrome: only the folder Chrome really loaded can pass
async function isMine(dir) {
  const name = 'update-check.txt', token = crypto.randomUUID();
  try {
    if (!await read(dir, 'manifest.json')) return false;
    await put(dir, name, token);
    return await (await fetch(chrome.runtime.getURL(name), { cache: 'no-store' })).text() === token;
  } catch { return false; }
  finally { try { await dir.removeEntry(name); } catch { } }
}

async function install(dir, files) {
  const old = [];
  try {
    for (const f of files) { old.push({ path: f.path, data: await read(dir, f.path) }); await put(dir, f.path, f.data); }
  } catch (e) {
    for (const f of old) if (f.data) try { await put(dir, f.path, f.data); } catch { }   // put the old version back
    throw e;
  }
}

// ---------------- "Update available" window ----------------
export function ask(found, currentTab) {
  const dlg = document.querySelector('#update');
  if (dlg.open) return;
  const $ = s => dlg.querySelector(s);
  let state = 'ask', files = null, ctl = null;

  const view = (s, text) => {
    state = s;
    $('.msg').textContent = text;
    $('.msg').classList.toggle('bad', s === 'failed');
    $('.bar').hidden = s !== 'downloading' && s !== 'installing';
    $('.notes').hidden = s !== 'ask' || !found.notes.length;
    $('.yes').textContent = { ask: found.ready ? 'Restart' : 'Update', failed: 'Try again', folder: 'Choose folder' }[s] || 'Updating…';
    $('.yes').disabled = s === 'downloading' || s === 'installing';
    $('.no').textContent = s === 'downloading' ? 'Cancel' : 'Later';
    $('.no').disabled = s === 'installing';
  };
  const pct = p => { $('.bar i').style.width = p + '%'; if (state === 'downloading') $('.msg').textContent = `Downloading version ${found.version}…  ${p}%`; };
  const fail = e => { if (dlg.open) view('failed', `The update didn't install: ${e.message}  Try again, or later.`); };
  const needFolder = why => view('folder', (why || `Version ${found.version} is downloaded.`) + ' Choose the folder this extension is in (the one you picked with "Load unpacked"). You only do this once.');

  async function finish(dir) {
    view('installing', `Installing. ${APP} will restart in a moment.`); pct(100);
    await install(dir, files);
    await restart();
  }
  async function restart() {
    await chrome.storage.local.set({ justUpdated: { tab: currentTab() } });
    chrome.runtime.reload();
  }

  async function go() {
    try {
      if (found.ready) { view('installing', 'Restarting…'); return await restart(); }
      if (state === 'folder') {
        let dir;
        try { dir = await showDirectoryPicker({ id: 'sozin-mis', mode: 'readwrite' }); } catch (e) { if (e.name === 'AbortError') return; throw e; }
        if (!await isMine(dir)) return needFolder("That isn't this extension's folder.");
        await kv('readwrite', s => s.put(dir, 'folder')).catch(() => { });
        return await finish(dir);
      }
      // ask for folder access first, while Chrome still counts this as a click
      let dir = await savedFolder();
      if (dir && await dir.requestPermission({ mode: 'readwrite' }) !== 'granted') dir = null;
      if (!files) {
        ctl = new AbortController();
        view('downloading', ''); pct(0);
        files = await download(found.version, pct, ctl.signal);
      }
      if (!dlg.open) return;
      if (dir && await isMine(dir)) return await finish(dir);
      needFolder();
    } catch (e) { if (e.name !== 'AbortError') fail(e); }
  }

  $('ul').replaceChildren(...found.notes.slice(0, 6).map(n => Object.assign(document.createElement('li'), { textContent: n })));
  $('.yes').onclick = go;
  $('.no').onclick = $('.x').onclick = () => { if (state !== 'installing') dlg.close(); };
  dlg.oncancel = e => { if (state === 'installing') e.preventDefault(); };
  dlg.onclose = () => ctl?.abort();
  view('ask', (found.ready ? `Version ${found.version} is already in the extension's folder. Restart the extension to use it?` : `${APP} ${found.version} is ready. You have ${version}. Update now?`) + (currentTab() ? ' The window restarts afterwards, so download anything you want to keep first.' : ''));
  dlg.showModal();
}
