// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const newKey = () => crypto.randomBytes(32).toString('base64url');
const KEY = 'SCX_ADMISSIONS_KEY';
const PREV = 'SCX_ADMISSIONS_KEY_PREVIOUS';
const FORM = 'SCX_FORM_KEY';

const secretsFile = (w) => path.join(w.privateDir, 'secrets.env');
const readKeys = (w) => require('../../server/lib/settings').parseEnv(fs.readFileSync(secretsFile(w), 'utf8'));
const writeKeys = (w, keys) => fs.writeFileSync(secretsFile(w), `${Object.entries(keys).map(([k, v]) => `${k}=${v}`).join('\n')}\n`, { mode: 0o600 });

async function world(root, adapter) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `scx-rotate-adm-${adapter}-`));
  const w = { tmp, adapter, privateDir: path.join(tmp, 'private'), uploads: path.join(tmp, 'uploads'), file: path.join(tmp, 'admissions.json'), main: path.join(tmp, 'db.json') };
  fs.mkdirSync(w.privateDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(w.uploads, { recursive: true, mode: 0o700 });
  w.url = adapter === 'postgres' ? process.env.SCX_ADMISSIONS_DB_URL : '';
  w.env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('SCX_') && !/^npm_config_/i.test(k) && k !== 'NODE_ENV')),
    NODE_ENV: 'development', SCX_NO_DOTENV: '1', SCX_PRIVATE_DIR: w.privateDir, SCX_UPLOAD_DIR: w.uploads, SCX_SITE_DIR: path.join(tmp, 'site'), SCX_BACKUP_DIR: path.join(tmp, 'backups'), SCX_DB_SSL: 'off',
    ...(adapter === 'postgres' ? { SCX_DB_ADAPTER: 'postgres', SCX_DB_URL: process.env.SCX_DB_URL, SCX_ADMISSIONS_DB_URL: w.url } : { SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: w.main, SCX_ADMISSIONS_JSON_FILE: w.file }),
  };
  w.tool = (args, env = {}) => {
    const r = spawnSync(process.execPath, ['scripts/rotate-keys.js', ...args], { cwd: root, env: { ...w.env, ...env }, encoding: 'utf8', timeout: 60000 });
    return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
  };
  w.open = async () => {
    const { ConflictError } = require('../../server/db');
    return adapter === 'postgres'
      ? require('../../server/db/admissions/admissions-postgres')({ url: w.url, ssl: false, poolSize: 2 }, { ConflictError })
      : require('../../server/db/admissions/admissions-json')({ file: w.file }, { ConflictError });
  };
  w.gate = (keys, db) => require('../../server/lib/admissions').forCtx({ settings: { secret: (n) => keys[n] || '' }, uploads: { dir: w.uploads }, admissionsDb: db, features: { on: () => true } });
  return w;
}

async function roundTrip({ check, root, adapter }) {
  const w = await world(root, adapter);
  const old = { [KEY]: newKey(), [FORM]: newKey(), SCX_FILES_KEY: newKey(), SCX_2FA_KEY: newKey(), SCX_SIGNING_KEY: newKey(), SCX_AUDIT_KEY: newKey() };
  writeKeys(w, old);
  const tag = crypto.randomBytes(4).toString('hex');
  const email = `Person.${tag}@example.org`;
  const letter = Buffer.from(`%PDF-1.4 ${tag}`);
  let id;
  let other;
  let fileId;
  const using = async (keys, run) => {
    const db = await w.open();
    try {
      return await run(w.gate(keys, db), db);
    } finally {
      await db.close();
    }
  };
  const reads = async (x, db) => {
    const a = await db.getApplicantByEmailHash(x.emailHash(email));
    assert.ok(a && a.id === id, 'the applicant is found by email');
    assert.equal(x.open(a.emailSealed), email);
    assert.deepEqual(x.openJson(a.sealed), { name: tag });
    assert.ok((await x.readFile(id, fileId)).equals(letter));
  };
  try {
    await using(old, async (x, db) => {
      id = (await db.saveApplicant({ emailHash: x.emailHash(email), emailSealed: x.seal(email), sealed: x.sealJson({ name: tag }), lang: 'th' })).id;
      fileId = (await x.writeFile(id, letter)).id;
      const gone = `ac_${crypto.randomUUID()}`;
      other = (await db.saveApplicant({ id: gone, emailHash: `forgotten:${gone}`, emailSealed: '', sealed: '', lang: null })).id;
    });
    if (adapter === 'json') fs.writeFileSync(w.main, JSON.stringify({ users: [], cases: [{ id: 'c1', payload: { sealed: w.gate(old, null).sealJson({ roundId: tag }) } }] }));

    await check(`key rotation, admissions (${adapter}): start replaces the form key at once and keeps the old admissions key, and applicants are found and read while both keys are in place`, async () => {
      const dry = w.tool(['start', '--dry-run', '--kind', 'admissions,form']);
      assert.equal(dry.code, 0, dry.out);
      assert.deepEqual(readKeys(w), old, 'a dry run changes no key');
      const started = w.tool(['start', '--kind', 'admissions,form']);
      assert.equal(started.code, 0, started.out);
      const keys = readKeys(w);
      assert.equal(keys[PREV], old[KEY]);
      assert.notEqual(keys[KEY], old[KEY]);
      assert.notEqual(keys[FORM], old[FORM]);
      assert.equal(keys[`${FORM}_PREVIOUS`], undefined);
      for (const name of ['SCX_FILES_KEY', 'SCX_SIGNING_KEY', 'SCX_AUDIT_KEY']) assert.equal(keys[name], old[name], name);
      await using(keys, async (x, db) => {
        await reads(x, db);
        assert.throws(() => w.gate(old, null).open(x.seal('new')), 'new data is sealed with the new key');
      });
      const early = w.tool(['finish']);
      assert.notEqual(early.code, 0);
      assert.match(early.out, /still sealed with an old key/);
      await using(keys, reads);
    });

    await check(`key rotation, admissions (${adapter}): after run and finish everything opens and every applicant is found with the new key alone, and nothing with the old one`, async () => {
      const ran = w.tool(['run']);
      assert.equal(ran.code, 0, ran.out);
      await using(readKeys(w), reads);
      const done = w.tool(['finish']);
      assert.equal(done.code, 0, done.out);
      const keys = readKeys(w);
      assert.equal(keys[PREV], undefined);
      assert.ok(fs.readFileSync(path.join(w.privateDir, 'retired-keys.txt'), 'utf8').includes(`${KEY} ${old[KEY]}`));
      await using(keys, async (x, db) => {
        await reads(x, db);
        assert.equal((await db.getApplicant(other)).emailHash, `forgotten:${other}`, 'a forgotten applicant stays as it is');
      });
      await using(old, async (x, db) => {
        assert.equal(await db.getApplicantByEmailHash(x.emailHash(email)), null);
        await assert.rejects(x.readFile(id, fileId));
        assert.throws(() => x.open('x'));
      });
      if (adapter === 'json') assert.deepEqual(w.gate(keys, null).openJson(JSON.parse(fs.readFileSync(w.main, 'utf8')).cases[0].payload.sealed), { roundId: tag }, 'what an approval in the main database holds is sealed again too');
      assert.match(w.tool(['finish']).out, /Nothing to finish/);
    });

    await check(`key rotation, admissions (${adapter}): a finish stopped after the emails were done goes on to the end`, async () => {
      assert.equal(w.tool(['start', '--kind', 'admissions']).code, 0);
      assert.equal(w.tool(['run']).code, 0);
      const keys = readKeys(w);
      const next = require('../../server/lib/admissions').emailHashWith(Buffer.from(keys[KEY], 'base64url'), email);
      await using(keys, async (x, db) => {
        const a = await db.getApplicant(id);
        await db.saveApplicant({ id, emailHash: next }, { expectedVersion: a.version });
      });
      fs.writeFileSync(path.join(w.privateDir, 'key-rotation.json'), '{"stage":"finish"}\n');
      const done = w.tool(['finish']);
      assert.equal(done.code, 0, done.out);
      assert.equal(fs.existsSync(path.join(w.privateDir, 'key-rotation.json')), false);
      await using(readKeys(w), reads);
    });
  } finally {
    if (adapter === 'postgres' && id) {
      const pg = require('pg');
      const client = new pg.Client({ connectionString: w.url, ssl: false });
      await client.connect();
      await client.query('DELETE FROM adm_applicants WHERE id = ANY($1::text[])', [[id, other]]).finally(() => client.end());
    }
    fs.rmSync(w.tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

async function postgresPass({ check }) {
  await check('key rotation, admissions (postgres tables): sealed columns are sealed again, a dry run writes nothing, and emails are hashed with the new key for more people than one page holds', async () => {
    const R = require('../../server/lib/key-rotation');
    const gate = require('../../server/lib/admissions');
    const pg = require('pg');
    const { ConflictError } = require('../../server/db');
    const schema = `scx_rot_${crypto.randomBytes(5).toString('hex')}`;
    const own = new URL(process.env.SCX_DB_URL);
    own.searchParams.set('options', `-c search_path=${schema}`);
    const admin = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: false });
    await admin.connect();
    let db = null;
    let pool = null;
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      db = await require('../../server/db/admissions/admissions-postgres')({ url: own.href, ssl: false, poolSize: 2 }, { ConflictError });
      pool = new pg.Pool({ connectionString: own.href, ssl: false, max: 2 });
      const old = { [KEY]: newKey() };
      const both = { [KEY]: newKey(), [PREV]: old[KEY] };
      const next = { [KEY]: both[KEY] };
      const withKeys = (keys) => gate.forCtx({ settings: { secret: (n) => keys[n] || '' }, admissionsDb: db, features: { on: () => true } });
      const x = withKeys(old);
      const mails = Array.from({ length: 1005 }, (_, i) => `p${i}@example.org`);
      const ids = mails.map(() => `ac_${crypto.randomUUID()}`);
      await pool.query('INSERT INTO adm_applicants (id, email_hash, email_sealed, sealed) SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[])',
        [ids, mails.map((m) => x.emailHash(m)), mails.map((m) => x.seal(m)), mails.map((m) => x.sealJson({ m }))]);
      await db.saveApplicant({ id: 'ac_gone', emailHash: 'forgotten:ac_gone', emailSealed: '', sealed: '', lang: null });
      const ring = R.ringFrom({ current: { admissions: both[KEY] }, previous: { admissions: both[PREV] } });
      const dry = R.createCount();
      await R.rotatePg(pool, ring, dry, { dryRun: true });
      assert.equal(dry.waiting.admissions, 2010);
      const count = R.createCount();
      await R.rotatePg(pool, ring, count);
      assert.deepEqual([count.resealed.admissions, count.waiting.admissions], [2010, 0]);
      assert.equal((await db.getApplicantByEmailHash(withKeys(both).emailHash(mails[7]))).id, ids[7], 'found while both keys are in place');
      assert.deepEqual(await R.refreshEmailHashesPg(pool, ring, { dryRun: true }), { checked: 1005, moved: 0, unreadable: 0 });
      assert.equal(await db.getApplicantByEmailHash(withKeys(next).emailHash(mails[7])), null, 'a dry run writes nothing');
      assert.deepEqual(await R.refreshEmailHashesPg(pool, ring), { checked: 1005, moved: 1005, unreadable: 0 });
      assert.deepEqual(await R.refreshEmailHashesPg(pool, ring), { checked: 1005, moved: 0, unreadable: 0 }, 'a second pass changes nothing');
      for (const i of [0, 7, 1004]) {
        const a = await db.getApplicantByEmailHash(withKeys(next).emailHash(mails[i]));
        assert.equal(a.id, ids[i]);
        assert.deepEqual([withKeys(next).open(a.emailSealed), withKeys(next).openJson(a.sealed)], [mails[i], { m: mails[i] }]);
      }
      assert.equal((await db.getApplicant('ac_gone')).emailHash, 'forgotten:ac_gone');
      await pool.query("UPDATE adm_applicants SET email_hash = 'damaged' WHERE id = $1", [ids[3]]);
      assert.equal((await R.refreshEmailHashesPg(pool, ring)).unreadable, 1);
    } finally {
      if (db) await db.close();
      if (pool) await pool.end();
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  });
}

async function refusals({ check, root }) {
  await check('key rotation, admissions: a key that does not open the data, one set by the server, and an address that is missing are refused or left alone, and nothing is changed', async () => {
    const w = await world(root, 'json');
    try {
      const old = { [KEY]: newKey(), SCX_FILES_KEY: newKey() };
      writeKeys(w, old);
      const db = await w.open();
      const x = w.gate(old, db);
      const a = await db.saveApplicant({ emailHash: x.emailHash('a@example.org'), emailSealed: x.seal('a@example.org'), sealed: '', lang: null });
      await db.close();

      const wrong = { ...old, [KEY]: newKey() };
      writeKeys(w, wrong);
      const refused = w.tool(['start', '--kind', 'admissions']);
      assert.notEqual(refused.code, 0, refused.out);
      assert.match(refused.out, /not the key the data was sealed with/);
      assert.deepEqual(readKeys(w), wrong);

      writeKeys(w, { SCX_FILES_KEY: old.SCX_FILES_KEY });
      const named = w.tool(['start', '--kind', 'admissions'], { [KEY]: old[KEY] });
      assert.notEqual(named.code, 0);
      assert.match(named.out, /set in the server's environment/);
      const all = w.tool(['start'], { [KEY]: old[KEY] });
      assert.equal(all.code, 0, all.out);
      assert.equal(readKeys(w).SCX_FILES_KEY_PREVIOUS, old.SCX_FILES_KEY, 'the other keys are still replaced');

      writeKeys(w, old);
      assert.equal(w.tool(['start', '--kind', 'admissions']).code, 0);
      assert.equal(w.tool(['run']).code, 0);
      const data = JSON.parse(fs.readFileSync(w.file, 'utf8'));
      data.applicants.find((p) => p.id === a.id).emailHash = 'damaged';
      fs.writeFileSync(w.file, JSON.stringify(data));
      const damaged = w.tool(['finish']);
      assert.notEqual(damaged.code, 0, damaged.out);
      assert.match(damaged.out, /1 applicant\(s\) cannot be read/);
      assert.ok(readKeys(w)[PREV], 'the old key stays');
      assert.equal(fs.existsSync(path.join(w.privateDir, 'key-rotation.json')), false, 'the server can still start');
    } finally {
      fs.rmSync(w.tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
}

async function rotateAdmissionsChecks({ check, root }) {
  await roundTrip({ check, root, adapter: 'json' });
  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) await postgresPass({ check });
  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_ADMISSIONS_DB_URL) await roundTrip({ check, root, adapter: 'postgres' });
  await refusals({ check, root });
}

module.exports = { rotateAdmissionsChecks };
