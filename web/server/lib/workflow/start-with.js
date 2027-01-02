// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const starting = new WeakMap();

const recordAtStart = (db, caseId) => (starting.has(db) && starting.get(db).get(caseId)) || null;

const savesTogether = (db) => typeof db.saveTogether === 'function';

async function saveAll(db, steps) {
  if (savesTogether(db)) return db.saveTogether(steps);
  const out = [];
  for (const [name, ...args] of steps) out.push(await db[name](...args));
  return out;
}

class SavedBefore extends Error {}

class Refused extends Error {
  constructor(cause) {
    super('the record was refused');
    this.cause = cause;
  }
}

const ofTheCase = (err) => Boolean(err) && err.code === 'SCX_CONFLICT' && ['case', 'reference'].includes(err.field);

async function startWithRecord({ db, start, step, record, after = [], undo = null, undoSaved = false, log = console }) {
  const joined = savesTogether(db);
  let made = joined ? null : (await db[step[0]](...step.slice(1)));
  if (made && made.existing === true) return made;
  const saveWith = (caseStep) => async (...args) => {
    let out;
    try {
      out = await db.saveTogether([step, caseStep(...args), ...after]);
    } catch (err) {
      throw ofTheCase(err) ? err : new Refused(err);
    }
    made = out[0];
    if (made && made.existing === true) throw new SavedBefore();
    return out[1];
  };
  const save = joined ? { create: saveWith((c) => ['createCase', c]), update: saveWith((...args) => ['updateCase', ...args]) } : null;
  const { caseId } = record;
  if (joined) {
    if (!starting.has(db)) starting.set(db, new Map());
    starting.get(db).set(caseId, record);
  }
  try {
    await start(save);
    if (joined && !made) made = await db[step[0]](...step.slice(1));
    if (!joined) for (const [name, ...args] of after) await db[name](...args);
  } catch (err) {
    if (err instanceof SavedBefore) return made;
    if (made && undo && (undoSaved || !joined)) await undo(made);
    else if (made && joined) {
      log.warn(`[workflow] the approval case ${caseId} is saved with its record, but not everyone could be told: ${err.code || err.message}`);
      return made;
    }
    throw err instanceof Refused ? err.cause : err;
  } finally {
    if (joined) starting.get(db).delete(caseId);
  }
  return made;
}

module.exports = { startWithRecord, recordAtStart, saveAll };
