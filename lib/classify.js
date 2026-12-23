/* SnapVideoDL extension: decide what a media URL is.
   Shared by the service worker (importScripts) and the Node tests (require).
   No dependencies, no network. */
(function (root) {
  'use strict';

  // Hosts whose media we look at. Adult sites are never listed (halal filter).
  var SITES = [
    { id: 'instagram', name: 'Instagram', hosts: ['instagram.com', 'cdninstagram.com'] },
    { id: 'facebook', name: 'Facebook', hosts: ['facebook.com', 'fbcdn.net', 'fb.watch'] },
    { id: 'x', name: 'X', hosts: ['x.com', 'twitter.com', 'twimg.com'] },
    { id: 'reddit', name: 'Reddit', hosts: ['reddit.com', 'redd.it', 'redditmedia.com'] },
    // videoPath: whole files these CDNs serve without a file extension.
    { id: 'tiktok', name: 'TikTok', hosts: ['tiktok.com', 'tiktokcdn.com', 'tiktokcdn-us.com', 'tiktokv.com'], videoPath: /\/video\/tos\// },
    { id: 'snapchat', name: 'Snapchat', hosts: ['snapchat.com', 'sc-cdn.net'], videoPath: /^\/[dou]\/[\w-]{8,}/ },
    { id: 'pinterest', name: 'Pinterest', hosts: ['pinterest.com', 'pinimg.com', 'pinterest.co.uk', 'pinterest.ca', 'pinterest.com.au', 'pinterest.de', 'pinterest.fr', 'pinterest.es', 'pinterest.it', 'pinterest.jp'] },
    { id: 'linkedin', name: 'LinkedIn', hosts: ['linkedin.com', 'licdn.com'], videoPath: /\/playlist\/vid\// },
    // Known only so the popup can explain: Vimeo encrypts its streams (DRM), which we never get around.
    { id: 'vimeo', name: 'Vimeo', hosts: ['vimeo.com', 'vimeocdn.com'], protected: true }
  ];

  // Query keys that only select a byte range of the same file.
  var RANGE_KEYS = ['bytestart', 'byteend', '_nc_rmd'];

  var MEDIA_EXT = /\.(mp4|m4v|webm|mov|m4a|mp3|aac|ogg|opus)$/i;
  var AUDIO_EXT = /\.(m4a|mp3|aac|ogg|opus)$/i;

  function hostMatches(host, suffix) {
    host = (host || '').toLowerCase();
    return host === suffix || host.slice(-(suffix.length + 1)) === '.' + suffix;
  }

  function siteOf(url) {
    var host;
    try { host = new URL(url).hostname.toLowerCase(); } catch (e) { return null; }
    // Instagram also serves reels from Facebook's CDN: instagram.<pop>.fna.fbcdn.net
    if (host.indexOf('instagram.') === 0 && hostMatches(host, 'fbcdn.net')) return SITES[0];
    for (var i = 0; i < SITES.length; i++) {
      for (var j = 0; j < SITES[i].hosts.length; j++) {
        if (hostMatches(host, SITES[i].hosts[j])) return SITES[i];
      }
    }
    return null;
  }

  function stripRangeParams(url) {
    try {
      var u = new URL(url);
      RANGE_KEYS.forEach(function (k) { u.searchParams.delete(k); });
      return u.toString();
    } catch (e) { return url; }
  }

  function b64decode(s) {
    s = s.replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    if (typeof atob === 'function') return atob(s);
    return Buffer.from(s, 'base64').toString('binary');
  }

  // Meta CDNs (fbcdn / cdninstagram) describe each file in a base64 JSON "efg" param.
  function parseEfg(url) {
    try {
      var efg = new URL(url).searchParams.get('efg');
      return efg ? JSON.parse(b64decode(efg)) : null;
    } catch (e) { return null; }
  }

  function isMetaCdn(host) {
    return hostMatches(host, 'fbcdn.net') || hostMatches(host, 'cdninstagram.com');
  }

  // Facebook tags name the width of a standard frame ("C3.1920" = 1080p),
  // Instagram the short side ("C3.720" = 720p), DASH tracks say "1080p".
  var WIDTH_TO_HEIGHT = { 426: 240, 640: 360, 854: 480, 960: 540, 1280: 720, 1920: 1080, 2560: 1440, 3840: 2160 };
  function heightFromTag(tag) {
    var m = tag.match(/(\d{3,4})p(?![a-z])/i);
    if (m) return Number(m[1]);
    m = tag.match(/\.C3\.(\d{3,4})\./);
    if (m) return WIDTH_TO_HEIGHT[m[1]] || Number(m[1]);
    return 0;
  }

  function num(v) { v = Number(v); return isFinite(v) && v > 0 ? v : 0; }

  /**
   * Classify one URL. Returns null when it is not downloadable media.
   * kind: 'muxed' (video with sound, one file), 'video' (picture only), 'audio'.
   * group: files that belong to the same clip share it (DASH video + audio).
   */
  function classify(url, contentType) {
    var u;
    try { u = new URL(url); } catch (e) { return null; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    var site = siteOf(url);
    if (!site || site.protected) return null;

    var host = u.hostname.toLowerCase();
    var path = u.pathname;
    var ct = String(contentType || '').toLowerCase().split(';')[0].trim();
    if (ct.indexOf('/') === -1) ct = ''; // not a MIME type (Instagram sends "type": 101)
    var isMediaType = /^(video|audio)\//.test(ct);
    if (ct && !isMediaType && ct !== 'application/octet-stream' && ct !== 'binary/octet-stream') return null;
    if (!isMediaType && !MEDIA_EXT.test(path) && !(site.videoPath && site.videoPath.test(path))) return null;
    if (/\.(m4s|ts|cmfv|cmfa)$/i.test(path) || /\.m3u8|\.mpd/i.test(path)) return null; // stream pieces / manifests
    if (/\/hls\//i.test(path)) return null; // pieces of an HLS stream (Pinterest)

    var out = {
      url: url, site: site.id, siteName: site.name, kind: 'muxed', group: '',
      width: 0, height: 0, bitrate: 0, duration: 0
    };

    if (isMetaCdn(host)) {
      out.url = stripRangeParams(url);
      var efg = parseEfg(url) || {};
      var tag = String(efg.vencode_tag || '');
      // "xpv_progressive..." files hold picture and sound even when the tag also says "dash".
      if (/progressive/i.test(tag)) out.kind = 'muxed';
      else if (/audio/i.test(tag)) out.kind = 'audio';
      else if (tag.indexOf('dash') !== -1) out.kind = 'video';
      else if (/^audio\//.test(ct)) out.kind = 'audio';
      out.bitrate = num(efg.bitrate);
      out.duration = num(efg.duration_s);
      if (efg.xpv_asset_id) { out.group = site.id + ':' + String(efg.xpv_asset_id); out.groupById = true; }
      out.height = heightFromTag(tag);
      if (!out.group) out.group = site.id + ':' + path.split('/').pop();
      return out;
    }

    if (hostMatches(host, 'redd.it') || hostMatches(host, 'redditmedia.com')) {
      // v.redd.it/<id>/DASH_720.mp4 (picture only) + DASH_AUDIO_128.mp4 / DASH_audio.mp4.
      var rm = path.match(/^\/([a-z0-9]+)\/(DASH_[^/]+|CMAF_[^/]+)$/i);
      if (rm) {
        out.group = 'reddit:' + rm[1];
        out.groupById = true;
        if (/audio/i.test(rm[2])) out.kind = 'audio';
        else {
          out.kind = 'video';
          var dm = rm[2].match(/_(\d{3,4})(\.|$)/);
          if (dm) out.height = Number(dm[1]);
        }
        return out;
      }
      out.group = 'reddit:' + path;
      return out;
    }

    if (hostMatches(host, 'twimg.com')) {
      // video.twimg.com/(ext_tw_video|amplify_video)/<id>/.../vid/avc1/1280x720/<name>.mp4
      var tm = path.match(/\/(?:ext_tw_video|amplify_video|tweet_video)\/(\d+)\//);
      out.group = 'x:' + (tm ? tm[1] : path);
      out.groupById = !!tm;
      var wh = path.match(/\/(\d{2,4})x(\d{2,4})\//);
      if (wh) { out.width = Number(wh[1]); out.height = Number(wh[2]); }
      if (/\/aud\//.test(path) || AUDIO_EXT.test(path)) out.kind = 'audio';
      return out;
    }

    if (site.id === 'tiktok') {
      // One file with picture and sound. "vid" names the video in every quality.
      // /<sig>/<expiry>/video/tos/<region>/<bucket>/<object>/ : the object is the file, whatever host or signature.
      var om = path.match(/\/video\/tos\/[^/]+\/[^/]+\/([^/]+)/);
      if (om) out.key = 'tiktok:' + om[1];
      out.group = 'tiktok:' + (u.searchParams.get('vid') || (om ? om[1] : path));
      out.groupById = !!u.searchParams.get('vid');
      if (/^audio\//.test(ct) || /mime_type=audio/.test(u.search)) out.kind = 'audio';
      out.bitrate = num(u.searchParams.get('br')) * 1000;
      return out;
    }

    if (/^audio\//.test(ct) || AUDIO_EXT.test(path)) out.kind = 'audio';
    var ph = path.match(/(\d{3,4})p(?![a-z])/i); // Pinterest /720p/, LinkedIn mp4-720p-30fp
    if (ph) out.height = Number(ph[1]);
    out.group = site.id + ':' + path;
    return out;
  }

  /**
   * Turn a flat list of seen media into clips the popup can show.
   * Each clip: { group, site, best (muxed file or null), muxed[], video[], audio[], lastSeen }.
   */
  function groupClips(items) {
    var map = {};
    var order = [];
    items.forEach(function (it) {
      var key = it.group || it.url;
      var g = map[key];
      if (!g) {
        g = map[key] = { group: key, site: it.site, siteName: it.siteName, muxed: [], video: [], audio: [],
          lastSeen: 0, netSeen: 0, title: '', author: '', thumb: '', duration: 0, ids: [] };
        order.push(key);
      }
      if (it.title && !g.title) g.title = it.title;
      if (it.author && !g.author) g.author = it.author;
      if (it.thumb && !g.thumb) g.thumb = it.thumb;
      if (it.duration && !g.duration) g.duration = it.duration;
      (it.ids || []).forEach(function (id) { if (g.ids.indexOf(id) === -1) g.ids.push(id); });
      g.lastSeen = Math.max(g.lastSeen, it.seen || 0);
      g.netSeen = Math.max(g.netSeen, it.netSeen || 0);
      var list = it.kind === 'audio' ? g.audio : (it.kind === 'video' ? g.video : g.muxed);
      for (var i = 0; i < list.length; i++) {
        if (list[i].url === it.url) {
          // Same file seen twice: keep the richer details.
          ['width', 'height', 'bitrate', 'size', 'duration'].forEach(function (k) {
            if (!list[i][k] && it[k]) list[i][k] = it[k];
          });
          return;
        }
      }
      list.push(it);
    });
    function hd(x) { return x.label === 'HD' ? 1 : 0; }
    function rank(a, b) {
      return (b.height || 0) - (a.height || 0) || hd(b) - hd(a) || (b.bitrate || 0) - (a.bitrate || 0) || (b.size || 0) - (a.size || 0);
    }
    return order.map(function (k) {
      var g = map[k];
      g.muxed.sort(rank); g.video.sort(rank); g.audio.sort(rank);
      return g;
    }).sort(function (a, b) { return b.lastSeen - a.lastSeen; });
  }

  // Quality as a number for sorting; HD/SD labels stand for typical heights.
  function heightOf(it) {
    if (it.width && it.height) return Math.min(it.width, it.height);
    if (it.height) return it.height;
    if (it.label === 'HD') return 720;
    if (it.label === 'SD') return 360;
    return 0;
  }
  function qualityLabel(it) {
    var h = heightOf(it);
    if (it.label && !(it.width && it.height) && !it.height) return it.label === 'HD' ? 'HD' : 'SD';
    return h ? h + 'p' : (it.bitrate ? Math.round(it.bitrate / 1000) + ' kbps' : 'Video');
  }

  /**
   * One row per quality for a clip, best first, no repeats.
   * A whole file beats joining tracks of the same quality.
   * Row: { q, h, kind: 'file' | 'join' | 'video' | 'audio', file, video, audio, size }
   */
  function clipOptions(c) {
    var rows = [];
    var seen = {};
    function add(r) {
      var k = r.h ? 'h' + r.h : r.q;
      if (seen[k] || seen[r.q]) return;
      seen[k] = seen[r.q] = 1;
      rows.push(r);
    }
    var audio = c.audio[0] || null;
    var all = c.muxed.map(function (m) { return { kind: 'file', it: m }; })
      .concat(c.video.map(function (v) { return { kind: audio ? 'join' : 'video', it: v }; }));
    all.sort(function (a, b) {
      return heightOf(b.it) - heightOf(a.it) || (a.kind === 'file' ? -1 : 0) - (b.kind === 'file' ? -1 : 0) ||
        (b.it.bitrate || 0) - (a.it.bitrate || 0);
    });
    if (c.muxed.length) all = all.filter(function (x) { return x.kind === 'file' || heightOf(x.it); });
    var unknown = 0;
    var NAMES = ['High', 'Medium', 'Low'];
    all.forEach(function (x) {
      if (!heightOf(x.it) && x.kind !== 'file') { x.name = NAMES[unknown] || ('Low ' + (unknown - 1)); unknown++; }
      var size = x.kind === 'join' ? ((x.it.size || 0) && audio.size ? x.it.size + audio.size : 0) : (x.it.size || 0);
      add({ q: x.name || qualityLabel(x.it), h: heightOf(x.it), kind: x.kind, file: x.kind === 'file' ? x.it : null,
        video: x.kind === 'file' ? null : x.it, audio: x.kind === 'join' ? audio : null, size: size });
    });
    if (audio) rows.push({ q: 'Audio', h: 0, kind: 'audio', audio: audio, size: audio.size || 0 });
    return rows;
  }

  // Ids in a page address: /reel/<id>, /p/<code>, /status/<id>, /videos/<id>, ?v=<id>, /comments/<id>
  function idsInUrl(url) {
    var out = [];
    try {
      var u = new URL(url);
      var v = u.searchParams.get('v') || u.searchParams.get('story_fbid') || u.searchParams.get('fbid');
      if (v) out.push(v);
      u.pathname.split('/').forEach(function (part) {
        if (/^[A-Za-z0-9_-]{6,40}$/.test(part) && /\d/.test(part)) out.push(part);
      });
    } catch (e) { /* ignore */ }
    return out;
  }

  /**
   * Split clips into the one the user is looking at and the rest.
   * 1. a clip whose page ids include an id from the address bar;
   * 2. else the clip whose files were fetched most recently (it is the one playing);
   * 3. else the newest.
   */
  function pickCurrent(clips, pageUrl) {
    if (!clips.length) return { current: null, others: [] };
    var ids = idsInUrl(pageUrl);
    var cur = null;
    clips.forEach(function (c) {
      if (cur) return;
      for (var i = 0; i < c.ids.length; i++) {
        var id = String(c.ids[i]).replace(/^t3_/, '');
        if (ids.indexOf(id) !== -1) { cur = c; return; }
      }
    });
    if (!cur) {
      var byNet = clips.filter(function (c) { return c.netSeen; }).sort(function (a, b) { return b.netSeen - a.netSeen; });
      cur = byNet[0] || clips[0];
    }
    return { current: cur, others: clips.filter(function (c) { return c !== cur; }) };
  }

  function safeFileName(s, fallback) {
    s = String(s || '').replace(/[\u0000-\u001f<>:"/\\|?*\u007f]+/g, ' ')
      .replace(/\s+/g, ' ').replace(/^[\s.]+|[\s.]+$/g, '');
    if (s.length > 80) s = s.slice(0, 80).trim();
    return s || fallback || 'video';
  }

  // "v1.10.2" -> [1, 10, 2]; anything else -> null.
  function parseVersion(v) {
    var m = /^v?(\d+)\.(\d+)(?:\.(\d+))?$/.exec(String(v || '').trim());
    return m ? [Number(m[1]), Number(m[2]), Number(m[3] || 0)] : null;
  }
  // True when version a is newer than version b.
  function isNewer(a, b) {
    var x = parseVersion(a), y = parseVersion(b);
    if (!x || !y) return false;
    for (var i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
    return false;
  }

  var api = {
    parseVersion: parseVersion, isNewer: isNewer,
    SITES: SITES, siteOf: siteOf, classify: classify, groupClips: groupClips,
    stripRangeParams: stripRangeParams, parseEfg: parseEfg, safeFileName: safeFileName,
    clipOptions: clipOptions, pickCurrent: pickCurrent, idsInUrl: idsInUrl, qualityLabel: qualityLabel,
    hostMatches: hostMatches
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SVDLClassify = api;
})(typeof self !== 'undefined' ? self : this);
