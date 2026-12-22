'use strict';

const CRITERION_KEY = /^[a-z][a-z0-9_]{1,29}$/;
const SEED = [
  ['quality', 'Quality of work', 'คุณภาพของงาน'],
  ['responsibility', 'Responsibility', 'ความรับผิดชอบ'],
  ['teamwork', 'Teamwork', 'การทำงานร่วมกับผู้อื่น'],
  ['communication', 'Communication', 'การสื่อสาร'],
  ['learning', 'Learning and initiative', 'การเรียนรู้และความคิดริเริ่ม'],
  ['conduct', 'Conduct and punctuality', 'ความประพฤติและการตรงต่อเวลา'],
].map(([key, en, th]) => ({ key, name: { en, th }, max: 5 }));
const DEFAULTS = { criteria: SEED, passPercent: 60, logs: true, logHoursMax: 60, logEditDays: 7, linkDays: 30, evaluateFromDays: 14, advisorStep: true };
const INTS = { passPercent: [0, 100], logHoursMax: [1, 80], logEditDays: [0, 30], linkDays: [1, 90], evaluateFromDays: [0, 60] };
const BOOLS = ['logs', 'advisorStep'];

const clean = (v, max) => (typeof v === 'string' ? Array.from(v.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, max).join('') : '');

function readCriteria(list, fields) {
  if (!Array.isArray(list) || list.length < 1 || list.length > 20) {
    fields.criteria = 'invalid';
    return null;
  }
  const seen = new Set();
  const out = [];
  list.forEach((c, k) => {
    const at = `criteria.${k}`;
    if (!c || typeof c !== 'object' || Array.isArray(c)) {
      fields[at] = 'invalid';
      return;
    }
    const key = typeof c.key === 'string' ? c.key : '';
    if (!CRITERION_KEY.test(key) || seen.has(key)) fields[`${at}.key`] = seen.has(key) ? 'duplicate' : 'invalid';
    seen.add(key);
    const name = c.name && typeof c.name === 'object' && !Array.isArray(c.name) ? c.name : {};
    const en = clean(name.en, 80);
    const th = clean(name.th, 80);
    if (!en) fields[`${at}.name.en`] = 'required';
    if (!Number.isInteger(c.max) || c.max < 1 || c.max > 10) fields[`${at}.max`] = 'invalid';
    if (Object.keys(c).some((x) => !['key', 'name', 'max'].includes(x))) fields[at] = 'unknown_setting';
    out.push({ key, name: { en, th: th || en }, max: c.max });
  });
  return out;
}

function readSettings(given) {
  const fail = (fields) => {
    const err = new Error('invalid_fields');
    err.fields = fields;
    throw err;
  };
  if (!given || typeof given !== 'object' || Array.isArray(given)) fail({ settings: 'invalid' });
  const out = { ...DEFAULTS, criteria: DEFAULTS.criteria.map((c) => ({ ...c, name: { ...c.name } })) };
  const fields = {};
  for (const k of Object.keys(given)) if (!(k in DEFAULTS)) fields[k] = 'unknown_setting';
  for (const [k, [min, max]] of Object.entries(INTS)) {
    if (given[k] === undefined) continue;
    if (!Number.isInteger(given[k]) || given[k] < min || given[k] > max) fields[k] = 'invalid';
    else out[k] = given[k];
  }
  for (const k of BOOLS) {
    if (given[k] === undefined) continue;
    if (typeof given[k] !== 'boolean') fields[k] = 'invalid';
    else out[k] = given[k];
  }
  if (given.criteria !== undefined) {
    const list = readCriteria(given.criteria, fields);
    if (list) out.criteria = list;
  }
  if (Object.keys(fields).length) fail(fields);
  return out;
}

module.exports = { DEFAULTS, SEED, readSettings, CRITERION_KEY };
