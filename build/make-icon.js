'use strict';
// Builds build/icon.png (512x512, transparent corners) from build/icon.svg, then packs build/icon.ico.
// Run with: bun run icon
const { app, BrowserWindow, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');

const BUILD = __dirname;
const SIZES = [256, 128, 64, 48, 32, 24, 16];

/** Pack PNG files into one .ico file (PNG-compressed icon entries). */
function buildIco(entries, outFile) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);
  const dir = [];
  let offset = 6 + entries.length * 16;
  for (const e of entries) {
    const d = Buffer.alloc(16);
    d[0] = e.size >= 256 ? 0 : e.size;
    d[1] = e.size >= 256 ? 0 : e.size;
    d.writeUInt16LE(1, 4); // color planes
    d.writeUInt16LE(32, 6); // bits per pixel
    d.writeUInt32LE(e.png.length, 8);
    d.writeUInt32LE(offset, 12);
    offset += e.png.length;
    dir.push(d);
  }
  fs.writeFileSync(outFile, Buffer.concat([header, ...dir, ...entries.map((e) => e.png)]));
}

async function run() {
  const svg = fs.readFileSync(path.join(BUILD, 'icon.svg'), 'utf8');
  const html = `<!doctype html><html><head><style>html,body{margin:0;padding:0;background:transparent;overflow:hidden}svg{display:block}</style></head><body>${svg}</body></html>`;

  const win = new BrowserWindow({
    width: 512,
    height: 512,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
  });
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  await new Promise((resolve) => setTimeout(resolve, 400));
  const png512 = (await win.webContents.capturePage({ x: 0, y: 0, width: 512, height: 512 })).toPNG();
  win.destroy();
  fs.writeFileSync(path.join(BUILD, 'icon.png'), png512);

  const base = nativeImage.createFromBuffer(png512);
  const entries = SIZES.map((size) => ({
    size,
    png: base.resize({ width: size, height: size, quality: 'best' }).toPNG(),
  }));
  buildIco(entries, path.join(BUILD, 'icon.ico'));
  console.log('icon.png and icon.ico written');
}

app.whenReady().then(async () => {
  try {
    await run();
    app.exit(0);
  } catch (err) {
    console.error(err);
    app.exit(1);
  }
});
