'use strict';
// FLAC tag reader and writer: Vorbis comments and PICTURE metadata blocks.
const fs = require('fs');
const { writeFileAtomic, imageInfo } = require('./util');

const FIELDS = [
  ['title', 'TITLE'],
  ['artist', 'ARTIST'],
  ['album', 'ALBUM'],
  ['albumArtist', 'ALBUMARTIST'],
  ['track', 'TRACKNUMBER'],
  ['year', 'DATE'],
  ['genre', 'GENRE'],
  ['comment', 'COMMENT'],
];
const KNOWN_KEYS = new Set(FIELDS.map(([, key]) => key));

function parseBlocks(buf) {
  if (buf.length < 8 || buf.toString('latin1', 0, 4) !== 'fLaC') throw new Error('Not a FLAC file');
  const blocks = [];
  let p = 4;
  while (p + 4 <= buf.length) {
    const header = buf[p];
    const last = (header & 0x80) !== 0;
    const type = header & 0x7f;
    const len = buf.readUIntBE(p + 1, 3);
    if (p + 4 + len > buf.length) throw new Error('Damaged FLAC metadata');
    blocks.push({ type, data: buf.subarray(p + 4, p + 4 + len) });
    p += 4 + len;
    if (last) break;
  }
  return { blocks, audioStart: p };
}

function parseVorbisComment(data) {
  const out = { vendor: 'OBS Music Overlay', tags: [] };
  if (!data || data.length < 8) return out;
  let p = 0;
  const vendorLen = data.readUInt32LE(p); p += 4;
  if (p + vendorLen > data.length) return out;
  out.vendor = data.toString('utf8', p, p + vendorLen); p += vendorLen;
  if (p + 4 > data.length) return out;
  const count = data.readUInt32LE(p); p += 4;
  for (let i = 0; i < count && p + 4 <= data.length; i++) {
    const len = data.readUInt32LE(p); p += 4;
    if (p + len > data.length) break;
    out.tags.push(data.toString('utf8', p, p + len));
    p += len;
  }
  return out;
}

function buildVorbisComment(vendor, tags) {
  const vendorBuf = Buffer.from(vendor, 'utf8');
  const parts = [];
  const n = Buffer.alloc(4); n.writeUInt32LE(vendorBuf.length, 0); parts.push(n, vendorBuf);
  const c = Buffer.alloc(4); c.writeUInt32LE(tags.length, 0); parts.push(c);
  for (const tag of tags) {
    const b = Buffer.from(tag, 'utf8');
    const l = Buffer.alloc(4); l.writeUInt32LE(b.length, 0);
    parts.push(l, b);
  }
  return Buffer.concat(parts);
}

function parsePicture(d) {
  if (!d || d.length < 32) return null;
  let p = 0;
  const type = d.readUInt32BE(p); p += 4;
  const mimeLen = d.readUInt32BE(p); p += 4;
  const mime = d.toString('latin1', p, p + mimeLen); p += mimeLen;
  const descLen = d.readUInt32BE(p); p += 4;
  p += descLen;
  p += 16; // width, height, depth, colours
  if (p + 4 > d.length) return null;
  const dataLen = d.readUInt32BE(p); p += 4;
  return { type, mime: mime || 'image/jpeg', data: d.subarray(p, p + dataLen) };
}

function buildPicture({ type, mime, width, height, depth, data }) {
  const mimeBuf = Buffer.from(mime, 'latin1');
  const parts = [];
  const a = Buffer.alloc(4);
  a.writeUInt32BE(type, 0); parts.push(a);
  const b = Buffer.alloc(4);
  b.writeUInt32BE(mimeBuf.length, 0); parts.push(b, mimeBuf);
  parts.push(Buffer.alloc(4)); // empty description
  const dims = Buffer.alloc(16);
  dims.writeUInt32BE(width, 0);
  dims.writeUInt32BE(height, 4);
  dims.writeUInt32BE(depth, 8);
  dims.writeUInt32BE(0, 12);
  parts.push(dims);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(data.length, 0); parts.push(c, data);
  return Buffer.concat(parts);
}

function read(file) {
  const buf = fs.readFileSync(file);
  const { blocks } = parseBlocks(buf);
  const out = {};
  const vcBlock = blocks.find((b) => b.type === 4);
  if (vcBlock) {
    const vc = parseVorbisComment(vcBlock.data);
    for (const tag of vc.tags) {
      const eq = tag.indexOf('=');
      if (eq < 0) continue;
      const key = tag.slice(0, eq).toUpperCase();
      const value = tag.slice(eq + 1).trim();
      const field = FIELDS.find(([, k]) => k === key)?.[0];
      if (field && out[field] === undefined && value) out[field] = value;
    }
    if (out.track) out.track = out.track.split('/')[0].trim();
    if (out.year) {
      const m = /^\d{4}/.exec(out.year);
      if (m) out.year = m[0];
    }
  }
  for (const b of blocks) {
    if (b.type !== 6) continue;
    const pic = parsePicture(b.data);
    if (!pic) continue;
    if (!out.picture || (pic.type === 3 && out.picture.type !== 3)) out.picture = pic;
  }
  return out;
}

function write(file, tags) {
  const buf = fs.readFileSync(file);
  const { blocks, audioStart } = parseBlocks(buf);
  const oldVc = blocks.find((b) => b.type === 4);
  const vc = oldVc ? parseVorbisComment(oldVc.data) : { vendor: 'OBS Music Overlay', tags: [] };

  const keptTags = [];
  for (const tag of vc.tags) {
    const eq = tag.indexOf('=');
    if (eq < 0) { keptTags.push(tag); continue; }
    const key = tag.slice(0, eq).toUpperCase();
    if (!KNOWN_KEYS.has(key)) keptTags.push(tag);
  }
  const newTags = [];
  for (const [field, key] of FIELDS) {
    const value = String(tags[field] ?? '').trim();
    if (value) newTags.push(`${key}=${value}`);
  }
  const vcData = buildVorbisComment(vc.vendor || 'OBS Music Overlay', [...keptTags, ...newTags]);

  const outBlocks = [];
  let wroteVc = false;
  for (const b of blocks) {
    if (b.type === 4) {
      if (!wroteVc) { outBlocks.push({ type: 4, data: vcData }); wroteVc = true; }
      continue;
    }
    if (b.type === 6) {
      if (tags.cover === undefined) { outBlocks.push(b); continue; }
      const pic = parsePicture(b.data);
      if (pic && pic.type === 3) continue; // replaced or removed below
      outBlocks.push(b);
      continue;
    }
    outBlocks.push(b);
  }
  if (!wroteVc) outBlocks.push({ type: 4, data: vcData });
  if (tags.cover) {
    const info = imageInfo(tags.cover.data);
    const data = Buffer.isBuffer(tags.cover.data) ? tags.cover.data : Buffer.from(tags.cover.data);
    outBlocks.push({
      type: 6,
      data: buildPicture({
        type: 3,
        mime: info.mime,
        width: info.width,
        height: info.height,
        depth: info.mime === 'image/png' ? 32 : 24,
        data,
      }),
    });
  }

  const parts = [Buffer.from('fLaC', 'latin1')];
  outBlocks.forEach((b, i) => {
    const header = Buffer.alloc(4);
    header[0] = (i === outBlocks.length - 1 ? 0x80 : 0) | (b.type & 0x7f);
    header.writeUIntBE(b.data.length, 1, 3);
    parts.push(header, b.data);
  });
  parts.push(buf.subarray(audioStart));
  writeFileAtomic(file, Buffer.concat(parts));
}

module.exports = { read, write };
