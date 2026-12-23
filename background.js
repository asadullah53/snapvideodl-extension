/* SnapVideoDL extension: service worker.
   Notes the video and audio files each tab loads (webRequest, observe only)
   plus the direct MP4 links content scripts find in the page's own data.
   Keeps them per tab in chrome.storage.session, which survives the worker
   going to sleep and is cleared when the browser closes. */
'use strict';
importScripts('lib/classify.js');
var C = self.SVDLClassify;

var MAX_PER_TAB = 80;
var MEDIA_FILTER = {
  urls: [
    '*://*.cdninstagram.com/*', '*://*.fbcdn.net/*', '*://*.twimg.com/*',
    '*://*.redd.it/*', '*://*.redditmedia.com/*', '*://*.tiktok.com/*', '*://*.tiktokcdn.com/*',
    '*://*.tiktokcdn-us.com/*', '*://*.sc-cdn.net/*', '*://*.pinimg.com/*', '*://*.licdn.com/*'
  ],
  types: ['media', 'xmlhttprequest', 'other']
};
var PAGE_FILTER = {
  urls: [
    '*://*.instagram.com/*', '*://*.facebook.com/*', '*://*.x.com/*', '*://x.com/*',
    '*://*.twitter.com/*', '*://*.reddit.com/*', '*://*.tiktok.com/*', '*://*.snapchat.com/*',
    '*://*.pinterest.com/*', '*://*.linkedin.com/*'
  ],
  types: ['main_frame']
};

function key(tabId) { return 'tab:' + tabId; }

// One write at a time per tab, so fast bursts of requests do not overwrite each other.
var chains = {};
function update(tabId, fn) {
  var k = key(tabId);
  chains[k] = (chains[k] || Promise.resolve()).then(function () {
    return chrome.storage.session.get(k).then(function (got) {
      var list = fn(got[k] || []);
      if (list === null) return chrome.storage.session.remove(k);
      var o = {}; o[k] = list.slice(-MAX_PER_TAB);
      return chrome.storage.session.set(o);
    });
  }).catch(function (e) { console.warn('SnapVideoDL storage', e); });
  return chains[k];
}

function addItems(tabId, items) {
  if (!items.length) return;
  update(tabId, function (list) {
    items.forEach(function (it) {
      var found = null;
      for (var i = 0; i < list.length; i++) if ((list[i].key || list[i].url) === (it.key || it.url)) { found = list[i]; break; }
      if (found) {
        Object.keys(it).forEach(function (k) { if (it[k] && !found[k]) found[k] = it[k]; });
        found.seen = it.seen;
        if (it.netSeen) found.netSeen = it.netSeen;
        if (it.ids && it.ids.length) found.ids = it.ids;
        if (it.group && it.groupStrong) found.group = it.group;
      } else {
        list.push(it);
      }
    });
    list.sort(function (a, b) { return a.seen - b.seen; });
    return list;
  });
}

function header(headers, name) {
  for (var i = 0; i < (headers || []).length; i++) {
    if (headers[i].name.toLowerCase() === name) return headers[i].value || '';
  }
  return '';
}

function sizeFrom(headers) {
  var cr = header(headers, 'content-range'); // bytes 0-999/123456
  var m = cr.match(/\/(\d+)\s*$/);
  if (m) return Number(m[1]);
  var cl = Number(header(headers, 'content-length'));
  return cl > 0 ? cl : 0;
}

chrome.webRequest.onHeadersReceived.addListener(function (d) {
  if (d.tabId < 0 || d.statusCode >= 400) return;
  var info = C.classify(d.url, header(d.responseHeaders, 'content-type'));
  if (!info) return;
  // A range request's Content-Length is the piece, not the file; only Content-Range tells the total.
  var size = sizeFrom(d.responseHeaders);
  var ranged = /bytestart=/.test(d.url) && !header(d.responseHeaders, 'content-range');
  if (size && !ranged && size < 2048) return; // too small to be a clip (probe or init piece only)
  info.size = ranged ? 0 : size;
  info.seen = Date.now();
  info.netSeen = info.seen;
  info.from = 'network';
  addItems(d.tabId, [info]);
}, MEDIA_FILTER, ['responseHeaders']);

// A new page in the tab: forget what the old page loaded.
chrome.webRequest.onBeforeRequest.addListener(function (d) {
  if (d.tabId >= 0 && d.frameId === 0) update(d.tabId, function () { return null; });
}, PAGE_FILTER);

chrome.tabs.onRemoved.addListener(function (tabId) {
  update(tabId, function () { return null; });
});

/* ---------------- Open the website with a link ----------------
   The popup asks for this on pages it cannot save itself.
   Once snapvideodl.com has loaded, the link goes into its box and the
   lookup starts, the same as pasting it and pressing Enter. */
var SITE_ORIGIN = 'https://snapvideodl.com';
var siteFills = {}; // website tab id -> video link to fill in

// Runs inside the snapvideodl.com page.
function fillSiteBox(videoUrl) {
  var tries = 0;
  (function attempt() {
    var input = document.getElementById('svdlUrl');
    if (!input) { if (++tries < 40) setTimeout(attempt, 250); return; }
    if (input.value.trim() === videoUrl) return; // the page read ?url= itself
    input.value = videoUrl;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
  })();
}

chrome.tabs.onUpdated.addListener(function (tabId, info) {
  if (info.status !== 'complete' || !siteFills[tabId]) return;
  var videoUrl = siteFills[tabId];
  delete siteFills[tabId];
  chrome.scripting.executeScript({ target: { tabId: tabId }, func: fillSiteBox, args: [videoUrl] })
    .catch(function () { /* the tab went elsewhere */ });
});
chrome.tabs.onRemoved.addListener(function (tabId) { delete siteFills[tabId]; });

// Update check. The extension is installed by hand from GitHub, so Chrome
// never updates it. Twice a day at most it asks GitHub for the latest release
// number (nothing about the user is sent) and, when there is a newer one,
// shows NEW on the icon and an update banner in the popup.
var RELEASES_API = 'https://api.github.com/repos/asadullah53/snapvideodl-extension/releases/latest';
var CHECK_EVERY = 12 * 60 * 60 * 1000;

function showUpdateBadge(latest) {
  var mine = chrome.runtime.getManifest().version;
  var on = !!latest && C.isNewer(latest, mine);
  chrome.action.setBadgeText({ text: on ? 'NEW' : '' });
  if (on) chrome.action.setBadgeBackgroundColor({ color: '#22c55e' });
  return on;
}

function checkUpdate(force) {
  return chrome.storage.local.get('update').then(function (got) {
    var u = got.update || {};
    if (!force && u.checkedAt && Date.now() - u.checkedAt < CHECK_EVERY) return u;
    return fetch(RELEASES_API, { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (rel) {
        var next = { checkedAt: Date.now(), latest: u.latest || '', zip: u.zip || '', notes: u.notes || '' };
        if (rel && C.parseVersion(rel.tag_name)) {
          next.latest = String(rel.tag_name).replace(/^v/, '');
          next.notes = String(rel.html_url || '');
          (rel.assets || []).forEach(function (a) {
            if (/\.zip$/i.test(a.name || '')) next.zip = String(a.browser_download_url || '');
          });
        }
        return chrome.storage.local.set({ update: next }).then(function () { return next; });
      })
      .catch(function () { return u; });
  }).then(function (u) {
    showUpdateBadge(u.latest);
    return u;
  });
}

chrome.runtime.onStartup.addListener(function () { checkUpdate(false); });
chrome.runtime.onInstalled.addListener(function () { checkUpdate(true); });
checkUpdate(false);

chrome.runtime.onMessage.addListener(function (msg, sender, reply) {
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'getUpdate') {
    if (sender.tab || sender.id !== chrome.runtime.id) return;
    checkUpdate(!!msg.force).then(function (u) {
      var mine = chrome.runtime.getManifest().version;
      reply({ mine: mine, latest: u.latest || '', zip: u.zip || '', notes: u.notes || '',
        newer: !!u.latest && C.isNewer(u.latest, mine) });
    });
    return true;
  }

  if (msg.type === 'openSite') {
    // Only from the popup, only to our own site, only for a web link.
    if (sender.tab || sender.id !== chrome.runtime.id) return;
    var page = String(msg.page || ''), videoUrl = String(msg.url || '');
    if (page.indexOf(SITE_ORIGIN + '/') !== 0 || !/^https?:\/\//i.test(videoUrl)) return;
    var opts = { url: page, active: true };
    if (typeof msg.tabId === 'number') opts.openerTabId = msg.tabId;
    chrome.tabs.create(opts).then(function (t) {
      siteFills[t.id] = videoUrl;
      reply({ ok: true });
    }, function () { reply({ ok: false }); });
    return true;
  }

  if (msg.type === 'pageMedia' && sender.tab && sender.tab.id >= 0 && Array.isArray(msg.items)) {
    var now = Date.now();
    var items = [];
    msg.items.forEach(function (raw) {
      var info = C.classify(String(raw.url), raw.contentType || '');
      if (!info) return;
      if (raw.audio) info.kind = 'audio';
      else if (raw.muxed && info.kind === 'video') info.kind = 'muxed'; // the page says it is a whole file
      info.width = info.width || Number(raw.width) || 0;
      info.height = info.height || Number(raw.height) || 0;
      info.bitrate = info.bitrate || Number(raw.bitrate) || 0;
      info.duration = info.duration || Number(raw.duration) || 0;
      if (raw.label) info.label = String(raw.label).slice(0, 8);
      if (raw.title) info.title = String(raw.title).slice(0, 140);
      if (raw.author) info.author = String(raw.author).slice(0, 60);
      if (typeof raw.thumb === 'string' && /^https:\/\//.test(raw.thumb)) info.thumb = raw.thumb.slice(0, 2000);
      if (Array.isArray(raw.ids)) info.ids = raw.ids.slice(0, 8).map(function (x) { return String(x).slice(0, 64); });
      // The page knows which post a link belongs to; that beats a guess from the file name,
      // but not a real media id (which also ties the link to the DASH tracks of the same clip).
      if (raw.hint && !info.groupById) { info.group = info.site + ':post:' + String(raw.hint).slice(0, 64); info.groupStrong = true; }
      info.seen = now;
      info.from = 'page';
      items.push(info);
    });
    addItems(sender.tab.id, items);
    return;
  }

  if (msg.type === 'getMedia' && typeof msg.tabId === 'number') {
    var k = key(msg.tabId);
    (chains[k] || Promise.resolve()).then(function () {
      return chrome.storage.session.get(k);
    }).then(function (got) { reply({ items: got[k] || [] }); });
    return true; // async reply
  }

  if (msg.type === 'clearMedia' && typeof msg.tabId === 'number') {
    update(msg.tabId, function () { return null; }).then(function () { reply({ ok: true }); });
    return true;
  }
});
