// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const path = require('node:path');

async function moveFileInto(file, save, { log = console, lost = '' } = {}) {
  const moving = `${file}.moving`;
  try {
    fs.renameSync(file, moving);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  let saved = {};
  try {
    const read = JSON.parse(fs.readFileSync(moving, 'utf8'));
    if (read && typeof read === 'object' && !Array.isArray(read)) saved = read;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    log.warn(`[store] ${path.basename(file)} could not be read${lost ? ` (${lost})` : ''}: ${err.message}`);
  }
  await save(saved);
  fs.rmSync(moving, { force: true });
  return true;
}

module.exports = { moveFileInto };
