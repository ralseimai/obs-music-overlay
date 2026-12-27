'use strict';
// ID3v2 tag reader and writer for MP3 files. Reads ID3v2.2 / v2.3 / v2.4, writes ID3v2.3.
const fs = require('fs');
const { writeFileAtomic } = require('./util');

const TEXT_FIELDS = [
  ['title', 'TIT2'],
  ['artist', 'TPE1'],
  ['album', 'TALB'],
  ['albumArtist', 'TPE2'],
  ['track', 'TRCK'],
  ['year', 'TYER'],
  ['genre', 'TCON'],
];
const TEXT_IDS = new Set(['TIT2', 'TPE1', 'TALB', 'TPE2', 'TRCK', 'TYER', 'TDRC', 'TCON']);
const OWN_IDS = new Set([...TEXT_IDS, 'COMM', 'APIC']);
const V22_IDS = { TT2: 'TIT2', TP1: 'TPE1', TAL: 'TALB', TP2: 'TPE2', TRK: 'TRCK', TYE: 'TYER', TCO: 'TCON', COM: 'COMM', PIC: 'APIC' };

function synchsafe(buf, off) {
  return ((buf[off] & 0x7f) << 21) | ((buf[off + 1] & 0x7f) << 14) | ((buf[off + 2] & 0x7f) << 7) | (buf[off + 3] & 0x7f);
}

function deunsync(buf) {
  const out = [];
  for (let i = 0; i < buf.length; i++) {
    out.push(buf[i]);
    if (buf[i] === 0xff && buf[i + 1] === 0x00) i++;
  }
  return Buffer.from(out);
}

function swap16(buf) {
  const b = Buffer.from(buf.subarray(0, buf.length - (buf.length % 2)));
  for (let i = 0; i + 1 < b.length; i += 2) {
    const t = b[i]; b[i] = b[i + 1]; b[i + 1] = t;
  }
  return b;
}

function decodeString(buf, enc) {
  if (enc === 0) return buf.toString('latin1');
  if (enc === 1 || enc === 2) {
    if (enc === 1 && buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return swap16(buf.subarray(2)).toString('utf16le');
    if (enc === 1 && buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
    if (enc === 2) return swap16(buf).toString('utf16le');
    return buf.toString('utf16le');
  }
  return buf.toString('utf8');
}

function clean(s) {
  return s.replace(/\0+$/g, '').replace(/^\uFEFF/, '').trim();
}

function decodeTextFrame(data) {
  if (!data || data.length < 1) return '';
  return clean(decodeString(data.subarray(1), data[0]));
}

function decodeComment(data) {
  if (!data || data.length < 4) return '';
  const enc = data[0];
  let p = 4; // encoding byte + 3 byte language
  if (enc === 1 || enc === 2) {
    while (p + 1 < data.length && !(data[p] === 0 && data[p + 1] === 0)) p += 2;
    p += 2;
  } else {
    while (p < data.length && data[p] !== 0) p++;
    p += 1;
  }
  if (p > data.length) return '';
  return clean(decodeString(data.subarray(p), enc));
}

function decodePicture(data) {
  if (!data || data.length < 4) return null;
  const enc = data[0];
  let p = 1;
  let end = p;
  while (end < data.length && data[end] !== 0) end++;
  let mime = data.toString('latin1', p, end);
  if (mime === 'JPG') mime = 'image/jpeg';
  else if (mime === 'PNG') mime = 'image/png';
  p = end + 1;
  const type = data[p] || 3;
  p += 1;
  if (enc === 1 || enc === 2) {
    while (p + 1 < data.length && !(data[p] === 0 && data[p + 1] === 0)) p += 2;
    p += 2;
  } else {
    while (p < data.length && data[p] !== 0) p++;
    p += 1;
  }
  if (p >= data.length) return null;
  return { type, mime: mime || 'image/jpeg', data: data.subarray(p) };
}

function parseTag(buf) {
  if (buf.length < 10 || buf.toString('latin1', 0, 3) !== 'ID3') return null;
  const ver = buf[3];
  if (ver < 2 || ver > 4) return null;
  const flags = buf[5];
  const size = synchsafe(buf, 6);
  let data = buf.subarray(10, Math.min(10 + size, buf.length));
  const audioStart = Math.min(10 + size + ((flags & 0x10) ? 10 : 0), buf.length);
  if (flags & 0x80) data = deunsync(data);
  let p = 0;
  if ((flags & 0x40) && data.length >= 4) {
    if (ver === 4) p += synchsafe(data, 0);
    else p += data.readUInt32BE(0) + 4;
  }
  const frames = [];
  while (p + 6 <= data.length) {
    if (data[p] === 0) break; // padding
    let id, fsize, hlen;
    if (ver === 2) {
      id = data.toString('latin1', p, p + 3);
      fsize = data.readUIntBE(p + 3, 3);
      hlen = 6;
    } else {
      id = data.toString('latin1', p, p + 4);
      fsize = ver === 4 ? synchsafe(data, p + 4) : data.readUInt32BE(p + 4);
      hlen = 10;
    }
    if (!/^[A-Z0-9]+$/.test(id)) break;
    if (p + hlen + fsize > data.length) break;
    if (V22_IDS[id]) id = V22_IDS[id];
    frames.push({ id, data: Buffer.from(data.subarray(p + hlen, p + hlen + fsize)) });
    p += hlen + fsize;
  }
  return { ver, frames, audioStart };
}

function read(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(10);
    if (fs.readSync(fd, head, 0, 10, 0) < 10) return {};
    if (head.toString('latin1', 0, 3) !== 'ID3') return {};
    const size = synchsafe(head, 6);
    const total = Math.min(10 + size + ((head[5] & 0x10) ? 10 : 0), 64 * 1024 * 1024);
    const buf = Buffer.alloc(total);
    const got = fs.readSync(fd, buf, 0, total, 0);
    const tag = parseTag(buf.subarray(0, Math.max(got, 10)));
    if (!tag) return {};
    const out = {};
    for (const fr of tag.frames) {
      if (TEXT_IDS.has(fr.id)) {
        const key = TEXT_FIELDS.find(([, id]) => id === fr.id)?.[0];
        if (key === 'year') {
          const text = decodeTextFrame(fr.data);
          if (!out.year) out.year = text.slice(0, 4);
        } else if (key && out[key] === undefined) {
          out[key] = decodeTextFrame(fr.data);
        }
      } else if (fr.id === 'COMM') {
        const c = decodeComment(fr.data);
        if (c && (out.comment === undefined || (c.length > 0 && !out._commentSet))) {
          out.comment = c;
          out._commentSet = true;
        }
      } else if (fr.id === 'APIC') {
        const pic = decodePicture(fr.data);
        if (pic) {
          if (!out.picture || (pic.type === 3 && out.picture.type !== 3)) out.picture = pic;
        }
      }
    }
    delete out._commentSet;
    if (out.year) {
      const m = /^\d{4}/.exec(out.year);
      if (m) out.year = m[0];
    }
    return out;
  } finally {
    fs.closeSync(fd);
  }
}

function encodeText(text) {
  const latin = [...text].every((ch) => ch.codePointAt(0) <= 0xff);
  if (latin) return Buffer.concat([Buffer.from([0]), Buffer.from(text, 'latin1')]);
  return Buffer.concat([Buffer.from([1, 0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
}

function encodeComment(text) {
  const t = encodeText(text);
  const enc = t[0];
  const head = enc === 0 ? Buffer.from([0, 0x65, 0x6e, 0x67, 0x00]) : Buffer.from([1, 0x65, 0x6e, 0x67, 0x00, 0x00]);
  return Buffer.concat([head, t.subarray(1)]);
}

function encodeApic(cover) {
  const mime = Buffer.from(cover.mime || 'image/jpeg', 'latin1');
  const data = Buffer.isBuffer(cover.data) ? cover.data : Buffer.from(cover.data);
  return Buffer.concat([Buffer.from([0]), mime, Buffer.from([0, 3, 0]), data]);
}

function buildFrame(id, payload) {
  const header = Buffer.alloc(10);
  header.write(id, 0, 'latin1');
  header.writeUInt32BE(payload.length, 4);
  header.writeUInt16BE(0, 8);
  return Buffer.concat([header, payload]);
}

function write(file, tags) {
  const orig = fs.readFileSync(file);
  const tag = parseTag(orig);
  let audio = orig.subarray(tag ? tag.audioStart : 0);
  // Drop a stale ID3v1 tag at the end so old values do not come back.
  if (audio.length >= 128 && audio.toString('latin1', audio.length - 128, audio.length - 125) === 'TAG') {
    audio = audio.subarray(0, audio.length - 128);
  }
  const frames = [];
  if (tag) {
    for (const fr of tag.frames) {
      if (fr.id === 'APIC') {
        if (tags.cover === undefined) frames.push(buildFrame('APIC', fr.data));
        continue;
      }
      if (OWN_IDS.has(fr.id)) continue;
      if (fr.id.length === 4) frames.push(buildFrame(fr.id, fr.data));
    }
  }
  for (const [field, id] of TEXT_FIELDS) {
    const value = String(tags[field] ?? '').trim();
    if (value) frames.push(buildFrame(id, encodeText(value)));
  }
  const comment = String(tags.comment ?? '').trim();
  if (comment) frames.push(buildFrame('COMM', encodeComment(comment)));
  if (tags.cover) frames.push(buildFrame('APIC', encodeApic(tags.cover)));

  const body = Buffer.concat(frames);
  const header = Buffer.alloc(10);
  header.write('ID3', 0, 'latin1');
  header[3] = 3; // ID3v2.3
  header[4] = 0;
  header[5] = 0;
  header[6] = (body.length >> 21) & 0x7f;
  header[7] = (body.length >> 14) & 0x7f;
  header[8] = (body.length >> 7) & 0x7f;
  header[9] = body.length & 0x7f;
  writeFileAtomic(file, Buffer.concat([header, body, audio]));
}

module.exports = { read, write };
