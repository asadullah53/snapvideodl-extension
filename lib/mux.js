/* SnapVideoDL extension: join a picture-only MP4 and a sound-only MP4 into one MP4.
   Pure JavaScript, no ffmpeg: it rewrites MP4 boxes, it never re-encodes.
   Handles both layouts sites use:
   - fragmented MP4 (moov + moof/mdat pairs): Instagram, Facebook, Reddit DASH files
   - plain MP4 (moov + one mdat with chunk offsets)
   Throws an Error when the files cannot be joined; the caller then saves them apart. */
(function (root) {
  'use strict';

  var CONTAINERS = { moov: 1, trak: 1, mdia: 1, minf: 1, stbl: 1, edts: 1, mvex: 1, dinf: 1 };

  function u32(b, o) { return ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3]; }
  function u64(b, o) { return u32(b, o) * 4294967296 + u32(b, o + 4); }
  function w32(b, o, v) { b[o] = (v >>> 24) & 255; b[o + 1] = (v >>> 16) & 255; b[o + 2] = (v >>> 8) & 255; b[o + 3] = v & 255; }
  function w64(b, o, v) { w32(b, o, Math.floor(v / 4294967296)); w32(b, o + 4, v % 4294967296); }
  function type(b, o) { return String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]); }

  // Top-level (or child) boxes between start and end: {type, start, end, hdr}.
  function boxes(b, start, end) {
    var out = [];
    var p = start;
    while (p + 8 <= end) {
      var size = u32(b, p);
      var hdr = 8;
      if (size === 1) { size = u64(b, p + 8); hdr = 16; } else if (size === 0) { size = end - p; }
      if (size < hdr || p + size > end) throw new Error('Broken MP4 box at ' + p);
      out.push({ type: type(b, p + 4), start: p, end: p + size, hdr: hdr });
      p += size;
    }
    return out;
  }

  // Parse a box into a tree. Containers get .kids; leaves keep a private copy of their bytes.
  function tree(b, box) {
    var node = { type: box.type };
    if (CONTAINERS[box.type]) {
      node.kids = boxes(b, box.start + box.hdr, box.end).map(function (k) { return tree(b, k); });
    } else {
      node.data = b.slice(box.start + box.hdr, box.end); // payload only
    }
    return node;
  }

  function size(node) {
    if (node.kids) return 8 + node.kids.reduce(function (s, k) { return s + size(k); }, 0);
    return 8 + node.data.length;
  }

  function write(node, out, p) {
    var s = size(node);
    w32(out, p, s);
    for (var i = 0; i < 4; i++) out[p + 4 + i] = node.type.charCodeAt(i);
    p += 8;
    if (node.kids) node.kids.forEach(function (k) { p = write(k, out, p); });
    else { out.set(node.data, p); p += node.data.length; }
    return p;
  }

  function serialize(node) {
    var out = new Uint8Array(size(node));
    write(node, out, 0);
    return out;
  }

  function kid(node, t) {
    if (!node || !node.kids) return null;
    for (var i = 0; i < node.kids.length; i++) if (node.kids[i].type === t) return node.kids[i];
    return null;
  }
  function path(node, names) {
    for (var i = 0; i < names.length && node; i++) node = kid(node, names[i]);
    return node;
  }

  function handler(trak) {
    var h = path(trak, ['mdia', 'hdlr']);
    return h ? type(h.data, 8) : '';
  }
  function mediaTimescale(trak) {
    var m = path(trak, ['mdia', 'mdhd']);
    return m.data[0] === 1 ? u32(m.data, 20) : u32(m.data, 12);
  }
  function movieTimescale(moov) {
    var m = kid(moov, 'mvhd');
    return m.data[0] === 1 ? u32(m.data, 20) : u32(m.data, 12);
  }
  function movieDuration(moov) {
    var m = kid(moov, 'mvhd');
    return m.data[0] === 1 ? u64(m.data, 24) : u32(m.data, 16);
  }
  function setMovieDuration(moov, d) {
    var m = kid(moov, 'mvhd');
    if (m.data[0] === 1) w64(m.data, 24, d); else w32(m.data, 16, Math.min(d, 4294967295));
  }

  function setTrackId(trak, id) {
    var t = kid(trak, 'tkhd');
    w32(t.data, t.data[0] === 1 ? 20 : 12, id);
  }
  // tkhd duration and elst segment durations count in the movie timescale.
  function rescaleTrak(trak, from, to) {
    if (from === to) return;
    var f = function (v) { return Math.round(v * to / from); };
    var t = kid(trak, 'tkhd');
    if (t.data[0] === 1) w64(t.data, 28, f(u64(t.data, 28))); else w32(t.data, 20, f(u32(t.data, 20)));
    var e = path(trak, ['edts', 'elst']);
    if (e) {
      var v1 = e.data[0] === 1;
      var n = u32(e.data, 4);
      for (var i = 0, p = 8; i < n; i++) {
        if (v1) { w64(e.data, p, f(u64(e.data, p))); p += 20; } else { w32(e.data, p, f(u32(e.data, p))); p += 12; }
      }
    }
  }

  function findTrak(moov, wanted) {
    var traks = moov.kids.filter(function (k) { return k.type === 'trak'; });
    for (var i = 0; i < traks.length; i++) if (handler(traks[i]) === wanted) return traks[i];
    return null;
  }

  function parseFile(buf, wanted) {
    var b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    var top = boxes(b, 0, b.length);
    var ftyp = null, moovBox = null;
    top.forEach(function (x) {
      if (x.type === 'ftyp' && !ftyp) ftyp = x;
      if (x.type === 'moov' && !moovBox) moovBox = x;
    });
    if (!moovBox) throw new Error('No moov box');
    var moov = tree(b, moovBox);
    var trak = findTrak(moov, wanted);
    if (!trak) throw new Error('No ' + wanted + ' track');
    var tkhd = kid(trak, 'tkhd');
    return {
      bytes: b, top: top, moov: moov, trak: trak,
      trackId: u32(tkhd.data, tkhd.data[0] === 1 ? 20 : 12),
      ftyp: ftyp ? b.slice(ftyp.start, ftyp.end) : null,
      fragmented: !!kid(moov, 'mvex') || top.some(function (x) { return x.type === 'moof'; })
    };
  }

  function buildMoov(v, a) {
    var moov = { type: 'moov', kids: [] };
    var mvhd = kid(v.moov, 'mvhd');
    w32(mvhd.data, mvhd.data.length - 4, 3); // next_track_ID
    moov.kids.push(mvhd);
    var vts = movieTimescale(v.moov);
    var ats = movieTimescale(a.moov);
    setTrackId(v.trak, 1);
    setTrackId(a.trak, 2);
    rescaleTrak(a.trak, ats, vts);
    var aDur = Math.round(movieDuration(a.moov) * vts / ats);
    if (aDur > movieDuration(v.moov)) setMovieDuration(moov, aDur);
    moov.kids.push(v.trak, a.trak);
    return moov;
  }

  function concat(parts) {
    var n = parts.reduce(function (s, p) { return s + p.length; }, 0);
    var out = new Uint8Array(n);
    var p = 0;
    parts.forEach(function (x) { out.set(x, p); p += x.length; });
    return out;
  }

  /* ---- plain MP4: one big mdat holding both source files whole ---- */
  function toCo64(stbl, shift) {
    for (var i = 0; i < stbl.kids.length; i++) {
      var k = stbl.kids[i];
      if (k.type === 'stco' || k.type === 'co64') {
        var n = u32(k.data, 4);
        var d = new Uint8Array(8 + n * 8);
        d.set(k.data.subarray(0, 8));
        for (var j = 0; j < n; j++) {
          var off = k.type === 'stco' ? u32(k.data, 8 + j * 4) : u64(k.data, 8 + j * 8);
          w64(d, 8 + j * 8, off + shift);
        }
        stbl.kids[i] = { type: 'co64', data: d };
      }
    }
  }

  function muxPlain(v, a) {
    var moov = buildMoov(v, a);
    var vStbl = path(v.trak, ['mdia', 'minf', 'stbl']);
    var aStbl = path(a.trak, ['mdia', 'minf', 'stbl']);
    // Size first (co64 entries do not depend on their values), then the real offsets.
    toCo64(vStbl, 0); toCo64(aStbl, 0);
    var ftyp = v.ftyp || new Uint8Array(0);
    var base = ftyp.length + size(moov) + 16; // 16 = mdat header with 64-bit size
    toCo64(vStbl, base);
    toCo64(aStbl, base + v.bytes.length);
    var mdatHdr = new Uint8Array(16);
    w32(mdatHdr, 0, 1);
    mdatHdr.set([109, 100, 97, 116], 4); // 'mdat'
    w64(mdatHdr, 8, 16 + v.bytes.length + a.bytes.length);
    return concat([ftyp, serialize(moov), mdatHdr, v.bytes, a.bytes]);
  }

  /* ---- fragmented MP4: keep every moof+mdat, renumber tracks, order by time ---- */
  function fragments(f, newId) {
    var ts = mediaTimescale(f.trak);
    var oldId = f.trackId;
    var out = [];
    var top = f.top;
    for (var i = 0; i < top.length; i++) {
      if (top[i].type !== 'moof') continue;
      var end = top[i].end;
      // The moof's data follows it: take everything up to the next moof (mdat, maybe more).
      var j = i + 1;
      while (j < top.length && top[j].type !== 'moof' && top[j].type !== 'mfra' && top[j].type !== 'sidx') { end = top[j].end; j++; }
      var chunk = f.bytes.slice(top[i].start, end);
      var time = 0;
      var keep = false;
      var moofKids = boxes(chunk, top[i].hdr, top[i].end - top[i].start);
      moofKids.forEach(function (tb) {
        if (tb.type !== 'traf') return;
        boxes(chunk, tb.start + tb.hdr, tb.end).forEach(function (x) {
          var p = x.start + x.hdr;
          if (x.type === 'tfhd') {
            var flags = u32(chunk, p) & 0xffffff;
            if (u32(chunk, p + 4) === oldId) keep = true;
            w32(chunk, p + 4, newId);
            if (flags & 1) chunk.baseOffsetAt = (chunk.baseOffsetAt || []).concat([p + 8]);
          } else if (x.type === 'tfdt') {
            time = chunk[p] === 1 ? u64(chunk, p + 4) : u32(chunk, p + 4);
          }
        });
      });
      if (!keep) continue; // a fragment of some other track in the same file
      var mfhd = moofKids.filter(function (x) { return x.type === 'mfhd'; })[0];
      out.push({ bytes: chunk, time: time / ts, srcStart: top[i].start, mfhdAt: mfhd ? mfhd.start + mfhd.hdr + 4 : -1, track: newId });
    }
    if (!out.length) throw new Error('No fragments');
    return out;
  }

  function trexFor(f, newId) {
    var mvex = kid(f.moov, 'mvex');
    var trex = null;
    if (mvex) mvex.kids.forEach(function (k) { if (k.type === 'trex' && !trex) trex = k; });
    var t = trex ? { type: 'trex', data: trex.data.slice() } : { type: 'trex', data: new Uint8Array(24) };
    if (!trex) w32(t.data, 8, 1); // default_sample_description_index
    w32(t.data, 4, newId);
    return t;
  }

  function muxFragmented(v, a) {
    var vt = trexFor(v, 1), at = trexFor(a, 2);
    var moov = buildMoov(v, a);
    var mvex = { type: 'mvex', kids: [] };
    var mehd = kid(kid(v.moov, 'mvex'), 'mehd');
    if (mehd) mvex.kids.push(mehd);
    mvex.kids.push(vt, at);
    moov.kids.push(mvex);

    var frags = fragments(v, 1).concat(fragments(a, 2));
    frags.sort(function (x, y) { return x.time - y.time || x.track - y.track; });

    var head = [v.ftyp || new Uint8Array(0), serialize(moov)];
    var pos = head[0].length + head[1].length;
    frags.forEach(function (fr, i) {
      if (fr.mfhdAt >= 0) w32(fr.bytes, fr.mfhdAt, i + 1); // sequence_number
      (fr.bytes.baseOffsetAt || []).forEach(function (at) {
        // Absolute file offset: move it from the source file to the new file.
        w64(fr.bytes, at, u64(fr.bytes, at) - fr.srcStart + pos);
      });
      pos += fr.bytes.length;
    });
    return concat(head.concat(frags.map(function (f) { return f.bytes; })));
  }

  /**
   * videoBuf: ArrayBuffer/Uint8Array of a file with a picture track.
   * audioBuf: ArrayBuffer/Uint8Array of a file with a sound track.
   * Returns a Uint8Array holding one MP4 with both tracks.
   */
  function muxAV(videoBuf, audioBuf) {
    var v = parseFile(videoBuf, 'vide');
    var a = parseFile(audioBuf, 'soun');
    if (v.fragmented && a.fragmented) return muxFragmented(v, a);
    if (!v.fragmented && !a.fragmented) return muxPlain(v, a);
    throw new Error('One file is fragmented and the other is not');
  }

  var api = { muxAV: muxAV, _boxes: boxes };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SVDLMux = api;
})(typeof self !== 'undefined' ? self : this);
