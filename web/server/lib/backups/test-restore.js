'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { makePrivateDir } = require('../owner-only');
const C = require('./crypt');
const { sampleFiles } = require('./sealed-sample');

const SUFFIX = '_restore_test';
const CODE = /^[a-z][a-z0-9_]{1,59}$/;
const SCHEMA = path.join(__dirname, '..', '..', 'db', 'schema.postgres.sql');

function testDatabase({ env = process.env, database = null, liveUrl = '' } = {}) {
  const raw = env.SCX_RESTORE_TEST_DB_URL;
  if (!raw) return null;
  const sm = require('../site-mode');
  const test = sm.parseDbUrl(raw);
  if (!test || !test.name.endsWith(SUFFIX) || test.name === SUFFIX) return null;
  const others = [];
  const live = sm.parseDbUrl(liveUrl);
  if (!live) return null;
  others.push(live);
  const real = sm.parseDbUrl(sm.realDbUrl(database || {}));
  if (real) others.push(real);
  try {
    const demo = sm.parseDbUrl(sm.demoDbUrl(database || {}));
    if (demo) others.push(demo);
  } catch {
    return others.some((o) => o.host === test.host && o.name === test.name) ? null : { url: raw, name: test.name };
  }
  if (others.some((o) => o.host === test.host && o.name === test.name)) return null;
  return { url: raw, name: test.name };
}

async function runTest({ svc, row, driver, place, spawnImpl, clientImpl }) {
  const base = path.join(svc.privateDir(), 'restore-test');
  const tmp = path.join(base, crypto.randomBytes(8).toString('hex'));
  const file = svc.fileOf(row);
  try {
    makePrivateDir(base);
    makePrivateDir(tmp);
    const sha = await require('./index').sha256Of(file);
    if (sha !== row.sha256) return { ok: false, tables: {}, missing: [], error: 'sha_mismatch' };
    const plainName = row.file.replace(/\.enc$/, '');
    let plain = file;
    if (row.file.endsWith('.enc')) {
      const key = svc.key();
      if (key.state !== 'ok') return { ok: false, tables: {}, missing: [], error: 'key_missing' };
      plain = path.join(tmp, plainName);
      await C.decryptFile(file, plain, key.key);
    } else if (driver.name === 'json') {
      plain = path.join(tmp, plainName);
      await fsp.copyFile(file, plain, fs.constants.COPYFILE_EXCL);
      await fsp.chmod(plain, 0o600);
    }
    const { sealed, ...result } = await driver.test({
      file: plain, record: row, url: place.url, opts: svc.pgOptions(), spawnImpl, clientImpl, env: svc.env, expectName: place.name,
      schemaFile: SCHEMA,
    });
    return sealed ? { ...result, sealed: { data: sealed, files: await sampleFiles(svc.uploadsDir()) } } : result;
  } catch (err) {
    const code = err && typeof err.code === 'string' && CODE.test(err.code) ? err.code : 'test_failed';
    return { ok: false, tables: {}, missing: [], error: code };
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
}

module.exports = { testDatabase, runTest, SUFFIX };
