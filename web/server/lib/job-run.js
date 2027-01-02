// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');

const runs = new AsyncLocalStorage();

const inRun = (signal, fn) => runs.run(signal, fn);
const outsideRun = (fn) => runs.exit(fn);

function givenUp() {
  const signal = runs.getStore();
  return signal && signal.aborted ? new Error('this run was given up, so it may not use the database any more') : null;
}

module.exports = { inRun, outsideRun, givenUp };
