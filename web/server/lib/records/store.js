'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('../http');
const vault = require('../vault');
const F = require('./fields');

const THAI = /[฀-๿]/;
const RETRIES = 4;

function requireKey() {
  if (!vault.hasKey('records')) throw new HttpError(503, 'records_key_missing');
}

function seal(value) {
  requireKey();
  return vault.sealText('records', JSON.stringify(value));
}

function unseal(text) {
  if (!text) return {};
  let value;
  try {
    value = JSON.parse(vault.openText('records', text));
  } catch {
    throw new HttpError(503, vault.keyProblem('records') || 'records_key_missing');
  }
  return F.isPlain(value) ? value : {};
}

function hashText(userId, values, keys) {
  requireKey();
  const picked = Object.fromEntries([...keys].sort().map((k) => [k, values[k] === undefined ? null : values[k]]));
  return JSON.stringify([userId, F.canonical(picked)]);
}

const hashOf = (userId, values, keys) => vault.keyedDigest('records', hashText(userId, values, keys));
const hashFits = (userId, values, keys, stored) => vault.keyedDigestFits('records', hashText(userId, values, keys), stored);

function initialValues(student) {
  const name = String((student && student.name) || '').trim();
  if (!name) return {};
  return THAI.test(name) ? { 'name.th': name } : { 'name.en': name };
}

function recordOf(row, student) {
  if (!row) return { exists: false, version: 0, values: initialValues(student), resultsAsOf: null, consent: null };
  const inner = unseal(row.sealed);
  const values = {};
  for (const [k, v] of Object.entries(row.open || {})) if (F.OPEN_KEYS.has(k) && v !== null) values[k] = v;
  for (const [k, v] of Object.entries(inner.values || {})) if (F.BY_KEY.has(k) && !F.OPEN_KEYS.has(k) && v !== null) values[k] = v;
  return { exists: true, version: row.version, values, resultsAsOf: inner.resultsAsOf || null, consent: F.isPlain(inner.consent) ? inner.consent : null };
}

function shapeOf(values, resultsAsOf = null, consent = null) {
  const open = {};
  const inner = {};
  for (const [k, v] of Object.entries(values)) {
    if (v === null || v === undefined || F.DERIVED.has(k) || !F.BY_KEY.has(k)) continue;
    if (F.OPEN_KEYS.has(k)) open[k] = v;
    else inner[k] = v;
  }
  const hidden = Object.keys(inner).length || resultsAsOf || consent;
  const sealed = hidden ? seal({ values: inner, ...(resultsAsOf ? { resultsAsOf } : {}), ...(consent ? { consent } : {}) }) : '';
  return { open, sealed };
}

function createStore({ db, log = console }) {
  const readRecord = async (student) => recordOf(await db.getStudentRecord(student.id), student);

  async function writeRecord(student, edit, consent) {
    for (let attempt = 0; attempt < RETRIES; attempt += 1) {
      const now = await readRecord(student);
      const values = edit({ ...now.values });
      try {
        await db.saveStudentRecord({ userId: student.id, ...shapeOf(values, now.resultsAsOf, consent) }, { expectedVersion: now.exists ? now.version : 0 });
        return await readRecord(student);
      } catch (err) {
        if (!err || err.code !== 'SCX_CONFLICT') throw err;
      }
    }
    throw new HttpError(409, 'record_changed');
  }

  async function addHistory(userId, by, action, fields, changeId) {
    try {
      await db.addRecordHistory({ id: crypto.randomUUID(), userId, at: new Date().toISOString(), by: by || '', action, fields: [...fields], changeId: changeId || null });
    } catch (err) {
      log.warn(`[records] could not add to the history (${err.code || 'failed'})`);
    }
  }

  async function markClosed(change, status, by) {
    const done = await db.updateRecordChange(change.id, { status, decidedAt: new Date().toISOString() }, { from: 'pending' });
    if (done) await addHistory(change.userId, by, status, change.fields, change.id);
    return done || db.getRecordChange(change.id);
  }

  async function logView(viewer, student, what) {
    if (!viewer || !student || viewer.id === student.id) return;
    try {
      await db.addRecordView({ id: crypto.randomUUID(), recordUserId: student.id, viewerId: viewer.id, at: new Date().toISOString(), what });
    } catch (err) {
      log.warn(`[records] could not log a view (${err.code || 'failed'})`);
    }
  }

  return { readRecord, writeRecord, recordOf, addHistory, markClosed, logView, seal, unseal };
}

module.exports = { createStore, requireKey, seal, unseal, hashOf, hashFits, shapeOf, initialValues, recordOf, THAI };
