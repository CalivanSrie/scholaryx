// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const skip = async () => {};

const hasShowSite = (root) => fs.existsSync(path.join(root, 'scripts', 'fixtures', 'site', 'site.json'));

const showCheck = (root, check) => (hasShowSite(root) ? check : skip);

function checksIfThere(file, name) {
  const full = path.join(__dirname, '..', 'checks', `${file}.js`);
  return fs.existsSync(full) ? require(full)[name] : skip;
}

module.exports = { hasShowSite, showCheck, checksIfThere };
