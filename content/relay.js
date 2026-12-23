/* SnapVideoDL extension: content script (isolated world).
   Passes media links found by page-hook.js to the service worker, and
   re-scans the page when the popup opens. */
(function () {
  'use strict';
  window.addEventListener('message', function (e) {
    if (e.source !== window || !e.data || e.data.type !== '__svdl_media__' || !Array.isArray(e.data.items)) return;
    var items = e.data.items.slice(0, 200).filter(function (x) { return x && typeof x.url === 'string'; });
    if (!items.length) return;
    try {
      chrome.runtime.sendMessage({ type: 'pageMedia', items: items, pageTitle: document.title });
    } catch (err) { /* extension was reloaded; the page needs a refresh */ }
  });

  chrome.runtime.onMessage.addListener(function (msg) {
    if (msg && msg.type === 'rescan') window.postMessage({ type: '__svdl_rescan__' }, location.origin);
  });
})();
