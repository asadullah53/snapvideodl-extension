/* SnapVideoDL merge tab: fetch the picture and sound files, join them, save one MP4. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var id = location.hash.slice(1);
  var job = null;
  var got = [0, 0], total = [0, 0];

  function status(t) { $('status').textContent = t; }
  function progress() {
    var all = total[0] + total[1];
    var pct = all ? (got[0] + got[1]) / all : 0;
    $('bar').style.width = Math.min(100, Math.round(pct * 90)) + '%';
    var mb = (got[0] + got[1]) / 1048576;
    status('Downloading… ' + mb.toFixed(1) + ' MB' + (all ? ' of ' + (all / 1048576).toFixed(1) + ' MB' : ''));
  }

  function fetchAll(url, i) {
    return fetch(url, { credentials: 'omit', cache: 'no-store' }).then(function (res) {
      if (!res.ok) throw new Error('The site answered ' + res.status + '. The link may have expired: reload the page and try again.');
      total[i] = Number(res.headers.get('content-length')) || 0;
      if (!res.body || !res.body.getReader) return res.arrayBuffer().then(function (b) { got[i] = b.byteLength; return new Uint8Array(b); });
      var reader = res.body.getReader();
      var parts = [];
      function pump() {
        return reader.read().then(function (r) {
          if (r.done) {
            var out = new Uint8Array(got[i]);
            var p = 0;
            parts.forEach(function (x) { out.set(x, p); p += x.length; });
            return out;
          }
          parts.push(r.value);
          got[i] += r.value.length;
          progress();
          return pump();
        });
      }
      return pump();
    });
  }

  function save(blob, filename) {
    var url = URL.createObjectURL(blob);
    return new Promise(function (resolve, reject) {
      chrome.downloads.download({ url: url, filename: filename, conflictAction: 'uniquify' }, function (dlId) {
        if (chrome.runtime.lastError || !dlId) { reject(new Error((chrome.runtime.lastError || {}).message || 'Download refused')); return; }
        // Free the memory once Chrome has finished writing the file.
        chrome.downloads.onChanged.addListener(function on(d) {
          if (d.id === dlId && d.state && d.state.current !== 'in_progress') {
            chrome.downloads.onChanged.removeListener(on);
            URL.revokeObjectURL(url);
          }
        });
        resolve();
      });
    });
  }

  function fail(err, files) {
    $('title').textContent = 'Could not join the files';
    $('bar').style.width = '0';
    status((err && err.message) || String(err));
    var a = $('actions');
    a.hidden = false;
    a.textContent = '';
    if (files) {
      var b = document.createElement('button');
      b.className = 'save primary';
      b.textContent = 'Save the two files separately';
      b.addEventListener('click', function () {
        var base = job.filename.replace(/\.mp4$/i, '');
        save(new Blob([files[0]], { type: 'video/mp4' }), base + ' (video only).mp4');
        save(new Blob([files[1]], { type: 'audio/mp4' }), base + ' (audio only).m4a');
        b.disabled = true; b.textContent = 'Saving both files…';
      });
      a.appendChild(b);
    }
  }

  function run() {
    $('name').textContent = job.filename;
    var files = null;
    Promise.all([fetchAll(job.video, 0), fetchAll(job.audio, 1)]).then(function (f) {
      files = f;
      status('Joining picture and sound…');
      $('bar').style.width = '95%';
      return new Promise(function (r) { setTimeout(r, 30); }); // let the page paint
    }).then(function () {
      var out;
      try { out = self.SVDLMux.muxAV(files[0], files[1]); } catch (e) { throw Object.assign(new Error('These files could not be joined (' + e.message + ').'), { files: files }); }
      return save(new Blob([out], { type: 'video/mp4' }), job.filename);
    }).then(function () {
      $('bar').style.width = '100%';
      $('title').textContent = 'Downloading to your Downloads folder';
      status('You can close this tab once the download has finished.');
      chrome.storage.session.remove('job:' + id);
    }).catch(function (e) { fail(e, e.files || null); });
  }

  if (!id) { fail(new Error('Nothing to do.')); return; }
  chrome.storage.session.get('job:' + id).then(function (r) {
    job = r['job:' + id];
    if (!job) { fail(new Error('This job has expired. Open SnapVideoDL on the video page again.')); return; }
    run();
  });
})();
