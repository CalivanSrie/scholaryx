// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const path = require('node:path');
const { withFileLock } = require('./file-lock');
const { makePrivateDir } = require('./owner-only');

const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const canKeep = (settings) => Boolean(settings) && typeof settings.getOverrides === 'function' && typeof settings.saveOverrides === 'function';

function keptIn(settings, name) {
  if (!settings || typeof settings.get !== 'function') return {};
  const all = settings.get();
  return all && isPlain(all[name]) ? all[name] : {};
}

function changeKept(settings, name, change) {
  if (!canKeep(settings)) return null;
  const work = () => {
    const all = settings.getOverrides();
    const before = isPlain(all[name]) ? all[name] : {};
    const next = change(before);
    if (!next || next === before) return before;
    settings.saveOverrides({ ...all, [name]: next });
    return next;
  };
  const dir = settings.privateDir;
  if (!dir) return work();
  makePrivateDir(dir);
  return withFileLock(path.join(dir, `kept-${name}.lock`), work);
}

module.exports = { changeKept, keptIn, canKeep };
