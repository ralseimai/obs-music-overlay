'use strict';
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var audio = $('audio');
  var FIELDS = ['title', 'artist', 'album', 'albumArtist', 'track', 'year', 'genre', 'comment'];
  var NOTE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l11-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="17" cy="16" r="3"></circle></svg>';

  var S = null;
  var libSig = '';
  var editorKey = '';
  var pendingCover; // undefined = keep cover in file, null = remove cover, object = new image
  var saving = false;
  var editorMsg = null; // { text, cls, keepFor }
  var toastTimer = null;
  var lastErrorSeq = 0;
  var dragSeek = false;

  // ------------------------------------------------------------ helpers

  function fmt(t) {
    if (!isFinite(t) || t <= 0) return '0:00';
    var total = Math.floor(t);
    var m = Math.floor(total / 60);
    var s = total % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  function setPct(range, pct) {
    range.style.setProperty('--pct', Math.max(0, Math.min(100, pct)).toFixed(2) + '%');
  }

  function toast(text, isError) {
    var el = $('toast');
    el.textContent = text;
    el.classList.toggle('error', !!isError);
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2800);
  }

  // ------------------------------------------------------------ state render

  function applyState(s) {
    S = s;
    $('pill-url').textContent = s.browserSourceUrl;
    $('overlay-url').value = s.browserSourceUrl;
    renderLibrary(s);
    renderNow(s);
    renderEditor(s);
    renderOverlaySettings(s);
    if (s.errorSeq && s.errorSeq !== lastErrorSeq) {
      lastErrorSeq = s.errorSeq;
      toast(s.error || 'Playback error', true);
    }
  }

  function renderLibrary(s) {
    var sig = JSON.stringify([
      s.tracks.map(function (t) { return [t.id, t.rev, t.coverVersion, t.hasCover, t.title, t.artist, t.album]; }),
      s.currentId,
      s.selectedId,
    ]);
    var ul = $('track-list');
    if (sig !== libSig) {
      libSig = sig;
      ul.innerHTML = '';
      s.tracks.forEach(function (t) {
        var li = document.createElement('li');
        li.className = 'track' + (t.id === s.currentId ? ' current' : '') + (t.id === s.selectedId ? ' selected' : '');
        li.dataset.id = t.id;

        var cov = document.createElement('div');
        cov.className = 't-cover';
        cov.title = 'Play';
        if (t.coverUrl) {
          var img = document.createElement('img');
          img.src = t.coverUrl;
          img.alt = '';
          img.draggable = false;
          cov.appendChild(img);
        } else {
          cov.innerHTML = NOTE_SVG;
        }

        var meta = document.createElement('div');
        meta.className = 't-meta';
        var ti = document.createElement('div');
        ti.className = 't-title';
        ti.textContent = t.title;
        var sub = document.createElement('div');
        sub.className = 't-sub';
        sub.textContent = [t.artist || 'Unknown artist', t.album].filter(Boolean).join(' · ');
        meta.appendChild(ti);
        meta.appendChild(sub);

        var state = document.createElement('div');
        state.className = 't-state';
        state.innerHTML = '<span class="eq"><i></i><i></i><i></i></span>';

        var rm = document.createElement('button');
        rm.className = 't-remove';
        rm.title = 'Remove from library (the file is not deleted)';
        rm.textContent = '×';

        li.appendChild(cov);
        li.appendChild(meta);
        li.appendChild(state);
        li.appendChild(rm);
        ul.appendChild(li);
      });
    }
    var curLi = ul.querySelector('.track.current');
    if (curLi) curLi.classList.toggle('playing', !!s.playing);
    $('lib-empty').classList.toggle('hidden', s.tracks.length > 0);
    $('lib-count').textContent = s.tracks.length ? s.tracks.length + (s.tracks.length === 1 ? ' track' : ' tracks') : '';
    $('btn-clear').classList.toggle('hidden', s.tracks.length === 0);
  }

  function renderNow(s) {
    var t = null;
    for (var i = 0; i < s.tracks.length; i++) if (s.tracks[i].id === s.currentId) t = s.tracks[i];
    var cover = $('np-cover');
    var img = $('np-cover-img');
    if (t && t.coverUrl) {
      if (img.getAttribute('src') !== t.coverUrl) img.src = t.coverUrl;
      cover.classList.add('has-cover');
    } else {
      img.removeAttribute('src');
      cover.classList.remove('has-cover');
    }
    $('np-title').textContent = t ? t.title : 'Nothing playing';
    $('np-artist').textContent = t ? (t.artist || 'Unknown artist') : 'Add music from your library to start';
    $('np-album').textContent = t ? t.album : '';

    $('icon-play').classList.toggle('hidden', !!s.playing);
    $('icon-pause').classList.toggle('hidden', !s.playing);
    $('btn-shuffle').classList.toggle('active', !!s.shuffle);
    $('btn-repeat').classList.toggle('active', s.repeat !== 'off');
    $('repeat-one-badge').classList.toggle('hidden', s.repeat !== 'one');
    $('btn-repeat').title = 'Repeat: ' + (s.repeat === 'off' ? 'off' : s.repeat === 'all' ? 'all tracks' : 'one track');

    var seek = $('seek');
    seek.disabled = !(s.duration > 0);
    if (!dragSeek) {
      var v = s.duration > 0 ? Math.round((s.position / s.duration) * 1000) : 0;
      seek.value = String(v);
      setPct(seek, v / 10);
      $('np-cur').textContent = fmt(s.position);
    } else {
      setPct(seek, (Number(seek.value) || 0) / 10);
    }
    $('np-dur').textContent = fmt(s.duration);

    var vol = $('volume');
    vol.value = String(s.volume);
    setPct(vol, s.volume * 100);
  }

  // ------------------------------------------------------------ metadata editor

  function editorTrack() {
    if (!S) return null;
    for (var i = 0; i < S.tracks.length; i++) if (S.tracks[i].id === S.selectedId) return S.tracks[i];
    return null;
  }

  function isDirty(t) {
    if (!t) return false;
    if (pendingCover !== undefined) return true;
    for (var i = 0; i < FIELDS.length; i++) {
      var f = FIELDS[i];
      if ($('f-' + f).value.trim() !== (t[f] || '')) return true;
    }
    return false;
  }

  function paintEditorCover(t) {
    var box = $('cover-preview');
    var img = $('cover-img');
    var src = '';
    if (pendingCover && pendingCover.dataBase64) src = 'data:' + pendingCover.mime + ';base64,' + pendingCover.dataBase64;
    else if (pendingCover === null) src = '';
    else if (t && t.coverUrl) src = t.coverUrl;
    if (src) {
      img.src = src;
      box.classList.add('has-cover');
    } else {
      img.removeAttribute('src');
      box.classList.remove('has-cover');
    }
  }

  function loadEditor(t) {
    for (var i = 0; i < FIELDS.length; i++) {
      var f = FIELDS[i];
      $('f-' + f).value = t ? (t[f] || '') : '';
    }
    if (!editorMsg || editorMsg.keepFor !== (t && t.id)) editorMsg = null;
    paintEditorCover(t);
    $('editor-file').textContent = t ? t.fileName : 'Select a track in the library to edit its tags.';
    var badge = $('editor-format');
    if (t) {
      var ext = (t.fileName.split('.').pop() || '').toUpperCase();
      badge.textContent = t.taggable ? ext + ' · editable' : ext + ' · read only';
      badge.className = 'badge' + (t.taggable ? '' : ' warn');
    } else {
      badge.className = 'badge hidden';
    }
  }

  function updateEditorControls(t) {
    var editable = !!t && t.taggable && !saving;
    for (var i = 0; i < FIELDS.length; i++) $('f-' + FIELDS[i]).disabled = !editable;

    var dirty = editable && isDirty(t);
    var hasCoverNow = pendingCover === undefined ? !!(t && t.hasCover) : pendingCover !== null;
    $('btn-pick-cover').disabled = !editable;
    $('btn-remove-cover').disabled = !editable || !hasCoverNow;
    $('btn-save').disabled = !editable || !dirty;
    $('btn-revert').disabled = !editable || !dirty;
    $('btn-save').textContent = saving ? 'Saving…' : 'Save changes';

    var msg = editorMsg;
    if (!msg && saving) msg = { text: 'Saving…', cls: '' };
    if (!msg && editable && dirty) msg = { text: 'Unsaved changes', cls: 'warn' };
    if (!msg && t && !t.taggable && !saving) {
      msg = { text: 'This format can be played, but its tags cannot be edited here. MP3, FLAC and M4A files are supported.', cls: 'warn' };
    }
    $('editor-status').textContent = msg ? msg.text : '';
    $('editor-status').className = 'status' + (msg && msg.cls ? ' ' + msg.cls : '');
  }

  function renderEditor() {
    var t = editorTrack();
    var key = t ? t.id + ':' + t.rev + ':' + t.coverVersion : '';
    if (key !== editorKey) {
      editorKey = key;
      pendingCover = undefined;
      loadEditor(t);
    }
    updateEditorControls(t);
  }

  function onFieldInput() {
    editorMsg = null;
    updateEditorControls(editorTrack());
  }

  async function saveEditor() {
    var t = editorTrack();
    if (!t || !t.taggable || saving) return;
    saving = true;
    editorMsg = null;
    updateEditorControls(t);
    var fields = {};
    for (var i = 0; i < FIELDS.length; i++) fields[FIELDS[i]] = $('f-' + FIELDS[i]).value;
    var cover;
    if (pendingCover === null) cover = null;
    else if (pendingCover) cover = { mime: pendingCover.mime, dataBase64: pendingCover.dataBase64 };

    var res;
    try {
      res = await window.api.saveTags(t.id, { fields: fields, cover: cover });
    } catch (err) {
      res = { ok: false, error: err && err.message ? err.message : String(err) };
    }
    saving = false;
    if (!res || !res.ok) {
      editorMsg = { text: res && res.error ? res.error : 'Could not save the tags.', cls: 'err', keepFor: t.id };
      toast(editorMsg.text, true);
      updateEditorControls(editorTrack());
      return;
    }
    pendingCover = undefined;
    editorKey = '';
    editorMsg = { text: 'Saved to the file.', cls: 'ok', keepFor: t.id };
    toast('Tags saved');
    renderEditor();
  }

  function revertEditor() {
    var t = editorTrack();
    if (!t) return;
    pendingCover = undefined;
    editorMsg = null;
    editorKey = '';
    renderEditor();
  }

  async function pickCover() {
    var t = editorTrack();
    if (!t || !t.taggable || saving) return;
    var res;
    try {
      res = await window.api.pickCover();
    } catch (err) {
      res = { ok: false, error: err && err.message ? err.message : String(err) };
    }
    if (!res || res.canceled) return;
    if (!res.ok) {
      toast(res.error || 'Could not load the image.', true);
      return;
    }
    pendingCover = { mime: res.mime, dataBase64: res.dataBase64, name: res.name };
    editorMsg = null;
    paintEditorCover(t);
    updateEditorControls(t);
  }

  function removeCover() {
    var t = editorTrack();
    if (!t || !t.taggable || saving) return;
    pendingCover = null;
    editorMsg = null;
    paintEditorCover(t);
    updateEditorControls(t);
  }

  // ------------------------------------------------------------ overlay settings

  function renderOverlaySettings(s) {
    var o = s.overlay;
    var boxes = document.querySelectorAll('input[data-opt]');
    for (var i = 0; i < boxes.length; i++) {
      var box = boxes[i];
      var val = !!o[box.dataset.opt];
      if (box.checked !== val) box.checked = val;
    }
    if ($('accent-picker').value.toLowerCase() !== (o.accent || '').toLowerCase()) $('accent-picker').value = o.accent;
    var sw = document.querySelectorAll('.swatch');
    for (var j = 0; j < sw.length; j++) {
      sw[j].classList.toggle('active', sw[j].dataset.color.toLowerCase() === (o.accent || '').toLowerCase());
    }
    $('btn-open-overlay-label').textContent = s.overlayWindowOpen ? 'Close overlay window' : 'Overlay window';
    $('btn-open-overlay').classList.toggle('active', !!s.overlayWindowOpen);
  }

  // ------------------------------------------------------------ player bridge

  function failPlay(err) {
    window.api.playerEvent({ type: 'error', message: 'Could not play this file. ' + (err && err.message ? err.message : '') });
  }

  function handlePlayer(msg) {
    if (!msg) return;
    switch (msg.type) {
      case 'load': {
        audio.src = msg.url;
        audio.load();
        if (S) audio.volume = S.volume;
        if (msg.autoplay) {
          var p = audio.play();
          if (p && p.catch) p.catch(failPlay);
        }
        break;
      }
      case 'play': {
        var p2 = audio.play();
        if (p2 && p2.catch) p2.catch(failPlay);
        break;
      }
      case 'pause':
      case 'stop':
        audio.pause();
        break;
      case 'unload':
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
        break;
      case 'seek':
        if (Number.isFinite(msg.time)) {
          try { audio.currentTime = msg.time; } catch (err) { /* not ready yet */ }
        }
        break;
      case 'volume':
        audio.volume = msg.value;
        break;
      default:
        break;
    }
  }

  // ------------------------------------------------------------ events

  function bindUi() {
    $('btn-add-files').addEventListener('click', async function () {
      var r = await window.api.addFiles();
      if (r && r.added) toast('Added ' + r.added + (r.added === 1 ? ' track' : ' tracks'));
      else if (r && !r.canceled) toast('Those files are already in the library.');
    });

    $('btn-add-folder').addEventListener('click', async function () {
      toast('Scanning folder…');
      var r = await window.api.addFolder();
      if (r && r.added) toast('Added ' + r.added + (r.added === 1 ? ' track' : ' tracks'));
      else if (r && !r.canceled) toast(r.found ? 'All files in that folder are already in the library.' : 'No audio files found in that folder.');
    });

    $('btn-clear').addEventListener('click', async function () {
      await window.api.clearLibrary();
      toast('Library cleared. Your files were not deleted.');
    });

    $('track-list').addEventListener('click', function (e) {
      var li = e.target.closest('.track');
      if (!li) return;
      var id = li.dataset.id;
      if (e.target.closest('.t-remove')) {
        window.api.removeTrack(id).then(function () { toast('Removed from the library. The file was not deleted.'); });
        return;
      }
      if (e.target.closest('.t-cover')) {
        window.api.playTrack(id);
        return;
      }
      window.api.selectTrack(id);
    });

    $('track-list').addEventListener('dblclick', function (e) {
      var li = e.target.closest('.track');
      if (!li || e.target.closest('.t-remove') || e.target.closest('.t-cover')) return;
      window.api.playTrack(li.dataset.id);
    });

    $('btn-play').addEventListener('click', function () { window.api.command({ type: 'toggle' }); });
    $('btn-next').addEventListener('click', function () { window.api.command({ type: 'next' }); });
    $('btn-prev').addEventListener('click', function () { window.api.command({ type: 'prev' }); });
    $('btn-shuffle').addEventListener('click', function () { window.api.command({ type: 'shuffle' }); });
    $('btn-repeat').addEventListener('click', function () { window.api.command({ type: 'repeat' }); });

    var seek = $('seek');
    seek.addEventListener('input', function () {
      dragSeek = true;
      var d = S && S.duration > 0 ? S.duration : 0;
      $('np-cur').textContent = fmt(d * (Number(seek.value) / 1000));
      setPct(seek, Number(seek.value) / 10);
    });
    seek.addEventListener('change', function () {
      var d = S && S.duration > 0 ? S.duration : 0;
      dragSeek = false;
      window.api.command({ type: 'seek', time: d * (Number(seek.value) / 1000) });
    });

    var vol = $('volume');
    vol.addEventListener('input', function () {
      var v = Number(vol.value);
      audio.volume = v;
      setPct(vol, v * 100);
      window.api.command({ type: 'volume', value: v });
    });

    // Metadata editor
    FIELDS.forEach(function (f) { $('f-' + f).addEventListener('input', onFieldInput); });
    $('btn-save').addEventListener('click', saveEditor);
    $('btn-revert').addEventListener('click', revertEditor);
    $('btn-pick-cover').addEventListener('click', pickCover);
    $('btn-remove-cover').addEventListener('click', removeCover);

    // Overlay panel
    var boxes = document.querySelectorAll('input[data-opt]');
    for (var i = 0; i < boxes.length; i++) {
      (function (box) {
        box.addEventListener('change', function () {
          var patch = {};
          patch[box.dataset.opt] = box.checked;
          window.api.updateOverlay(patch);
        });
      })(boxes[i]);
    }
    $('accent-picker').addEventListener('input', function () { window.api.updateOverlay({ accent: $('accent-picker').value }); });
    $('swatches').addEventListener('click', function (e) {
      var sw = e.target.closest('.swatch');
      if (sw) window.api.updateOverlay({ accent: sw.dataset.color });
    });
    $('btn-copy-url').addEventListener('click', async function () {
      if (!S) return;
      await window.api.copy(S.browserSourceUrl);
      toast('Browser source address copied');
    });
    $('overlay-url').addEventListener('focus', function (e) { e.target.select(); });
    $('btn-open-overlay').addEventListener('click', function () { window.api.toggleOverlayWindow(); });

    // Keyboard: Space toggles playback when not typing in a field.
    document.addEventListener('keydown', function (e) {
      var tag = (e.target && e.target.tagName) || '';
      if (e.code === 'Space' && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'BUTTON') {
        e.preventDefault();
        window.api.command({ type: 'toggle' });
      }
    });

    // Audio element events -> main process
    audio.addEventListener('timeupdate', function () {
      window.api.playerEvent({ type: 'time', position: audio.currentTime, duration: audio.duration });
    });
    // Timer fallback: timeupdate can pause when the window is covered or minimized.
    setInterval(function () {
      if (audio.getAttribute('src') && !audio.paused && !audio.ended) {
        window.api.playerEvent({ type: 'time', position: audio.currentTime, duration: audio.duration });
      }
    }, 250);
    audio.addEventListener('durationchange', function () {
      if (isFinite(audio.duration)) window.api.playerEvent({ type: 'time', position: audio.currentTime, duration: audio.duration });
    });
    audio.addEventListener('ended', function () { window.api.playerEvent({ type: 'ended' }); });
    audio.addEventListener('error', function () {
      if (audio.getAttribute('src')) window.api.playerEvent({ type: 'error', message: 'This file could not be played.' });
    });
  }

  async function init() {
    window.api.onState(applyState);
    window.api.onPlayer(handlePlayer);
    bindUi();
    try {
      var s = await window.api.getState();
      if (s) applyState(s);
    } catch (err) {
      toast('Could not load the app state.', true);
    }
  }

  init();
})();
