// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');

const bytesOf = (value) => (Buffer.isBuffer(value) ? value : typeof value === 'string' ? Buffer.from(value) : null);

function sameSecret(a, b) {
  const [x, y] = [bytesOf(a), bytesOf(b)];
  return Boolean(x && y) && x.length === y.length && crypto.timingSafeEqual(x, y);
}

module.exports = { sameSecret };
