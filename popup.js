/* SnapVideoDL popup: the video in the open tab, one row per quality. */
(function () {
  'use strict';
  var C = window.SVDLClassify;
  var SITE = 'https://snapvideodl.com';
  // The website's page for each platform, used when the extension finds nothing.
  // Instagram is left out: the server cannot fetch Instagram.
  var SITE_PAGE = {
    facebook: '/facebook-video-downloader/',
    x: '/twitter-video-downloader/',
    reddit: '/reddit-video-downloader/',
    tiktok: '/tiktok-video-downloader/',
    pinterest: '/pinterest-video-downloader/',
    linkedin: '/linkedin-video-downloader/'
  };
  var MAX_OTHERS = 15;

  var main = document.getElementById('main');
  var tab = null;

  /* ---------- small helpers ---------- */
  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') e.textContent = attrs[k];
      else if (k === 'class') e.className = attrs[k];
      else e.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  function svg(path, size) {
    var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 16 16'); s.setAttribute('width', size || 14); s.setAttribute('height', size || 14);
    s.setAttribute('aria-hidden', 'true');
    var p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', path); p.setAttribute('fill', 'none'); p.setAttribute('stroke', 'currentColor');
    p.setAttribute('stroke-width', '1.6'); p.setAttribute('stroke-linecap', 'round'); p.setAttribute('stroke-linejoin', 'round');
    s.appendChild(p);
    return s;
  }
  var ICON_DOWN = 'M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10';
  var ICON_CHECK = 'M3.5 8.5 6.5 11.5 12.5 4.5';
  var ICON_PLAY = 'M5.5 3.5v9l7-4.5z';

  function fmtSize(b) {
    if (!b) return '';
    if (b >= 1073741824) return (b / 1073741824).toFixed(2) + ' GB';
    if (b >= 1048576) return (b / 1048576).toFixed(1) + ' MB';
    return Math.max(1, Math.round(b / 1024)) + ' KB';
  }
  function fmtDur(s) {
    s = Math.round(s || 0);
    if (!s) return '';
    var h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), r = s % 60;
    return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (r < 10 ? '0' : '') + r;
  }
  function extOf(url, fallback) {
    var m = String(url).split('?')[0].match(/\.([a-z0-9]{2,4})$/i);
    return m && /^(mp4|m4v|webm|mov|m4a|mp3|aac|ogg|opus)$/i.test(m[1]) ? m[1].toLowerCase() : fallback;
  }
  function cleanTabTitle(t) {
    return String(t || '').replace(/^\(\d+\)\s*/, '')
      .replace(/\s*[|•·–-]\s*(Instagram|Facebook|X|Reddit|TikTok|Snapchat|Pinterest|LinkedIn)\s*$/i, '').trim();
  }
  function clipTitle(clip, isCurrent) {
    if (clip.title) return clip.title;
    var t = isCurrent ? cleanTabTitle(tab && tab.title) : '';
    if (t && !/^(instagram|facebook|x|reddit|tiktok)$/i.test(t)) return t;
    return clip.siteName + ' video';
  }
  function fileBase(clip, isCurrent) {
    var who = clip.author ? clip.author.replace(/^@/, '') + ' - ' : '';
    return C.safeFileName(who + clipTitle(clip, isCurrent), 'video');
  }
  function siteLink(siteId, url) {
    return SITE + (SITE_PAGE[siteId] || '/') + '?url=' + encodeURIComponent(url);
  }
  // A button that opens the website with this tab's link. The service worker
  // puts the link in the site's box and starts the lookup once the page has
  // loaded, so it works even where the site itself does not read ?url=.
  function siteButton(siteId, cls, text) {
    var a = el('a', { class: cls, href: siteLink(siteId, tab.url), target: '_blank', rel: 'noopener', text: text });
    a.addEventListener('click', function (e) {
      e.preventDefault();
      chrome.runtime.sendMessage({ type: 'openSite', page: siteLink(siteId, tab.url), url: tab.url, tabId: tab.id }, function () {
        void chrome.runtime.lastError;
        window.close();
      });
    });
    return a;
  }

  /* ---------- actions ---------- */
  function setDone(btn, text) {
    btn.textContent = '';
    btn.classList.remove('primary');
    btn.classList.add('done');
    btn.appendChild(svg(ICON_CHECK));
    btn.appendChild(document.createTextNode(text));
  }

  function download(url, filename, btn) {
    btn.disabled = true;
    btn.textContent = 'Saving…';
    chrome.downloads.download({ url: url, filename: filename, conflictAction: 'uniquify' }, function () {
      if (chrome.runtime.lastError) {
        btn.disabled = false;
        btn.textContent = 'Retry';
        return;
      }
      setDone(btn, 'Saved');
    });
  }

  function openJoin(video, audio, filename, btn) {
    btn.disabled = true;
    btn.textContent = 'Opening…';
    var id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    var o = {};
    o['job:' + id] = { video: video.url, audio: audio.url, filename: filename, size: (video.size || 0) + (audio.size || 0) };
    chrome.storage.session.set(o).then(function () {
      chrome.tabs.create({ url: chrome.runtime.getURL('merge.html#' + id) });
      setDone(btn, 'Opened');
    });
  }

  function runOption(clip, opt, isCurrent, btn) {
    var base = fileBase(clip, isCurrent);
    var q = opt.q === 'Audio' ? 'audio' : opt.q;
    if (opt.kind === 'file') download(opt.file.url, base + ' ' + q + '.' + extOf(opt.file.url, 'mp4'), btn);
    else if (opt.kind === 'join') openJoin(opt.video, opt.audio, base + ' ' + q + '.mp4', btn);
    else if (opt.kind === 'video') download(opt.video.url, base + ' ' + q + ' (no sound).' + extOf(opt.video.url, 'mp4'), btn);
    else download(opt.audio.url, base + ' audio.' + extOf(opt.audio.url, 'm4a'), btn);
  }

  /* ---------- views ---------- */
  function thumbBox(clip, cls) {
    var box = el('div', { class: 'thumb' + (cls ? ' ' + cls : '') });
    if (clip.thumb) box.style.backgroundImage = 'url("' + clip.thumb.replace(/"/g, '%22') + '")';
    else box.appendChild(el('span', { class: 'ph' }, [svg(ICON_PLAY, 18)]));
    var d = fmtDur(clip.duration || pickAny(clip, 'duration'));
    if (d) box.appendChild(el('span', { class: 'len', text: d }));
    return box;
  }
  function pickAny(clip, k) {
    var all = clip.muxed.concat(clip.video, clip.audio);
    for (var i = 0; i < all.length; i++) if (all[i][k]) return all[i][k];
    return 0;
  }

  function optionDetail(opt) {
    var parts = [];
    if (opt.kind === 'audio') parts.push('M4A');
    else parts.push('MP4');
    if (opt.kind === 'video') parts.push('no sound');
    var size = fmtSize(opt.size);
    if (size) parts.push(size);
    return parts.join(' · ');
  }

  function currentView(clip) {
    var opts = C.clipOptions(clip);
    var vertical = (function () {
      var v = clip.muxed[0] || clip.video[0];
      return v && v.height > v.width && v.width > 0;
    })();
    var head = el('div', { class: 'clip' }, [
      thumbBox(clip, vertical ? 'tall' : ''),
      el('div', {}, [
        el('p', { class: 'title', text: clipTitle(clip, true), title: clipTitle(clip, true) }),
        el('div', { class: 'by', text: [clip.author, clip.siteName].filter(Boolean).join(' · ') })
      ])
    ]);
    var list = el('div', { class: 'rows', role: 'list' });
    var firstVideo = true;
    opts.forEach(function (opt) {
      var btn = el('button', { class: 'save', type: 'button' }, [svg(ICON_DOWN), 'Save']);
      if (firstVideo && opt.kind !== 'audio') { btn.classList.add('primary'); firstVideo = false; }
      btn.addEventListener('click', function () { runOption(clip, opt, true, btn); });
      list.appendChild(el('div', { class: 'row', role: 'listitem' }, [
        el('span', { class: 'q', text: opt.q }),
        el('span', { class: 'detail', text: optionDetail(opt) }),
        btn
      ]));
    });
    var frag = document.createDocumentFragment();
    frag.appendChild(head);
    frag.appendChild(list);
    if (opts.some(function (o) { return o.kind === 'join'; })) {
      frag.appendChild(el('p', { class: 'note', text: 'This site streams picture and sound separately. SnapVideoDL joins them into one MP4 on your computer.' }));
    }
    if (opts.length && opts.every(function (o) { return o.kind === 'video' || o.kind === 'audio'; }) && !opts.some(function (o) { return o.kind === 'audio'; })) {
      frag.appendChild(el('p', { class: 'note warn', text: 'Only the picture has loaded so far. Unmute and play the video for a few seconds, then click the refresh button above.' }));
    }
    return frag;
  }

  function othersView(others) {
    var d = el('details', {});
    d.appendChild(el('summary', { text: 'More videos on this page (' + others.length + ')' }));
    others.slice(0, MAX_OTHERS).forEach(function (clip) {
      var opt = C.clipOptions(clip).filter(function (o) { return o.kind !== 'audio'; })[0];
      if (!opt) return;
      var btn = el('button', { class: 'save', type: 'button', title: 'Save ' + opt.q }, [svg(ICON_DOWN), opt.q]);
      btn.addEventListener('click', function () { runOption(clip, opt, false, btn); });
      d.appendChild(el('div', { class: 'mini' }, [
        thumbBox(clip),
        el('div', {}, [
          el('div', { class: 't', text: clipTitle(clip, false), title: clipTitle(clip, false) }),
          el('div', { class: 'd', text: [clip.author, fmtDur(clip.duration || pickAny(clip, 'duration'))].filter(Boolean).join(' · ') })
        ]),
        btn
      ]));
    });
    return d;
  }

  function render(items, site) {
    main.textContent = '';
    var clips = C.groupClips(items).filter(function (c) { return c.muxed.length || c.video.length; });
    if (!clips.length) { renderEmpty(site); return; }
    var pick = C.pickCurrent(clips, tab.url);
    main.appendChild(currentView(pick.current));
    if (pick.others.length) main.appendChild(othersView(pick.others));
    else main.appendChild(el('div', { class: 'spacer' }));
  }

  function renderEmpty(site) {
    main.appendChild(el('div', { class: 'empty' }, [
      el('p', { text: 'No video found on this page yet.' }),
      el('ol', {}, [
        el('li', { text: 'Open the post or video itself.' }),
        el('li', { text: 'Play it for a few seconds.' }),
        el('li', { text: 'Click the refresh button above.' })
      ])
    ]));
    if (site && SITE_PAGE[site.id]) {
      main.appendChild(siteButton(site.id, 'wide plain', 'Try this link on snapvideodl.com'));
    }
  }

  // Any other web page: the website downloads from 1000+ sites. The button
  // opens it with this page's link already in the box.
  function renderWebsite() {
    main.textContent = '';
    var host = '';
    try { host = new URL(tab.url).hostname.replace(/^(www|m)\./, ''); } catch (e) { /* ignore */ }
    // Drop a trailing " - Sitename" that matches the page's own host.
    var label = host.split('.')[0].replace(/[^\w]/g, '');
    var title = (cleanTabTitle(tab.title) || '').replace(new RegExp('\\s*[|\u2022\u00b7\u2013-]\\s*' + label + '\\s*$', 'i'), '').trim() || 'This page';
    main.appendChild(el('div', { class: 'clip' }, [
      thumbBox({ thumb: '', muxed: [], video: [], audio: [], duration: 0 }),
      el('div', {}, [el('p', { class: 'title', text: title }), el('div', { class: 'by', text: host })])
    ]));
    main.appendChild(siteButton('', 'wide primary', 'Download on snapvideodl.com'));
    main.appendChild(el('p', { class: 'note', text: 'Opens snapvideodl.com with this page\'s link and starts fetching it. Choose MP4 or MP3 and the quality there.' }));
    main.appendChild(el('div', { class: 'spacer' }));
  }

  function renderProtected(site) {
    main.textContent = '';
    main.appendChild(el('div', { class: 'empty' }, [
      el('p', { text: site.name + ' videos are copy-protected (DRM), so SnapVideoDL cannot save them.' }),
      el('p', { class: 'quiet', text: 'If the owner allows downloads, use the Download button under the video on ' + site.name + '.' })
    ]));
  }

  function renderUnsupported() {
    main.textContent = '';
    main.appendChild(el('div', { class: 'empty' }, [
      el('p', { text: 'Open a video on ' + C.SITES.filter(function (s) { return !s.protected; }).map(function (s) { return s.name; }).join(', ') + ', play it, then click SnapVideoDL.' }),
      el('p', { class: 'quiet', text: 'For other sites, open the video page and click SnapVideoDL again.' })
    ]));
    main.appendChild(el('a', { class: 'wide plain', href: SITE + '/', target: '_blank', rel: 'noopener', text: 'Open snapvideodl.com' }));
  }

  /* ---------- start ---------- */
  var GUIDE = 'https://github.com/asadullah53/snapvideodl-extension#update-to-a-new-version';
  var LATEST_ZIP = 'https://github.com/asadullah53/snapvideodl-extension/releases/latest/download/snapvideodl-extension.zip';

  function showUpdate(u) {
    var box = document.getElementById('update');
    if (!box || !u || !u.newer) return;
    box.textContent = '';
    box.appendChild(el('p', { text: 'New version ' + u.latest + ' is ready (you have ' + u.mine + ').' }));
    var dl = el('a', { class: 'save primary', href: u.zip || LATEST_ZIP, target: '_blank', rel: 'noopener', text: 'Download update' });
    var how = el('a', { class: 'how', href: GUIDE, target: '_blank', rel: 'noopener', text: 'How to update' });
    box.appendChild(el('div', { class: 'update-row' }, [dl, how]));
    box.hidden = false;
  }

  function checkForUpdate() {
    try {
      chrome.runtime.sendMessage({ type: 'getUpdate' }, function (u) {
        void chrome.runtime.lastError;
        showUpdate(u);
      });
    } catch (e) { /* ignore */ }
  }

  function load() {
    // popup.html?tab=<id> shows another tab's videos (used by the tests).
    var forced = Number(new URLSearchParams(location.search).get('tab'));
    var query = forced ? function (cb) { chrome.tabs.get(forced, function (t) { cb(t ? [t] : []); }); }
      : function (cb) { chrome.tabs.query({ active: true, currentWindow: true }, cb); };
    query(function (tabs) {
      tab = tabs && tabs[0];
      if (!tab || !tab.url || !/^https?:/.test(tab.url)) { renderUnsupported(); return; }
      try { document.getElementById('host').textContent = new URL(tab.url).hostname.replace(/^www\./, ''); } catch (e) { /* ignore */ }
      var site = C.siteOf(tab.url);
      if (!site) { renderWebsite(); return; }
      if (site.protected) { renderProtected(site); return; }
      chrome.tabs.sendMessage(tab.id, { type: 'rescan' }, function () { void chrome.runtime.lastError; });
      setTimeout(function () {
        chrome.runtime.sendMessage({ type: 'getMedia', tabId: tab.id }, function (res) {
          render((res && res.items) || [], site);
        });
      }, 350);
    });
  }

  checkForUpdate();

  document.getElementById('refresh').addEventListener('click', function () {
    main.textContent = '';
    main.appendChild(el('p', { class: 'quiet pad', text: 'Looking for videos…' }));
    load();
  });
  load();
})();
