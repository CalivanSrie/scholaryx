'use strict';

const { HttpError } = require('../http');

const DEFAULTS = Object.freeze({
  minCredits: { regular: 9, summer: 0 },
  maxCredits: { summer: 9 },
  probationMaxCredits: 15,
  waitlist: { enabled: true, max: 30, offerHours: 48 },
  holdSeats: true,
  dropKeepsHistory: true,
});
const SHAPE = {
  minCredits: { regular: 'credits', summer: 'credits' },
  maxCredits: { summer: 'credits' },
  probationMaxCredits: 'credits',
  waitlist: { enabled: 'bool', max: 'max', offerHours: 'hours' },
  holdSeats: 'bool',
  dropKeepsHistory: 'bool',
};
const RANGES = { credits: [0, 60], max: [0, 500], hours: [1, 168] };

const copy = (v) => JSON.parse(JSON.stringify(v));
const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function readSettings(body, { current = DEFAULTS } = {}) {
  const fields = {};
  const out = copy(current);
  if (!isPlain(body)) {
    const err = new HttpError(400, 'invalid_fields');
    err.fields = { settings: 'invalid' };
    throw err;
  }
  function walk(src, shape, into, prefix) {
    for (const k of Object.keys(src)) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (!Object.prototype.hasOwnProperty.call(shape, k)) {
        fields[key] = 'unknown_setting';
        continue;
      }
      const kind = shape[k];
      const v = src[k];
      if (isPlain(kind)) {
        if (!isPlain(v)) fields[key] = 'invalid';
        else walk(v, kind, into[k], key);
      } else if (kind === 'bool') {
        if (typeof v !== 'boolean') fields[key] = 'invalid';
        else into[k] = v;
      } else {
        const [min, max] = RANGES[kind];
        if (!Number.isInteger(v) || v < min || v > max) fields[key] = 'invalid';
        else into[k] = v;
      }
    }
  }
  walk(body, SHAPE, out, '');
  if (!fields['minCredits.summer'] && !fields['maxCredits.summer'] && out.minCredits.summer > out.maxCredits.summer) fields['minCredits.summer'] = 'over_max';
  if (Object.keys(fields).length) {
    const err = new HttpError(400, 'invalid_fields');
    err.fields = fields;
    throw err;
  }
  return out;
}

function settingsOf(settings) {
  const saved = settings && typeof settings.get === 'function' ? (settings.get() || {}).registration : null;
  if (!isPlain(saved)) return copy(DEFAULTS);
  try {
    return readSettings(saved, { current: DEFAULTS });
  } catch {
    return copy(DEFAULTS);
  }
}

function saveSettings(settings, value) {
  settings.saveOverrides({ ...settings.getOverrides(), registration: value });
}

module.exports = { DEFAULTS, readSettings, settingsOf, saveSettings };
