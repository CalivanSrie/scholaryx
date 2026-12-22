'use strict';

const { isPlain } = require('../exams/common');

const DEFAULTS = Object.freeze({ maxOpen: 3, statement: true, minReviews: 2, declineDays: 14 });
const INTS = { maxOpen: [1, 10], minReviews: [1, 20], declineDays: [0, 60] };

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
  if (given.statement !== undefined) {
    if (typeof given.statement !== 'boolean') fields.statement = 'invalid';
    else out.statement = given.statement;
  }
  if (Object.keys(fields).length) {
    const err = new Error('invalid_fields');
    err.fields = fields;
    throw err;
  }
  return out;
}

module.exports = { DEFAULTS, readSettings };
