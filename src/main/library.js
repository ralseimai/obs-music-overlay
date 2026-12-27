'use strict';
// Library helpers: find audio files, build track records from their tags.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { readTags } = require('./tags');

const AUDIO_EXTS = new Set(['.mp3', '.flac', '.m4a', '.m4b', '.mp4', '.wav', '.ogg', '.oga', '.opus', '.aac', '.webm']);

const TAG_FIELDS = ['title', 'artist', 'album', 'albumArtist', 'track', 'year', 'genre', 'comment'];

function isAudioFile(file) {
  return AUDIO_EXTS.has(path.extname(file).toLowerCase());
}

function trackId(filePath) {
  return crypto.createHash('sha1').update(path.resolve(filePath).toLowerCase()).digest('hex').slice(0, 16);
}

function fieldsFromTags(tags) {
  const out = {};
  for (const key of TAG_FIELDS) out[key] = String(tags[key] ?? '');
  return out;
}

function titleFromPath(filePath) {
  return path.basename(filePath, path.extname(filePath));
}

function makeTrack(filePath, extra = {}) {
  const tags = readTags(filePath);
  const fields = fieldsFromTags(tags);
  return {
    id: trackId(filePath),
    path: filePath,
    rev: extra.rev || 1,
    coverVersion: extra.coverVersion || 0,
    taggable: tags.supported,
    hasCover: !!tags.picture,
    ...fields,
    title: fields.title || titleFromPath(filePath),
  };
}

/** List all audio files in a folder and its sub-folders. */
function walkAudioFiles(dir, out = [], depth = 0) {
  if (depth > 12) return out;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkAudioFiles(full, out, depth + 1);
    else if (entry.isFile() && isAudioFile(full)) out.push(full);
  }
  return out;
}

module.exports = { AUDIO_EXTS, TAG_FIELDS, isAudioFile, trackId, fieldsFromTags, titleFromPath, makeTrack, walkAudioFiles };
