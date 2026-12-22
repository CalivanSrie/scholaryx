'use strict';

const DEFAULTS = { lowGpax: 2, absenceLevel: 'warn', maxBookedPerStudent: 3, slotMinutes: 30, noteEditDays: 14 };
const INTS = { maxBookedPerStudent: [1, 10], slotMinutes: [10, 120], noteEditDays: [0, 60] };
const LEVELS = ['warn', 'limit', 'off'];

function readSettings(given) {
  const fail = (fields) => {
    const err = new Error('invalid_fields');
    err.fields = fields;
    return err;
  };
  if (!given || typeof given !== 'object' || Array.isArray(given)) throw fail({ settings: 'invalid' });
  const out = { ...DEFAULTS };
  const fields = {};
  for (const k of Object.keys(given)) if (!(k in DEFAULTS)) fields[k] = 'unknown_setting';
  for (const [k, [min, max]] of Object.entries(INTS)) {
    if (given[k] === undefined) continue;
    if (!Number.isInteger(given[k]) || given[k] < min || given[k] > max) fields[k] = 'invalid';
    else out[k] = given[k];
  }
  if (given.lowGpax !== undefined) {
    const v = given.lowGpax;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 4 || Math.abs(Math.round(v * 100) - v * 100) > 1e-6) fields.lowGpax = 'invalid';
    else out.lowGpax = Math.round(v * 100) / 100;
  }
  if (given.absenceLevel !== undefined) {
    if (!LEVELS.includes(given.absenceLevel)) fields.absenceLevel = 'invalid';
    else out.absenceLevel = given.absenceLevel;
  }
  if (Object.keys(fields).length) throw fail(fields);
  return out;
}

module.exports = { DEFAULTS, LEVELS, readSettings };
