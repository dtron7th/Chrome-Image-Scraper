// Sozin - X · Multi Image Selector — toolbar button, scans, and the collector window

const PAGE = 'collector.html';

async function collectorTab() {
  const found = await chrome.runtime.getContexts({ contextTypes: ['TAB'] });
  return found.find(c => (c.documentUrl || '').startsWith(chrome.runtime.getURL(PAGE))) || null;
}

async function openCollector(params) {
  const open = await collectorTab();
  if (open) {
    await chrome.windows.update(open.windowId, { focused: true });
    chrome.runtime.sendMessage({ type: 'load', ...params }).catch(() => {});
    return;
  }
  // fills the screen unless you last used it as a normal window
  const { filled = true } = await chrome.storage.local.get('filled');
  await chrome.windows.create({
    url: PAGE + '?' + new URLSearchParams(params), type: 'popup', state: filled ? 'fullscreen' : 'maximized', focused: true
  });
}

async function scan(tabId) {
  try {
    // hook.js runs in the page itself, so it can see the results Google and Flickr load while scrolling
    await chrome.scripting.executeScript({ target: { tabId }, files: ['hook.js'], world: 'MAIN' });
    await chrome.scripting.executeScript({ target: { tabId }, files: ['scan.js'] });
  } catch (e) {
    // chrome:// pages, the Web Store and the like can't be scanned
    await openCollector({ error: 'blocked' });
  }
}

chrome.action.onClicked.addListener(tab => scan(tab.id));

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  if (msg.type === 'scan-done') openCollector({ tab: sender.tab.id });
  if (msg.type === 'scan-cancelled') collectorTab().then(c => {
    if (!c) return;
    chrome.windows.update(c.windowId, { focused: true });
    chrome.runtime.sendMessage({ type: 'cancelled' }).catch(() => {});
  });
  if (msg.type === 'collect-more') {
    // the page has to be in front while it scrolls: Chrome pauses loading in covered windows
    (async () => {
      try {
        const tab = await chrome.tabs.update(msg.tab, { active: true });
        await chrome.windows.update(tab.windowId, { focused: true });
        reply({ ok: true });
        await scan(msg.tab);
      } catch (e) { reply({ ok: false }); }
    })();
    return true;
  }
});

// After a self-update the extension restarts; open the window again to say so
chrome.runtime.onInstalled.addListener(async () => {
  const { justUpdated } = await chrome.storage.local.get('justUpdated');
  if (!justUpdated) return;
  await chrome.storage.local.remove('justUpdated');
  const params = { updated: chrome.runtime.getManifest().version };
  if (justUpdated.tab) params.tab = justUpdated.tab;
  openCollector(params);
});
