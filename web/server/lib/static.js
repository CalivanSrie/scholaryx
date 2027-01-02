'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');
const { promisify } = require('node:util');
const { pipeline } = require('node:stream/promises');
const { isCurrentVersion } = require('./asset-version');
const { createTurns } = require('./turns');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.webm': 'video/webm',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

/** Resolves a URL path inside baseDir, or null if it tries to escape. */
function safeJoin(baseDir, urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const full = path.join(baseDir, decoded);
  return full.startsWith(baseDir + path.sep) ? full : null;
}

/**
 * Streams a file into the response. If the visitor goes away part way (a clip skipped, a page left),
 * pipeline closes the file too; a plain pipe() left it open and this request waiting for ever.
 */
async function sendStream(file, res) {
  try {
    await pipeline(file, res);
  } catch (err) {
    if (err.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw err;
  }
}

const PUBLIC_MEDIA_CACHE = 'public, max-age=300, must-revalidate';
const FONT_CACHE = 'public, max-age=31536000, immutable';
const FONT_FILE = /[\\/]assets[\\/]fonts[\\/][a-z0-9-]+\.woff2$/;

function validatorsOf(stat) {
  return { ETag: `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`, 'Last-Modified': stat.mtime.toUTCString() };
}

function notChanged(req, stat, etag) {
  const known = String(req.headers['if-none-match'] || '').split(',').map((t) => t.trim()).filter(Boolean);
  if (known.length) return known.includes(etag) || known.includes('*');
  const since = Date.parse(String(req.headers['if-modified-since'] || ''));
  return Number.isFinite(since) && Math.floor(stat.mtimeMs / 1000) * 1000 <= since;
}

const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.json', '.webmanifest', '.svg', '.txt']);
const COMPRESS_MIN = 1024;
const COMPRESS_MAX = 8 * 1024 * 1024;
const PACKED_BUDGET = 64 * 1024 * 1024;
const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);
const packed = new Map();
let packedBytes = 0;

function encodingFor(req) {
  const offered = new Map();
  for (const part of String(req.headers['accept-encoding'] || '').toLowerCase().split(',')) {
    const [name, ...params] = part.trim().split(';').map((x) => x.trim());
    if (!name) continue;
    const q = params.find((x) => x.startsWith('q='));
    offered.set(name, q ? Number(q.slice(2)) : 1);
  }
  const wants = (name) => {
    const q = offered.has(name) ? offered.get(name) : offered.get('*');
    return Number.isFinite(q) && q > 0;
  };
  if (wants('br')) return 'br';
  if (wants('gzip')) return 'gzip';
  return '';
}

const PAGES_WAITING = 20;
const packTurns = createTurns({ atOnce: 1, waitingMost: 200 });

async function openFile(filePath) {
  const handle = await fsp.open(filePath, 'r').catch(() => null);
  if (!handle) return null;
  try {
    const stat = await handle.stat();
    if (stat.isFile()) return { handle, stat };
  } catch (err) {
    await handle.close().catch(() => {});
    throw err;
  }
  await handle.close().catch(() => {});
  return null;
}

async function withOpenFile(filePath, send) {
  const opened = MIME[path.extname(filePath).toLowerCase()] ? await openFile(filePath) : null;
  if (!opened) return false;
  try {
    await send(opened);
  } finally {
    await opened.handle.close().catch(() => {});
  }
  return true;
}

function packedBody(handle, filePath, etag, encoding, size) {
  const key = `${filePath}\0${etag}\0${encoding}`;
  const hit = packed.get(key);
  if (hit) {
    packed.delete(key);
    packed.set(key, hit);
    return hit.made;
  }
  const made = handle.readFile().then((raw) => packTurns.run(() => (encoding === 'br'
    ? brotli(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } })
    : gzip(raw, { level: 9 }))));
  const entry = { made, size };
  const drop = (name) => {
    const old = packed.get(name);
    if (!old) return;
    packed.delete(name);
    packedBytes -= old.size;
  };
  packed.set(key, entry);
  packedBytes += size;
  made.catch(() => { if (packed.get(key) === entry) drop(key); });
  for (const name of packed.keys()) {
    if (packedBytes <= PACKED_BUDGET || name === key) break;
    drop(name);
  }
  return made;
}

const MADE_BR = { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } };
const MADE_GZIP = { level: 6 };

function sendText(req, res, status, headers, body) {
  const raw = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  const encoding = raw.length >= COMPRESS_MIN ? encodingFor(req) : '';
  const known = headers.Vary || res.getHeader('Vary');
  const vary = known ? `${known}, Accept-Encoding` : 'Accept-Encoding';
  const finish = (out, used) => {
    if (res.headersSent || res.destroyed) return;
    res.writeHead(status, { ...headers, Vary: vary, ...(used ? { 'Content-Encoding': used } : {}), 'Content-Length': out.length });
    res.end(req.method === 'HEAD' ? undefined : out);
  };
  if (!encoding || packTurns.waiting() >= PAGES_WAITING) {
    finish(raw, '');
    return Promise.resolve();
  }
  return packTurns.run(() => (encoding === 'br' ? brotli(raw, MADE_BR) : gzip(raw, MADE_GZIP)))
    .then((out) => finish(out, encoding), () => finish(raw, ''));
}

const sendFile = (req, res, filePath, options) => withOpenFile(filePath, (file) => sendOpenFile(req, res, filePath, file, options));

async function sendOpenFile(req, res, filePath, { handle, stat }, { headers: given = {}, seen = null } = {}) {
  const headers = !seen || (seen.mtimeMs === stat.mtimeMs && seen.size === stat.size) ? given : { ...given, 'Cache-Control': 'no-cache' };
  // "no-cache" makes the browser ask again each time; the tag lets it hear "not changed" (304) instead of
  // downloading every style sheet and script again on every page.
  const validators = validatorsOf(stat);
  const ext = path.extname(filePath).toLowerCase();
  const compressible = COMPRESSIBLE.has(ext);
  const pinned = FONT_FILE.test(filePath) || isCurrentVersion(filePath, String(req.url || '').split('?')[1]);
  const cache = { 'Cache-Control': pinned ? FONT_CACHE : 'no-cache', ...validators, ...(compressible ? { Vary: 'Accept-Encoding' } : {}), ...headers };
  if (notChanged(req, stat, validators.ETag)) {
    res.writeHead(304, cache);
    res.end();
    return;
  }
  const type = MIME[ext] || 'application/octet-stream';
  const encoding = compressible && stat.size >= COMPRESS_MIN && stat.size <= COMPRESS_MAX ? encodingFor(req) : '';
  if (encoding) {
    const body = await packedBody(handle, filePath, validators.ETag, encoding, stat.size).catch(() => null);
    if (body) {
      res.writeHead(200, { 'Content-Type': type, 'Content-Encoding': encoding, 'Content-Length': body.length, ...cache });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }
  }
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': stat.size,
    ...cache,
  });
  if (req.method === 'HEAD' || stat.size === 0) {
    res.end();
    return;
  }
  await sendStream(partOf(filePath, handle, 0, stat.size - 1), res);
}

const partOf = (filePath, handle, start, end) => fs.createReadStream(filePath, { fd: handle, start, end });

/**
 * Sends a public picture or clip (/media/…).
 * Answers byte ranges (one range), so a clip can start playing and jump to any point without
 * downloading the whole file first.
 */
const sendMedia = (req, res, filePath, options) => withOpenFile(filePath, (file) => sendOpenMedia(req, res, filePath, file, options));

async function sendOpenMedia(req, res, filePath, { handle, stat }, { cache = PUBLIC_MEDIA_CACHE } = {}) {
  const validators = validatorsOf(stat);
  if (notChanged(req, stat, validators.ETag)) {
    res.writeHead(304, { 'Cache-Control': cache, ...validators });
    res.end();
    return;
  }
  const headers = {
    'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': cache,
    ...validators,
    'Accept-Ranges': 'bytes',
    // PDFs are handed over as a download, never shown inside this site.
    'Content-Disposition': path.extname(filePath).toLowerCase() === '.pdf' ? 'attachment' : 'inline',
  };
  let start = 0;
  let end = stat.size - 1;
  let status = 200;
  const ifRange = req.headers['if-range'];
  const range = !ifRange || ifRange === validators['Last-Modified'] ? /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '')) : null;
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(Number(range[2]), end);
    } else {
      start = Math.max(0, stat.size - Number(range[2])); // the last N bytes
    }
    if (start > end || start >= stat.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
  }
  headers['Content-Length'] = end - start + 1;
  res.writeHead(status, headers);
  if (req.method === 'HEAD' || stat.size === 0) {
    res.end();
    return;
  }
  await sendStream(partOf(filePath, handle, start, end), res);
}

module.exports = { safeJoin, sendFile, sendMedia, sendText, encodingFor, MIME, PUBLIC_MEDIA_CACHE };
