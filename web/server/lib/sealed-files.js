// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fsp = require('node:fs/promises');
const path = require('node:path');
const vault = require('./vault');
const { HttpError } = require('./http');
const { TYPES, sha256 } = require('./uploads');

const TMP_SUFFIX = '.scx-sealing-tmp';
const HEX = /^[a-f0-9]{32}$/;
const SECTION = /^[A-Za-z0-9_-]{1,140}$/;
const PERSON = /^[A-Za-z0-9_-]{3,80}$/;
const STUDENT = /^[A-Za-z0-9-]{3,32}$/;

function sealData(data) {
  if (!vault.hasKey('records')) throw new HttpError(503, 'records_key_missing');
  return vault.seal('records', data);
}

function openData(raw) {
  try {
    return raw ? vault.open('records', raw) : null;
  } catch {
    return null;
  }
}

const sealJson = (value) => sealData(Buffer.from(JSON.stringify(value), 'utf8'));

async function readJson(file) {
  const raw = openData(await fsp.readFile(file));
  return raw ? JSON.parse(raw.toString('utf8')) : null;
}

async function sealInPlace(file, looksRight = () => true) {
  const raw = await fsp.readFile(file);
  if (vault.isSealed(raw)) return 'already';
  if (!looksRight(raw)) return 'refused';
  const data = sealData(raw);
  const tmp = `${file}${TMP_SUFFIX}`;
  try {
    const handle = await fsp.open(tmp, 'w', 0o600);
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    const back = await fsp.readFile(tmp);
    if (!vault.isSealed(back) || !vault.open('records', back).equals(raw)) throw new Error('the encrypted copy could not be read back');
    await fsp.rename(tmp, file);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  return 'sealed';
}

async function entries(dir) {
  try {
    return await fsp.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

const foldersIn = async (dir, pattern) => (await entries(dir)).filter((e) => e.isDirectory() && pattern.test(e.name)).map((e) => path.join(dir, e.name));

async function areasOf(uploadsDir) {
  const root = path.resolve(uploadsDir);
  const out = [];
  for (const section of await foldersIn(path.join(root, 'step8', 'assignments'), SECTION)) {
    for (const dir of await foldersIn(section, PERSON)) out.push({ dir, exts: ['pdf', 'docx', 'webp'], sidecar: true });
  }
  for (const dir of await foldersIn(path.join(root, 'step9', 'issues'), PERSON)) out.push({ dir, exts: ['webp'], sidecar: true });
  for (const person of await foldersIn(root, STUDENT)) out.push({ dir: path.join(person, 'thesis'), exts: ['pdf'], sidecar: false });
  return out;
}

function isSidecar(raw) {
  try {
    const m = JSON.parse(raw.toString('utf8'));
    return Boolean(m) && typeof m === 'object' && typeof m.sha256 === 'string';
  } catch {
    return false;
  }
}

async function sealOlderFiles(uploadsDir) {
  const root = path.resolve(uploadsDir);
  const out = { sealed: 0, already: 0, problems: [] };
  const problem = (file, reason) => out.problems.push({ file: path.relative(root, file).split(path.sep).join('/'), reason });
  const one = async (file, looksRight, reason) => {
    try {
      const done = await sealInPlace(file, looksRight);
      if (done === 'refused') problem(file, reason);
      else out[done] += 1;
    } catch (err) {
      problem(file, err.code || err.message);
    }
  };
  for (const area of await areasOf(root)) {
    const names = (await entries(area.dir)).filter((e) => e.isFile()).map((e) => e.name).sort();
    for (const name of names) {
      const full = path.join(area.dir, name);
      if (name.endsWith(TMP_SUFFIX)) {
        await fsp.rm(full, { force: true }).catch((err) => problem(full, err.code || err.message));
        continue;
      }
      const dot = name.indexOf('.');
      const ext = name.slice(dot + 1);
      if (!HEX.test(name.slice(0, dot)) || !area.exts.includes(ext)) continue;
      const side = path.join(area.dir, `${name.slice(0, dot)}.json`);
      const meta = area.sidecar ? await readJson(side).catch(() => null) : null;
      const recorded = meta && typeof meta.sha256 === 'string' ? meta.sha256 : '';
      await one(full, (raw) => (recorded ? sha256(raw) === recorded : TYPES[ext].looksLike(raw)), 'its content does not match what was uploaded');
    }
    if (!area.sidecar) continue;
    for (const name of names) {
      if (!name.endsWith('.json') || !HEX.test(name.slice(0, -5))) continue;
      await one(path.join(area.dir, name), isSidecar, 'the file with its name cannot be read');
    }
  }
  return out;
}

module.exports = { TMP_SUFFIX, sealData, openData, sealJson, readJson, sealInPlace, sealOlderFiles };
