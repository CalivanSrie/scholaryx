// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fsp = require('node:fs/promises');
const path = require('node:path');
const vault = require('./vault');
const { changeKept, canKeep } = require('./kept-settings');
const { placesOf, BATCH } = require('../db/sealed-places');
const { sealOlderFiles } = require('./sealed-files');
const { sealFileInPlace } = require('./seal-in-place');

const KINDS = { text: ['files', 'twoFactor', 'records'], disk: ['files', 'records'] };
const WORDS = { files: 'uploaded files and document data', twoFactor: 'two-step sign-in secrets', records: 'student records and what belongs to them' };
const IMPORT_FILE = /^[0-9a-f]{16}-[0-9a-f]{64}\.bin$/;
const PASSES = 3;
const NAMED = 5;

const knowsPlaces = (db) => Boolean(db) && typeof db.listUnsealedValues === 'function' && typeof db.replaceUnsealedValues === 'function';
const canSeal = (kind) => vault.hasKey(kind) && !vault.keyProblem(kind);
const isMarked = (settings, where, kind) => vault.refusesPlain(kind, where, settings);

function mark(settings, where, kind) {
  changeKept(settings, vault.SEALED_ONLY, (before) => (before[where] && before[where][kind] ? before : { ...before, [where]: { ...before[where], [kind]: new Date().toISOString() } }));
}

function forgetSealedOnly(settings, wheres = Object.keys(KINDS)) {
  if (!canKeep(settings) || !wheres.some((w) => KINDS[w].some((kind) => isMarked(settings, w, kind)))) return;
  changeKept(settings, vault.SEALED_ONLY, (before) => ({ ...before, ...Object.fromEntries(wheres.map((w) => [w, {}])) }));
}

function sealedValue(place, value) {
  const label = place.labelled ? value.slice(0, 3) : '';
  if (place.labelled && label !== 'p1:' && label !== 's1:') return null;
  const body = value.slice(label.length);
  const plain = Buffer.from(body, label === 'p1:' ? 'utf8' : 'base64');
  if (label !== 'p1:' && plain.toString('base64') !== body) return null;
  if (vault.startsSealed(plain)) return null;
  const sealed = vault.seal(place.kind, plain);
  if (!vault.isSealed(sealed) || !vault.open(place.kind, sealed).equals(plain)) throw new Error('the encrypted value could not be read back');
  return `${label ? 's1:' : ''}${sealed.toString('base64')}`;
}

async function plainIn(db, kind) {
  const found = [];
  for (const place of placesOf(kind)) {
    for (const v of await db.listUnsealedValues({ place: place.name, limit: NAMED })) found.push(`${place.name} ${v.id}`);
  }
  return found;
}

async function sealPlace(db, place) {
  let after = null;
  let sealed = 0;
  let seen = 0;
  for (;;) {
    const found = await db.listUnsealedValues({ place: place.name, after, limit: BATCH });
    if (!found.length) return { seen, sealed };
    seen += found.length;
    after = { id: found.at(-1).id, item: found.at(-1).item };
    const changes = found.map(({ id, item, value }) => ({ id, item, from: value, to: sealedValue(place, value) })).filter((c) => c.to !== null);
    if (changes.length) sealed += await db.replaceUnsealedValues({ place: place.name, changes });
  }
}

const listed = (names) => `${names.slice(0, NAMED).join(', ')}${names.length > NAMED ? ', …' : ''}`;

async function sealOlderText({ db, settings, log = console }) {
  const out = { sealed: 0, marked: [], left: [] };
  if (!knowsPlaces(db) || !canKeep(settings)) {
    if (db && !knowsPlaces(db)) log.log('[vault] this database adapter cannot list values that are not encrypted (listUnsealedValues), so such values are still read');
    return out;
  }
  for (const kind of KINDS.text) {
    if (isMarked(settings, 'text', kind)) continue;
    try {
      if (!canSeal(kind)) {
        log.warn(`[vault] the right ${vault.KEY_NAMES[kind]} is not there: values of the database that are not encrypted are still read (${WORDS[kind]})`);
        continue;
      }
      let seen = 0;
      let sealed = 0;
      for (const place of placesOf(kind)) {
        const did = await sealPlace(db, place);
        seen += did.seen;
        sealed += did.sealed;
      }
      out.sealed += sealed;
      if (sealed) log.log(`[vault] encrypted ${sealed} value(s) of the database that were stored before encryption (${WORDS[kind]})`);
      const left = seen ? await plainIn(db, kind) : [];
      if (left.length) {
        out.left.push(...left);
        log.warn(`[vault] these values of the database are not encrypted and cannot be read as they are, so they were left alone and values that are not encrypted are still accepted (${WORDS[kind]}): ${listed(left)}`);
        continue;
      }
      mark(settings, 'text', kind);
      out.marked.push(kind);
    } catch (err) {
      log.warn(`[vault] older values of the database could not all be encrypted (${WORDS[kind]}: ${err.code || err.message}); they are still read, and it is tried again at the next start`);
    }
  }
  if (out.marked.length) log.log(`[vault] every value of the database that should be encrypted is (${out.marked.map((k) => WORDS[k]).join('; ')}); from now on one that is not is refused`);
  return out;
}

async function plainAfterMark({ db, settings, log = console }) {
  const found = [];
  if (!knowsPlaces(db)) return found;
  for (const kind of KINDS.text) {
    if (!isMarked(settings, 'text', kind)) continue;
    const here = await plainIn(db, kind);
    if (here.length) {
      found.push(...here);
      log.error(`[vault] the database holds values that are not encrypted although all of them were (${WORDS[kind]}): ${listed(here)}. They are not used. Someone changed the database, or older data was put back by hand. `
        + `If you put it back yourself, stop the server and run: ${vault.RESTORED_COMMAND}`);
    }
  }
  return found;
}

async function sealImports(privateDir, { live, stopped }) {
  const out = { sealed: 0, already: 0, problems: [] };
  if (!privateDir) return out;
  const dir = path.join(privateDir, 'imports');
  let names;
  try {
    names = await fsp.readdir(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return out;
    throw err;
  }
  for (const name of names) {
    if (stopped() || !IMPORT_FILE.test(name)) continue;
    try {
      const done = await sealFileInPlace(path.join(dir, name), { kind: 'files', live });
      if (done === 'sealed' || done === 'already') out[done] += 1;
    } catch (err) {
      out.problems.push({ file: `imports/${name.slice(0, 16)}`, reason: err.code || err.message });
    }
  }
  return out;
}

const together = (a, b) => ({ sealed: a.sealed + b.sealed, already: a.already + b.already, problems: [...a.problems, ...b.problems] });

async function sealOlderDisk({ settings, uploads, log = console, live = true, stopped = () => false }) {
  const out = { sealed: 0, marked: [], problems: [] };
  if (!uploads || !uploads.dir || typeof uploads.sealOlder !== 'function' || !canKeep(settings)) return out;
  const passes = {
    files: async () => together(await uploads.sealOlder({ live, stopped }), await sealImports(settings.privateDir, { live, stopped })),
    records: () => sealOlderFiles(uploads.dir, { live, stopped }),
  };
  for (const kind of KINDS.disk) {
    if (stopped()) return out;
    if (isMarked(settings, 'disk', kind) || !canSeal(kind)) continue;
    let sealed = 0;
    let last = null;
    for (let i = 0; i < PASSES; i += 1) {
      last = await passes[kind]();
      if (stopped()) return out;
      sealed += last.sealed;
      if (!last.sealed) break;
    }
    out.sealed += sealed;
    if (sealed) log.log(`[vault] encrypted ${sealed} file(s) that were stored before encryption (${WORDS[kind]})`);
    if (last.problems.length) {
      out.problems.push(...last.problems);
      log.warn(`[vault] these files are not encrypted and were left as they are, so files that are not encrypted are still accepted (${WORDS[kind]}): ${listed(last.problems.map((p) => `${p.file} (${p.reason})`))}`);
      continue;
    }
    if (last.sealed || !last.already) continue;
    mark(settings, 'disk', kind);
    out.marked.push(kind);
  }
  if (out.marked.length) log.log(`[vault] every stored file is encrypted (${out.marked.map((k) => WORDS[k]).join('; ')}); from now on one that is not is refused`);
  return out;
}

async function notEncrypted({ db, settings, uploads }) {
  const out = [];
  if (knowsPlaces(db)) for (const kind of KINDS.text) if (isMarked(settings, 'text', kind)) out.push(...await plainIn(db, kind));
  if (isMarked(settings, 'disk', 'files')) out.push(...(await uploads.sealOlder({ dry: true })).problems.map((p) => p.file));
  if (isMarked(settings, 'disk', 'records')) out.push(...(await sealOlderFiles(uploads.dir, { dry: true })).problems.map((p) => p.file));
  return out;
}

const hasMarks =(settings) => Object.entries(KINDS).some(([where, kinds]) => kinds.some((kind) => isMarked(settings, where, kind)));

module.exports = { sealOlderText, sealOlderDisk, plainAfterMark, forgetSealedOnly, notEncrypted, hasMarks, isMarked, KINDS };
