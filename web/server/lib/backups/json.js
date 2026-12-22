'use strict';

const fsp = require('node:fs/promises');
const { collectionsOf } = require('../../db/adapters/backups-json');

const REQUIRED = ['users', 'categories', 'items', 'announcements', 'requests'];
const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

const driver = {
  name: 'json',
  ext: 'json',
  minBytes: 2,
  supported: (db) => Boolean(db) && db.name === 'json' && typeof db.snapshotTo === 'function',
  async make({ db, part }) {
    await fsp.rm(part, { force: true });
    const made = await db.snapshotTo(part);
    return { tables: made && isPlain(made.tables) ? made.tables : {} };
  },
  async test({ file, record }) {
    let data;
    try {
      data = JSON.parse(await fsp.readFile(file, 'utf8'));
    } catch {
      return { ok: false, tables: {}, missing: [], error: 'unreadable' };
    }
    if (!isPlain(data)) return { ok: false, tables: {}, missing: [], error: 'unreadable' };
    const tables = collectionsOf(data);
    const expected = new Set([...REQUIRED, ...Object.keys((record && record.manifest && record.manifest.tables) || {})]);
    const missing = [...expected].filter((k) => !(k in tables)).sort();
    return { ok: missing.length === 0, tables, missing, error: missing.length ? 'tables_missing' : null };
  },
};

module.exports = { driver, REQUIRED };
