'use strict';
// Tag engine tests. Builds real audio files with ffmpeg, edits tags, and checks the result with ffprobe.
const { describe, test, expect, beforeAll, afterAll } = require('bun:test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { readTags, writeTags } = require('../src/main/tags');

const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const FFPROBE = process.env.FFPROBE || 'ffprobe';

let dir;
let coverPng;
let coverJpg;

function ff(args) {
  return execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8' });
}

function probe(file) {
  const json = execFileSync(FFPROBE, ['-v', 'error', '-show_format', '-of', 'json', file], { encoding: 'utf8' });
  const format = JSON.parse(json).format;
  // FLAC keeps Vorbis comment keys upper-case, MP3 and M4A use lower-case.
  const tags = {};
  for (const [k, v] of Object.entries(format.tags || {})) tags[k.toLowerCase()] = v;
  return { ...format, tags };
}

function decodes(file) {
  execFileSync(FFMPEG, ['-hide_banner', '-v', 'error', '-xerror', '-i', file, '-f', 'null', '-'], { stdio: 'pipe' });
  return true;
}

function makeAudio(ext, codecArgs, sizeSeconds = 1) {
  const out = path.join(dir, `sample-${Math.random().toString(36).slice(2)}.${ext}`);
  ff(['-f', 'lavfi', '-i', `sine=frequency=440:duration=${sizeSeconds}`, ...codecArgs, out]);
  return out;
}

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obsmo-tags-'));
  coverPng = path.join(dir, 'cover.png');
  coverJpg = path.join(dir, 'cover.jpg');
  ff(['-f', 'lavfi', '-i', 'color=c=0x7dd3fc:s=96x64', '-frames:v', '1', coverPng]);
  ff(['-f', 'lavfi', '-i', 'color=c=0xf472b6:s=80x80', '-frames:v', '1', coverJpg]);
});

afterAll(() => {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

const NEW_TAGS = {
  title: 'Café del Mar 日本',
  artist: 'Test Artist',
  album: 'Test Album',
  albumArtist: 'Various Artists',
  track: '3',
  year: '2024',
  genre: 'Electronic',
  comment: 'Hello world',
};

describe('MP3 (ID3v2)', () => {
  test('reads and writes ID3v2.3 tags and cover art', () => {
    const file = makeAudio('mp3', ['-c:a', 'libmp3lame', '-b:a', '64k', '-id3v2_version', '3', '-metadata', 'title=Old Title', '-metadata', 'artist=Old Artist']);
    expect(readTags(file).title).toBe('Old Title');
    writeTags(file, { ...NEW_TAGS, cover: { mime: 'image/png', data: fs.readFileSync(coverPng) } });
    const r = readTags(file);
    for (const k of Object.keys(NEW_TAGS)) expect(r[k]).toBe(NEW_TAGS[k]);
    expect(r.picture).toBeTruthy();
    expect(r.picture.mime).toBe('image/png');
    expect(r.picture.data.equals(fs.readFileSync(coverPng))).toBe(true);
    const p = probe(file);
    expect(p.tags.title).toBe(NEW_TAGS.title);
    expect(p.tags.artist).toBe(NEW_TAGS.artist);
    expect(p.tags.album).toBe(NEW_TAGS.album);
    expect(p.tags.comment).toBe(NEW_TAGS.comment);
    expect(p.tags.genre).toBe(NEW_TAGS.genre);
    expect(Number(p.tags.track)).toBe(3);
    expect(decodes(file)).toBe(true);
  });

  test('keeps cover when cover is undefined, removes it when null', () => {
    const file = makeAudio('mp3', ['-c:a', 'libmp3lame', '-b:a', '64k']);
    writeTags(file, { ...NEW_TAGS, cover: { mime: 'image/jpeg', data: fs.readFileSync(coverJpg) } });
    writeTags(file, { ...NEW_TAGS, title: 'Second Pass', cover: undefined });
    expect(readTags(file).title).toBe('Second Pass');
    expect(readTags(file).picture.mime).toBe('image/jpeg');
    writeTags(file, { ...NEW_TAGS, title: 'No Cover', cover: null });
    expect(readTags(file).picture).toBeNull();
    expect(readTags(file).title).toBe('No Cover');
    expect(decodes(file)).toBe(true);
  });

  test('reads files that already have ID3v2.4 tags from ffmpeg', () => {
    const file = makeAudio('mp3', ['-c:a', 'libmp3lame', '-b:a', '64k', '-id3v2_version', '4', '-metadata', 'title=Version Four', '-metadata', 'album=Album V4']);
    const r = readTags(file);
    expect(r.title).toBe('Version Four');
    expect(r.album).toBe('Album V4');
    writeTags(file, { title: 'Rewritten', artist: 'A', cover: null });
    expect(readTags(file).title).toBe('Rewritten');
    expect(readTags(file).album).toBe('');
    expect(decodes(file)).toBe(true);
  });
});

describe('FLAC', () => {
  test('reads and writes Vorbis comments and picture block', () => {
    const file = makeAudio('flac', ['-c:a', 'flac', '-metadata', 'title=Flac Old', '-metadata', 'artist=Flac Artist']);
    expect(readTags(file).title).toBe('Flac Old');
    writeTags(file, { ...NEW_TAGS, cover: { mime: 'image/png', data: fs.readFileSync(coverPng) } });
    const r = readTags(file);
    for (const k of Object.keys(NEW_TAGS)) expect(r[k]).toBe(NEW_TAGS[k]);
    expect(r.picture.mime).toBe('image/png');
    expect(r.picture.data.equals(fs.readFileSync(coverPng))).toBe(true);
    const p = probe(file);
    expect(p.tags.title).toBe(NEW_TAGS.title);
    expect(p.tags.artist).toBe(NEW_TAGS.artist);
    expect(p.tags.album).toBe(NEW_TAGS.album);
    expect(p.tags.comment).toBe(NEW_TAGS.comment);
    expect(p.tags.genre).toBe(NEW_TAGS.genre);
    expect(Number(p.tags.track)).toBe(3);
    expect(decodes(file)).toBe(true);
  });

  test('replaces cover and then removes it, keeping audio intact', () => {
    const file = makeAudio('flac', ['-c:a', 'flac']);
    const audioSize = fs.statSync(file).size;
    writeTags(file, { ...NEW_TAGS, cover: { mime: 'image/png', data: fs.readFileSync(coverPng) } });
    writeTags(file, { ...NEW_TAGS, title: 'Jpg Cover', cover: { mime: 'image/jpeg', data: fs.readFileSync(coverJpg) } });
    const r = readTags(file);
    expect(r.picture.mime).toBe('image/jpeg');
    expect(r.picture.data.equals(fs.readFileSync(coverJpg))).toBe(true);
    writeTags(file, { ...NEW_TAGS, title: 'Plain', cover: null });
    expect(readTags(file).picture).toBeNull();
    expect(readTags(file).title).toBe('Plain');
    expect(fs.statSync(file).size).toBeLessThan(audioSize + 4096);
    expect(decodes(file)).toBe(true);
  });
});

describe('M4A (MP4 atoms)', () => {
  const variants = [
    ['normal (moov at end)', []],
    ['faststart (moov at front)', ['-movflags', '+faststart']],
  ];
  for (const [name, extra] of variants) {
    test(`reads and writes tags and cover: ${name}`, () => {
      const file = makeAudio('m4a', ['-c:a', 'aac', '-b:a', '64k', ...extra, '-metadata', 'title=M4A Old', '-metadata', 'artist=Old Artist']);
      expect(readTags(file).title).toBe('M4A Old');
      writeTags(file, { ...NEW_TAGS, cover: { mime: 'image/png', data: fs.readFileSync(coverPng) } });
      const r = readTags(file);
      for (const k of Object.keys(NEW_TAGS)) expect(r[k]).toBe(NEW_TAGS[k]);
      expect(r.picture.mime).toBe('image/png');
      expect(r.picture.data.equals(fs.readFileSync(coverPng))).toBe(true);
      const p = probe(file);
      expect(p.tags.title).toBe(NEW_TAGS.title);
      expect(p.tags.artist).toBe(NEW_TAGS.artist);
      expect(p.tags.album).toBe(NEW_TAGS.album);
      expect(p.tags.comment).toBe(NEW_TAGS.comment);
      expect(p.tags.genre).toBe(NEW_TAGS.genre);
      expect(Number(p.tags.track)).toBe(3);
      expect(decodes(file)).toBe(true);
    });
  }

  test('edits a file that has no meta atom, then keeps or removes the cover', () => {
    const file = makeAudio('m4a', ['-c:a', 'aac', '-b:a', '64k', '-map_metadata', '-1', '-movflags', '+faststart']);
    expect(readTags(file).title).toBe('');
    writeTags(file, { ...NEW_TAGS, cover: { mime: 'image/jpeg', data: fs.readFileSync(coverJpg) } });
    expect(readTags(file).title).toBe(NEW_TAGS.title);
    const p = probe(file);
    expect(p.tags.title).toBe(NEW_TAGS.title);
    writeTags(file, { ...NEW_TAGS, title: 'Keep Cover', cover: undefined });
    expect(readTags(file).title).toBe('Keep Cover');
    expect(readTags(file).picture.mime).toBe('image/jpeg');
    writeTags(file, { ...NEW_TAGS, title: 'No Cover', cover: null });
    expect(readTags(file).picture).toBeNull();
    expect(readTags(file).title).toBe('No Cover');
    expect(decodes(file)).toBe(true);
  });
});

describe('other formats', () => {
  test('unsupported formats read as empty and refuse to write', () => {
    const file = path.join(dir, 'fake.ogg');
    fs.writeFileSync(file, 'not really audio');
    const r = readTags(file);
    expect(r.supported).toBe(false);
    expect(r.title).toBe('');
    expect(() => writeTags(file, { title: 'x' })).toThrow();
  });
});
