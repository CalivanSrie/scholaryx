// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { versionOf, IMMUTABLE } = require('./asset-version');

const PINNED = /^\/js\/~([A-Za-z0-9_-]{16})(\/[a-z0-9/_-]+\.js)$/;
const LOADER = '<script type="module" src="/js/core/lazy.js?page=';
const LOOK_AGAIN_MS = 2000;

const digest = (text) => crypto.createHash('sha256').update(text).digest('base64url').slice(0, 16);
const slashed = (from, file) => `/${path.relative(from, file).split(path.sep).join('/')}`;

function filesIn(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((e) => (e.isDirectory() ? filesIn(path.join(dir, e.name)) : [path.join(dir, e.name)])).sort();
}

function createAppFiles({ publicDir, brandCss = '', now = Date.now }) {
  const brandVersion = digest(brandCss);
  let known = null;

  function versions() {
    const at = now();
    if (known && at - known.at < LOOK_AGAIN_MS) return known;
    known = { at, js: digest(filesIn(path.join(publicDir, 'js')).map((f) => `${slashed(publicDir, f)}:${versionOf(f)}`).join('\n')) };
    return known;
  }

  function script(pathname) {
    const m = PINNED.exec(pathname);
    if (!m) return null;
    const file = path.join(publicDir, 'js', m[2]);
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat || !stat.isFile()) return null;
    const { js, at } = versions();
    const same = m[1] === js && Math.max(stat.mtimeMs, stat.ctimeMs) < at;
    return { file, headers: { 'Cache-Control': same ? IMMUTABLE : 'no-cache' }, seen: stat };
  }

  const asset = (href) => {
    const v = versionOf(path.join(publicDir, href));
    return v ? `${href}?v=${v}` : href;
  };
  const brandAddress = `/brand.css?v=${brandVersion}`;

  function pin(html) {
    const { js } = versions();
    const icons = asset('/assets/icons.svg');
    return html
      .replace(LOADER, LOADER.replace('/js/', `/js/~${js}/`))
      .replace('href="/brand.css"', `href="${brandAddress}"`)
      .replaceAll('"/assets/icons.svg#', `"${icons}#`)
      .replaceAll('"/assets/logo.svg"', `"${asset('/assets/logo.svg')}"`)
      .replace(/(<html [^>]*?) data-langs=/, (whole, head) => `${head} data-icons="${icons}" data-langs=`);
  }

  const isBrand = (search) => new URLSearchParams(search || '').get('v') === brandVersion;

  return { pin, script, isBrand, versions };
}

module.exports = { createAppFiles };
