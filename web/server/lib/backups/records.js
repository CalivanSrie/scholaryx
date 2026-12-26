'use strict';

const path = require('node:path');
const { createPrivateStore } = require('../private-store');
const { KINDS } = require('./sealed-sample');

const FILE = 'backups.json';
const MAX_ROWS = 200;
const ID = /^bk_\d{8}-\d{6}$/;
const NAME = /^scholaryx-\d{8}-\d{6}\.(dump|json)(\.enc)?$/;
const TABLE_NAME = /^[A-Za-z][A-Za-z0-9_.]{0,80}$/;
const CODE = /^[a-z][a-z0-9_]{1,59}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const SHA = /^[0-9a-f]{64}$/;
const BY = /^(schedule|restore|[A-Za-z0-9_-]{1,80})$/;

const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isoOr = (v) => (typeof v === 'string' && ISO.test(v) ? v : null);
const codeOr = (v) => (typeof v === 'string' && CODE.test(v) ? v : null);
const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);

function tablesOf(v) {
  const out = {};
  if (!isPlain(v)) return out;
  for (const [k, n] of Object.entries(v).slice(0, 1000)) if (TABLE_NAME.test(k)) out[k] = count(n);
  return out;
}

const tallyOf = (v) => ({
  opened: count(isPlain(v) ? v.opened : 0), failed: count(isPlain(v) ? v.failed : 0), keys: isPlain(v) && Array.isArray(v.keys) ? KINDS.filter((k) => v.keys.includes(k)) : [],
});
const sealedOf = (v) => (isPlain(v) ? { data: tallyOf(v.data), files: tallyOf(v.files) } : null);

function testOf(t) {
  if (!isPlain(t)) return null;
  return {
    sealed: sealedOf(t.sealed),
    at: isoOr(t.at), by: typeof t.by === 'string' && BY.test(t.by) ? t.by : '', ok: t.ok === true, tables: tablesOf(t.tables),
    missing: Array.isArray(t.missing) ? t.missing.filter((x) => typeof x === 'string' && TABLE_NAME.test(x)).slice(0, 1000) : [], error: codeOr(t.error),
  };
}

function clean(r) {
  if (!isPlain(r) || !ID.test(r.id) || !NAME.test(r.file)) return null;
  const manifest = isPlain(r.manifest) ? { appVersion: typeof r.manifest.appVersion === 'string' ? r.manifest.appVersion.slice(0, 40) : null, tables: tablesOf(r.manifest.tables) } : { appVersion: null, tables: {} };
  return {
    id: r.id,
    file: r.file,
    driver: r.driver === 'postgres' ? 'postgres' : 'json',
    size: count(r.size),
    sha256: typeof r.sha256 === 'string' && SHA.test(r.sha256) ? r.sha256 : '',
    startedAt: isoOr(r.startedAt),
    finishedAt: isoOr(r.finishedAt),
    by: typeof r.by === 'string' && BY.test(r.by) ? r.by : '',
    ok: r.ok === true,
    error: codeOr(r.error),
    manifest,
    test: testOf(r.test),
    removedAt: isoOr(r.removedAt),
  };
}

const newestFirst = (a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
const isTested = (r) => r.ok && !r.removedAt && Boolean(r.test) && r.test.ok === true;

function trim(items, { max = MAX_ROWS, exists = null } = {}) {
  const sorted = [...items].sort(newestFirst);
  if (sorted.length <= max) return sorted;
  const tested = sorted.find(isTested);
  const fileThere = (r) => {
    if (!r.ok || r.removedAt) return false;
    if (typeof exists !== 'function') return true;
    try {
      return exists(r.file) !== false;
    } catch {
      return true;
    }
  };
  const kept = (r) => r === tested || fileThere(r);
  const spent = (r) => !r.ok || Boolean(r.removedAt);
  const oldestFirst = [...sorted].reverse();
  const drop = [...oldestFirst.filter((r) => !kept(r) && spent(r)), ...oldestFirst.filter((r) => !kept(r) && !spent(r))].slice(0, sorted.length - max);
  const gone = new Set(drop);
  return sorted.filter((r) => !gone.has(r));
}

function createRecords(privateDir, { saveDelayMs = 50, exists = null } = {}) {
  const store = createPrivateStore(privateDir ? path.join(privateDir, FILE) : '', { saveDelayMs });
  const read = () => {
    const raw = store.get('items');
    return Array.isArray(raw) ? raw.map(clean).filter(Boolean) : [];
  };
  const write = (items) => {
    const sorted = trim(items, { exists });
    store.set('items', sorted);
    store.flush();
    return sorted;
  };
  return {
    list: () => read(),
    get: (id) => (typeof id === 'string' && ID.test(id) ? read().find((r) => r.id === id) || null : null),
    byFile: (file) => (typeof file === 'string' && NAME.test(file) ? read().find((r) => r.file === file) || null : null),
    add(row) {
      const r = clean(row);
      if (!r) throw new Error('backups: bad record');
      write([r, ...read().filter((x) => x.id !== r.id)]);
      return r;
    },
    update(id, patch) {
      const items = read();
      const i = items.findIndex((r) => r.id === id);
      if (i < 0) return null;
      const r = clean({ ...items[i], ...patch });
      if (!r) return null;
      items[i] = r;
      write(items);
      return r;
    },
    flush: () => store.flush(),
  };
}

module.exports = { createRecords, clean, trim, FILE, MAX_ROWS, ID, NAME };
