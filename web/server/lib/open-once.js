// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');

async function readFirst(places) {
  for (const [ext, file] of places) {
    const raw = file ? await fsp.readFile(file).catch(() => null) : null;
    if (raw) return { ext, raw };
  }
  return null;
}

async function readUpTo(file, maxBytes) {
  const handle = await fsp.open(file, 'r').catch(() => null);
  if (!handle) return null;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maxBytes) return null;
    const bytes = await handle.readFile();
    return bytes.length <= maxBytes ? bytes : null;
  } finally {
    await handle.close().catch(() => {});
  }
}

function readWithTime(file) {
  const fd = fs.openSync(file, 'r');
  try {
    return { at: fs.fstatSync(fd).mtimeMs, bytes: fs.readFileSync(fd) };
  } finally {
    fs.closeSync(fd);
  }
}

const NO_LINKS = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EINVAL', 'EXDEV', 'EMLINK', 'EACCES', 'EISDIR', 'UNKNOWN']);

function moveToNew(from, to) {
  try {
    fs.linkSync(from, to);
    fs.rmSync(from, { force: true });
    return;
  } catch (err) {
    if (!NO_LINKS.has(err.code)) throw err;
  }
  fs.closeSync(fs.openSync(to, 'wx', 0o600));
  try {
    fs.renameSync(from, to);
  } catch (err) {
    fs.rmSync(to, { force: true });
    throw err;
  }
}

function touchOrWrite(file, write) {
  const now = new Date();
  try {
    fs.utimesSync(file, now, now);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    write();
  }
}

module.exports = { readFirst, readUpTo, readWithTime, moveToNew, touchOrWrite };
