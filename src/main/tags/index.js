'use strict';
// Tag engine entry point. Chooses the right reader/writer for the file type.
const path = require('path');
const id3 = require('./id3');
const flac = require('./flac');
const mp4 = require('./mp4');

const FORMATS = {
  '.mp3': id3,
  '.flac': flac,
  '.m4a': mp4,
  '.m4b': mp4,
  '.mp4': mp4,
};

const EMPTY = {
  title: '',
  artist: '',
  album: '',
  albumArtist: '',
  track: '',
  year: '',
  genre: '',
  comment: '',
  picture: null,
};

function formatFor(file) {
  return FORMATS[path.extname(file).toLowerCase()] || null;
}

function isTagEditable(file) {
  return !!formatFor(file);
}

/** Read all supported fields. Returns empty strings for missing tags. Never throws for bad tags. */
function readTags(file) {
  const out = { ...EMPTY, supported: isTagEditable(file) };
  const fmt = formatFor(file);
  if (!fmt) return out;
  try {
    const t = fmt.read(file);
    for (const key of Object.keys(EMPTY)) {
      if (t[key] !== undefined && t[key] !== null) out[key] = t[key];
    }
  } catch {
    // Damaged or unknown tag data: keep the empty fields.
  }
  return out;
}

/**
 * Write tags to a file.
 * tags: { title, artist, album, albumArtist, track, year, genre, comment,
 *         cover: { mime, data: Buffer } | null | undefined }
 * cover === undefined keeps the current cover art.
 */
function writeTags(file, tags) {
  const fmt = formatFor(file);
  if (!fmt) throw new Error('Tag editing is not supported for this file type.');
  fmt.write(file, tags);
}

module.exports = { readTags, writeTags, isTagEditable, EMPTY };
