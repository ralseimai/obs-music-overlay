'use strict';
// Smoke test: starts the real app, adds generated tracks, plays one, checks the overlay server
// and saves screenshots of the control window and the overlay window.
// Run with: electron test/smoke.js     (results go to %TEMP%/obsmo-smoke/result.json)
const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');
const { writeTags, readTags } = require('../src/main/tags');

const OUT = process.env.SMOKE_OUT || path.join(os.tmpdir(), 'obsmo-smoke');
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const result = { ok: false, steps: [], errors: [] };

function report(step, data) {
  result.steps.push(data === undefined ? step : { step, data });
  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(result, null, 2));
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function ff(args) {
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'pipe' });
}

function httpGet(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

function httpSse(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let buf = '';
      const timer = setTimeout(() => { req.destroy(); reject(new Error('SSE timeout')); }, timeoutMs);
      res.on('data', (c) => {
        buf += c.toString('utf8');
        if (buf.includes('\n\n') && buf.includes('event: state')) {
          clearTimeout(timer);
          req.destroy();
          resolve(buf);
        }
      });
    });
    req.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
  });
}

async function waitForLoad(win, ms = 15000) {
  if (win.webContents && !win.webContents.isLoading()) return;
  await Promise.race([
    new Promise((resolve) => win.webContents.once('did-finish-load', resolve)),
    sleep(ms),
  ]);
}

async function run() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const media = path.join(OUT, 'media');
  fs.mkdirSync(media);
  app.setPath('userData', path.join(OUT, 'userdata'));

  const coverPng = path.join(media, 'cover.png');
  ff(['-f', 'lavfi', '-i', 'color=c=0x7dd3fc:s=320x320', '-frames:v', '1', coverPng]);

  const mp3 = path.join(media, '01 Midnight Drive.mp3');
  const flac = path.join(media, '02 Solar Fields.flac');
  const m4a = path.join(media, '03 No Cover Track.m4a');
  ff(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:a', 'libmp3lame', '-b:a', '96k', mp3]);
  ff(['-f', 'lavfi', '-i', 'sine=frequency=330:duration=4', '-c:a', 'flac', flac]);
  ff(['-f', 'lavfi', '-i', 'sine=frequency=550:duration=4', '-c:a', 'aac', '-b:a', '96k', m4a]);

  writeTags(mp3, {
    title: 'Midnight Drive', artist: 'Neon Skyline', album: 'After Hours', albumArtist: 'Neon Skyline',
    track: '1', year: '2025', genre: 'Synthwave', comment: 'Smoke test track',
    cover: { mime: 'image/png', data: fs.readFileSync(coverPng) },
  });
  writeTags(flac, {
    title: 'Solar Fields', artist: 'Aurora Lane', album: 'Daylight', track: '2', year: '2024', genre: 'Ambient', comment: '',
    cover: { mime: 'image/png', data: fs.readFileSync(coverPng) },
  });
  writeTags(m4a, { title: 'No Cover Track', artist: 'Plain Artist', album: 'Plain Album', track: '3', year: '2023', genre: 'Pop', comment: '', cover: null });
  report('fixtures created');

  const main = require('../main.js');
  const ctx = await main.start();
  if (!ctx) throw new Error('App did not start (single instance lock?)');
  report('app started', { port: ctx.state.port });

  const control = ctx.controlWindow;
  await waitForLoad(control);
  await sleep(600);

  const added = ctx.addPaths([mp3, flac, m4a]);
  report('tracks added', { added, tracks: ctx.publicState().tracks.map((t) => ({ title: t.title, artist: t.artist, taggable: t.taggable, hasCover: t.hasCover })) });

  // Select the third track for the editor, then play the first.
  control.webContents.send('state', ctx.publicState());
  ctx.state.selectedId = ctx.publicState().tracks[0].id;
  const firstId = ctx.state.tracks[0].id;
  ctx.playTrack(firstId);
  await sleep(2600);

  const s = ctx.publicState();
  report('playback state', {
    playing: s.playing, position: Number(s.position.toFixed(2)), duration: Number(s.duration.toFixed(2)),
    currentId: s.currentId, error: s.error, browserSourceUrl: s.browserSourceUrl,
  });

  // The overlay position must advance even while the control window is covered.
  const p1 = ctx.publicState().position;
  await sleep(1000);
  const p2 = ctx.publicState().position;
  report('position advances', { p1: Number(p1.toFixed(2)), p2: Number(p2.toFixed(2)), advanced: p2 > p1 + 0.5 });

  // Control window screenshot
  const shot1 = await control.webContents.capturePage();
  fs.writeFileSync(path.join(OUT, 'control.png'), shot1.toPNG());
  report('control screenshot saved', { size: shot1.getSize() });

  // Overlay server checks
  const base = `http://127.0.0.1:${s.port}`;
  const html = await httpGet(`${base}/overlay`);
  const css = await httpGet(`${base}/overlay.css`);
  const js = await httpGet(`${base}/overlay.js`);
  const stateRes = await httpGet(`${base}/state`);
  const coverRes = await httpGet(`${base}/cover/${firstId}?v=0`);
  const badCover = await httpGet(`${base}/cover/doesnotexist`);
  const sse = await httpSse(`${base}/events`, 5000);
  report('overlay http', {
    html: { status: html.status, type: html.headers['content-type'], bytes: html.body.length },
    css: css.status, js: js.status,
    state: { status: stateRes.status, title: JSON.parse(stateRes.body.toString()).title },
    cover: { status: coverRes.status, type: coverRes.headers['content-type'], bytes: coverRes.body.length },
    missingCover: badCover.status,
    sseFirstEvent: sse.split('\n').slice(0, 3).join(' | ').slice(0, 260),
  });

  // Overlay window screenshot
  ctx.openOverlayWindow();
  const overlay = ctx.overlayWindow;
  await waitForLoad(overlay);
  await sleep(1500);
  const dom = await overlay.webContents.executeJavaScript(`(() => { const r = document.getElementById('root'); const img = document.getElementById('cover'); const fill = document.getElementById('fill'); return { cls: r.className, src: img.getAttribute('src'), naturalWidth: img.naturalWidth, fillWidth: fill.style.width, title: document.getElementById('title').textContent, artist: document.getElementById('artist').textContent, album: document.getElementById('album').textContent }; })()`);
  report('overlay dom', dom);
  const shot2 = await overlay.webContents.capturePage();
  fs.writeFileSync(path.join(OUT, 'overlay.png'), shot2.toPNG());
  report('overlay screenshot saved', { size: shot2.getSize(), url: overlay.webContents.getURL() });

  // Next track, then let it play to the end: playback should move on by itself.
  await control.webContents.executeJavaScript(`window.api.command({ type: 'next' })`);
  await sleep(500);
  const afterNext = ctx.publicState();
  const titleOf = (st, id) => (st.tracks.find((t) => t.id === id) || {}).title || '';
  report('after next', { title: titleOf(afterNext, afterNext.currentId), playing: afterNext.playing });
  await sleep(5200);
  const afterEnd = ctx.publicState();
  report('after track ended', { title: titleOf(afterEnd, afterEnd.currentId), playing: afterEnd.playing, position: Number(afterEnd.position.toFixed(2)), duration: Number(afterEnd.duration.toFixed(2)) });

  // Press play again after the end: the track must restart from the beginning.
  await control.webContents.executeJavaScript(`window.api.command({ type: 'play' })`);
  await sleep(800);
  const afterReplay = ctx.publicState();
  report('replay after end', { playing: afterReplay.playing, position: Number(afterReplay.position.toFixed(2)), duration: Number(afterReplay.duration.toFixed(2)) });

  // Edit the FLAC track through the real editor form, then check the file on disk.
  await control.webContents.executeJavaScript(`document.querySelectorAll('#track-list .track')[1].querySelector('.t-meta').click()`);
  await sleep(400);
  const formBefore = await control.webContents.executeJavaScript(`({ title: document.getElementById('f-title').value, artist: document.getElementById('f-artist').value, file: document.getElementById('editor-file').textContent, badge: document.getElementById('editor-format').textContent })`);
  await control.webContents.executeJavaScript(`(() => { const el = document.getElementById('f-title'); el.value = 'Solar Fields (Edited)'; el.dispatchEvent(new Event('input', { bubbles: true })); const g = document.getElementById('f-genre'); g.value = 'Space Ambient'; g.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(150);
  const saveEnabled = await control.webContents.executeJavaScript(`!document.getElementById('btn-save').disabled`);
  await control.webContents.executeJavaScript(`document.getElementById('btn-save').click()`);
  await sleep(900);
  const editedFile = readTags(flac);
  const editedState = ctx.publicState();
  const overlayTitle = JSON.parse((await httpGet(`${base}/state`)).body.toString()).title;
  report('editor save', {
    formBefore, saveEnabled,
    fileTitle: editedFile.title, fileGenre: editedFile.genre, filePicture: editedFile.picture ? editedFile.picture.mime : null,
    stateTitle: editedState.tracks[1].title, stateGenre: editedState.tracks[1].genre,
    status: await control.webContents.executeJavaScript(`document.getElementById('editor-status').textContent`),
    overlayTitle,
  });

  // Overlay settings: turn off the cover, change the accent, verify the overlay receives it.
  await control.webContents.executeJavaScript(`(() => { const cb = document.querySelector('input[data-opt="showCover"]'); cb.click(); })()`);
  await sleep(500);
  const ovDom = await overlay.webContents.executeJavaScript(`({ cls: document.getElementById('root').className, accent: document.getElementById('root').style.getPropertyValue('--accent') })`);
  report('overlay option toggle', ovDom);
  await control.webContents.executeJavaScript(`(() => { const cb = document.querySelector('input[data-opt="showCover"]'); cb.click(); })()`);
  await sleep(400);

  const shot3 = await control.webContents.capturePage();
  fs.writeFileSync(path.join(OUT, 'control-edited.png'), shot3.toPNG());
  const shot4 = await overlay.webContents.capturePage();
  fs.writeFileSync(path.join(OUT, 'overlay-2.png'), shot4.toPNG());

  const finalState = ctx.publicState();
  report('final state', {
    playing: finalState.playing, position: Number(finalState.position.toFixed(2)), duration: Number(finalState.duration.toFixed(2)),
    overlayWindowOpen: finalState.overlayWindowOpen, error: finalState.error,
  });
  result.ok = true;
}

app.whenReady().then(async () => {
  try {
    await run();
  } catch (err) {
    result.errors.push(String(err && err.stack ? err.stack : err));
  }
  report('done', { ok: result.ok });
  setTimeout(() => app.exit(result.ok ? 0 : 1), 300);
});
