/* Run: node --test extension/tests
   Classifier tests always run. Muxer tests need ffmpeg and ffprobe on PATH
   (they make small test clips) and are skipped without them. */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const C = require('../lib/classify.js');
const { muxAV } = require('../lib/mux.js');

function efg(obj) { return Buffer.from(JSON.stringify(obj)).toString('base64'); }

test('Instagram DASH tracks: kind, asset group, range params stripped', () => {
  const v = 'https://scontent-lhr8-1.cdninstagram.com/o1/v/t16/f2/m86/AQN_video.mp4?efg=' +
    encodeURIComponent(efg({ vencode_tag: 'ig-xpvds.clips.c2-C3.dash_baseline_1_v1', xpv_asset_id: 123456, bitrate: 900000, duration_s: 12 })) +
    '&_nc_ht=x&bytestart=0&byteend=1000';
  const a = 'https://scontent-lhr8-1.cdninstagram.com/o1/v/t16/f2/m69/AQN_audio.mp4?efg=' +
    encodeURIComponent(efg({ vencode_tag: 'ig-xpvds.clips.c2-C3.dash_ln_heaac_vbr3_audio', xpv_asset_id: 123456 })) +
    '&bytestart=0&byteend=900';
  const cv = C.classify(v, 'video/mp4');
  const ca = C.classify(a, 'video/mp4');
  assert.strictEqual(cv.kind, 'video');
  assert.strictEqual(ca.kind, 'audio');
  assert.strictEqual(cv.group, 'instagram:123456');
  assert.strictEqual(cv.groupById, true);
  assert.strictEqual(ca.group, cv.group);
  assert.strictEqual(cv.bitrate, 900000);
  assert.ok(!/bytestart|byteend/.test(cv.url));
  assert.ok(/_nc_ht=x/.test(cv.url), 'other params kept');
});

test('Instagram reels on instagram.*.fbcdn.net count as Instagram', () => {
  const u = 'https://instagram.flyp17-1.fna.fbcdn.net/o1/v/t2/f2/m78/AQN0.mp4?efg=' +
    encodeURIComponent(efg({ vencode_tag: 'xpv_progressive.INSTAGRAM.CLIPS.C3.720.dash_baseline_1_v1', xpv_asset_id: 77 })) + '&bytestart=1&byteend=2';
  const c = C.classify(u, 'video/mp4');
  assert.strictEqual(c.site, 'instagram');
  assert.strictEqual(c.kind, 'muxed');
  assert.strictEqual(c.group, 'instagram:77');
  assert.strictEqual(C.classify(u, '101').kind, 'muxed', 'a number is not a MIME type');
  assert.strictEqual(C.siteOf('https://video.xx.fbcdn.net/a.mp4').id, 'facebook');
});

test('Facebook progressive MP4 is muxed', () => {
  const u = 'https://video.fsin1-1.fna.fbcdn.net/o1/v/t2/f2/m69/abc.mp4?efg=' +
    encodeURIComponent(efg({ vencode_tag: 'xpv_progressive.FACEBOOK..C3.720.dash_h264-basic-gen2_720p', xpv_asset_id: 9 }));
  // "progressive" means picture and sound together, even with "dash" later in the tag.
  assert.strictEqual(C.classify(u, 'video/mp4').kind, 'muxed');
  const d = 'https://video.fsin1-1.fna.fbcdn.net/o1/v/t2/f2/m69/def.mp4?efg=' +
    encodeURIComponent(efg({ vencode_tag: 'dash_h264-basic-gen2_720p', xpv_asset_id: 9 }));
  assert.strictEqual(C.classify(d, 'video/mp4').kind, 'video');
  assert.strictEqual(C.classify(d, 'video/mp4').height, 720);
  const hd = 'https://scontent.xx.fbcdn.net/o1/v/hd.mp4?efg=' + encodeURIComponent(efg({ vencode_tag: 'xpv_progressive.FACEBOOK..C3.1920.compressed_source' }));
  assert.strictEqual(C.classify(hd, '').height, 1080);
  const ig = 'https://instagram.fx.fna.fbcdn.net/o1/v/a.mp4?efg=' + encodeURIComponent(efg({ vencode_tag: 'xpv_progressive.INSTAGRAM.CLIPS.C3.720.dash_baseline_1_v1' }));
  assert.strictEqual(C.classify(ig, '').height, 720);
  const p = 'https://video.fsin1-1.fna.fbcdn.net/v/t42.1790-2/12345_n.mp4?efg=' +
    encodeURIComponent(efg({ vencode_tag: 'sve_sd', xpv_asset_id: 10 }));
  assert.strictEqual(C.classify(p, 'video/mp4').kind, 'muxed');
});

test('X MP4 variants group by media id and read the size from the path', () => {
  const c = C.classify('https://video.twimg.com/ext_tw_video/1790000000000000000/pu/vid/avc1/720x1280/AbCdEf.mp4?tag=12', '');
  assert.strictEqual(c.kind, 'muxed');
  assert.strictEqual(c.group, 'x:1790000000000000000');
  assert.strictEqual(c.width, 720);
  assert.strictEqual(c.height, 1280);
  assert.strictEqual(C.classify('https://video.twimg.com/ext_tw_video/1/pu/pl/avc1/720x1280/x.m4s', 'video/mp4'), null);
  assert.strictEqual(C.classify('https://video.twimg.com/ext_tw_video/1/pu/pl/x.m3u8', 'application/x-mpegURL'), null);
});

test('Reddit DASH video and audio share a group', () => {
  const v = C.classify('https://v.redd.it/abc123xyz/DASH_720.mp4', 'video/mp4');
  const a = C.classify('https://v.redd.it/abc123xyz/DASH_AUDIO_128.mp4', 'video/mp4');
  assert.strictEqual(v.kind, 'video');
  assert.strictEqual(v.height, 720);
  assert.strictEqual(a.kind, 'audio');
  assert.strictEqual(a.group, v.group);
});

test('Unknown hosts are ignored and other sites are left to the website', () => {
  assert.strictEqual(C.classify('https://example.com/a.mp4', 'video/mp4'), null);
  assert.strictEqual(C.classify('https://rr1---sn.googlevideo.com/videoplayback?x=1', 'video/mp4'), null);
  assert.strictEqual(C.classify('https://www.youtube.com/watch?v=x', 'text/html'), null);
  assert.strictEqual(C.classify('https://scontent.cdninstagram.com/v/a.jpg', 'image/jpeg'), null);
  assert.strictEqual(C.siteOf('https://www.youtube.com/watch?v=x'), null);
  assert.strictEqual(C.siteOf('https://notinstagram.com/x'), null);
  assert.strictEqual(C.classify('https://vod-adaptive-ak.vimeocdn.com/a/b.mp4', 'video/mp4'), null, 'Vimeo is DRM: never offered');
});

test('groupClips sorts qualities and keeps newest clip first', () => {
  const clips = C.groupClips([
    { url: 'a1', group: 'g1', kind: 'muxed', height: 480, seen: 1, site: 'x' },
    { url: 'a2', group: 'g1', kind: 'muxed', height: 1080, seen: 2, site: 'x' },
    { url: 'b1', group: 'g2', kind: 'video', height: 720, seen: 5, site: 'reddit' },
    { url: 'b2', group: 'g2', kind: 'audio', seen: 5, site: 'reddit' },
    { url: 'a2', group: 'g1', kind: 'muxed', size: 99, seen: 3, site: 'x' }
  ]);
  assert.strictEqual(clips[0].group, 'g2');
  assert.strictEqual(clips[1].muxed[0].url, 'a2');
  assert.strictEqual(clips[1].muxed[0].size, 99);
  assert.strictEqual(clips[1].muxed.length, 2);
  const fb = C.groupClips([{ url: 's', group: 'f', kind: 'muxed', label: 'SD', seen: 1 }, { url: 'h', group: 'f', kind: 'muxed', label: 'HD', seen: 1 }]);
  assert.strictEqual(fb[0].muxed[0].url, 'h', 'HD before SD');
});

test('safeFileName removes characters Windows refuses', () => {
  assert.strictEqual(C.safeFileName('a/b:c*?"<>|d.', 'x'), 'a b c d');
  assert.strictEqual(C.safeFileName('...', 'x'), 'x');
});

/* ---------------- muxer ---------------- */
function have(bin) { try { execFileSync(bin, ['-version'], { stdio: 'ignore' }); return true; } catch (e) { return false; } }
const FF = have('ffmpeg') && have('ffprobe');

function ff(dir, args) { execFileSync('ffmpeg', ['-loglevel', 'error', '-y'].concat(args), { cwd: dir }); }
function probe(file) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,duration', '-of', 'json', file]).toString();
  return JSON.parse(out).streams;
}

test('muxAV joins video-only and audio-only files', { skip: !FF && 'ffmpeg not found' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svdl-mux-'));
  try {
    const V = ['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25', '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'];
    const A = ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-t', '4', '-c:a', 'aac'];
    const FRAG = ['-movflags', 'frag_keyframe+empty_moov+default_base_moof'];
    ff(dir, V.concat(['v.mp4']));
    ff(dir, A.concat(['a.m4a']));
    ff(dir, V.concat(FRAG, ['vf.mp4']));
    ff(dir, A.concat(FRAG, ['-frag_duration', '1000000', 'af.m4a']));
    ff(dir, V.concat(['-f', 'dash', '-seg_duration', '1', '-single_file', '1', 'dv.mpd']));
    ff(dir, A.concat(['-f', 'dash', '-seg_duration', '1', '-single_file', '1', 'da.mpd']));
    const cases = [['v.mp4', 'a.m4a'], ['vf.mp4', 'af.m4a'], ['dv-stream0.mp4', 'da-stream0.mp4']];
    for (const [v, a] of cases) {
      const out = path.join(dir, 'out-' + v);
      fs.writeFileSync(out, muxAV(fs.readFileSync(path.join(dir, v)), fs.readFileSync(path.join(dir, a))));
      const s = probe(out);
      assert.deepStrictEqual(s.map((x) => x.codec_type).sort(), ['audio', 'video'], v);
      s.forEach((x) => assert.ok(Math.abs(Number(x.duration) - 4) < 0.2, v + ' ' + x.codec_type + ' ' + x.duration));
      execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', out, '-f', 'null', '-']); // decodes cleanly
    }
    assert.throws(() => muxAV(fs.readFileSync(path.join(dir, 'v.mp4')), fs.readFileSync(path.join(dir, 'af.m4a'))));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------------- page hook ---------------- */
test('page-hook finds whole-MP4 links in the JSON a site loads', async () => {
  const vm = require('vm');
  const posted = [];
  const answers = [];
  const listeners = {};
  const win = {
    location: { origin: 'https://www.instagram.com' },
    postMessage: (m) => posted.push(m),
    addEventListener: (t, f) => { listeners[t] = f; },
    fetch: () => Promise.resolve(answers.shift()),
    XMLHttpRequest: function () {},
  };
  win.XMLHttpRequest.prototype.send = function () {};
  win.window = win;
  const doc = { readyState: 'complete', querySelectorAll: () => [], addEventListener() {}, title: 't' };
  const ctx = vm.createContext({ window: win, document: doc, location: win.location, URL, setTimeout, Promise, JSON, Object, Array, Number, String, RegExp, isFinite, XMLHttpRequest: win.XMLHttpRequest });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../content/page-hook.js'), 'utf8'), ctx);

  function res(obj, prefix) {
    const text = (prefix || '') + JSON.stringify(obj);
    return { headers: { get: () => 'application/json' }, clone() { return { text: () => Promise.resolve(text) }; } };
  }
  answers.push(res({ data: { items: [{ code: 'C0dE123', caption: { text: 'My reel' }, video_duration: 12.5,
    video_versions: [{ width: 720, height: 1280, url: 'https://scontent.cdninstagram.com/o1/v/t16/a.mp4?x=1' },
      { width: 480, height: 854, url: 'https://scontent.cdninstagram.com/o1/v/t16/b.mp4?x=1' }] }] } }));
  answers.push(res({ tweet: { id_str: '1790000000000000001', extended_entities: { media: [{ media_key: '7_1790', video_info: { duration_millis: 9000,
    variants: [{ content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/x/pl/a.m3u8' },
      { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/ext_tw_video/1790/pu/vid/avc1/1280x720/q.mp4?tag=12' }] } }] } } }));
  answers.push(res({ video: { id: '555000111', browser_native_hd_url: 'https://video.xx.fbcdn.net/v/t42/hd.mp4?a=1',
    browser_native_sd_url: 'https://video.xx.fbcdn.net/v/t42/sd.mp4?a=1' } }, 'for (;;);'));
  answers.push(res({ video: { id: '452499129200583', progressive_urls: [
    { progressive_url: 'https://scontent.xx.fbcdn.net/o1/v/t2/f2/m366/sd1.mp4?a=1', failure_reason: null, metadata: { quality: 'SD' } },
    { progressive_url: 'https://scontent.xx.fbcdn.net/o1/v/t2/f2/m366/hd1.mp4?a=1', failure_reason: null, metadata: { quality: 'HD' } }] } }));
  answers.push(res({ post: { id: 't3_abc', secure_media: { reddit_video: { fallback_url: 'https://v.redd.it/abc/DASH_720.mp4' } } } }));
  answers.push(res({ itemInfo: { itemStruct: { id: '7720719284049022221', desc: 'Moon base tour', author: { uniqueId: 'nasa' }, video: { duration: 100,
    bitrateInfo: [{ Bitrate: 462000, PlayAddr: { Width: 576, Height: 1024, UrlList: ['https://v16-webapp-prime.tiktok.com/s/e/video/tos/alisg/b/oTT1/?mime_type=video_mp4'] } }] } } } }));
  answers.push(res({ status: 'success', message: 'ok', resource_response: { data: { id: '1031887333390069310', grid_title: 'Timelapse',
    videos: { id: '5484395472848232985', video_list: { V_720P: { url: 'https://v1.pinimg.com/videos/iht/expMp4/14/1c/4c/p_720w.mp4', width: 720, height: 1280, duration: 15000 },
      V_HLSV4: { url: 'https://v1.pinimg.com/videos/iht/hls/14/1c/4c/p.m3u8' } } } } } }));
  answers.push(res({ data: { id: 'urn:li:activity:7', progressiveStreams: [{ width: 1280, height: 720, bitRate: 2000000,
    streamingLocations: [{ url: 'https://dms.licdn.com/playlist/vid/v2/D4E/mp4-720p-30fp-crf28/B4E/0?e=1' }] }], duration: 30000 } }));
  for (let i = 0; i < 8; i++) await win.fetch();
  await new Promise((r) => setTimeout(r, 450));
  const items = posted.flatMap((m) => m.items);
  const by = (s) => items.find((x) => x.url.indexOf(s) !== -1);
  assert.ok(by('/a.mp4'), 'Instagram video_versions');
  assert.strictEqual(by('/a.mp4').height, 1280);
  assert.strictEqual(by('/a.mp4').hint, 'C0dE123');
  assert.strictEqual(by('/a.mp4').title, 'My reel');
  assert.strictEqual(by('/a.mp4').muxed, true);
  assert.ok(by('/b.mp4'));
  assert.ok(by('q.mp4'), 'X mp4 variant');
  assert.ok(!by('.m3u8'), 'HLS playlists are not offered');
  assert.strictEqual(by('hd.mp4').label, 'HD');
  assert.strictEqual(by('sd.mp4').label, 'SD');
  assert.strictEqual(by('hd1.mp4').label, 'HD', 'Facebook progressive_urls');
  assert.strictEqual(by('hd1.mp4').muxed, true);
  assert.strictEqual(by('hd1.mp4').hint, '452499129200583');
  assert.strictEqual(by('sd1.mp4').label, 'SD');
  assert.ok(!by('DASH_720'), 'Reddit fallback_url (picture only) is skipped');
  assert.strictEqual(posted[0].type, '__svdl_media__');
  assert.strictEqual(by('oTT1').height, 1024, 'TikTok bitrateInfo');
  assert.strictEqual(by('oTT1').title, 'Moon base tour');
  assert.strictEqual(by('p_720w').muxed, true, 'Pinterest video_list');
  assert.strictEqual(by('p_720w').title, 'Timelapse', 'the API word "ok" is not a title');
  assert.ok(by('p_720w').ids.indexOf('1031887333390069310') !== -1, 'pin id kept for the address-bar match');
  assert.ok(!by('p.m3u8'));
  assert.strictEqual(by('mp4-720p').height, 720, 'LinkedIn progressiveStreams');
});

test('clipOptions: one row per quality, whole file beats joining, audio last', () => {
  const clip = C.groupClips([
    { url: 'hd', group: 'g', kind: 'muxed', label: 'HD', seen: 1 },
    { url: 'sd', group: 'g', kind: 'muxed', label: 'SD', seen: 1 },
    { url: 'v1080', group: 'g', kind: 'video', height: 1080, size: 10, seen: 1 },
    { url: 'v720a', group: 'g', kind: 'video', height: 720, bitrate: 900, seen: 1 },
    { url: 'v720b', group: 'g', kind: 'video', height: 720, bitrate: 500, seen: 1 },
    { url: 'v360', group: 'g', kind: 'video', height: 360, seen: 1 },
    { url: 'v360b', group: 'g', kind: 'video', height: 360, seen: 1 },
    { url: 'a', group: 'g', kind: 'audio', size: 5, seen: 1 },
  ])[0];
  const rows = C.clipOptions(clip);
  // HD stands for 720p and SD for 360p, so the 720p and 360p tracks are not repeated.
  assert.deepStrictEqual(rows.map((r) => r.q), ['1080p', 'HD', 'SD', 'Audio']);
  assert.strictEqual(rows[0].kind, 'join');
  assert.strictEqual(rows[0].size, 15);
  assert.strictEqual(rows[1].kind, 'file');
  const noFile = C.clipOptions(C.groupClips([
    { url: 'x1', group: 'g', kind: 'video', bitrate: 300, seen: 1 },
    { url: 'x2', group: 'g', kind: 'video', bitrate: 900, seen: 1 },
    { url: 'x3', group: 'g', kind: 'video', height: 720, bitrate: 500, seen: 1 },
    { url: 'au', group: 'g', kind: 'audio', seen: 1 }])[0]);
  assert.deepStrictEqual(noFile.map((r) => r.q), ['720p', 'High', 'Medium', 'Audio']);
  assert.strictEqual(noFile[1].video.url, 'x2');
  const igLike = C.clipOptions(C.groupClips([
    { url: 'f', group: 'g', kind: 'muxed', height: 720, seen: 1 },
    { url: 'y', group: 'g', kind: 'video', bitrate: 900, seen: 1 },
    { url: 'au', group: 'g', kind: 'audio', seen: 1 }])[0]);
  assert.deepStrictEqual(igLike.map((r) => r.q), ['720p', 'Audio'], 'unknown-size tracks hidden when a file exists');
});

test('pickCurrent: the clip in the address bar, else the one still loading', () => {
  const clips = C.groupClips([
    { url: 'a', group: 'ga', kind: 'muxed', ids: ['111222333444'], seen: 5 },
    { url: 'b', group: 'gb', kind: 'muxed', ids: ['999888777666'], seen: 9, netSeen: 9 },
    { url: 'c', group: 'gc', kind: 'video', seen: 3, netSeen: 20 },
  ]);
  assert.strictEqual(C.pickCurrent(clips, 'https://www.facebook.com/reel/111222333444').current.group, 'ga');
  assert.strictEqual(C.pickCurrent(clips, 'https://www.facebook.com/watch/?v=999888777666').current.group, 'gb');
  assert.strictEqual(C.pickCurrent(clips, 'https://www.facebook.com/').current.group, 'gc');
  assert.strictEqual(C.pickCurrent(clips, 'https://www.facebook.com/').others.length, 2);
  assert.deepStrictEqual(C.idsInUrl('https://x.com/NASA/status/2131478582140494288'), ['2131478582140494288']);
});

test('new sites: TikTok, Snapchat, Pinterest, LinkedIn', () => {
  const t1 = C.classify('https://v16-webapp-prime.tiktok.com/abc/6b2/video/tos/alisg/tos-alisg-ve-37c799-sg/okRjOkUA6W/?mime_type=video_mp4', 'video/mp4');
  const t2 = C.classify('https://v19-webapp-prime.tiktok.com/video/tos/alisg/tos-alisg-ve-37c799-sg/okRjOkUA6W/?mime_type=video_mp4', '');
  assert.strictEqual(t1.site, 'tiktok');
  assert.strictEqual(t1.kind, 'muxed');
  assert.strictEqual(t1.key, t2.key, 'same file on two hosts');
  assert.strictEqual(C.classify('https://cf-st.sc-cdn.net/u/ksiOeMh3raHW4AVsDY9d2.27.IRZXSOY?mo=x', 'video/mp4').site, 'snapchat');
  assert.strictEqual(C.classify('https://v1.pinimg.com/videos/iht/expMp4/14/1c/4c/abc_720w.mp4', '').kind, 'muxed');
  assert.strictEqual(C.classify('https://v1.pinimg.com/videos/iht/hls/14/1c/4c/abc_720w_00001.mp4', ''), null, 'HLS piece');
  assert.strictEqual(C.classify('https://dms.licdn.com/playlist/vid/v2/D4E/mp4-720p-30fp-crf28/B4E/0?e=1', 'video/mp4').height, 720);
  assert.strictEqual(C.classify('https://web.whatsapp.com/x.mp4', 'video/mp4'), null);
});

test('version compare for the update check', () => {
  assert.deepStrictEqual(C.parseVersion('v1.2.0'), [1, 2, 0]);
  assert.deepStrictEqual(C.parseVersion('1.10'), [1, 10, 0]);
  assert.strictEqual(C.parseVersion('latest'), null);
  assert.strictEqual(C.isNewer('v1.2.0', '1.1.0'), true);
  assert.strictEqual(C.isNewer('1.10.0', '1.9.9'), true);
  assert.strictEqual(C.isNewer('1.1.0', '1.1.0'), false);
  assert.strictEqual(C.isNewer('1.0.9', '1.1.0'), false);
  assert.strictEqual(C.isNewer('junk', '1.1.0'), false);
});
