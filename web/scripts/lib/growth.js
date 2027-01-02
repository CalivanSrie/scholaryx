// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');

const SHORT = 8000;
const TIMES = 8;
const ROUNDS = 4;
const LEAST_MS = 10;
const MARGIN = 4;

async function took(run) {
  const from = performance.now();
  await run();
  return performance.now() - from;
}

async function assertLinear(name, make, run) {
  const short = make(SHORT);
  const long = make(SHORT * TIMES);
  let parts = Infinity;
  let whole = Infinity;
  for (let i = 0; i < ROUNDS; i++) {
    parts = Math.min(parts, await took(async () => { for (let k = 0; k < TIMES; k++) await run(short); }));
    whole = Math.min(whole, await took(() => run(long)));
    if (whole <= MARGIN * Math.max(parts, LEAST_MS)) return;
  }
  assert.fail(`${name}: one text of ${long.length} characters took ${whole.toFixed(0)} ms, the same amount in ${TIMES} texts ${parts.toFixed(0)} ms`);
}

module.exports = { assertLinear };
