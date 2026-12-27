'use strict';
// OBS Music Overlay - Electron main process.
// Owns the player state, the music library, tag editing and the overlay server.
const { app, BrowserWindow, ipcMain, dialog, clipboard, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { readTags, writeTags, isTagEditable } = require('./src/main/tags');
const { isAudioFile, trackId, fieldsFromTags, titleFromPath, makeTrack, walkAudioFiles } = require('./src/main/library');
const { createOverlayServer } = require('./src/main/server');

const AUDIO_FILTERS = [
  { name: 'Audio files', extensions: ['mp3', 'flac', 'm4a', 'm4b', 'mp4', 'wav', 'ogg', 'oga', 'opus', 'aac', 'webm'] },
];
const OVERLAY_DEFAULTS = { showCover: true, showAlbum: true, showProgress: true, showTime: true, hideWhenPaused: false, accent: '#7dd3fc' };
const DEFAULT_PORT = 47800;
const MAX_COVER_BYTES = 12 * 1024 * 1024;

let state = null;
let server = null;
let controlWindow = null;
let overlayWindow = null;
let saveTimer = null;
let errorSeq = 0;
const coverCache = new Map();
// Playback clock: position at `at` (ms). While playing, the live position is extrapolated from it,
// so the overlay stays exact even if the player window is covered or minimized.
let anchor = { pos: 0, at: Date.now() };

function stateFile() {
  return path.join(app.getPath('userData'), 'state.json');
}

function defaultState() {
  return {
    tracks: [],
    currentId: null,
    selectedId: null,
    playing: false,
    position: 0,
    duration: 0,
    volume: 0.8,
    shuffle: false,
    repeat: 'off',
    overlay: { ...OVERLAY_DEFAULTS },
    port: DEFAULT_PORT,
  };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function loadState() {
  state = defaultState();
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    if (Array.isArray(raw.tracks)) {
      state.tracks = raw.tracks
        .filter((t) => t && typeof t.path === 'string' && typeof t.id === 'string')
        .filter((t) => fs.existsSync(t.path))
        .map((t) => ({
          id: t.id,
          path: t.path,
          rev: Number(t.rev) || 1,
          coverVersion: Number(t.coverVersion) || 0,
          taggable: !!t.taggable,
          hasCover: !!t.hasCover,
          title: t.title || titleFromPath(t.path),
          artist: t.artist || '',
          album: t.album || '',
          albumArtist: t.albumArtist || '',
          track: t.track || '',
          year: t.year || '',
          genre: t.genre || '',
          comment: t.comment || '',
        }));
    }
    if (typeof raw.volume === 'number') state.volume = clamp(raw.volume, 0, 1);
    if (typeof raw.shuffle === 'boolean') state.shuffle = raw.shuffle;
    if (['off', 'all', 'one'].includes(raw.repeat)) state.repeat = raw.repeat;
    if (raw.overlay && typeof raw.overlay === 'object') {
      for (const key of Object.keys(OVERLAY_DEFAULTS)) {
        if (typeof raw.overlay[key] === typeof OVERLAY_DEFAULTS[key]) state.overlay[key] = raw.overlay[key];
      }
    }
    if (Number.isInteger(raw.port) && raw.port > 1024 && raw.port < 65535) state.port = raw.port;
  } catch {
    // First start or unreadable file: use defaults.
  }
}

function persistNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  try {
    const data = {
      tracks: state.tracks,
      volume: state.volume,
      shuffle: state.shuffle,
      repeat: state.repeat,
      overlay: state.overlay,
      port: state.port,
    };
    const file = stateFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
  } catch {
    // Saving is best effort.
  }
}

function persist() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(persistNow, 300);
}

function overlayUrl() {
  return `http://127.0.0.1:${state.port}/overlay`;
}

function coverUrl(track) {
  return `http://127.0.0.1:${state.port}/cover/${track.id}?v=${track.coverVersion}`;
}

function currentTrack() {
  return state.tracks.find((t) => t.id === state.currentId) || null;
}

function publicState() {
  return {
    tracks: state.tracks.map((t) => ({
      id: t.id,
      path: t.path,
      fileName: path.basename(t.path),
      title: t.title,
      artist: t.artist,
      album: t.album,
      albumArtist: t.albumArtist,
      track: t.track,
      year: t.year,
      genre: t.genre,
      comment: t.comment,
      taggable: t.taggable,
      hasCover: t.hasCover,
      rev: t.rev,
      coverVersion: t.coverVersion,
      coverUrl: t.hasCover ? coverUrl(t) : null,
    })),
    currentId: state.currentId,
    selectedId: state.selectedId,
    playing: state.playing,
    position: livePosition(),
    duration: state.duration,
    volume: state.volume,
    shuffle: state.shuffle,
    repeat: state.repeat,
    overlay: { ...state.overlay },
    port: state.port,
    browserSourceUrl: overlayUrl(),
    overlayWindowOpen: !!(overlayWindow && !overlayWindow.isDestroyed()),
    error: state.error || null,
    errorSeq,
  };
}

function overlayState() {
  const t = currentTrack();
  return {
    playing: state.playing,
    position: livePosition(),
    duration: state.duration,
    title: t ? t.title : '',
    artist: t ? t.artist : '',
    album: t ? t.album : '',
    cover: t && t.hasCover ? coverUrl(t) : null,
    accent: state.overlay.accent,
    options: state.overlay,
    updatedAt: Date.now(),
  };
}

function getCover(id) {
  const t = state.tracks.find((x) => x.id === id);
  if (!t || !t.hasCover) return null;
  const key = `${id}:${t.coverVersion}`;
  if (coverCache.has(key)) return coverCache.get(key);
  const tags = readTags(t.path);
  const pic = tags.picture ? { mime: tags.picture.mime || 'image/jpeg', data: tags.picture.data } : null;
  coverCache.set(key, pic);
  return pic;
}

function broadcast() {
  if (!state) return;
  if (controlWindow && !controlWindow.isDestroyed()) {
    controlWindow.webContents.send('state', publicState());
  }
  if (server) server.broadcast(overlayState());
}

function sendPlayer(msg) {
  if (controlWindow && !controlWindow.isDestroyed()) {
    controlWindow.webContents.send('player', msg);
  }
}

function reportError(message) {
  state.error = message;
  errorSeq++;
  broadcast();
}

function setAnchor(pos) {
  anchor = { pos: Math.max(0, pos), at: Date.now() };
  state.position = anchor.pos;
}

function livePosition() {
  if (!state.playing) return state.position;
  const p = anchor.pos + (Date.now() - anchor.at) / 1000;
  return state.duration > 0 ? Math.min(state.duration, p) : Math.max(0, p);
}

// ---------------------------------------------------------------- playback

function playTrack(id) {
  const t = state.tracks.find((x) => x.id === id);
  if (!t) return;
  if (!fs.existsSync(t.path)) {
    reportError(`File not found: ${path.basename(t.path)}`);
    return;
  }
  state.currentId = id;
  state.selectedId = id;
  setAnchor(0);
  state.duration = 0;
  state.playing = true;
  state.error = null;
  sendPlayer({ type: 'load', url: pathToFileURL(t.path).href, autoplay: true });
  broadcast();
  persist();
}

function pausePlayback() {
  state.position = livePosition();
  state.playing = false;
  sendPlayer({ type: 'pause' });
  broadcast();
}

function resumePlayback() {
  if (!currentTrack()) {
    const id = state.selectedId || state.tracks[0]?.id;
    if (id) playTrack(id);
    return;
  }
  // Play again from the start when the track had reached its end.
  const atEnd = state.duration > 0 && state.position >= state.duration - 0.05;
  if (atEnd) {
    setAnchor(0);
    sendPlayer({ type: 'seek', time: 0 });
  } else {
    anchor = { pos: state.position, at: Date.now() };
  }
  state.playing = true;
  state.error = null;
  sendPlayer({ type: 'play' });
  broadcast();
}

function nextTrack(auto) {
  const list = state.tracks;
  if (!list.length) return;
  const i = list.findIndex((t) => t.id === state.currentId);

  if (auto && state.repeat === 'one' && i >= 0) {
    const t = list[i];
    setAnchor(0);
    state.duration = 0;
    state.playing = true;
    sendPlayer({ type: 'load', url: pathToFileURL(t.path).href, autoplay: true });
    broadcast();
    return;
  }
  if (auto && state.repeat === 'off' && !state.shuffle && i >= list.length - 1) {
    state.playing = false;
    state.position = state.duration;
    sendPlayer({ type: 'stop' });
    broadcast();
    return;
  }
  let n;
  if (state.shuffle) {
    if (list.length === 1) n = 0;
    else {
      do { n = Math.floor(Math.random() * list.length); } while (n === i);
    }
  } else {
    n = i < 0 ? 0 : (i + 1) % list.length;
  }
  playTrack(list[n].id);
}

function prevTrack() {
  const list = state.tracks;
  if (!list.length) return;
  if (state.position > 3 && currentTrack()) {
    setAnchor(0);
    state.playing = true;
    sendPlayer({ type: 'seek', time: 0 });
    sendPlayer({ type: 'play' });
    broadcast();
    return;
  }
  const i = list.findIndex((t) => t.id === state.currentId);
  playTrack(list[(i - 1 + list.length) % list.length].id);
}

function stopPlayback() {
  state.playing = false;
  setAnchor(0);
  state.duration = 0;
  sendPlayer({ type: 'stop' });
  if (controlWindow && !controlWindow.isDestroyed()) controlWindow.webContents.send('player', { type: 'unload' });
}

function handleCommand(cmd) {
  if (!cmd || typeof cmd !== 'object') return;
  switch (cmd.type) {
    case 'toggle': state.playing ? pausePlayback() : resumePlayback(); break;
    case 'play': resumePlayback(); break;
    case 'pause': pausePlayback(); break;
    case 'next': nextTrack(false); break;
    case 'prev': prevTrack(); break;
    case 'seek': {
      const time = clamp(Number(cmd.time) || 0, 0, state.duration || 0);
      setAnchor(time);
      sendPlayer({ type: 'seek', time });
      broadcast();
      break;
    }
    case 'volume': {
      state.volume = clamp(Number(cmd.value) || 0, 0, 1);
      sendPlayer({ type: 'volume', value: state.volume });
      broadcast();
      persist();
      break;
    }
    case 'shuffle':
      state.shuffle = !state.shuffle;
      broadcast();
      persist();
      break;
    case 'repeat':
      state.repeat = state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off';
      broadcast();
      persist();
      break;
    default: break;
  }
}

function handlePlayerEvent(ev) {
  if (!ev || typeof ev !== 'object') return;
  switch (ev.type) {
    case 'time': {
      const pos = Number(ev.position);
      const dur = Number(ev.duration);
      if (Number.isFinite(dur) && dur > 0) state.duration = dur;
      if (Number.isFinite(pos)) {
        if (state.playing) {
          anchor = { pos: Math.max(0, pos), at: Date.now() };
          state.position = anchor.pos;
        } else {
          state.position = Math.max(0, pos);
        }
      }
      broadcast();
      break;
    }
    case 'ended':
      if (state.playing) nextTrack(true);
      break;
    case 'error': {
      const t = currentTrack();
      state.position = livePosition();
      state.playing = false;
      reportError(ev.message || `Could not play ${t ? t.title : 'this file'}.`);
      break;
    }
    default: break;
  }
}

// ---------------------------------------------------------------- library

function addPaths(paths) {
  let added = 0;
  for (const p of paths) {
    if (!p || !isAudioFile(p)) continue;
    const id = trackId(p);
    if (state.tracks.some((t) => t.id === id)) continue;
    if (!fs.existsSync(p)) continue;
    state.tracks.push(makeTrack(p));
    added++;
  }
  if (added) {
    broadcast();
    persist();
  }
  return added;
}

function removeTrack(id) {
  const i = state.tracks.findIndex((t) => t.id === id);
  if (i < 0) return;
  state.tracks.splice(i, 1);
  for (const key of [...coverCache.keys()]) if (key.startsWith(`${id}:`)) coverCache.delete(key);
  if (state.currentId === id) {
    state.currentId = null;
    stopPlayback();
  }
  if (state.selectedId === id) state.selectedId = null;
  broadcast();
  persist();
}

function clearLibrary() {
  state.tracks = [];
  state.currentId = null;
  state.selectedId = null;
  coverCache.clear();
  stopPlayback();
  broadcast();
  persist();
}

// ---------------------------------------------------------------- overlay window

function openOverlayWindow() {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.show();
    overlayWindow.focus();
    return;
  }
  overlayWindow = new BrowserWindow({
    width: 560,
    height: 150,
    transparent: true,
    frame: false,
    resizable: false,
    movable: true,
    alwaysOnTop: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    icon: ICON_PATH,
    title: 'Music Overlay',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  overlayWindow.loadURL(overlayUrl());
  overlayWindow.on('closed', () => {
    overlayWindow = null;
    broadcast();
  });
  broadcast();
}

function closeOverlayWindow() {
  if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.close();
}

// ---------------------------------------------------------------- windows & IPC

function createControlWindow() {
  controlWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 1020,
    minHeight: 680,
    backgroundColor: '#0b0d12',
    icon: ICON_PATH,
    title: 'OBS Music Overlay',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'src', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      autoplayPolicy: 'no-user-gesture-required',
      backgroundThrottling: false,
    },
  });
  controlWindow.loadFile(path.join(__dirname, 'src', 'renderer', 'index.html'));
  controlWindow.once('ready-to-show', () => controlWindow.show());
  controlWindow.webContents.on('did-finish-load', () => {
    controlWindow.webContents.send('state', publicState());
  });
  controlWindow.webContents.on('before-input-event', (_event, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') controlWindow.webContents.toggleDevTools();
  });
  controlWindow.on('closed', () => { controlWindow = null; });
}

function registerIpc() {
  ipcMain.handle('app:get-state', () => publicState());

  ipcMain.handle('library:add-files', async () => {
    const res = await dialog.showOpenDialog(controlWindow, {
      title: 'Add music files',
      properties: ['openFile', 'multiSelections'],
      filters: AUDIO_FILTERS,
    });
    if (res.canceled || !res.filePaths.length) return { added: 0, canceled: true };
    return { added: addPaths(res.filePaths), canceled: false };
  });

  ipcMain.handle('library:add-folder', async () => {
    const res = await dialog.showOpenDialog(controlWindow, {
      title: 'Add a music folder',
      properties: ['openDirectory'],
    });
    if (res.canceled || !res.filePaths.length) return { added: 0, canceled: true };
    const files = [];
    for (const dir of res.filePaths) walkAudioFiles(dir, files);
    return { added: addPaths(files), canceled: false, found: files.length };
  });

  ipcMain.handle('library:remove', (_e, id) => { removeTrack(String(id)); return { ok: true }; });
  ipcMain.handle('library:clear', () => { clearLibrary(); return { ok: true }; });

  ipcMain.handle('track:select', (_e, id) => {
    if (!state.tracks.some((t) => t.id === id)) return { ok: false };
    state.selectedId = id;
    broadcast();
    return { ok: true };
  });
  ipcMain.handle('track:play', (_e, id) => { playTrack(String(id)); return { ok: true }; });

  ipcMain.handle('player:command', (_e, cmd) => { handleCommand(cmd); return { ok: true }; });
  ipcMain.on('player:event', (_e, ev) => handlePlayerEvent(ev));

  ipcMain.handle('tags:pick-cover', async () => {
    const res = await dialog.showOpenDialog(controlWindow, {
      title: 'Choose cover image',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png'] }],
    });
    if (res.canceled || !res.filePaths.length) return { ok: false, canceled: true };
    const file = res.filePaths[0];
    try {
      const stat = fs.statSync(file);
      if (stat.size > MAX_COVER_BYTES) {
        return { ok: false, error: 'The image is too large. Use an image under 12 MB.' };
      }
      const data = fs.readFileSync(file);
      const ext = path.extname(file).toLowerCase();
      const isPng = data.length >= 4 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47;
      const mime = ext === '.png' || isPng ? 'image/png' : 'image/jpeg';
      return { ok: true, name: path.basename(file), mime, size: stat.size, dataBase64: data.toString('base64') };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('tags:save', (_e, id, payload) => {
    const t = state.tracks.find((x) => x.id === id);
    if (!t) return { ok: false, error: 'Track not found.' };
    if (!isTagEditable(t.path)) return { ok: false, error: 'Tag editing is not supported for this file type.' };
    if (!fs.existsSync(t.path)) return { ok: false, error: 'The file no longer exists.' };

    const fields = payload && payload.fields ? payload.fields : {};
    const tags = {};
    for (const key of ['title', 'artist', 'album', 'albumArtist', 'track', 'year', 'genre', 'comment']) {
      tags[key] = String(fields[key] ?? '').trim();
    }
    let coverChanged = false;
    if (payload && payload.cover === null) {
      tags.cover = null;
      coverChanged = true;
    } else if (payload && payload.cover && typeof payload.cover.dataBase64 === 'string') {
      tags.cover = { mime: payload.cover.mime === 'image/png' ? 'image/png' : 'image/jpeg', data: Buffer.from(payload.cover.dataBase64, 'base64') };
      coverChanged = true;
    }

    try {
      writeTags(t.path, tags);
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }

    const fresh = readTags(t.path);
    Object.assign(t, fieldsFromTags(fresh));
    if (!t.title) t.title = titleFromPath(t.path);
    t.hasCover = !!fresh.picture;
    t.taggable = true;
    t.rev++;
    if (coverChanged) {
      t.coverVersion++;
      for (const key of [...coverCache.keys()]) if (key.startsWith(`${t.id}:`)) coverCache.delete(key);
    }
    broadcast();
    persist();
    return { ok: true };
  });

  ipcMain.handle('overlay:update', (_e, patch) => {
    if (!patch || typeof patch !== 'object') return { ok: false };
    for (const key of Object.keys(OVERLAY_DEFAULTS)) {
      if (key === 'accent') {
        if (typeof patch.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(patch.accent)) state.overlay.accent = patch.accent.toLowerCase();
      } else if (typeof patch[key] === 'boolean') {
        state.overlay[key] = patch[key];
      }
    }
    broadcast();
    persist();
    return { ok: true };
  });

  ipcMain.handle('overlay:toggle-window', () => {
    if (overlayWindow && !overlayWindow.isDestroyed()) closeOverlayWindow();
    else openOverlayWindow();
    return { ok: true, open: !!(overlayWindow && !overlayWindow.isDestroyed()) };
  });

  ipcMain.handle('app:copy', (_e, text) => {
    clipboard.writeText(String(text ?? ''));
    return { ok: true };
  });
}

const APP_ID = 'com.obsmo.musicoverlay';
const ICON_PATH = path.join(__dirname, 'build', 'icon.ico');

let started = false;

async function start() {
  if (started) return { get controlWindow() { return controlWindow; }, get overlayWindow() { return overlayWindow; } };
  started = true;

  if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
    return null;
  }
  app.on('second-instance', () => {
    if (controlWindow && !controlWindow.isDestroyed()) {
      if (controlWindow.isMinimized()) controlWindow.restore();
      controlWindow.show();
      controlWindow.focus();
    }
  });

  await app.whenReady();
  loadState();

  server = createOverlayServer({ getState: overlayState, getCover });
  try {
    state.port = await server.listen(state.port || DEFAULT_PORT);
  } catch (err) {
    dialog.showErrorBox('OBS Music Overlay', `Could not start the overlay server.\n\n${err.message || err}`);
  }

  registerIpc();
  Menu.setApplicationMenu(null);
  createControlWindow();

  app.on('before-quit', () => {
    persistNow();
    if (server) server.close();
  });
  app.on('window-all-closed', () => app.quit());

  return {
    get controlWindow() { return controlWindow; },
    get overlayWindow() { return overlayWindow; },
    get state() { return state; },
    server,
    publicState,
    addPaths,
    playTrack,
    openOverlayWindow,
  };
}

module.exports = { start };
