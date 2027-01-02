// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vault = require('./vault');
const { sameSecret } = require('./same-secret');
const { keyOf } = require('./crypto-suites');

const KEY_NAMES = { ...vault.KEY_NAMES, admissions: 'SCX_ADMISSIONS_KEY' };
const PREVIOUS_NAMES = { ...vault.PREVIOUS_NAMES, admissions: 'SCX_ADMISSIONS_KEY_PREVIOUS' };
const KINDS = ['files', 'twoFactor', 'records', 'admissions'];
const HEAD_BYTES = 5;
const TEXT_MARK = 'U0NYRT';
const SEALED_TEXT = /^([a-z0-9]{1,4}:)?(U0NYRT[EFGHk][A-Za-z0-9+/]*={0,2})$/;
const TMP_SUFFIX = '.scx-rotating-tmp';
const PG_TEXT_TYPES = new Set(['text', 'character varying']);
const PG_JSON_TYPES = new Set(['jsonb', 'json']);
const PG_BATCH = 200;

function ringFrom({ current = {}, previous = {} } = {}) {
  const ring = {};
  for (const kind of KINDS) {
    const now = keyOf(current[kind] || '');
    if (!now) continue;
    const old = keyOf(previous[kind] || '');
    ring[kind] = { now, old: old && !(old.strong === now.strong && old.bytes.equals(now.bytes)) ? old : null };
  }
  return ring;
}

const rotating = (ring) => KINDS.filter((kind) => ring[kind] && ring[kind].old);

function createCount({ limit = Infinity } = {}) {
  const zero = () => Object.fromEntries(KINDS.map((k) => [k, 0]));
  return { resealed: zero(), waiting: zero(), current: zero(), other: 0, budget: Number.isFinite(limit) && limit > 0 ? limit : Infinity, stopped: false };
}

const left = (count) => KINDS.reduce((n, k) => n + count.waiting[k], 0);

function tryOpen(key, buf) {
  try {
    return vault.openBuffer(key, buf);
  } catch {
    return null;
  }
}

function classify(ring, buf) {
  for (const kind of KINDS) {
    const k = ring[kind];
    if (!k || !k.old) continue;
    const plain = tryOpen(k.old, buf);
    if (plain) return { state: 'old', kind, plain };
  }
  for (const kind of KINDS) {
    const k = ring[kind];
    if (k && tryOpen(k.now, buf)) return { state: 'current', kind };
  }
  return { state: 'other' };
}

function rotateBuffer(ring, buf, count, { dryRun = false } = {}) {
  if (!vault.isSealed(buf)) return null;
  const found = classify(ring, buf);
  if (found.state === 'other') {
    count.other += 1;
    return null;
  }
  if (found.state === 'current') {
    count.current[found.kind] += 1;
    return null;
  }
  if (dryRun || count.budget <= 0) {
    count.waiting[found.kind] += 1;
    if (!dryRun) count.stopped = true;
    return null;
  }
  count.resealed[found.kind] += 1;
  count.budget -= 1;
  return vault.sealBuffer(ring[found.kind].now, found.plain);
}

function rotateText(ring, text, count, opts = {}) {
  if (typeof text !== 'string' || !text.includes(TEXT_MARK)) return null;
  const m = SEALED_TEXT.exec(text);
  if (!m) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (buf.toString('base64') !== m[2]) return null;
  const out = rotateBuffer(ring, buf, count, opts);
  return out ? `${m[1] || ''}${out.toString('base64')}` : null;
}

function rotateJson(ring, value, count, opts = {}) {
  if (typeof value === 'string') {
    const out = rotateText(ring, value, count, opts);
    return out === null ? { value, changed: false } : { value: out, changed: true };
  }
  if (!value || typeof value !== 'object') return { value, changed: false };
  let changed = false;
  if (Array.isArray(value)) {
    const next = value.map((item) => {
      const r = rotateJson(ring, item, count, opts);
      changed = changed || r.changed;
      return r.value;
    });
    return { value: changed ? next : value, changed };
  }
  const next = {};
  for (const [key, item] of Object.entries(value)) {
    const r = rotateJson(ring, item, count, opts);
    changed = changed || r.changed;
    next[key] = r.value;
  }
  return { value: changed ? next : value, changed };
}

function startsSealed(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(HEAD_BYTES);
    const got = fs.readSync(fd, head, 0, head.length, 0);
    return got === head.length && vault.startsSealed(head);
  } catch {
    return false;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

function writeAtomic(file, data, mode) {
  const tmp = `${file}${TMP_SUFFIX}`;
  fs.writeFileSync(tmp, data, { mode: mode & 0o777 });
  fs.chmodSync(tmp, mode & 0o777);
  const fd = fs.openSync(tmp, 'r+');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

function rotateTree(dir, ring, count, { dryRun = false, skip = [] } = {}) {
  const skipped = new Set(skip.map((p) => path.resolve(p)));
  const files = { seen: 0, written: 0, leftovers: 0 };
  if (!dir || !fs.existsSync(dir)) return files;
  const stack = [path.resolve(dir)];
  while (stack.length && !count.stopped) {
    const here = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(here, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(here, e.name);
      if (skipped.has(full)) continue;
      if (e.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!e.isFile()) continue;
      if (e.name.endsWith(TMP_SUFFIX)) {
        files.leftovers += 1;
        if (!dryRun) fs.rmSync(full, { force: true });
        continue;
      }
      if (!startsSealed(full)) continue;
      files.seen += 1;
      const st = fs.statSync(full);
      const out = rotateBuffer(ring, fs.readFileSync(full), count, { dryRun });
      if (out) {
        writeAtomic(full, out, st.mode);
        files.written += 1;
      }
      if (count.stopped) break;
    }
  }
  return files;
}

function readJsonFile(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJsonFile(file, data) {
  writeAtomic(file, JSON.stringify(data, null, 2), 0o600);
}

function rotateJsonData(data, ring, count, opts = {}) {
  return rotateJson(ring, data, count, opts);
}

const quoteIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;

async function sealedColumns(pool) {
  const { rows } = await pool.query(`SELECT c.table_name, c.column_name, c.data_type
    FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = current_schema() AND t.table_type = 'BASE TABLE'
    ORDER BY c.table_name, c.ordinal_position`);
  return rows.filter((r) => PG_TEXT_TYPES.has(r.data_type) || PG_JSON_TYPES.has(r.data_type))
    .map((r) => ({ table: r.table_name, column: r.column_name, json: PG_JSON_TYPES.has(r.data_type), cast: r.data_type }));
}

async function rotatePg(pool, ring, count, { dryRun = false } = {}) {
  const done = { columns: 0, rows: 0, written: 0 };
  for (const col of await sealedColumns(pool)) {
    if (count.stopped) break;
    done.columns += 1;
    const t = quoteIdent(col.table);
    const c = quoteIdent(col.column);
    let after = '(0,0)';
    for (;;) {
      const { rows } = await pool.query(
        `SELECT ctid::text AS at, ${c} AS v FROM ${t} WHERE ${c}::text LIKE '%${TEXT_MARK}%' AND ctid > $1::tid ORDER BY ctid LIMIT ${PG_BATCH}`,
        [after],
      );
      if (!rows.length) break;
      after = rows[rows.length - 1].at;
      const updates = [];
      for (const row of rows) {
        done.rows += 1;
        const before = { ...count.resealed };
        const made = () => KINDS.map((kind) => [kind, count.resealed[kind] - before[kind]]);
        if (col.json) {
          const r = rotateJson(ring, row.v, count, { dryRun });
          if (r.changed) updates.push([row.at, JSON.stringify(r.value), made()]);
        } else {
          const out = rotateText(ring, row.v, count, { dryRun });
          if (out !== null) updates.push([row.at, out, made()]);
        }
        if (count.stopped) break;
      }
      if (updates.length) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const missed = [];
          for (const [at, value, made] of updates) {
            const { rowCount } = await client.query(`UPDATE ${t} SET ${c} = $1::${col.cast} WHERE ctid = $2::tid`, [value, at]);
            if (rowCount !== 1) missed.push(...made);
          }
          await client.query('COMMIT');
          done.written += updates.length - missed.length / KINDS.length;
          for (const [kind, n] of missed) {
            count.resealed[kind] -= n;
            count.waiting[kind] += n;
          }
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      }
      if (count.stopped || rows.length < PG_BATCH) break;
    }
  }
  return done;
}

function digestText(userId, values, fields) {
  const F = require('./records/fields');
  const picked = Object.fromEntries([...fields].sort().map((k) => [k, values[k] === undefined ? null : values[k]]));
  return JSON.stringify([userId, F.canonical(picked)]);
}

function newDigest(ring, change, values) {
  const k = ring.records;
  if (!k || !k.old || !change.baseHash) return null;
  const text = digestText(change.userId, values, change.fields || []);
  if (!vault.digestFits(k.old, text, change.baseHash)) return null;
  return vault.digestWith(k.now, text);
}

function valuesOf(row, student) {
  const { recordOf } = require('./records/store');
  return recordOf(row, student).values;
}

function safeDigest(ring, change, row, student, out) {
  try {
    return newDigest(ring, change, valuesOf(row, student));
  } catch {
    out.unreadable += 1;
    return null;
  }
}

function refreshDigestsJson(data, ring) {
  const out = { checked: 0, moved: 0, unreadable: 0 };
  const records = new Map((data.studentRecords || []).map((r) => [r.userId, r]));
  const users = new Map((data.users || []).map((u) => [u.id, u]));
  for (const change of data.recordChanges || []) {
    if (!change || !change.baseHash) continue;
    out.checked += 1;
    const next = safeDigest(ring, change, records.get(change.userId) || null, users.get(change.userId) || { name: '' }, out);
    if (next) {
      change.baseHash = next;
      out.moved += 1;
    }
  }
  return out;
}

async function refreshDigestsPg(pool, ring) {
  const out = { checked: 0, moved: 0, unreadable: 0 };
  const exists = await pool.query("SELECT to_regclass('scx_record_changes') AS a, to_regclass('scx_student_records') AS b");
  if (!exists.rows[0].a || !exists.rows[0].b) return out;
  const { rows } = await pool.query(`SELECT rc.id, rc.user_id, rc.fields, rc.base_hash, sr.user_id AS has_record, sr.open, sr.sealed, sr.version, u.name
    FROM scx_record_changes rc
    LEFT JOIN scx_student_records sr ON sr.user_id = rc.user_id
    LEFT JOIN scx_users u ON u.id = rc.user_id
    WHERE rc.base_hash <> ''`);
  for (const r of rows) {
    out.checked += 1;
    const row = r.has_record ? { open: r.open || {}, sealed: r.sealed || '', version: r.version } : null;
    const next = safeDigest(ring, { userId: r.user_id, fields: r.fields || [], baseHash: r.base_hash }, row, { name: r.name || '' }, out);
    if (!next) continue;
    const done = await pool.query('UPDATE scx_record_changes SET base_hash = $1 WHERE id = $2 AND base_hash = $3', [next, r.id, r.base_hash]);
    out.moved += done.rowCount;
  }
  return out;
}

function newEmailHash(ring, hash, sealed) {
  const { emailHashWith } = require('./admissions');
  const k = ring.admissions;
  const email = vault.openBuffer(k.now, Buffer.from(String(sealed), 'base64')).toString('utf8');
  const next = emailHashWith(k.now.bytes, email);
  if (sameSecret(hash, next)) return null;
  if (!sameSecret(hash, emailHashWith(k.old.bytes, email))) throw new Error('the email is not the one the hash was made of');
  return next;
}

function rehash(ring, list, out) {
  const changes = [];
  for (const { id, hash, sealed } of list) {
    if (!sealed) continue;
    out.checked += 1;
    try {
      const next = newEmailHash(ring, hash, sealed);
      if (next) changes.push({ id, hash, next });
    } catch {
      out.unreadable += 1;
    }
  }
  return changes;
}

function refreshEmailHashesJson(data, ring) {
  const out = { checked: 0, moved: 0, unreadable: 0 };
  if (!ring.admissions || !ring.admissions.old) return out;
  const people = new Map((data.applicants || []).map((a) => [a.id, a]));
  for (const c of rehash(ring, [...people.values()].map((a) => ({ id: a.id, hash: a.emailHash, sealed: a.emailSealed })), out)) {
    people.get(c.id).emailHash = c.next;
    out.moved += 1;
  }
  return out;
}

async function refreshEmailHashesPg(pool, ring, { dryRun = false } = {}) {
  const out = { checked: 0, moved: 0, unreadable: 0 };
  if (!ring.admissions || !ring.admissions.old) return out;
  const exists = await pool.query("SELECT to_regclass('adm_applicants') AS a");
  if (!exists.rows[0].a) return out;
  let after = '';
  for (;;) {
    const { rows } = await pool.query("SELECT id, email_hash AS hash, email_sealed AS sealed FROM adm_applicants WHERE email_sealed <> '' AND id > $1 ORDER BY id LIMIT 1000", [after]);
    if (!rows.length) return out;
    after = rows[rows.length - 1].id;
    const changes = rehash(ring, rows, out);
    if (!changes.length || dryRun) continue;
    const done = await pool.query(`UPDATE adm_applicants a SET email_hash = c.next FROM unnest($1::text[], $2::text[], $3::text[]) AS c (id, hash, next)
      WHERE a.id = c.id AND a.email_hash = c.hash`, [changes.map((c) => c.id), changes.map((c) => c.hash), changes.map((c) => c.next)]);
    out.moved += done.rowCount;
  }
}

function carryList(list, carryOne, count) {
  let changed = false;
  const next = (Array.isArray(list) ? list : []).map((s) => {
    const r = carryOne(s);
    if (r.state !== 'none') count[r.state] += 1;
    if (r.state !== 'carried') return s;
    changed = true;
    return r.signature;
  });
  return changed ? next : null;
}

const signersOf = (id, list, keys, count) => carryList(list, (s) => require('./signing').carry(id, s, keys), count);
const sheetSignaturesOf = (id, round, list, keys, count) => carryList(list, (s) => require('./grades/digest').carry(s, { sectionId: id, round: s && s.round !== undefined ? s.round : round }, keys), count);
const signatureCount = () => ({ carried: 0, current: 0, invalid: 0 });

function carrySignaturesJson(data, keys) {
  const count = signatureCount();
  for (const r of data.requests || []) {
    const next = signersOf(r.id, r.signers, keys, count);
    if (next) r.signers = next;
  }
  for (const s of data.gradeSheets || []) {
    const next = sheetSignaturesOf(s.sectionId, s.round, s.signatures, keys, count);
    if (next) s.signatures = next;
  }
  return count;
}

async function carrySignaturesPg(pool, keys, { dryRun = false } = {}) {
  const count = signatureCount();
  const tables = [
    { name: 'requests', id: 'id', list: 'signers', round: 'NULL::int', set: 'signers = $1::jsonb', make: (r) => signersOf(r.id, r.list, keys, count) },
    { name: 'grade_sheets', id: 'section_id', list: "data->'signatures'", round: "(data->>'round')::int", set: "data = jsonb_set(data, '{signatures}', $1::jsonb)", make: (r) => sheetSignaturesOf(r.id, r.round, r.list, keys, count) },
  ];
  for (const t of tables) {
    const table = `scx_${t.name}`;
    const exists = await pool.query('SELECT to_regclass($1) AS a', [table]);
    if (!exists.rows[0].a) continue;
    let after = '';
    for (;;) {
      const { rows } = await pool.query(`SELECT ${t.id} AS id, ${t.list} AS list, ${t.round} AS round FROM ${table}
        WHERE ${t.id} > $1 AND jsonb_typeof(${t.list}) = 'array' AND ${t.list} <> '[]'::jsonb ORDER BY ${t.id} LIMIT ${PG_BATCH}`, [after]);
      if (!rows.length) break;
      after = rows[rows.length - 1].id;
      for (const r of rows) {
        const next = t.make(r);
        if (next && !dryRun) await pool.query(`UPDATE ${table} SET ${t.set} WHERE ${t.id} = $2`, [JSON.stringify(next), r.id]);
      }
    }
  }
  return count;
}

function checkOfJson(data, kind) {
  const row = (data.vaultChecks || []).find((x) => x && x.name === kind);
  return row ? String(row.check || '') : '';
}

function setCheckJson(data, kind, check) {
  data.vaultChecks = Array.isArray(data.vaultChecks) ? data.vaultChecks : [];
  const row = data.vaultChecks.find((x) => x && x.name === kind);
  if (row) {
    row.check = check;
    row.at = new Date().toISOString();
  } else {
    data.vaultChecks.push({ name: kind, check, at: new Date().toISOString() });
  }
}

async function checkOfPg(pool, kind) {
  const exists = await pool.query("SELECT to_regclass('scx_vault_checks') AS a");
  if (!exists.rows[0].a) return '';
  const { rows } = await pool.query('SELECT check_value FROM scx_vault_checks WHERE name = $1', [kind]);
  return rows.length ? String(rows[0].check_value || '') : '';
}

async function setCheckPg(pool, kind, check) {
  await pool.query(`INSERT INTO scx_vault_checks (name, check_value, at) VALUES ($1, $2, now())
    ON CONFLICT (name) DO UPDATE SET check_value = EXCLUDED.check_value, at = EXCLUDED.at`, [kind, check]);
}

function checkOfSettings(settings, kind) {
  const ov = typeof settings.getOverrides === 'function' ? settings.getOverrides() : {};
  return ov && ov.vaultChecks && typeof ov.vaultChecks[kind] === 'string' ? ov.vaultChecks[kind] : '';
}

function setCheckSettings(settings, kind, check) {
  if (typeof settings.getOverrides !== 'function' || typeof settings.saveOverrides !== 'function') return false;
  const ov = settings.getOverrides();
  if (!ov.vaultChecks || typeof ov.vaultChecks[kind] !== 'string') return false;
  settings.saveOverrides({ ...ov, vaultChecks: { ...ov.vaultChecks, [kind]: check } });
  return true;
}

function writeNote(privateDir, note) {
  fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  writeAtomic(path.join(privateDir, vault.ROTATION_NOTE), `${JSON.stringify(note)}\n`, 0o600);
}

function dropNote(privateDir) {
  fs.rmSync(path.join(privateDir, vault.ROTATION_NOTE), { force: true });
}

function keepRetired(privateDir, lines) {
  if (!lines.length) return '';
  fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  const file = path.join(privateDir, 'retired-keys.txt');
  fs.appendFileSync(file, `${lines.join('\n')}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return file;
}

module.exports = {
  KINDS, KEY_NAMES, PREVIOUS_NAMES, refreshEmailHashesJson, refreshEmailHashesPg, carrySignaturesJson, carrySignaturesPg, TMP_SUFFIX, ringFrom, rotating, createCount, left, rotateBuffer, rotateText, rotateJson, rotateTree, readJsonFile, writeJsonFile, rotateJsonData,
  rotatePg, refreshDigestsJson, refreshDigestsPg, digestText, checkOfJson, setCheckJson, checkOfPg, setCheckPg, checkOfSettings, setCheckSettings,
  writeNote, dropNote, keepRetired,
};
