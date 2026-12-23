/* SnapVideoDL extension: runs in the page's own JavaScript world (MAIN).
   It reads the JSON the site already loads for itself (Instagram, Facebook,
   X, Reddit) and picks out direct links to whole MP4 files: those
   carry sound, so they need no merging. It only reads; it never changes a
   response, never sends anything anywhere except to our own content script
   in the same tab (window.postMessage). */
(function () {
  'use strict';
  if (window.__svdlHooked) return;
  window.__svdlHooked = true;

  var TAG = '__svdl_media__';
  var MAX_TEXT = 8 * 1024 * 1024;
  var URL_KEYS = ['url', 'src', 'playable_url', 'playable_url_quality_hd', 'browser_native_hd_url',
    'browser_native_sd_url', 'hd_src', 'sd_src', 'video_url', 'download_url', 'progressive_url',
    'playAddr', 'downloadAddr', 'contentUrl', 'mediaUrl'];
  // (Not Reddit's "fallback_url": that is a picture-only DASH file.)
  var ID_KEYS = ['code', 'shortcode', 'pk', 'media_key', 'id_str', 'video_id', 'id'];
  var MEDIA_HOST = /(^|\.)(cdninstagram\.com|fbcdn\.net|twimg\.com|redd\.it|redditmedia\.com|tiktok\.com|tiktokcdn\.com|tiktokcdn-us\.com|sc-cdn\.net|pinimg\.com|licdn\.com)$/i;
  var MEDIA_PATH = /\.(mp4|m4v|webm|mov|m4a|mp3)$/i;
  // Whole files some CDNs serve without an extension (TikTok, Snapchat, LinkedIn).
  var MEDIA_PATH_NOEXT = /\/video\/tos\/|^\/[dou]\/[\w-]{8,}|\/playlist\/vid\//;

  var NO_CTX = { ids: [], title: '', author: '', thumb: '' };
  var sent = {};
  var queue = [];
  var timer = null;

  function flush() {
    timer = null;
    if (!queue.length) return;
    window.postMessage({ type: TAG, items: queue.splice(0, queue.length) }, location.origin);
  }

  function push(item) {
    var old = sent[item.url];
    // A later copy of the same link is only worth sending if it knows more (the post id, a caption).
    if (old && !((item.ids.length && !old.ids.length) || (item.title && !old.title))) return;
    sent[item.url] = item;
    queue.push(item);
    if (!timer) timer = setTimeout(flush, 300);
  }

  function mediaUrl(s) {
    if (typeof s !== 'string' || s.length < 12 || s.length > 4096) return null;
    if (s.indexOf('http') !== 0) return null;
    try {
      var u = new URL(s);
      if (!MEDIA_HOST.test(u.hostname)) return null;
      if (/\.m3u8|\.mpd/.test(u.pathname)) return null;
      if (!MEDIA_PATH.test(u.pathname) && !MEDIA_PATH_NOEXT.test(u.pathname)) return null;
      return u.toString();
    } catch (e) { return null; }
  }

  function n(v) { v = Number(v); return isFinite(v) && v > 0 ? Math.round(v) : 0; }

  function text(v) {
    if (typeof v === 'string') return v;
    if (v && typeof v === 'object' && typeof v.text === 'string') return v.text;
    return '';
  }
  function httpsUrl(v) { return typeof v === 'string' && /^https:\/\/[^\s"]{10,2000}$/.test(v) ? v : ''; }

  // Picture shown before the video plays: lets the popup show which clip is which.
  function thumbOf(o) {
    var c = o.image_versions2 && o.image_versions2.candidates;
    if (Array.isArray(c) && c[0]) return httpsUrl(c[0].url);                       // Instagram
    if (o.preferred_thumbnail && o.preferred_thumbnail.image) return httpsUrl(o.preferred_thumbnail.image.uri); // Facebook
    return httpsUrl(o.media_url_https) || httpsUrl(o.thumbnail_url) || httpsUrl(o.thumbnailUrl) || httpsUrl(o.display_url);
  }

  function authorOf(o) {
    if (o.owner && typeof o.owner.name === 'string') return o.owner.name;          // Facebook
    if (o.user && typeof o.user.username === 'string') return '@' + o.user.username; // Instagram
    if (o.owner && typeof o.owner.username === 'string') return '@' + o.owner.username;
    if (o.legacy && typeof o.legacy.screen_name === 'string') return '@' + o.legacy.screen_name; // X
    if (o.core && o.core.screen_name) return '@' + o.core.screen_name;
    return '';
  }

  function idOf(o) {
    for (var i = 0; i < ID_KEYS.length; i++) {
      var v = o[ID_KEYS[i]];
      if ((typeof v === 'string' && v.length > 3 && v.length < 64) || (typeof v === 'number' && v > 999)) return String(v);
    }
    return '';
  }

  function addFrom(o, key, ctx, extra) {
    var u = mediaUrl(o[key]);
    if (!u) return;
    var w = n(o.width || o.original_width || (o.dimensions && o.dimensions.width));
    var h = n(o.height || o.original_height || (o.dimensions && o.dimensions.height));
    var label = '';
    if (key === 'browser_native_hd_url' || key === 'playable_url_quality_hd' || key === 'hd_src') label = 'HD';
    if (key === 'browser_native_sd_url' || key === 'sd_src') label = 'SD';
    // Facebook: progressive_urls [{progressive_url, metadata: {quality: 'HD' | 'SD'}}]
    if (o.metadata && /^(HD|SD)$/.test(o.metadata.quality)) label = o.metadata.quality;
    var ct = o.content_type || o.mime || o.mimeType || o.type;
    ct = typeof ct === 'string' && ct.indexOf('/') > 0 ? ct : '';
    push({
      url: u, width: w, height: h, bitrate: n(o.bitrate || o.bandwidth), label: label,
      hint: ctx.ids[0] || '', ids: ctx.ids.slice(0, 6), title: ctx.title || '', author: ctx.author || '',
      thumb: ctx.thumb || '', audio: /^audio\//.test(ct) || /audio/i.test(key),
      contentType: ct, duration: n(extra && extra.duration),
      muxed: !!(extra && extra.muxed) || key !== 'url'
    });
  }

  // Walk any JSON value. ctx carries the ids of the post and media around it (nearest
  // first), the caption, the author and a thumbnail, so the popup can tell clips apart
  // and pick the one in the address bar.
  function walk(v, ctx, depth) {
    if (!v || typeof v !== 'object' || depth > 400) return;
    if (Array.isArray(v)) { for (var i = 0; i < v.length; i++) walk(v[i], ctx, depth + 1); return; }

    var id = idOf(v);
    var cap = text(v.caption) || text(v.title) || (v['@type'] === 'VideoObject' ? text(v.name) : '') || (typeof v.full_text === 'string' ? v.full_text : '') ||
      text(v.message) || text(v.savable_description) || text(v.grid_title) || text(v.desc);
    if (cap && (cap.trim().length < 4 || /^(ok|success|error|null|true|false)$/i.test(cap.trim()))) cap = ''; // API status words
    var who = authorOf(v);
    var pic = thumbOf(v);
    if (id || cap || who || pic) {
      var ids = ctx.ids;
      if (id && ids.indexOf(id) === -1) ids = [id].concat(ids).slice(0, 8);
      if (typeof v.id_str === 'string' && ids.indexOf(v.id_str) === -1) ids = ids.concat([v.id_str]); // X tweet id
      ctx = {
        ids: ids,
        title: cap ? cap.replace(/\s+/g, ' ').trim().slice(0, 140) : ctx.title,
        author: who || ctx.author,
        thumb: pic || ctx.thumb
      };
    }

    // Instagram: video_versions [{url, width, height}] are whole MP4s with sound.
    if (Array.isArray(v.video_versions)) {
      v.video_versions.forEach(function (x) { if (x) addFrom(x, 'url', ctx, { duration: v.video_duration, muxed: true }); });
    }
    // X: video_info.variants [{content_type: 'video/mp4', bitrate, url}].
    if (v.video_info && Array.isArray(v.video_info.variants)) {
      var dur = v.video_info.duration_millis ? v.video_info.duration_millis / 1000 : 0;
      v.video_info.variants.forEach(function (x) {
        if (x && /mp4/.test(x.content_type || '')) addFrom(x, 'url', ctx, { duration: dur, muxed: true });
      });
    }
    // TikTok: bitrateInfo [{Bitrate, PlayAddr: {UrlList: [...], Width, Height}}]
    if (Array.isArray(v.bitrateInfo)) {
      v.bitrateInfo.forEach(function (b) {
        var pa = b && b.PlayAddr;
        if (pa && Array.isArray(pa.UrlList) && pa.UrlList[0]) {
          addFrom({ url: pa.UrlList[0], width: pa.Width, height: pa.Height, bitrate: b.Bitrate }, 'url', ctx, { duration: v.duration, muxed: true });
        }
      });
    }
    // LinkedIn: progressiveStreams [{streamingLocations: [{url}], width, height, bitRate}]
    if (Array.isArray(v.progressiveStreams)) {
      v.progressiveStreams.forEach(function (p) {
        var loc = p && Array.isArray(p.streamingLocations) && p.streamingLocations[0];
        if (loc) addFrom({ url: loc.url, width: p.width, height: p.height, bitrate: p.bitRate }, 'url', ctx, { duration: v.duration / 1000, muxed: true });
      });
    }
    // Pinterest: video_list {V_720P: {url, width, height, duration}, V_HLSV4: {...m3u8}}
    if (v.video_list && typeof v.video_list === 'object' && !Array.isArray(v.video_list)) {
      Object.keys(v.video_list).forEach(function (k) {
        var x = v.video_list[k];
        if (x && typeof x.url === 'string') addFrom(x, 'url', ctx, { duration: x.duration / 1000, muxed: true });
      });
    }
    for (var k = 0; k < URL_KEYS.length; k++) {
      if (typeof v[URL_KEYS[k]] === 'string') addFrom(v, URL_KEYS[k], ctx, { duration: v.duration || v.playable_duration_in_ms / 1000 });
    }
    for (var key in v) {
      if (Object.prototype.hasOwnProperty.call(v, key) && v[key] && typeof v[key] === 'object') walk(v[key], ctx, depth + 1);
    }
  }

  function scanText(text) {
    if (typeof text !== 'string' || text.length < 20 || text.length > MAX_TEXT) return;
    if (!/mp4/.test(text)) return;
    var t = text.replace(/^\s*for\s*\(;;\);/, '');
    // Some answers are several JSON documents, one per line.
    var docs = /^\s*[[{]/.test(t) ? [t] : [];
    if (t.indexOf('\n{') !== -1) docs = t.split('\n');
    docs.forEach(function (d) {
      d = d.trim();
      if (!d || (d[0] !== '{' && d[0] !== '[')) return;
      try { walk(JSON.parse(d), NO_CTX, 0); } catch (e) { /* not JSON */ }
    });
  }

  // fetch(): read a copy of JSON answers.
  var origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function () {
      var p = origFetch.apply(this, arguments);
      p.then(function (res) {
        try {
          var ct = res.headers.get('content-type') || '';
          if (/json|javascript|text\/plain|text\/html/.test(ct)) res.clone().text().then(scanText, function () {});
        } catch (e) { /* ignore */ }
      }, function () {});
      return p;
    };
  }

  // XMLHttpRequest: read text answers once they have loaded.
  var XHR = window.XMLHttpRequest;
  if (XHR && XHR.prototype) {
    var origSend = XHR.prototype.send;
    XHR.prototype.send = function () {
      try {
        this.addEventListener('load', function () {
          try {
            if (this.responseType === '' || this.responseType === 'text') scanText(this.responseText);
            else if (this.responseType === 'json') walk(this.response, NO_CTX, 0);
          } catch (e) { /* ignore */ }
        });
      } catch (e) { /* ignore */ }
      return origSend.apply(this, arguments);
    };
  }

  // Data already in the HTML (server-rendered JSON, Reddit player attributes).
  function scanDocument() {
    try {
      var scripts = document.querySelectorAll('script[type="application/json"], script[type="application/ld+json"]');
      for (var i = 0; i < scripts.length; i++) scanText(scripts[i].textContent);
      var players = document.querySelectorAll('[packaged-media-json]');
      for (var j = 0; j < players.length; j++) {
        var ctx = { ids: [players[j].getAttribute('post-id') || ''].filter(Boolean), title: players[j].getAttribute('post-title') || '', author: '', thumb: httpsUrl(players[j].getAttribute('poster')) };
        try { walk(JSON.parse(players[j].getAttribute('packaged-media-json')), ctx, 0); } catch (e) { /* ignore */ }
      }
    } catch (e) { /* ignore */ }
  }

  // Plain <video src="https://..."> players (Snapchat): the file the user is watching.
  function scanVideos() {
    var meta = function (n) { var m = document.querySelector('meta[property="' + n + '"], meta[name="' + n + '"]'); return m ? m.getAttribute('content') || '' : ''; };
    var vids = document.querySelectorAll('video');
    for (var i = 0; i < vids.length; i++) {
      var src = vids[i].currentSrc || vids[i].getAttribute('src') || '';
      if (!/^https:/.test(src)) continue; // blob: players are covered by the network side
      var u = mediaUrl(src);
      if (!u) continue;
      push({
        url: u, width: vids[i].videoWidth || 0, height: vids[i].videoHeight || 0, bitrate: 0, label: '',
        hint: '', ids: [], title: (meta('og:title') || meta('twitter:title') || document.title || '').slice(0, 140),
        author: '', thumb: httpsUrl(vids[i].poster) || httpsUrl(meta('og:image')), audio: false, contentType: '',
        duration: isFinite(vids[i].duration) ? Math.round(vids[i].duration) : 0, muxed: true
      });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scanDocument);
  else scanDocument();
  window.addEventListener('load', scanDocument);
  // Videos start later than the page: look when one starts playing.
  document.addEventListener('playing', function () { setTimeout(scanVideos, 200); }, true);
  // Single-page sites swap content without reloading: look again on request.
  window.addEventListener('message', function (e) {
    if (e.source === window && e.data && e.data.type === '__svdl_rescan__') { scanDocument(); scanVideos(); }
  });
})();
