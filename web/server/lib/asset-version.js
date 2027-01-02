// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const VERSIONED = /<link rel="stylesheet" href="(\/css\/[a-z0-9/_-]+\.css)">/g;
const LOADER = /<script type="module" src="\/js\/core\/lazy\.js\?page=([a-z][a-z-]{0,40})"/g;
const IMMUTABLE = 'public, max-age=31536000, immutable';
const known = new Map();

function versionOf(file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return '';
  }
  if (!stat.isFile()) return '';
  const hit = known.get(file);
  if (hit && hit.mtime === stat.mtimeMs && hit.size === stat.size) return hit.v;
  let v;
  try {
    v = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('base64url').slice(0, 16);
  } catch {
    return '';
  }
  known.set(file, { mtime: stat.mtimeMs, size: stat.size, v });
  return v;
}

function withAssetVersions(html, publicDir) {
  if (typeof html !== 'string') return html;
  const loader = versionOf(path.join(publicDir, 'js', 'core', 'lazy.js'));
  return html
    .replace(VERSIONED, (tag, href) => {
      const v = versionOf(path.join(publicDir, href));
      return v ? `<link rel="stylesheet" href="${href}?v=${v}">` : tag;
    })
    .replace(LOADER, (tag, page) => (loader ? `<script type="module" src="/js/core/lazy.js?page=${page}&amp;v=${loader}"` : tag));
}

function isCurrentVersion(file, search) {
  const v = new URLSearchParams(search || '').get('v');
  return Boolean(v) && v === versionOf(file);
}

module.exports = { withAssetVersions, versionOf, isCurrentVersion, IMMUTABLE };
