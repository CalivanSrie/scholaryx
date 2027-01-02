// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const SIGN = 'SCX_SIGNING_KEY';
const AUDIT = 'SCX_AUDIT_KEY';
const newKey = () => crypto.randomBytes(32).toString('base64url');
const digest = () => crypto.randomBytes(32).toString('hex');

function withSigningKey(key, run) {
  const signing = require('../../server/lib/signing');
  signing.initSigning({ secret: () => key });
  return run(signing);
}

function sampleData(key) {
  const D = require('../../server/lib/grades/digest');
  const teacher = { id: 'u1', name: 'Teacher', faculty: '' };
  const files = [{ id: 'f1', kind: 'student', sha256: 'aa' }];
  const signed = withSigningKey(key, (s) => s.answer('r1', { ...s.newSigner(teacher, teacher, 'staff'), relation: 'advisor', reason: '' }, { decision: 'signed', note: 'ok', files }));
  const waiting = withSigningKey(key, (s) => s.newSigner({ ...teacher, id: 'u2' }, teacher, 'staff'));
  const forged = { ...signed, id: 'x9', note: 'changed' };
  const sheetDigest = digest();
  const sig = (step, at) => ({ step, by: 'u1', at, digest: sheetDigest, round: 2, seal: D.sealOf(key, { sectionId: 's1', round: 2, digest: sheetDigest, step, by: 'u1', at }) });
  return {
    files, signed, waiting, forged,
    requests: [{ id: 'r1', signers: [signed, waiting, forged] }, { id: 'r2', signers: [] }],
    gradeSheets: [{ sectionId: 's1', round: 2, status: 'approved', digest: sheetDigest, signatures: [sig('submit', '2026-01-01T00:00:00.000Z'), sig('head', '2026-01-02T00:00:00.000Z')] }, { sectionId: 's2', round: 0, signatures: [] }],
  };
}

function toolWorld(root) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-rotate-sign-'));
  const w = { tmp, dir: path.join(tmp, 'private'), db: path.join(tmp, 'db.json') };
  fs.mkdirSync(w.dir, { recursive: true, mode: 0o700 });
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('SCX_') && !/^npm_config_/i.test(k) && k !== 'NODE_ENV')),
    NODE_ENV: 'development', SCX_NO_DOTENV: '1', SCX_PRIVATE_DIR: w.dir, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_SITE_DIR: path.join(tmp, 'site'), SCX_BACKUP_DIR: path.join(tmp, 'backups'),
    SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: w.db,
  };
  const { parseEnv, createSettings } = require('../../server/lib/settings');
  w.keys = () => parseEnv(fs.readFileSync(path.join(w.dir, 'secrets.env'), 'utf8'));
  w.writeKeys = (keys) => fs.writeFileSync(path.join(w.dir, 'secrets.env'), `${Object.entries(keys).map(([k, v]) => `${k}=${v}`).join('\n')}\n`, { mode: 0o600 });
  w.tool = (args, more = {}) => {
    const r = spawnSync(process.execPath, ['scripts/rotate-keys.js', ...args], { cwd: root, env: { ...env, ...more }, encoding: 'utf8', timeout: 60000 });
    return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
  };
  w.settings = (keys = w.keys()) => createSettings({ appConfig: {}, envState: { dir: w.dir, file: path.join(w.dir, 'secrets.env'), external: new Set(), fileValues: keys }, secrets: { readOnly: true, get: (n) => keys[n] || '' } });
  w.log = path.join(w.dir, 'admin-audit.log');
  w.head = path.join(w.dir, 'admin-audit.head');
  w.note = path.join(w.dir, 'key-rotation.json');
  w.drop = () => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  return w;
}

function assertCarried({ requests, gradeSheets }, sample, now, old) {
  const D = require('../../server/lib/grades/digest');
  const r = requests.find((x) => x.id === 'r1');
  withSigningKey(now, (s) => {
    const [a, b, c] = s.describe('r1', r.signers, sample.files, null, { staff: true });
    assert.deepEqual([a.sealOk, a.beforeKeyChange, a.filesChanged], [true, true, false]);
    assert.equal(b.status, 'waiting');
    assert.deepEqual([c.sealOk, c.beforeKeyChange], [false, undefined], 'one that was not valid before stays not valid');
    assert.equal(s.describe('r1', r.signers, sample.files)[0].beforeKeyChange, undefined, 'only staff are told');
    assert.equal(s.approvalBlocker('r1', [r.signers[0]], sample.files), null, 'staff can still approve');
    assert.equal(s.describe('r2', [r.signers[0]], sample.files)[0].sealOk, false, 'it cannot be moved to another request');
    for (const change of [{ note: 'x' }, { at: '2020-01-01T00:00:00.000Z' }, { status: 'declined' }, { userId: 'u9' }, { carried: { ...r.signers[0].carried, at: 'x' } }, { carried: undefined }]) {
      assert.equal(s.describe('r1', [{ ...r.signers[0], ...change }], sample.files)[0].sealOk, false, JSON.stringify(change));
    }
    const late = withSigningKey(old, (o) => o.answer('r1', o.newSigner({ id: 'u1', name: '' }, { id: 'u1', name: '' }, 'staff'), { decision: 'signed', note: '', files: sample.files }));
    s.initSigning({ secret: () => now });
    assert.equal(s.describe('r1', [{ ...late, at: '2025-01-01T00:00:00.000Z' }, late], sample.files).some((x) => x.sealOk), false, 'nothing made with the old key afterwards is valid, whatever date it carries');
  });
  const sheet = gradeSheets.find((x) => x.sectionId === 's1');
  const where = { sectionId: 's1', round: 2 };
  assert.equal(sheet.signatures.length, 2);
  for (const sig of sheet.signatures) {
    assert.ok(D.sealOk(now, sig, where) && D.carriedOk(now, sig, where));
    assert.equal(D.sealOk(now, { ...sig, by: 'u9' }, where), false);
    assert.equal(D.sealOk(now, sig, { sectionId: 's1', round: 3 }), false);
    assert.equal(D.sealOk(now, { ...sig, carried: undefined }, where), false);
  }
}

async function rotateSigningChecks({ check, root }) {
  await check('key rotation, signing and history: only when named, on their own, and a dry run changes nothing', async () => {
    const w = toolWorld(root);
    try {
      const old = { [SIGN]: newKey(), [AUDIT]: newKey(), SCX_FILES_KEY: newKey() };
      w.writeKeys(old);
      fs.writeFileSync(w.db, JSON.stringify(sampleData(old[SIGN])));
      const before = fs.readFileSync(w.db);
      const dry = w.tool(['start', '--kind', 'signing,audit', '--dry-run']);
      assert.equal(dry.code, 0, dry.out);
      assert.match(dry.out, /to be marked as checked: 3/);
      assert.match(dry.out, /not valid before the change either.*: 1/);
      assert.deepEqual(w.keys(), old);
      assert.ok(fs.readFileSync(w.db).equals(before));
      assert.notEqual(w.tool(['start', '--kind', 'signing,files']).code, 0);
      assert.deepEqual(w.keys(), old);
      assert.equal(w.tool(['start']).code, 0);
      assert.deepEqual([w.keys()[SIGN], w.keys()[AUDIT]], [old[SIGN], old[AUDIT]], 'a plain start leaves both');
      const outside = w.tool(['start', '--kind', 'signing'], { [SIGN]: old[SIGN] });
      assert.notEqual(outside.code, 0);
      assert.match(outside.out, /set in the server's environment/);
    } finally {
      w.drop();
    }
  });

  await check('key rotation, signing: signatures valid with the old key stay valid with the new one, also after a second change, and nothing made with the old key later is', async () => {
    const w = toolWorld(root);
    try {
      const old = { [SIGN]: newKey(), [AUDIT]: newKey() };
      const sample = sampleData(old[SIGN]);
      w.writeKeys(old);
      fs.writeFileSync(w.db, JSON.stringify(sample));
      let last = old[SIGN];
      for (let i = 0; i < 2; i += 1) {
        const done = w.tool(['start', '--kind', 'signing']);
        assert.equal(done.code, 0, done.out);
        assert.match(done.out, /marked as checked: 3/);
        const keys = w.keys();
        assert.notEqual(keys[SIGN], last);
        assert.equal(keys[`${SIGN}_PREVIOUS`], undefined);
        assert.equal(keys[AUDIT], old[AUDIT]);
        assert.equal(fs.existsSync(w.note), false);
        assertCarried(JSON.parse(fs.readFileSync(w.db, 'utf8')), sample, keys[SIGN], last);
        last = keys[SIGN];
      }
      assert.ok(w.settings().verifyAudit().ok);
      assert.equal(w.settings().readAudit(1)[0].action, 'signing_key_changed');
    } finally {
      w.drop();
    }
  });

  await check('key rotation, signing: a change stopped half way keeps the server from starting, and finish completes it', async () => {
    const w = toolWorld(root);
    try {
      const old = newKey();
      const sample = sampleData(old);
      const now = newKey();
      w.writeKeys({ [SIGN]: now, [`${SIGN}_PREVIOUS`]: old, [AUDIT]: newKey() });
      fs.writeFileSync(w.db, JSON.stringify(sample));
      fs.writeFileSync(w.note, '{"stage":"start"}\n');
      assert.throws(() => require('../../server/lib/vault').refuseUnfinishedRotation(w.dir), { code: 'vault_key' });
      assert.notEqual(w.tool(['start', '--kind', 'signing']).code, 0);
      const done = w.tool(['finish']);
      assert.equal(done.code, 0, done.out);
      assert.equal(fs.existsSync(w.note), false);
      assert.equal(w.keys()[SIGN], now);
      assert.equal(w.keys()[`${SIGN}_PREVIOUS`], undefined);
      assertCarried(JSON.parse(fs.readFileSync(w.db, 'utf8')), sample, now, old);
      fs.writeFileSync(w.note, '{"stage":"start"}\n');
      assert.equal(w.tool(['finish']).code, 0, 'stopped before any key was made');
      assert.equal(fs.existsSync(w.note), false);
    } finally {
      w.drop();
    }
  });

  await check('key rotation, history: it goes on in a new file that names the old one, later changes to the old file are found, and a history that is not whole is refused', async () => {
    const w = toolWorld(root);
    try {
      const old = { [SIGN]: newKey(), [AUDIT]: newKey() };
      w.writeKeys(old);
      for (let i = 0; i < 5; i += 1) w.settings().audit({ action: 'settings', name: `n${i}` });
      const whole = fs.readFileSync(w.log, 'utf8');
      fs.writeFileSync(w.log, whole.replace('"n2"', '"nX"'));
      const refused = w.tool(['start', '--kind', 'audit']);
      assert.notEqual(refused.code, 0, refused.out);
      assert.match(refused.out, /not whole \(line 3/);
      assert.deepEqual(w.keys(), old);
      fs.writeFileSync(w.log, whole);

      const done = w.tool(['start', '--kind', 'audit']);
      assert.equal(done.code, 0, done.out);
      const keys = w.keys();
      assert.notEqual(keys[AUDIT], old[AUDIT]);
      assert.equal(keys[SIGN], old[SIGN]);
      const first = JSON.parse(fs.readFileSync(w.log, 'utf8').split('\n')[0]);
      assert.deepEqual([first.action, first.count, first.prev], ['audit_key_changed', 5, JSON.parse(whole.trim().split('\n').pop()).hash]);
      const archive = path.join(w.dir, first.name);
      assert.equal(fs.readFileSync(archive, 'utf8'), whole);
      const s = w.settings();
      assert.equal(s.verifyAudit().ok, true);
      s.audit({ action: 'settings', name: 'after' });
      assert.equal(w.settings().verifyAudit().ok, true);
      assert.equal(w.settings({ ...keys, [AUDIT]: old[AUDIT] }).verifyAudit().ok, false, 'the old key makes nothing valid');
      assert.deepEqual(w.settings().auditArchives(), [{ name: first.name, state: 'intact' }]);
      assert.match(w.tool(['status']).out, /unchanged/);
      fs.writeFileSync(archive, whole.replace('"n2"', '"nX"'));
      assert.match(w.tool(['status']).out, /CHANGED since it was closed/);
      fs.rmSync(archive);
      assert.match(w.tool(['status']).out, /no longer in the private folder/);
    } finally {
      w.drop();
    }
  });

  await check('key rotation, history: stopped after any of its steps, finish ends with one whole history and nothing lost', async () => {
    for (const stopped of ['keys', 'moved', 'line']) {
      const w = toolWorld(root);
      try {
        const old = newKey();
        const now = newKey();
        w.writeKeys({ [AUDIT]: old });
        for (let i = 0; i < 3; i += 1) w.settings().audit({ action: 'settings', name: `n${i}` });
        const whole = fs.readFileSync(w.log, 'utf8');
        const head = fs.readFileSync(w.head);
        w.writeKeys({ [AUDIT]: now, [`${AUDIT}_PREVIOUS`]: old });
        if (stopped === 'moved') fs.renameSync(w.log, path.join(w.dir, 'admin-audit.20260101T000000000Z.log'));
        if (stopped === 'line') {
          assert.equal(w.settings().changeAuditKey(now, old).state, 'old');
          fs.writeFileSync(w.head, head);
        }
        fs.writeFileSync(w.note, '{"stage":"start"}\n');
        const done = w.tool(['finish']);
        assert.equal(done.code, 0, `${stopped}: ${done.out}`);
        const s = w.settings();
        assert.equal(s.verifyAudit().ok, true, stopped);
        const [archive] = s.auditArchives();
        assert.equal(archive.state, 'intact', stopped);
        assert.equal(fs.readFileSync(path.join(w.dir, archive.name), 'utf8'), whole, stopped);
        assert.equal(s.auditArchives().length, 1);
        assert.equal(w.keys()[`${AUDIT}_PREVIOUS`], undefined);
      } finally {
        w.drop();
      }
    }
  });

  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) {
    await check('key rotation, signing (postgres tables): signatures of requests and grade sheets are marked as checked, and a dry run writes nothing', async () => {
      const R = require('../../server/lib/key-rotation');
      const pg = require('pg');
      const schema = `scx_sign_${crypto.randomBytes(5).toString('hex')}`;
      const own = new URL(process.env.SCX_DB_URL);
      own.searchParams.set('options', `-c search_path=${schema}`);
      const admin = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: false });
      await admin.connect();
      const pool = new pg.Pool({ connectionString: own.href, ssl: false, max: 2 });
      try {
        await admin.query(`CREATE SCHEMA ${schema}`);
        await admin.query(`CREATE TABLE ${schema}.scx_requests (LIKE public.scx_requests INCLUDING DEFAULTS)`);
        await admin.query(`CREATE TABLE ${schema}.scx_grade_sheets (LIKE public.scx_grade_sheets INCLUDING DEFAULTS)`);
        const nullable = await admin.query("SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'scx_requests' AND is_nullable = 'NO' AND column_name NOT IN ('id', 'signers')", [schema]);
        for (const { column_name: c } of nullable.rows) await admin.query(`ALTER TABLE ${schema}.scx_requests ALTER COLUMN "${c}" DROP NOT NULL`);
        const old = newKey();
        const now = newKey();
        const sample = sampleData(old);
        for (const r of sample.requests) await pool.query('INSERT INTO scx_requests (id, signers) VALUES ($1, $2::jsonb)', [r.id, JSON.stringify(r.signers)]);
        for (const s of sample.gradeSheets) await pool.query("INSERT INTO scx_grade_sheets (section_id, term_id, course_code, data) VALUES ($1, 't', 'c', $2::jsonb)", [s.sectionId, JSON.stringify({ round: s.round, digest: s.digest, signatures: s.signatures, kept: 1 })]);
        const read = async () => ({
          requests: (await pool.query('SELECT id, signers FROM scx_requests ORDER BY id')).rows,
          gradeSheets: (await pool.query("SELECT section_id AS \"sectionId\", data->'signatures' AS signatures, data->>'kept' AS kept FROM scx_grade_sheets ORDER BY section_id")).rows,
        });
        const before = await read();
        const at = new Date().toISOString();
        assert.deepEqual(await R.carrySignaturesPg(pool, { now, old, at }, { dryRun: true }), { carried: 3, current: 0, invalid: 1 });
        assert.deepEqual(await read(), before);
        assert.deepEqual(await R.carrySignaturesPg(pool, { now, old, at }), { carried: 3, current: 0, invalid: 1 });
        const after = await read();
        assertCarried(after, sample, now, old);
        assert.equal(after.gradeSheets[0].kept, '1');
        assert.deepEqual(await R.carrySignaturesPg(pool, { now, old, at }), { carried: 0, current: 3, invalid: 1 }, 'a second pass changes nothing');
      } finally {
        await pool.end();
        await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await admin.end();
      }
    });
  }
}

module.exports = { rotateSigningChecks };
