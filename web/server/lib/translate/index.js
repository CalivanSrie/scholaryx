'use strict';

const { validSpec } = require('../features');

const LANGS = require('../languages').codes();
const KEY = /^[a-z][A-Za-z0-9_-]{1,39}$/;
const DEFAULT_MAX = 2000;
const SOURCES = new Map();

const asText = (v) => (typeof v === 'string' ? v : '');
const bilingual = (v) => Object.fromEntries(LANGS.map((l) => [l, asText(v && typeof v === 'object' ? v[l] : '')]));
const nameOf = (v, fallback) => (v && typeof v === 'object' ? { en: asText(v.en) || fallback, th: asText(v.th) || asText(v.en) || fallback } : { en: fallback, th: fallback });

function registerSource(key, def) {
  if (typeof key !== 'string' || !KEY.test(key)) throw new Error(`translate: bad source key "${key}"`);
  if (!def || typeof def.list !== 'function' || typeof def.save !== 'function') throw new Error(`translate: source "${key}" needs list() and save()`);
  const feature = def.feature === undefined ? 'core' : def.feature;
  if (!validSpec(feature)) throw new Error(`translate: source "${key}" has an unknown feature`);
  SOURCES.set(key, {
    key,
    feature,
    name: nameOf(def.name, key),
    public: def.public === true,
    proof: def.proof === true,
    clean: typeof def.clean === 'function' ? def.clean : null,
    list: def.list,
    save: def.save,
  });
}

const sourceOn = (ctx, s) => s.feature === 'core' || !ctx.features || ctx.features.on(s.feature);

function sources(ctx) {
  return [...SOURCES.values()].filter((s) => sourceOn(ctx, s));
}

function source(ctx, key) {
  const s = typeof key === 'string' ? SOURCES.get(key) : null;
  return s && sourceOn(ctx, s) ? s : null;
}

function cleanItems(raw) {
  const out = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!item || (typeof item.id !== 'string' && typeof item.id !== 'number')) continue;
    const id = String(item.id);
    const fields = [];
    for (const f of Array.isArray(item.fields) ? item.fields : []) {
      if (!f || typeof f.path !== 'string' || !f.path) continue;
      fields.push({
        path: f.path,
        name: nameOf(f.name, f.path),
        value: bilingual(f.value),
        max: Number.isInteger(f.max) && f.max > 0 ? f.max : DEFAULT_MAX,
        multiline: f.multiline === true,
        byHand: item.published === false || f.byHand === true,
      });
    }
    const label = item.label && typeof item.label === 'object' ? bilingual(item.label) : { en: asText(item.label), th: asText(item.label) };
    out.push({ id, label, fields });
  }
  return out;
}

async function items(ctx, s) {
  return cleanItems(await s.list(ctx));
}

async function findField(ctx, s, id, path) {
  const item = (await items(ctx, s)).find((x) => x.id === String(id));
  if (!item) return null;
  const field = item.fields.find((f) => f.path === path);
  return field ? { item, field } : null;
}

const filled = (v) => typeof v === 'string' && v.trim().length > 0;
const isMissing = (value, lang) => !filled(value[lang]) && LANGS.some((l) => l !== lang && filled(value[l]));

async function missing(ctx, { lang = 'en', only = '' } = {}) {
  const out = [];
  const counts = {};
  for (const s of sources(ctx)) {
    counts[s.key] = 0;
    for (const item of await items(ctx, s)) {
      for (const field of item.fields) {
        if (!isMissing(field.value, lang)) continue;
        counts[s.key] += 1;
        if (!only || only === s.key) out.push({ source: s.key, sourceName: s.name, public: s.public && !field.byHand, proof: s.proof, id: item.id, label: item.label, path: field.path, name: field.name, value: field.value, max: field.max, multiline: field.multiline });
      }
    }
  }
  return { list: out, counts };
}

module.exports = { registerSource, sources, source, items, findField, missing, isMissing, LANGS, SOURCES, DEFAULT_MAX };
