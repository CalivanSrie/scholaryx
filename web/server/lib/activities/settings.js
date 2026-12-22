'use strict';

const R = require('./rules');

const SEED = [
  { key: 'university', name: { en: 'University activities', th: 'กิจกรรมมหาวิทยาลัย' } },
  { key: 'faculty', name: { en: 'Faculty activities', th: 'กิจกรรมคณะ' } },
  { key: 'volunteer', name: { en: 'Volunteering', th: 'จิตอาสาและบำเพ็ญประโยชน์' } },
  { key: 'sport', name: { en: 'Sport and health', th: 'กีฬาและสุขภาพ' } },
  { key: 'arts', name: { en: 'Arts and culture', th: 'ศิลปวัฒนธรรม' } },
  { key: 'academic', name: { en: 'Academic and skills', th: 'วิชาการและพัฒนาทักษะ' } },
  { key: 'other', name: { en: 'Other', th: 'อื่น ๆ' } },
];
const SCALARS = { claimMaxMinutes: 2400, checkinWindowMinutes: 30, codeSeconds: 60, editDays: 30, dailySignUps: 20 };
const KEYS = new Set(['categories', 'claims', ...Object.keys(SCALARS)]);
const CATEGORY_KEYS = new Set(['key', 'name', 'active']);

const defaults = () => ({ categories: SEED.map((c) => ({ key: c.key, name: { ...c.name }, active: true })), claims: true, ...SCALARS });

const plain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const clean = (v) => (typeof v === 'string' ? v.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim() : null);
const longer = (v, max) => Array.from(v).length > max;

function failWith(fields) {
  const err = new Error('invalid_fields');
  err.fields = fields;
  return err;
}

function readCategory(c, i, fields) {
  const at = `categories.${i}`;
  if (!plain(c)) {
    fields[at] = 'invalid';
    return null;
  }
  for (const k of Object.keys(c)) if (!CATEGORY_KEYS.has(k)) fields[`${at}.${k}`] = 'unknown_setting';
  const out = {};
  if (typeof c.key !== 'string' || !R.CATEGORY_KEY.test(c.key)) fields[`${at}.key`] = 'invalid';
  else out.key = c.key;
  const name = plain(c.name) ? { en: clean(c.name.en), th: clean(c.name.th === undefined ? '' : c.name.th) } : null;
  if (!name || !name.en || name.th === null || Object.keys(c.name).some((k) => k !== 'en' && k !== 'th') || longer(name.en, R.LIMITS.categoryName) || longer(name.th, R.LIMITS.categoryName)) fields[`${at}.name`] = 'invalid';
  else out.name = name;
  if (typeof c.active !== 'boolean') fields[`${at}.active`] = 'invalid';
  else out.active = c.active;
  return out;
}

function readSettings(given) {
  if (!plain(given)) throw failWith({ settings: 'invalid' });
  const fields = {};
  for (const k of Object.keys(given)) if (!KEYS.has(k)) fields[k] = 'unknown_setting';
  const out = {};
  for (const k of Object.keys(SCALARS)) {
    const [min, max] = R.LIMITS[k];
    if (given[k] === undefined) out[k] = SCALARS[k];
    else if (!Number.isInteger(given[k]) || given[k] < min || given[k] > max) fields[k] = 'invalid';
    else out[k] = given[k];
  }
  if (given.claims === undefined) out.claims = true;
  else if (typeof given.claims !== 'boolean') fields.claims = 'invalid';
  else out.claims = given.claims;
  const list = given.categories;
  if (!Array.isArray(list) || list.length < 1 || list.length > R.LIMITS.categories) fields.categories = 'invalid';
  else {
    const seen = new Set();
    out.categories = list.map((c, i) => {
      const one = readCategory(c, i, fields);
      if (one && one.key) {
        if (seen.has(one.key)) fields[`categories.${i}.key`] = 'duplicate';
        seen.add(one.key);
      }
      return one;
    });
    if (!fields.categories && !Object.keys(fields).some((k) => k.startsWith('categories.')) && !out.categories.some((c) => c.active)) fields.categories = 'none_active';
  }
  if (Object.keys(fields).length) throw failWith(fields);
  return { categories: out.categories, claims: out.claims, ...Object.fromEntries(Object.keys(SCALARS).map((k) => [k, out[k]])) };
}

function fallback(saved) {
  if (!plain(saved)) return defaults();
  try {
    return readSettings(saved);
  } catch {
    return defaults();
  }
}

module.exports = { SEED, SCALARS, defaults, readSettings, fallback };
