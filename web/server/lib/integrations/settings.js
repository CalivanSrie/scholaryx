'use strict';

const DEFAULTS = Object.freeze({ maxKeys: 20, maxWebhooks: 10, defaultRate: 60, maxDays: 365 });
const LIMITS = Object.freeze({ maxKeys: [1, 100], maxWebhooks: [1, 50], defaultRate: [1, 600], maxDays: [30, 730] });
const KEY = 'integrations';

const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function readSettings(given, { strict = true } = {}) {
  if (!isPlain(given)) {
    const err = new Error('invalid_fields');
    err.fields = { settings: 'invalid' };
    throw err;
  }
  const out = { ...DEFAULTS };
  const fields = {};
  for (const k of Object.keys(given)) if (!(k in DEFAULTS)) fields[k] = 'unknown_setting';
  for (const [k, [min, max]] of Object.entries(LIMITS)) {
    if (given[k] === undefined) continue;
    if (!Number.isInteger(given[k]) || given[k] < min || given[k] > max) fields[k] = 'out_of_range';
    else out[k] = given[k];
  }
  if (strict && Object.keys(fields).length) {
    const err = new Error('invalid_fields');
    err.fields = fields;
    throw err;
  }
  return out;
}

function current(settings) {
  const saved = settings && typeof settings.get === 'function' ? (settings.get() || {})[KEY] : null;
  if (!isPlain(saved)) return { ...DEFAULTS };
  try {
    return readSettings(saved, { strict: false });
  } catch {
    return { ...DEFAULTS };
  }
}

module.exports = { DEFAULTS, LIMITS, KEY, readSettings, current };
