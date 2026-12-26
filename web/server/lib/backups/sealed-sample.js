// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const vault = require('../vault');

const PER_PLACE = 3;
const MAX_FOLDERS = 2000;
const HEADS_PER_FOLDER = 3;
const MARK = 'U0NYRT';
const MAGIC = Buffer.from('SCXE1');
const KINDS = ['files', 'twoFactor', 'records'];
const FILES_AREAS = new Set(['profile', 'record-photo', 'requests']);
const SKIPPED_ROOTS = new Set(['admissions', '_unclaimed']);
const OLD_ID = /^[a-f0-9]{32}$/;

const PLACES = [
  { kind: 'records', list: 'studentRecords', pick: (r) => r.sealed, table: 'student_records', column: 'sealed' },
  { kind: 'records', list: 'recordChanges', pick: (r) => r.sealed, table: 'record_changes', column: 'sealed' },
  { kind: 'records', list: 'privacyRequests', pick: (r) => r.sealed, table: 'privacy_requests', column: 'sealed' },
  { kind: 'records', list: 'scholarshipApplications', pick: (r) => r.sealed, table: 'scholarship_applications', column: 'sealed' },
  { kind: 'files', list: 'issuedDocuments', pick: (r) => r.snapshot, table: 'issued_documents', column: 'snapshot' },
  { kind: 'files', list: 'webhooks', pick: (r) => r.secretSealed, table: 'webhooks', column: 'secret_sealed' },
  { kind: 'files', list: 'requests', pick: (r) => r.contact, table: 'requests', column: 'contact' },
  { kind: 'twoFactor', list: 'users', pick: (r) => r.twoFactor && r.twoFactor.secret, table: 'users', column: 'two_factor', field: 'secret' },
].map((p) => ({ ...p, table: `scx_${p.table}` }));

function shuffled(list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const newTally = () => ({ opened: 0, failed: 0, keys: [] });

function tryOne(tally, kind, data, open) {
  let ok = false;
  try {
    if (vault.isSealed(data)) {
      open(kind, data);
      ok = true;
    }
  } catch {
    ok = false;
  }
  if (ok) {
    tally.opened += 1;
    return;
  }
  tally.failed += 1;
  if (!tally.keys.includes(kind)) tally.keys = KINDS.filter((k) => k === kind || tally.keys.includes(k));
}

const looksSealed = (v) => typeof v === 'string' && v.startsWith(MARK);

function sampleJson(data, { open = vault.open } = {}) {
  const tally = newTally();
  for (const place of PLACES) {
    const rows = Array.isArray(data[place.list]) ? data[place.list] : [];
    const values = rows.map((r) => (r && typeof r === 'object' ? place.pick(r) : null)).filter(looksSealed);
    for (const v of shuffled(values).slice(0, PER_PLACE)) tryOne(tally, place.kind, Buffer.from(v, 'base64'), open);
  }
  return tally;
}

async function samplePg(client, { open = vault.open } = {}) {
  const tally = newTally();
  const { rows: columns } = await client.query("SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = 'public'");
  const there = new Set(columns.map((r) => `${r.t}.${r.c}`));
  for (const place of PLACES) {
    if (!there.has(`${place.table}.${place.column}`)) continue;
    const value = place.field ? `"${place.column}"->>'${place.field}'` : `"${place.column}"`;
    const { rows } = await client.query(`SELECT ${value} AS v FROM "${place.table}" WHERE ${value} LIKE '${MARK}%' ORDER BY random() LIMIT ${PER_PLACE}`);
    for (const r of rows) if (looksSealed(r.v)) tryOne(tally, place.kind, Buffer.from(r.v, 'base64'), open);
  }
  return tally;
}

function kindOfFile(parts) {
  if (SKIPPED_ROOTS.has(parts[0])) return null;
  if (parts.length === 1) return OLD_ID.test(parts[0]) ? 'files' : null;
  return FILES_AREAS.has(parts[1]) ? 'files' : 'records';
}

async function startsSealed(file) {
  const handle = await fsp.open(file, 'r');
  try {
    const head = Buffer.alloc(MAGIC.length);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    return bytesRead === head.length && head.equals(MAGIC);
  } finally {
    await handle.close();
  }
}

async function findFiles(root) {
  const found = { files: [], records: [] };
  const spare = { files: [], records: [] };
  const stack = [[]];
  let folders = 0;
  while (stack.length && folders < MAX_FOLDERS && (found.files.length < PER_PLACE || found.records.length < PER_PLACE)) {
    const parts = stack.pop();
    folders += 1;
    let entries;
    try {
      entries = await fsp.readdir(path.join(root, ...parts), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of shuffled(entries.filter((x) => x.isDirectory()))) if (parts.length || !SKIPPED_ROOTS.has(e.name)) stack.push([...parts, e.name]);
    let here = 0;
    const names = entries.filter((x) => x.isFile() && !x.name.endsWith('tmp') && kindOfFile([...parts, x.name]));
    for (const e of shuffled(names).slice(0, HEADS_PER_FOLDER)) {
      const kind = kindOfFile([...parts, e.name]);
      const file = path.join(root, ...parts, e.name);
      try {
        if (!(await startsSealed(file))) continue;
      } catch (err) {
        if (err.code === 'ENOENT') continue;
      }
      (here ? spare : found)[kind].push(file);
      here += 1;
    }
  }
  return Object.entries(found).flatMap(([kind, list]) => [...list, ...spare[kind]].slice(0, PER_PLACE).map((file) => ({ kind, file })));
}

async function sampleFiles(dir, { open = vault.open } = {}) {
  const tally = newTally();
  if (!dir) return tally;
  for (const { kind, file } of await findFiles(path.resolve(dir))) {
    let data = null;
    try {
      data = await fsp.readFile(file);
    } catch (err) {
      if (err.code === 'ENOENT') continue;
    }
    tryOne(tally, kind, data, open);
  }
  return tally;
}

module.exports = { sampleJson, samplePg, sampleFiles, KINDS, PLACES, PER_PLACE };
