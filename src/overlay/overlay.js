'use strict';
(function () {
  var root = document.getElementById('root');
  var els = {
    cover: document.getElementById('cover'),
    title: document.getElementById('title'),
    artist: document.getElementById('artist'),
    album: document.getElementById('album'),
    fill: document.getElementById('fill'),
    timeCur: document.getElementById('time-cur'),
    timeDur: document.getElementById('time-dur'),
  };

  if (/Electron/i.test(navigator.userAgent)) {
    document.documentElement.classList.add('electron');
  }

  var cur = null;
  var syncAt = 0;
  var coverSrc = '';
  var coverFailed = false;
  var lastText = { title: null, artist: null, album: null };

  els.cover.addEventListener('error', function () {
    coverFailed = true;
    root.classList.remove('has-cover');
  });
  els.cover.addEventListener('load', function () {
    if (els.cover.getAttribute('src')) {
      coverFailed = false;
      root.classList.add('has-cover');
    }
  });

  function fmtTime(t) {
    if (!isFinite(t) || t < 0) t = 0;
    var total = Math.floor(t);
    var m = Math.floor(total / 60);
    var s = total % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  function livePosition() {
    if (!cur) return 0;
    if (!cur.playing) return Math.max(0, cur.position || 0);
    var p = (cur.position || 0) + (performance.now() - syncAt) / 1000;
    if (cur.duration > 0) p = Math.min(cur.duration, p);
    return Math.max(0, p);
  }

  function setText(key, value) {
    if (lastText[key] === value) return;
    lastText[key] = value;
    els[key].textContent = value;
  }

  function apply(state) {
    cur = state || {};
    syncAt = performance.now();
    var o = cur.options || {};

    root.style.setProperty('--accent', /^#[0-9a-fA-F]{6}$/.test(cur.accent || '') ? cur.accent : '#7dd3fc');
    root.classList.toggle('playing', !!cur.playing);
    root.classList.toggle('no-cover', !o.showCover);
    root.classList.toggle('no-album', !o.showAlbum);
    root.classList.toggle('no-progress', !o.showProgress);
    root.classList.toggle('no-time', !o.showTime);

    var title = cur.title || '';
    var artist = cur.artist || '';
    var album = cur.album || '';
    setText('title', title || 'Nothing playing');
    setText('artist', artist);
    setText('album', album && album !== title ? album : '');
    els.artist.style.display = artist ? '' : 'none';
    els.album.style.display = album && album !== title ? '' : 'none';

    // Cover art
    if (cur.cover) {
      if (coverSrc !== cur.cover) {
        coverSrc = cur.cover;
        coverFailed = false;
        root.classList.remove('has-cover');
        els.cover.setAttribute('src', cur.cover);
      }
      if (!coverFailed) root.classList.add('has-cover');
    } else {
      if (coverSrc) {
        coverSrc = '';
        els.cover.removeAttribute('src');
      }
      coverFailed = false;
      root.classList.remove('has-cover');
    }

    // Show or hide the widget
    var hasTrack = !!(title || artist);
    var hidden = !hasTrack || (o.hideWhenPaused && !cur.playing);
    root.classList.toggle('is-hidden', hidden);
    root.classList.toggle('no-track', !hasTrack);

    paint();
  }

  function paint() {
    var pos = livePosition();
    var dur = cur && cur.duration > 0 ? cur.duration : 0;
    var pct = dur > 0 ? Math.min(100, (pos / dur) * 100) : 0;
    els.fill.style.width = pct.toFixed(2) + '%';
    els.timeCur.textContent = fmtTime(pos);
    els.timeDur.textContent = fmtTime(dur);
  }

  function loop() {
    if (cur && cur.playing) paint();
    requestAnimationFrame(loop);
  }

  var source = new EventSource('/events');
  source.addEventListener('state', function (event) {
    try {
      apply(JSON.parse(event.data));
    } catch (err) {
      // Ignore a broken message and wait for the next one.
    }
  });
  // EventSource reconnects by itself. Refresh the state when the source comes back.
  source.onopen = function () {
    coverFailed = false;
  };

  requestAnimationFrame(loop);
})();
