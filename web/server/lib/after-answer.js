// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');

const LATER_MS = [20, 200];

function afterAnswer(res, work, failed) {
  if (!res || typeof res.once !== 'function') return work();
  const quietly = () => work().catch((err) => console.error(`${failed} (${(err && err.code) || 'error'})`));
  const later = () => setTimeout(quietly, crypto.randomInt(LATER_MS[0], LATER_MS[1]));
  if (res.closed || res.destroyed) later();
  else res.once('close', later);
  return null;
}

module.exports = { afterAnswer };
