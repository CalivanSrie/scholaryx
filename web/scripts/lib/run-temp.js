// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function useRunTemp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-run-'));
  for (const name of ['TEMP', 'TMP', 'TMPDIR']) process.env[name] = dir;
  process.on('exit', () => {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (err) {
      console.error(`Could not remove ${dir}: ${err.message}`);
    }
  });
  return dir;
}

module.exports = { useRunTemp };
