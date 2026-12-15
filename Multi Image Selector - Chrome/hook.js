// Runs inside the page during a scan. Google Images and Flickr fetch more results while scrolling, and those
// replies hold the full-size links; this passes them to scan.js and takes itself out when the scan ends.
(() => {
  if (window.__sozinHook || !/(^|\.)(google\.[a-z.]+|flickr\.com)$/.test(location.hostname)) return;
  window.__sozinHook = true;
  const pass = t => {
    if (typeof t === 'string' && /encrypted-tbn|staticflickr/.test(t))
      document.dispatchEvent(new CustomEvent('sozin-mis-net', { detail: t }));
  };
  const send = XMLHttpRequest.prototype.send, fetch0 = window.fetch;
  let on = true;
  const mySend = function () {
    if (on) this.addEventListener('load', () => {
      try {
        if (this.responseType === '' || this.responseType === 'text') pass(this.responseText);
        else if (this.responseType === 'json') pass(JSON.stringify(this.response));
      } catch (e) { }
    });
    return send.apply(this, arguments);
  };
  const myFetch = function () {
    const p = fetch0.apply(this, arguments);
    if (on) p.then(r => r.clone().text()).then(pass).catch(() => { });
    return p;
  };
  XMLHttpRequest.prototype.send = mySend;
  window.fetch = myFetch;
  document.addEventListener('sozin-mis-stop', () => {
    on = false;
    if (XMLHttpRequest.prototype.send === mySend) XMLHttpRequest.prototype.send = send;
    if (window.fetch === myFetch) window.fetch = fetch0;
    window.__sozinHook = false;
  }, { once: true });
})();
