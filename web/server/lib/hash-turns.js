// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('./http');
const { createTurns } = require('./turns');

const THREADS = Number(process.env.UV_THREADPOOL_SIZE) > 0 ? Number(process.env.UV_THREADPOOL_SIZE) : 4;
const AT_ONCE = Math.max(1, Math.min(2, THREADS - 2));
const WAITING_MOST = 200;

const turns = createTurns({
  atOnce: AT_ONCE,
  waitingMost: WAITING_MOST,
  full: () => Object.assign(new HttpError(503, 'try_again'), { retryAfter: 5 }),
});

function scrypt(text, salt, length, options, { patient = false } = {}) {
  return turns.run(() => new Promise((resolve, reject) => {
    crypto.scrypt(text, salt, length, options, (err, key) => (err ? reject(err) : resolve(key)));
  }), { patient });
}

module.exports = { scrypt, AT_ONCE, WAITING_MOST };
