'use strict';

const R = require('./rules');

const SEED = [
  { key: 'it', name: { en: 'IT and computers', th: 'ไอทีและคอมพิวเตอร์' } },
  { key: 'building', name: { en: 'Buildings and rooms', th: 'อาคารและห้อง' } },
  { key: 'utilities', name: { en: 'Water and electricity', th: 'น้ำและไฟฟ้า' } },
  { key: 'cleaning', name: { en: 'Cleaning', th: 'ความสะอาด' } },
  { key: 'safety', name: { en: 'Safety and security', th: 'ความปลอดภัย' } },
  { key: 'other', name: { en: 'Other', th: 'อื่น ๆ' } },
];
const SCALARS = { autoCloseDays: 7, reopenDays: 14, rateDays: 30, dailyLimit: 10 };
const CATEGORY_KEYS = new Set(['key', 'name', 'unitId', 'slaHours', 'active']);
const PRIORITY_ORDER = ['low', 'normal', 'high', 'urgent'];

const defaults = (rootId) => ({
  categories: SEED.map((c) => ({ key: c.key, name: { ...c.name }, unitId: rootId, slaHours: { ...R.SLA_DEFAULT }, active: true })),
  ...SCALARS,
});

const plain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const clean = (v) => (typeof v === 'string' ? v.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim() : null);
const longer = (v, max) => Array.from(v).length > max;
const open = (tree, id) => typeof id === 'string' && tree.byId.has(id) && tree.byId.get(id).active !== false;

function failWith(fields) {
  const err = new Error('invalid_fields');
  err.fields = fields;
  return err;
}

function readCategory(c, i, { tree }, fields) {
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
  if (!open(tree, c.unitId)) fields[`${at}.unitId`] = 'invalid';
  else out.unitId = c.unitId;
  const sla = c.slaHours;
  if (!plain(sla) || Object.keys(sla).some((k) => !PRIORITY_ORDER.includes(k)) || PRIORITY_ORDER.some((k) => !Number.isInteger(sla[k]) || sla[k] < R.LIMITS.sla[0] || sla[k] > R.LIMITS.sla[1])) {
    fields[`${at}.slaHours`] = 'invalid';
  } else if (sla.low < sla.normal || sla.normal < sla.high || sla.high < sla.urgent) fields[`${at}.slaHours`] = 'not_ordered';
  else out.slaHours = Object.fromEntries(PRIORITY_ORDER.map((k) => [k, sla[k]]));
  if (typeof c.active !== 'boolean') fields[`${at}.active`] = 'invalid';
  else out.active = c.active;
  return out;
}

function readSettings(given, org) {
  if (!plain(given)) throw failWith({ settings: 'invalid' });
  const fields = {};
  for (const k of Object.keys(given)) if (k !== 'categories' && !(k in SCALARS)) fields[k] = 'unknown_setting';
  const out = {};
  for (const k of Object.keys(SCALARS)) {
    const [min, max] = R.LIMITS[k];
    if (given[k] === undefined) out[k] = SCALARS[k];
    else if (!Number.isInteger(given[k]) || given[k] < min || given[k] > max) fields[k] = 'invalid';
    else out[k] = given[k];
  }
  const list = given.categories;
  if (!Array.isArray(list) || list.length < 1 || list.length > R.LIMITS.categories) fields.categories = 'invalid';
  else {
    const seen = new Set();
    out.categories = list.map((c, i) => {
      const one = readCategory(c, i, org, fields);
      if (one && one.key) {
        if (seen.has(one.key)) fields[`categories.${i}.key`] = 'duplicate';
        seen.add(one.key);
      }
      return one;
    });
  }
  if (Object.keys(fields).length) throw failWith(fields);
  return { categories: out.categories, autoCloseDays: out.autoCloseDays, reopenDays: out.reopenDays, rateDays: out.rateDays, dailyLimit: out.dailyLimit };
}

function fallback(saved, org) {
  const base = defaults(org.rootId);
  if (!plain(saved)) return base;
  const list = Array.isArray(saved.categories) ? saved.categories : [];
  const cats = list.filter(plain).map((c) => ({ ...c, unitId: open(org.tree, c.unitId) ? c.unitId : org.rootId }));
  try {
    return readSettings({ ...saved, categories: cats }, org);
  } catch {
    return base;
  }
}

module.exports = { SEED, SCALARS, defaults, readSettings, fallback };
