// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { encodingFor } = require('./static');

const VIEW = /^[a-z][a-z0-9-]{0,40}$/;
const LANG = /^[a-z]{2,3}$/;
const ADDRESS = /^\/i18n\/page\/([a-z][a-z0-9-]{0,40})\.([a-z]{2,3})\.json$/;
const LONG_CACHE = 'public, max-age=31536000, immutable';
const MODULE_SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([^'"\s]+\.js)['"]|['"`](\.{1,2}\/[a-z0-9/_-]+\.js|\/js\/[a-z0-9/_-]+\.js)['"`]/g;
const WORD = /[A-Za-z0-9_.-]+/g;
const KEPT = 400;

function createPageText({ publicDir, viewsDir, dictionaries }) {
  const jsDir = path.join(publicDir, 'js');
  const files = new Map();
  const built = new Map();
  const sorted = new Map();

  function fileOf(file) {
    let mtime;
    try {
      mtime = fs.statSync(file).mtimeMs;
    } catch {
      return null;
    }
    const hit = files.get(file);
    if (hit && hit.mtime === mtime) return hit;
    let src = '';
    try {
      src = fs.readFileSync(file, 'utf8');
    } catch {
      return null;
    }
    const words = new Set(src.match(WORD) || []);
    const specs = [...src.matchAll(MODULE_SPEC)].map((m) => m[1] || m[2]);
    const entry = { mtime, words, specs, src };
    files.set(file, entry);
    return entry;
  }

  function resolveSpec(spec, fromFile) {
    const full = spec.startsWith('/js/') ? path.join(publicDir, spec) : path.resolve(path.dirname(fromFile), spec);
    return full.startsWith(jsDir + path.sep) ? full : null;
  }

  function sourcesOf(view) {
    const viewFile = path.join(viewsDir, `${view}.html`);
    const html = fileOf(viewFile);
    if (!html) return null;
    const page = (/\/js\/core\/lazy\.js\?page=([a-z][a-z-]{0,40})/.exec(html.src) || [])[1];
    const list = [[viewFile, html]];
    if (!page) return list;
    const start = path.join(jsDir, 'pages', `${page}.js`);
    const named = [...html.src.matchAll(/\sdata-module="(\.\/[a-z0-9-]+\.js)"/g)].map((m) => path.resolve(path.dirname(start), m[1]));
    const seen = new Set();
    const queue = [start, ...named];
    while (queue.length) {
      const file = queue.shift();
      if (seen.has(file)) continue;
      seen.add(file);
      const entry = fileOf(file);
      if (!entry) continue;
      list.push([file, entry]);
      for (const spec of entry.specs) {
        const next = resolveSpec(spec, file);
        if (next && !seen.has(next)) queue.push(next);
      }
    }
    return list;
  }

  function keysOf(lang, dict, stamp) {
    const hit = sorted.get(lang);
    if (hit && hit.stamp === stamp) return hit.keys;
    const keys = Object.keys(dict).sort();
    sorted.set(lang, { stamp, keys });
    return keys;
  }

  function startingWith(keys, prefix) {
    let lo = 0;
    let hi = keys.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (keys[mid] < prefix) lo = mid + 1;
      else hi = mid;
    }
    const out = [];
    for (let i = lo; i < keys.length && keys[i].startsWith(prefix); i++) out.push(keys[i]);
    return out;
  }

  function dictStamp(lang) {
    try {
      return fs.statSync(path.join(publicDir, 'i18n', `${lang}.json`)).mtimeMs;
    } catch {
      return null;
    }
  }

  function wordsUsed(sources) {
    const words = new Set();
    for (const [, entry] of sources) for (const w of entry.words) words.add(w);
    return words;
  }

  function subsetOf(dict, keys, words) {
    const chosen = new Set();
    for (const w of words) {
      if (Object.hasOwn(dict, w)) chosen.add(w);
      if (w.length > 2 && w.endsWith('.') && !w.startsWith('.')) for (const k of startingWith(keys, w)) chosen.add(k);
    }
    const out = {};
    for (const k of [...chosen].sort()) out[k] = dict[k];
    return out;
  }

  function forView(view, lang) {
    if (!VIEW.test(view) || !LANG.test(lang)) return null;
    const stamp = dictStamp(lang);
    if (stamp === null) return null;
    const sources = sourcesOf(view);
    if (!sources) return null;
    const signature = `${stamp}|${sources.map(([file, entry]) => `${file}:${entry.mtime}`).join('|')}`;
    const id = `${view}|${lang}`;
    const hit = built.get(id);
    if (hit && hit.signature === signature) {
      built.delete(id);
      built.set(id, hit);
      return hit;
    }
    const dict = dictionaries(lang);
    const text = subsetOf(dict, keysOf(lang, dict, stamp), wordsUsed(sources));
    const body = Buffer.from(JSON.stringify(text));
    const version = crypto.createHash('sha256').update(body).digest('base64url').slice(0, 16);
    const entry = { signature, body, version, keys: Object.keys(text), packed: new Map() };
    built.set(id, entry);
    while (built.size > KEPT) built.delete(built.keys().next().value);
    return entry;
  }

  function addressOf(view, lang) {
    const entry = forView(view, lang);
    return entry ? `/i18n/page/${view}.${lang}.json?v=${entry.version}` : '';
  }

  function packed(entry, encoding) {
    if (!entry.packed.has(encoding)) {
      entry.packed.set(encoding, encoding === 'br'
        ? zlib.brotliCompressSync(entry.body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: entry.body.length } })
        : zlib.gzipSync(entry.body, { level: 9 }));
    }
    return entry.packed.get(encoding);
  }

  function send(req, res, url) {
    const m = ADDRESS.exec(url.pathname);
    const entry = m && forView(m[1], m[2]);
    if (!entry) return false;
    const etag = `"${entry.version}"`;
    const asked = url.searchParams.get('v');
    const headers = {
      'Cache-Control': asked === entry.version ? LONG_CACHE : 'no-cache',
      ETag: etag,
      Vary: 'Accept-Encoding',
      'X-Content-Type-Options': 'nosniff',
    };
    const known = String(req.headers['if-none-match'] || '').split(',').map((t) => t.trim().replace(/^W\//, ''));
    if (known.includes(etag)) {
      res.writeHead(304, headers);
      res.end();
      return true;
    }
    const encoding = encodingFor(req);
    const body = encoding ? packed(entry, encoding) : entry.body;
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, ...(encoding ? { 'Content-Encoding': encoding } : {}), ...headers });
    res.end(req.method === 'HEAD' ? undefined : body);
    return true;
  }

  return { forView, addressOf, send, sourcesOf };
}

module.exports = { createPageText, PAGE_TEXT_ADDRESS: ADDRESS };
