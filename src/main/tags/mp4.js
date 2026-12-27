'use strict';
// M4A / MP4 tag reader and writer: iTunes-style atoms inside moov / udta / meta / ilst.
const fs = require('fs');
const { writeFileAtomic, imageInfo } = require('./util');

const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'udta', 'edts', 'dinf', 'mvex', 'ilst', 'moof', 'traf']);
const FULLBOX_CONTAINERS = new Set(['meta']);

const NAM = '\u00A9nam';
const ART = '\u00A9ART';
const ALB = '\u00A9alb';
const DAY = '\u00A9day';
const CMT = '\u00A9cmt';
const GEN = '\u00A9gen';

const ITEM_FIELDS = [
  ['title', NAM],
  ['artist', ART],
  ['album', ALB],
  ['albumArtist', 'aART'],
  ['year', DAY],
  ['genre', GEN],
  ['comment', CMT],
];
const KNOWN_ITEMS = new Set([NAM, ART, ALB, 'aART', DAY, CMT, GEN, 'trkn', 'gnre', 'covr']);

function parseAtomList(buf, parentType) {
  const nodes = [];
  let p = 0;
  while (p + 8 <= buf.length) {
    let size = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    let headerLen = 8;
    if (size === 1) {
      if (p + 16 > buf.length) break;
      size = Number(buf.readBigUInt64BE(p + 8));
      headerLen = 16;
    } else if (size === 0) {
      size = buf.length - p;
    }
    if (size < headerLen || p + size > buf.length) break;
    const payload = buf.subarray(p + headerLen, p + size);
    nodes.push(makeNode(type, payload, parentType));
    p += size;
  }
  return nodes;
}

function makeNode(type, payload, parentType) {
  if (CONTAINERS.has(type) || parentType === 'ilst') {
    return { type, children: parseAtomList(payload, type) };
  }
  if (FULLBOX_CONTAINERS.has(type)) {
    return {
      type,
      fullBox: true,
      prefix: Buffer.from(payload.subarray(0, 4)),
      children: parseAtomList(payload.subarray(4), type),
    };
  }
  return { type, data: Buffer.from(payload) };
}

function serializeNode(node) {
  let payload;
  if (node.children) {
    const parts = node.children.map(serializeNode);
    if (node.fullBox) parts.unshift(node.prefix);
    payload = Buffer.concat(parts);
  } else {
    payload = node.data;
  }
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + payload.length, 0);
  header.write(node.type, 4, 'latin1');
  return Buffer.concat([header, payload]);
}

function parseFile(buf) {
  const atoms = [];
  let p = 0;
  while (p + 8 <= buf.length) {
    let size = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    let headerLen = 8;
    if (size === 1) {
      if (p + 16 > buf.length) break;
      size = Number(buf.readBigUInt64BE(p + 8));
      headerLen = 16;
    } else if (size === 0) {
      size = buf.length - p;
    }
    if (size < headerLen || p + size > buf.length) break;
    if (type === 'moov') {
      const payload = buf.subarray(p + headerLen, p + size);
      atoms.push({ type, size, node: { type: 'moov', children: parseAtomList(payload, 'moov') } });
    } else {
      atoms.push({ type, size, raw: buf.subarray(p, p + size) });
    }
    p += size;
  }
  return { atoms, end: p };
}

function findChild(node, type) {
  return node && node.children ? node.children.find((c) => c.type === type) || null : null;
}

function getIlst(moov) {
  return findChild(findChild(findChild(moov, 'udta'), 'meta'), 'ilst');
}

function dataAtom(item) {
  return (item.children || []).find((c) => c.type === 'data') || null;
}

function itemText(item) {
  const d = dataAtom(item);
  if (!d || !d.data || d.data.length < 8) return '';
  return d.data.subarray(8).toString('utf8').replace(/\0+$/g, '').trim();
}

function read(file) {
  const buf = fs.readFileSync(file);
  const { atoms } = parseFile(buf);
  const moov = atoms.find((a) => a.type === 'moov')?.node;
  const ilst = getIlst(moov);
  const out = {};
  if (!ilst) return out;
  for (const item of ilst.children) {
    const text = () => itemText(item);
    switch (item.type) {
      case NAM: if (out.title === undefined) out.title = text(); break;
      case ART: if (out.artist === undefined) out.artist = text(); break;
      case ALB: if (out.album === undefined) out.album = text(); break;
      case 'aART': if (out.albumArtist === undefined) out.albumArtist = text(); break;
      case DAY: {
        if (out.year === undefined) {
          const m = /^\d{4}/.exec(text());
          if (m) out.year = m[0];
        }
        break;
      }
      case CMT: if (out.comment === undefined) out.comment = text(); break;
      case GEN: if (out.genre === undefined) out.genre = text(); break;
      case 'trkn': {
        const d = dataAtom(item);
        if (d && d.data && d.data.length >= 8 && out.track === undefined) {
          const n = d.data.readUInt16BE(10);
          if (n > 0) out.track = String(n);
        }
        break;
      }
      case 'covr': {
        if (out.picture) break;
        const d = dataAtom(item);
        if (d && d.data && d.data.length > 8) {
          const kind = d.data.readUInt32BE(0);
          const data = d.data.subarray(8);
          out.picture = { type: 3, mime: kind === 14 ? 'image/png' : imageInfo(data).mime, data };
        }
        break;
      }
      default: break;
    }
  }
  return out;
}

function makeHdlr() {
  const d = Buffer.alloc(25);
  d.write('mdir', 8, 'latin1');
  d.write('appl', 12, 'latin1');
  return { type: 'hdlr', data: d };
}

function makeDataItem(type, kind, payload) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(kind, 0);
  head.writeUInt32BE(0, 4); // locale
  return { type, children: [{ type: 'data', data: Buffer.concat([head, payload]) }] };
}

function patchChunkOffsets(node, delta) {
  if (!node || !node.children) return;
  for (const c of node.children) {
    if (c.type === 'stco' && c.data && c.data.length >= 8) {
      const count = c.data.readUInt32BE(4);
      for (let i = 0; i < count && 8 + i * 4 + 4 <= c.data.length; i++) {
        const off = 8 + i * 4;
        c.data.writeUInt32BE((c.data.readUInt32BE(off) + delta) >>> 0, off);
      }
    } else if (c.type === 'co64' && c.data && c.data.length >= 8) {
      const count = c.data.readUInt32BE(4);
      for (let i = 0; i < count && 8 + i * 8 + 8 <= c.data.length; i++) {
        const off = 8 + i * 8;
        c.data.writeBigUInt64BE(c.data.readBigUInt64BE(off) + BigInt(delta), off);
      }
    } else {
      patchChunkOffsets(c, delta);
    }
  }
}

function write(file, tags) {
  const buf = fs.readFileSync(file);
  const parsed = parseFile(buf);
  const moovIdx = parsed.atoms.findIndex((a) => a.type === 'moov');
  if (moovIdx < 0) throw new Error('Not a valid MP4 / M4A file');
  const moovAtom = parsed.atoms[moovIdx];
  const moov = moovAtom.node;

  let udta = findChild(moov, 'udta');
  if (!udta) { udta = { type: 'udta', children: [] }; moov.children.push(udta); }
  let meta = findChild(udta, 'meta');
  if (!meta) {
    meta = { type: 'meta', fullBox: true, prefix: Buffer.alloc(4), children: [] };
    udta.children.push(meta);
  }
  if (!findChild(meta, 'hdlr')) meta.children.unshift(makeHdlr());
  let ilst = findChild(meta, 'ilst');
  if (!ilst) { ilst = { type: 'ilst', children: [] }; meta.children.push(ilst); }

  const removeTypes = new Set(KNOWN_ITEMS);
  if (tags.cover === undefined) removeTypes.delete('covr');
  const keptItems = ilst.children.filter((c) => !removeTypes.has(c.type));

  const newItems = [];
  for (const [field, type] of ITEM_FIELDS) {
    const value = String(tags[field] ?? '').trim();
    if (value) newItems.push(makeDataItem(type, 1, Buffer.from(value, 'utf8')));
  }
  const track = String(tags.track ?? '').trim();
  const trackNum = parseInt(track, 10);
  if (track && Number.isFinite(trackNum) && trackNum >= 0) {
    const payload = Buffer.alloc(8);
    payload.writeUInt16BE(Math.min(65535, trackNum), 2);
    newItems.push(makeDataItem('trkn', 0, payload));
  }
  if (tags.cover) {
    const data = Buffer.isBuffer(tags.cover.data) ? tags.cover.data : Buffer.from(tags.cover.data);
    const info = imageInfo(data);
    newItems.push(makeDataItem('covr', info.mime === 'image/png' ? 14 : 13, data));
  }
  ilst.children = [...newItems, ...keptItems];

  let moovBuf = serializeNode(moov);
  const delta = moovBuf.length - moovAtom.size;
  const mdatIdx = parsed.atoms.findIndex((a) => a.type === 'mdat');
  if (delta !== 0 && mdatIdx >= 0 && moovIdx < mdatIdx) {
    // The media data moved, so fix the chunk offset tables.
    patchChunkOffsets(moov, delta);
    moovBuf = serializeNode(moov);
  }

  const parts = parsed.atoms.map((a, i) => (i === moovIdx ? moovBuf : a.raw));
  writeFileAtomic(file, Buffer.concat(parts));
}

module.exports = { read, write };
