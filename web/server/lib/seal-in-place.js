// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const vault = require('./vault');

const TMP_SUFFIX = '.scx-sealing-tmp';
const HEAD_BYTES = 5;
const SMALLEST = 33;
const LEFT_BEHIND_MS = 60 * 60 * 1000;
const REFUSED = new Set(['EPERM', 'EACCES', 'EBUSY']);
const TRIES = 6;
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function headOf(file) {
  const handle = await fsp.open(file, 'r');
  try {
    const head = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(head, 0, HEAD_BYTES, 0);
    return head.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

const same = (a, b) => a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs;

async function statOf(file) {
  try {
    return await fsp.stat(file, { bigint: true });
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

async function putInPlace(tmp, file) {
  for (let i = 1; ; i += 1) {
    try {
      await fsp.rename(tmp, file);
      return;
    } catch (err) {
      if (!REFUSED.has(err.code) || i >= TRIES) throw err;
      await pause(20 * i);
    }
  }
}

async function sealFileInPlace(file, { kind, seal = (data) => vault.seal(kind, data), looksRight = () => true, live = false, dry = false }) {
  const before = await statOf(file);
  if (!before) return 'gone';
  if (vault.startsSealed(await headOf(file)) && before.size >= SMALLEST) return 'already';
  if (dry) return 'plain';
  if (live && before.size < SMALLEST) return 'empty';
  const raw = await fsp.readFile(file);
  if (vault.startsSealed(raw)) return raw.length >= SMALLEST ? 'already' : 'refused';
  if (!looksRight(raw)) return 'refused';
  const data = seal(raw);
  if (!vault.isSealed(data)) throw new Error('there is no key to encrypt it with');
  const tmp = `${file}.${process.pid}-${crypto.randomBytes(6).toString('hex')}${TMP_SUFFIX}`;
  try {
    const handle = await fsp.open(tmp, 'wx', 0o600);
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    const back = await fsp.readFile(tmp);
    if (!vault.isSealed(back) || !vault.open(kind, back).equals(raw)) throw new Error('the encrypted copy could not be read back');
    const now = await statOf(file);
    if (!now) {
      await fsp.rm(tmp, { force: true });
      return 'gone';
    }
    if (!same(before, now)) throw Object.assign(new Error('it changed meanwhile'), { code: 'changed_meanwhile' });
    await putInPlace(tmp, file);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  return 'sealed';
}

async function dropLeftBehind(file, { live = false, dry = false } = {}) {
  if (dry) return;
  if (live) {
    const st = await fsp.stat(file).catch(() => null);
    if (!st || Date.now() - st.mtimeMs < LEFT_BEHIND_MS) return;
  }
  await fsp.rm(file, { force: true });
}

module.exports = { TMP_SUFFIX, sealFileInPlace, dropLeftBehind };
