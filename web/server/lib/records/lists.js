'use strict';

const { HttpError } = require('../http');
const { nameMissing } = require('../languages');
const F = require('./fields');

const KEY = /^[A-Za-z][A-Za-z0-9_-]{0,29}$/;
const MAX_ITEMS = 100;
const MAX_NAME = 120;
const PAGE = 1000;

function customLists(settings) {
  const saved = settings && typeof settings.get === 'function' ? (settings.get() || {}).recordLists : null;
  return F.isPlain(saved) ? saved : null;
}

function invalid(field, code = 'invalid') {
  const err = new HttpError(400, 'invalid_fields');
  err.fields = { [field]: code };
  return err;
}

const cleanText = (v) => (typeof v === 'string' && F.wellFormed(v) ? [...v.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, MAX_NAME).join('') : '');

function readList({ list, items }, settings) {
  if (typeof list !== 'string' || !F.CUSTOM_LISTS.has(list)) throw invalid('list');
  if (!Array.isArray(items) || !items.length || items.length > MAX_ITEMS) throw invalid('items');
  const seen = new Set();
  const out = items.map((item, i) => {
    const key = F.isPlain(item) && typeof item.key === 'string' ? item.key : '';
    if (!KEY.test(key)) throw invalid(`items.${i}.key`);
    if (seen.has(key)) throw invalid(`items.${i}.key`, 'taken');
    seen.add(key);
    if (item.hidden !== undefined && typeof item.hidden !== 'boolean') throw invalid(`items.${i}.hidden`);
    const name = { en: cleanText(item.name && item.name.en), th: cleanText(item.name && item.name.th) };
    if (nameMissing(name, settings)) throw invalid(`items.${i}.name`, 'required');
    return { key, name, ...(item.hidden === true ? { hidden: true } : {}) };
  });
  return { list, items: out };
}

function saveList(settings, { list, items }) {
  const overrides = settings.getOverrides();
  settings.saveOverrides({ ...overrides, recordLists: { ...(overrides.recordLists || {}), [list]: items } });
}

async function usageOf(db, list) {
  const keys = F.FIELDS.filter((f) => F.listName(f) === list).map((f) => f.key);
  const used = new Map();
  if (!keys.length || typeof db.listStudentRecords !== 'function') return used;
  for (let offset = 0; ; offset += PAGE) {
    const rows = await db.listStudentRecords({ limit: PAGE, offset });
    for (const row of rows) {
      for (const key of keys) {
        const v = (row.open || {})[key];
        if (typeof v === 'string') used.set(v, (used.get(v) || 0) + 1);
      }
    }
    if (rows.length < PAGE) return used;
  }
}

const builtInOf = (list) => F.listOf(list);

function savedOf(settings, list) {
  const custom = customLists(settings);
  return custom && Array.isArray(custom[list]) ? custom[list] : [];
}

async function adminView({ db, settings }) {
  const out = [];
  for (const list of F.CUSTOM_LISTS) {
    const used = await usageOf(db, list);
    const saved = new Map(savedOf(settings, list).filter((x) => x && typeof x.key === 'string').map((x) => [x.key, x]));
    const items = [];
    const builtKeys = new Set();
    for (const base of builtInOf(list)) {
      builtKeys.add(base.key);
      const over = saved.get(base.key);
      items.push({ key: base.key, name: over && over.name ? { ...over.name } : { ...base.name }, builtIn: true, hidden: Boolean(over && over.hidden), used: used.get(base.key) || 0 });
    }
    for (const [key, x] of saved) {
      if (builtKeys.has(key)) continue;
      items.push({ key, name: { ...(x.name || { en: key, th: key }) }, builtIn: false, hidden: Boolean(x.hidden), used: used.get(key) || 0 });
    }
    out.push({ list, items });
  }
  return out;
}

async function prepareSave({ db, settings }, { list, items }) {
  const used = await usageOf(db, list);
  const given = new Set(items.map((x) => x.key));
  const builtKeys = new Set(F.listOf(list).map((x) => x.key));
  const kept = [...items];
  for (const old of savedOf(settings, list)) {
    if (!old || typeof old.key !== 'string' || given.has(old.key) || builtKeys.has(old.key)) continue;
    if (used.get(old.key)) kept.push({ key: old.key, name: { ...(old.name || { en: old.key, th: old.key }) }, hidden: true });
  }
  return { list, items: kept };
}

module.exports = { customLists, readList, saveList, adminView, prepareSave, usageOf };
