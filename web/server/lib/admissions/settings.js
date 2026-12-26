'use strict';

const KEY = 'admissions';
const DEFAULTS = Object.freeze({
  maxChoices: 1, codeMinutes: 10, confirmDays: 7, retentionDays: 365, publicListing: true, studentIdFormat: '{YY}{faculty:2}{seq:4}',
});
const INTS = { maxChoices: [1, 5], codeMinutes: [5, 10], confirmDays: [1, 30], retentionDays: [90, 1825] };
const TOKEN = /\{(YY|YYYY|faculty:[1-4]|seq:[1-8])\}/g;
const LITERAL = /^[A-Za-z0-9-]*$/;

const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function formatOk(value) {
  if (typeof value !== 'string' || !value || value.length > 40) return false;
  const seqs = value.match(/\{seq:[1-8]\}/g) || [];
  if (seqs.length !== 1) return false;
  return LITERAL.test(value.replace(TOKEN, ''));
}

function readSettings(given) {
  const fields = {};
  if (!isPlain(given)) {
    const err = new Error('invalid_fields');
    err.fields = { settings: 'invalid' };
    throw err;
  }
  const out = { ...DEFAULTS };
  for (const k of Object.keys(given)) if (!(k in DEFAULTS)) fields[k] = 'unknown_setting';
  for (const [k, [min, max]] of Object.entries(INTS)) {
    if (given[k] === undefined) continue;
    if (!Number.isInteger(given[k]) || given[k] < min || given[k] > max) fields[k] = 'invalid';
    else out[k] = given[k];
  }
  if (given.publicListing !== undefined) {
    if (typeof given.publicListing !== 'boolean') fields.publicListing = 'invalid';
    else out.publicListing = given.publicListing;
  }
  if (given.studentIdFormat !== undefined) {
    if (!formatOk(given.studentIdFormat)) fields.studentIdFormat = 'invalid';
    else out.studentIdFormat = given.studentIdFormat;
  }
  if (Object.keys(fields).length) {
    const err = new Error('invalid_fields');
    err.fields = fields;
    throw err;
  }
  return out;
}

function getSettings(settings) {
  const saved = settings && typeof settings.get === 'function' ? (settings.get() || {})[KEY] : null;
  if (!isPlain(saved)) return { ...DEFAULTS };
  const [, most] = INTS.codeMinutes;
  const fitted = Number.isInteger(saved.codeMinutes) && saved.codeMinutes > most ? { ...saved, codeMinutes: most } : saved;
  try {
    return readSettings(fitted);
  } catch {
    return { ...DEFAULTS };
  }
}

module.exports = { KEY, DEFAULTS, INTS, readSettings, getSettings, formatOk };
