'use strict';

const { validSpec } = require('../features');

const KEY = /^[a-z][a-z0-9_]{1,39}$/;
const CODE = /^[a-z][a-z0-9_]{1,59}$/;
const TEXT = /^[A-Za-z0-9 ._:+-]{0,80}$/;
const STATUSES = ['ok', 'warn', 'fail', 'unknown'];
const RANK = { ok: 1, warn: 2, fail: 3 };
const TIMEOUT_MS = 3000;
const MAX_DETAIL = 20;
const MAX_ITEMS = 200;
const MAX_DEPTH = 4;

const probes = new Map();

function plainName(name, key) {
  const pickText = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) : '');
  const en = pickText(name && name.en) || key;
  const th = pickText(name && name.th) || en;
  return { en, th };
}

function useProbe({ key, feature = null, name = null, run, order = 100 } = {}) {
  if (typeof key !== 'string' || !KEY.test(key)) throw new Error(`health: bad probe key "${key}"`);
  if (probes.has(key)) throw new Error(`health: probe "${key}" is already set`);
  if (feature !== null && !validSpec(feature)) throw new Error(`health: probe "${key}" has an unknown feature`);
  if (typeof run !== 'function') throw new Error(`health: probe "${key}" needs run()`);
  const probe = { key, feature, name: plainName(name, key), run, order: Number.isFinite(order) ? order : 100 };
  probes.set(key, probe);
  return probe;
}

const list = () => [...probes.values()].sort((a, b) => a.order - b.order || (a.key < b.key ? -1 : 1));
const get = (key) => probes.get(key) || null;

function cleanValue(v, depth = 0) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
  if (typeof v === 'string') return TEXT.test(v) ? v : null;
  if (depth >= MAX_DEPTH) return null;
  if (Array.isArray(v)) return v.slice(0, MAX_ITEMS).map((x) => cleanValue(x, depth + 1));
  if (typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v).slice(0, MAX_ITEMS)) if (/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(k)) out[k] = cleanValue(x, depth + 1);
    return out;
  }
  return null;
}

function cleanResult(r) {
  const status = r && STATUSES.includes(r.status) ? r.status : 'unknown';
  const detail = r && Array.isArray(r.detail) ? [...new Set(r.detail.filter((c) => typeof c === 'string' && CODE.test(c)))].slice(0, MAX_DETAIL) : [];
  return { status, value: cleanValue(r ? r.value : null), detail };
}

async function runOne(probe, svc, opts = {}) {
  const started = svc.clock();
  let timer = null;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ status: 'unknown', value: null, detail: ['timed_out'] }), opts.timeoutMs || TIMEOUT_MS);
  });
  let result;
  try {
    result = await Promise.race([Promise.resolve().then(() => probe.run(svc, opts)), late]);
  } catch (err) {
    svc.warn(`probe ${probe.key} failed: ${(err && err.code) || 'error'}`);
    result = { status: 'unknown', value: null, detail: ['probe_error'] };
  } finally {
    clearTimeout(timer);
  }
  return { key: probe.key, name: probe.name, ...cleanResult(result), ms: Math.max(0, svc.clock() - started) };
}

function overallOf(results) {
  let worst = 0;
  for (const r of results) worst = Math.max(worst, RANK[r.status] || 0);
  return worst === 3 ? 'fail' : worst === 2 ? 'warn' : worst === 1 ? 'ok' : 'unknown';
}

module.exports = { useProbe, list, get, runOne, overallOf, cleanResult, cleanValue, TIMEOUT_MS, STATUSES };
