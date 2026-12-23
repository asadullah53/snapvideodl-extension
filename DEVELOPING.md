# SnapVideoDL extension: developer notes

A free Chrome extension that saves the video you are watching on Instagram,
Facebook, X, TikTok, Reddit, Snapchat, Pinterest and LinkedIn. It runs in the user's own browser with the
user's own log-in, so it needs no server, no cookies file and no paid API.
On any other page it offers to open the SnapVideoDL website with that
page's link, which downloads from 1000+ sites.

Plain JavaScript, no build step.

## How it finds videos

1. **Network (observe only).** `background.js` uses `chrome.webRequest` to see
   which video and audio files the open tab loads from the sites' media
   servers (`cdninstagram.com`, `fbcdn.net`, `twimg.com`, `v.redd.it`,
   `tiktok.com`, `sc-cdn.net`, `pinimg.com`, `licdn.com`).
   It never blocks or changes a request.
2. **The page's own data.** `content/page-hook.js` reads the JSON the site
   loads for itself (Instagram `video_versions`, X `video_info.variants`,
   Facebook `progressive_urls` and `browser_native_hd_url`, Reddit `packaged-media-json`,
   TikTok `bitrateInfo`, Pinterest `video_list`, LinkedIn `progressiveStreams`,
   and plain `<video src>` players such as Snapchat) and picks out direct links
   to whole MP4 files with sound. With each link it keeps the post id, the
   caption, the author and a thumbnail.
   `content/relay.js` passes them to the service worker.
3. **Grouping.** `lib/classify.js` sorts each file into *muxed* (picture and
   sound in one file), *video only* or *audio only*, and groups files of the
   same clip: Instagram and Facebook by the `xpv_asset_id` in the `efg`
   parameter, Reddit by the `v.redd.it/<id>` folder, X by the media id,
   everything else by the post id the page data gives. The
   `bytestart`/`byteend` range parameters are removed, so the link gives the
   whole file.
4. **Saving.** A whole MP4 downloads straight away with `chrome.downloads`.
   When a site only sends separate picture and sound tracks (Instagram and
   Facebook DASH, Reddit), `merge.html` downloads both and `lib/mux.js` joins
   them into one MP4 on the user's computer. The joiner rewrites MP4 boxes
   and never re-encodes, so it is fast and adds about 15 KB instead of the
   30 MB that ffmpeg.wasm would. If two files cannot be joined, the page
   offers to save them separately.

## The popup

The popup shows **the video you are watching**: its thumbnail, caption and
author, and one row per quality (1080p, 720p, HD, SD…, then Audio), each
with a Save button. The same quality never appears twice, and a ready-made
file is preferred over joining two tracks. It picks the current video by
the post id in the address bar; on a feed it picks the video that is
playing. Other videos the page loaded sit under a closed
"More videos on this page" list.

YouTube and any other page the extension does not save itself get the
website button below. (The Chrome Web Store does not accept this, so the
extension is shared from GitHub instead: see "Install" in the top README.)

Any other web page is never sniffed. The popup shows its title and one
**Download on snapvideodl.com** button. `background.js` opens
`https://snapvideodl.com/?url=<page>` and, once it has loaded, puts the
link in the site's box and presses Enter (`chrome.scripting`), so the
lookup starts even on site versions that do not read `?url=`.

**Vimeo is not supported.** Vimeo now locks its streams with Widevine DRM
(checked on 20 Dec 2026: even a free public video's DASH playlist has
`ContentProtection`). The extension never gets around DRM, so it has no
Vimeo permissions; on a Vimeo page the popup says the video is protected.

**WhatsApp Web is not supported.** WhatsApp encrypts every media file end to
end and decrypts it inside the page, so there is no video file to save.
Use the download button inside WhatsApp.

Halal filter: the extension only works on the sites listed below. It has no
host permission for any adult site.

## Load it unpacked (for testing)

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose this folder.
4. Pin SnapVideoDL from the puzzle-piece menu.
5. Open a reel, post or video, press play, wait a few seconds, then click the
   SnapVideoDL icon.

Tested live on 20 Dec 2026: Instagram reels, Facebook watch and reels, X
posts, TikTok, Snapchat Spotlight and Pinterest pins. Not yet tested live:
Reddit (it blocks automated test browsers; covered by unit tests) and
LinkedIn (it needs a log-in; built from LinkedIn's known data format).

After changing a file, click the reload arrow on the extension's card in
`chrome://extensions`, then reload the video page.

## Tests

```
node --test tests
```

The classifier tests always run. The joiner tests make small test clips with
`ffmpeg` and check the result with `ffprobe`; they are skipped when those are
not on PATH.

## Permissions and why each is needed

| Permission | Why |
|---|---|
| `webRequest` | See which video and audio files the open tab loads, to list them in the popup. Observe only: nothing is blocked or changed. |
| `downloads` | Save the chosen file to the Downloads folder. |
| `storage` | Remember, per tab and only until the browser closes (`storage.session`), which files the tab has loaded. |
| `activeTab` | Read the address and title of the current tab when the user clicks the icon (to know which site it is, and to open the website with that link). |
| `scripting` | Put the page link into the box on snapvideodl.com and start the lookup, after the user clicks **Download on snapvideodl.com**. |
| Host: `snapvideodl.com` | The only page `scripting` runs on. |
| Host: `instagram.com`, `facebook.com`, `x.com`, `twitter.com`, `reddit.com`, `tiktok.com`, `snapchat.com`, `pinterest.com`, `linkedin.com` | Run the content scripts that read each site's own video data, and notice when a new page opens in the tab. |
| Host: `cdninstagram.com`, `fbcdn.net`, `twimg.com`, `redd.it`, `redditmedia.com`, `tiktokcdn.com`, `tiktokcdn-us.com`, `sc-cdn.net`, `pinimg.com`, `licdn.com` | See the media files those sites load, and download the two tracks that are joined into one MP4. |

The extension has no analytics and no remote code. On its own it makes one
request only: twice a day at most `background.js` asks the GitHub API
(`api.github.com/repos/asadullah53/snapvideodl-extension/releases/latest`)
for the latest release number. When it is newer than the manifest version,
the icon shows NEW and the popup shows a "Download update" banner. Chrome
never updates an unpacked extension itself, so the user still unzips the new
version over the old folder and clicks reload. Only when the user clicks **Download on
snapvideodl.com** does the current page's link go to snapvideodl.com (in
the opened page's address and box), exactly as if they had pasted it there.

## Files

| File | Job |
|---|---|
| `manifest.json` | Extension settings and permissions |
| `background.js` | Service worker: notes media files per tab |
| `content/page-hook.js` | Reads the site's own JSON for direct MP4 links (runs in the page) |
| `content/relay.js` | Passes those links to the service worker |
| `lib/classify.js` | What a URL is, and which clip it belongs to |
| `lib/mux.js` | Joins a picture-only and a sound-only MP4 |
| `popup.html`, `popup.js`, `popup.css` | The popup |
| `merge.html`, `merge.js` | Tab that downloads and joins two tracks |
| `icons/` | Drawn by `tools/make-icons.py` (Pillow): round brand-gradient badge with a download arrow |
| `tools/` | Icon script (not shipped) |
| `tests/` | Node tests (not shipped) |

## Publish a new version

1. Raise `version` in `manifest.json` (for example 1.2.0 to 1.3.0).
2. Commit and push.
3. Make a ZIP of the extension files (no `tests`, no `DEVELOPING.md`) named
   `snapvideodl-extension.zip`, and publish it:
   `gh release create v1.3.0 snapvideodl-extension.zip --title "SnapVideoDL 1.3.0"`
4. Within 12 hours every installed copy shows NEW and a Download update banner.
