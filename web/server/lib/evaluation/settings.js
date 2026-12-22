'use strict';

const DEFAULTS = { minResponses: 5, allowComments: true, remindDaysBefore: 3 };
const LIMITS = { minResponses: [3, 50], remindDaysBefore: [0, 14] };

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
  for (const [k, [min, max]] of Object.entries(LIMITS)) {
    if (given[k] === undefined) continue;
    if (!Number.isInteger(given[k]) || given[k] < min || given[k] > max) fields[k] = 'invalid';
    else out[k] = given[k];
  }
  if (given.allowComments !== undefined) {
    if (typeof given.allowComments !== 'boolean') fields.allowComments = 'invalid';
    else out.allowComments = given.allowComments;
  }
  if (Object.keys(fields).length) throw fail(fields);
  return out;
}

module.exports = { DEFAULTS, LIMITS, readSettings };
