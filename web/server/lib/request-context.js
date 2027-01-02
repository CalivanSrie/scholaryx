// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const crypto = require('node:crypto');

const requests = new AsyncLocalStorage();
const ids = new WeakMap();

function serve(req, ip, run) {
  const id = crypto.randomBytes(4).toString('hex');
  ids.set(req, id);
  return requests.run({ id, ip: String(ip || '').slice(0, 64) }, run);
}

const nowServing = () => requests.getStore() || null;
const requestIdOf = (req) => ids.get(req) || '';

module.exports = { serve, nowServing, requestIdOf };
