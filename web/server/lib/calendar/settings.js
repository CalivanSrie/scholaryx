'use strict';

const SOURCES = [
  { key: 'classes', feature: 'academics' },
  { key: 'exams', feature: 'examTimetable' },
  { key: 'academic', feature: 'academics' },
  { key: 'assignments', feature: 'assignments' },
  { key: 'bookings', feature: 'bookings' },
  { key: 'appointments', feature: 'advisors' },
  { key: 'activities', feature: 'activities' },
];
const SOURCE_KEYS = SOURCES.map((s) => s.key);

const DEFAULTS = {
  sources: Object.fromEntries(SOURCE_KEYS.map((k) => [k, true])),
  pastDays: 30,
  futureDays: 180,
  maxFeeds: 3,
  idleDays: 180,
};
const LIMITS = { pastDays: [0, 90], futureDays: [30, 400], maxFeeds: [1, 5], idleDays: [30, 730] };

const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function readSettings(given) {
  const fail = (fields) => {
    const err = new Error('invalid_fields');
    err.fields = fields;
    throw err;
  };
  if (!isPlain(given)) fail({ settings: 'invalid' });
  const out = { ...DEFAULTS, sources: { ...DEFAULTS.sources } };
  const fields = {};
  for (const k of Object.keys(given)) if (!(k in DEFAULTS)) fields[k] = 'unknown_setting';
  for (const [k, [min, max]] of Object.entries(LIMITS)) {
    if (given[k] === undefined) continue;
    if (!Number.isInteger(given[k]) || given[k] < min || given[k] > max) fields[k] = 'invalid';
    else out[k] = given[k];
  }
  if (given.sources !== undefined) {
    if (!isPlain(given.sources)) fields.sources = 'invalid';
    else {
      for (const [k, v] of Object.entries(given.sources)) {
        if (!SOURCE_KEYS.includes(k)) fields[`sources.${k}`] = 'unknown_setting';
        else if (typeof v !== 'boolean') fields[`sources.${k}`] = 'invalid';
        else out.sources[k] = v;
      }
    }
  }
  if (Object.keys(fields).length) fail(fields);
  return out;
}

module.exports = { SOURCES, SOURCE_KEYS, DEFAULTS, LIMITS, readSettings };
