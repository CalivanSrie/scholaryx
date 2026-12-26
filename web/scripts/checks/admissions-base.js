'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { startAdmissionsServer, newKey, ADMIN, STUDENT } = require('./admissions-fixture');

const ROUTES = [
  ['GET', '/api/apply/rounds'], ['GET', '/api/apply/rounds/R1'], ['POST', '/api/apply/code'], ['POST', '/api/apply/sign-in'], ['POST', '/api/apply/sign-out'],
  ['GET', '/api/apply/me'], ['POST', '/api/apply/applications'], ['GET', '/api/apply/applications/aa_1'], ['POST', '/api/apply/applications/aa_1'],
  ['POST', '/api/apply/applications/aa_1/files'], ['POST', '/api/apply/applications/aa_1/send'], ['POST', '/api/apply/applications/aa_1/withdraw'],
  ['POST', '/api/apply/applications/aa_1/confirm'], ['POST', '/api/apply/applications/aa_1/decline'],
  ['GET', '/api/admissions/settings'], ['POST', '/api/admissions/settings'], ['GET', '/api/admissions/rounds'], ['POST', '/api/admissions/rounds'],
  ['GET', '/api/admissions/rounds/ar_1'], ['POST', '/api/admissions/rounds/ar_1'], ['POST', '/api/admissions/rounds/ar_1/publish'],
  ['POST', '/api/admissions/rounds/ar_1/close'], ['POST', '/api/admissions/rounds/ar_1/delete'],
  ['GET', '/api/admissions/rounds/ar_1/applications'], ['GET', '/api/admissions/applications/aa_1'], ['GET', '/api/admissions/applications/aa_1/files/ad_1'],
  ['POST', '/api/admissions/applications/aa_1/score'], ['POST', '/api/admissions/rounds/ar_1/rank'], ['POST', '/api/admissions/rounds/ar_1/enrol'],
  ['GET', '/api/admissions/rounds/ar_1/export.xlsx'], ['PUT', '/api/apply/me'], ['DELETE', '/api/admissions/rounds/ar_1'], ['GET', '/api/apply'], ['GET', '/api/admissions'],
];
const PAGES = ['/apply', '/apply/me', '/apply/round/R1', '/apply/form/aa_1', '/apply/result/aa_1', '/admissions-office'];

function withEnv(values, fn) {
  const before = {};
  for (const k of Object.keys(values)) {
    before[k] = process.env[k];
    if (values[k] === undefined) delete process.env[k];
    else process.env[k] = values[k];
  }
  const restore = () => {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  try {
    const out = fn();
    if (out && typeof out.then === 'function') return out.finally(restore);
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

async function conflict(promise, field) {
  await assert.rejects(promise, (err) => {
    assert.equal(err && err.code, 'SCX_CONFLICT', `expected a conflict on ${field}, got ${err && err.message}`);
    assert.equal(err.field, field);
    return true;
  });
}

const numbered = (code, n) => Array.from({ length: n }, (_, i) => `${code}-${String(i + 1).padStart(5, '0')}`);

async function adapterSemantics(check, label, open) {
  const tag = crypto.randomBytes(3).toString('hex').toUpperCase();
  const code = (s) => `${s}${tag}`;
  const adb = await open();
  const state = {};
  try {
    await check(`admissions (${label}): rounds keep a version, refuse a stale save and a second round with the same code`, async () => {
      const r = await adb.saveRound({ code: code('A'), name: { en: 'Round A', th: 'รอบ ก' }, kind: 'portfolio', opensAt: '2030-01-01T00:00:00Z', closesAt: '2030-02-01T00:00:00Z', createdBy: 'u1' });
      assert.match(r.id, /^ar_[0-9a-f-]{36}$/);
      assert.equal(r.version, 1);
      assert.equal(r.status, 'draft');
      assert.equal((await adb.getRoundByCode(code('a').toLowerCase())).id, r.id, 'codes are found whatever their case');
      const r2 = await adb.saveRound({ id: r.id, status: 'open', createdBy: 'someone else' }, { expectedVersion: 1 });
      assert.equal(r2.version, 2);
      assert.equal(r2.status, 'open');
      assert.equal(r2.code, r.code);
      assert.equal(r2.createdBy, 'u1', 'who made it stays');
      assert.deepEqual(r2.name, r.name);
      await conflict(adb.saveRound({ id: r.id, status: 'closed' }, { expectedVersion: 1 }), 'version');
      await conflict(adb.saveRound({ id: 'ar_00000000-0000-0000-0000-000000000000', status: 'closed' }, { expectedVersion: 1 }), 'version');
      await conflict(adb.saveRound({ code: code('a').toLowerCase() }), 'code');
      await conflict(adb.saveRound({ id: r.id, code: code('B') }), 'version');
      await assert.rejects(adb.saveRound({ code: code('K'), kind: 'lottery' }), TypeError);
      assert.equal((await adb.getRound(r.id)).version, 2);
      assert.equal((await adb.listRounds({ ids: [r.id], status: 'open' })).length, 1);
      assert.equal(await adb.countRounds({ ids: [r.id], status: 'draft' }), 0);
      assert.equal((await adb.listRounds({ ids: [r.id], openAt: '2030-01-15T00:00:00Z' })).length, 1);
      assert.equal((await adb.listRounds({ ids: [r.id], openAt: '2030-03-01T00:00:00Z' })).length, 0);
      state.round = r2;
    });

    await check(`admissions (${label}): a repeated create with the same key gives the first answer, another payload under it is refused`, async () => {
      const idemKey = `idem${tag}round000001`;
      const a = await adb.saveRound({ code: code('I'), idemKey, idemHash: 'h1' });
      const b = await adb.saveRound({ code: code('J'), idemKey, idemHash: 'h1' });
      assert.equal(b.id, a.id);
      assert.equal(b.code, code('I'));
      await conflict(adb.saveRound({ code: code('L'), idemKey, idemHash: 'h2' }), 'idempotency_mismatch');
      assert.equal(await adb.getRoundByCode(code('J')), null, 'the repeat made nothing');
    });

    await check(`admissions (${label}): programmes and required documents belong to a round; a document list is replaced whole or not at all`, async () => {
      const r = state.round;
      const p = await adb.saveProgramme({ roundId: r.id, seats: 30, waitlist: 5, level: 'bachelor', sort: 2 });
      assert.match(p.id, /^ap_/);
      const q = await adb.saveProgramme({ roundId: r.id, seats: 10, sort: 1 });
      const p2 = await adb.saveProgramme({ id: p.id, seats: 40, roundId: 'ar_other' }, { expectedVersion: 1 });
      assert.equal(p2.seats, 40);
      assert.equal(p2.roundId, r.id, 'a programme stays in its round');
      assert.equal(p2.version, 2);
      await conflict(adb.saveProgramme({ id: p.id, seats: 1 }, { expectedVersion: 1 }), 'version');
      await conflict(adb.saveProgramme({ roundId: 'ar_00000000-0000-0000-0000-000000000000', seats: 1 }), 'round');
      assert.deepEqual((await adb.listProgrammes(r.id)).map((x) => x.id), [q.id, p.id]);
      const docs = await adb.saveRoundDocuments(r.id, [{ key: 'id_card', required: true, name: { en: 'ID card', th: 'บัตรประชาชน' } }, { key: 'transcript' }]);
      assert.deepEqual(docs.map((d) => [d.key, d.required, d.sort]), [['id_card', true, 0], ['transcript', false, 1]]);
      await conflict(adb.saveRoundDocuments(r.id, [{ key: 'photo' }, { key: 'photo' }]), 'key');
      assert.equal((await adb.listRoundDocuments(r.id)).length, 2, 'a refused list changes nothing');
      await adb.saveRoundDocuments(r.id, [{ key: 'photo' }]);
      assert.deepEqual((await adb.listRoundDocuments(r.id)).map((d) => d.key), ['photo']);
      await conflict(adb.saveRoundDocuments('ar_00000000-0000-0000-0000-000000000000', [{ key: 'x' }]), 'round');
      state.programme = p2;
    });

    await check(`admissions (${label}): one applicant per email hash, found by the hash`, async () => {
      const hash = crypto.randomBytes(16).toString('base64url');
      const a = await adb.saveApplicant({ emailHash: hash, emailSealed: 'sealed-email', sealed: 'sealed-details', lang: 'th' });
      assert.match(a.id, /^ac_/);
      assert.equal((await adb.getApplicantByEmailHash(hash)).id, a.id);
      await conflict(adb.saveApplicant({ emailHash: hash }), 'email');
      const a2 = await adb.saveApplicant({ id: a.id, lastSignInAt: '2030-01-02T03:04:05Z' }, { expectedVersion: 1 });
      assert.equal(a2.version, 2);
      assert.equal(a2.sealed, 'sealed-details');
      assert.equal(a2.lastSignInAt, '2030-01-02T03:04:05.000Z');
      await conflict(adb.saveApplicant({ id: a.id, lang: 'en' }, { expectedVersion: 1 }), 'version');
      state.applicant = a2;
      state.other = await adb.saveApplicant({ emailHash: crypto.randomBytes(16).toString('base64url') });
    });

    await check(`admissions (${label}): one application per applicant and round, created once per key, numbered when asked`, async () => {
      const { round: r, applicant, other, programme } = state;
      const idemKey = `idem${tag}application1`;
      const app = await adb.saveApplication({ roundId: r.id, applicantId: applicant.id, programmeIds: [programme.id], idemKey, idemHash: 'h' });
      assert.match(app.id, /^aa_/);
      assert.equal(app.number, null);
      assert.equal(app.status, 'draft');
      assert.equal((await adb.saveApplication({ roundId: r.id, applicantId: applicant.id, idemKey, idemHash: 'h' })).id, app.id);
      await conflict(adb.saveApplication({ roundId: r.id, applicantId: applicant.id, idemKey, idemHash: 'other' }), 'idempotency_mismatch');
      await conflict(adb.saveApplication({ roundId: r.id, applicantId: applicant.id }), 'applied');
      await conflict(adb.saveApplication({ roundId: 'ar_00000000-0000-0000-0000-000000000000', applicantId: other.id }), 'round');
      await conflict(adb.saveApplication({ roundId: r.id, applicantId: 'ac_00000000-0000-0000-0000-000000000000' }), 'applicant');
      await assert.rejects(adb.saveApplication({ roundId: r.id, applicantId: other.id, status: 'admitted' }), TypeError);
      const sent = await adb.saveApplication({ id: app.id, status: 'sent', sentAt: '2030-01-10T00:00:00Z', roundId: 'ar_x', applicantId: other.id }, { expectedVersion: 1, assignNumber: true });
      assert.equal(sent.number, `${r.code}-00001`);
      assert.equal(sent.version, 2);
      assert.equal(sent.roundId, r.id);
      assert.equal(sent.applicantId, applicant.id, 'an application never moves to another person or round');
      const again = await adb.saveApplication({ id: app.id, programmeIds: [] }, { expectedVersion: 2, assignNumber: true });
      assert.equal(again.number, sent.number, 'a number is given once');
      await conflict(adb.saveApplication({ id: app.id, status: 'withdrawn' }, { expectedVersion: 2 }), 'version');
      assert.equal((await adb.getApplicationByNumber(sent.number)).id, app.id);
      assert.equal(await adb.countApplications({ roundId: r.id, numbered: true }), 1);
      assert.equal(await adb.countApplications({ roundId: r.id, status: 'sent' }), 1);
      assert.equal((await adb.listApplications({ applicantId: applicant.id })).length, 1);
      const draft = await adb.saveApplication({ roundId: r.id, applicantId: other.id, programmeIds: [programme.id] });
      assert.deepEqual((await adb.listApplications({ roundId: r.id, programmeId: programme.id })).map((x) => x.id), [draft.id]);
      assert.deepEqual((await adb.listApplications({ roundId: r.id })).map((x) => x.id), [app.id, draft.id], 'numbered first');
      state.application = again;
    });

    await check(`admissions (${label}): application numbers have no gaps and no repeats under 20 calls at once`, async () => {
      const r = await adb.saveRound({ code: code('N') });
      const people = [];
      for (let i = 0; i < 20; i += 1) people.push(await adb.saveApplicant({ emailHash: crypto.randomBytes(16).toString('base64url') }));
      const made = await Promise.all(people.map((p) => adb.saveApplication({ roundId: r.id, applicantId: p.id, status: 'sent' }, { assignNumber: true })));
      assert.deepEqual(made.map((a) => a.number).sort(), numbered(r.code, 20));
      await conflict(adb.saveApplication({ roundId: r.id, applicantId: people[0].id }, { assignNumber: true }), 'applied');
      assert.equal(await adb.nextApplicationNumber(r.id), `${r.code}-00021`, 'a refused create uses no number');
      const r2 = await adb.saveRound({ code: code('M') });
      const numbers = await Promise.all(Array.from({ length: 20 }, () => adb.nextApplicationNumber(r2.id)));
      assert.deepEqual(numbers.sort(), numbered(r2.code, 20));
      await conflict(adb.nextApplicationNumber('ar_00000000-0000-0000-0000-000000000000'), 'round');
      state.numbered = r;
    });

    await check(`admissions (${label}): files of an application are listed and removed by id`, async () => {
      const app = state.application;
      const f = await adb.addApplicationFile({ applicationId: app.id, docKey: 'transcript', size: 1234, sha256: 'a'.repeat(64) });
      assert.match(f.id, /^ad_[0-9a-f]{32}$/);
      assert.deepEqual((await adb.listApplicationFiles(app.id)).map((x) => [x.id, x.docKey, x.size]), [[f.id, 'transcript', 1234]]);
      await conflict(adb.addApplicationFile({ id: f.id, applicationId: app.id }), 'id');
      await conflict(adb.addApplicationFile({ applicationId: 'aa_00000000-0000-0000-0000-000000000000' }), 'application');
      await assert.rejects(adb.addApplicationFile({ id: '../x', applicationId: app.id }), TypeError);
      assert.equal((await adb.deleteApplicationFile(f.id)).id, f.id);
      assert.equal(await adb.deleteApplicationFile(f.id), null);
      assert.deepEqual(await adb.listApplicationFiles(app.id), []);
    });

    await check(`admissions (${label}): the admissions audit keeps ids and plain values only`, async () => {
      const r = state.round;
      const e = await adb.addAdmissionsAudit({ action: 'round_saved', roundId: r.id, by: 'u1', detail: { count: 3, ok: true, nested: { name: 'Somchai' }, note: 'x'.repeat(500), 'bad key': 1 } });
      assert.match(e.id, /^al_/);
      assert.deepEqual(Object.keys(e.detail).sort(), ['count', 'note', 'ok']);
      assert.equal(e.detail.note.length, 120);
      assert.ok((await adb.listAdmissionsAudit({ roundId: r.id })).some((x) => x.id === e.id && x.by === 'u1'));
      await assert.rejects(adb.addAdmissionsAudit({ action: 'Bad Action' }), TypeError);
      if (label === 'postgres') await assert.rejects(adb.pool.query('UPDATE adm_audit SET action = $1 WHERE id = $2', ['changed', e.id]), /append-only/);
    });
  } finally {
    await adb.close();
  }
  return state;
}

async function admissionsJsonChecks({ check }) {
  const { ConflictError } = require('../../server/db');
  const createJson = require('../../server/db/admissions/admissions-json');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-admissions-json-'));
  const file = path.join(tmp, 'admissions.json');
  try {
    const state = await adapterSemantics(check, 'json', () => createJson({ file }, { ConflictError }));
    await check('admissions (json): the file is written owner-only, read back after a restart, and numbering goes on', async () => {
      assert.ok(fs.existsSync(file));
      if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o077, 0);
      const again = await createJson({ file }, { ConflictError });
      try {
        assert.equal((await again.getRound(state.round.id)).version, 2);
        assert.equal(await again.nextApplicationNumber(state.numbered.id), `${state.numbered.code}-00022`);
      } finally {
        await again.close();
      }
      const fresh = path.join(tmp, 'never', 'admissions.json');
      const lazy = await createJson({ file: fresh }, { ConflictError });
      assert.equal(await lazy.getRound('ar_x'), null);
      await lazy.close();
      assert.ok(!fs.existsSync(fresh), 'nothing is written until something is saved');
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function admissionsPostgresChecks({ check }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_ADMISSIONS_DB_URL) return;
  const { ConflictError } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const createPg = require('../../server/db/admissions/admissions-postgres');
  const opts = loadConfig().database.postgres || {};
  const url = process.env.SCX_ADMISSIONS_DB_URL;
  await adapterSemantics(check, 'postgres', () => createPg({ url, ssl: opts.ssl, sslRejectUnauthorized: opts.sslRejectUnauthorized }, { ConflictError }));
}

async function admissionsUnitChecks({ check, root }) {
  const sm = require('../../server/lib/site-mode');
  const { createAdmissionsDb } = require('../../server/db/admissions');
  const gate = require('../../server/lib/admissions');

  await check('admissions: the system is off until the owner switches it on, needs the registry systems, and is off in demo mode with its key hidden', async () => {
    const { FEATURES } = require('../../server/lib/features');
    const f = FEATURES.find((x) => x.key === 'admissions');
    assert.ok(f);
    assert.equal(f.defaultOn, false);
    assert.equal(f.group, 'registry');
    assert.deepEqual(f.requires, ['academics', 'workflow', 'studentRecords']);
    assert.equal(f.name.th, 'รับสมัคร');
    assert.ok(sm.DEMO_FEATURES_OFF.includes('admissions'));
    assert.ok(sm.DEMO_HIDDEN_SECRETS.includes('SCX_ADMISSIONS_KEY'));
    const { isSecretName } = require('../../server/lib/settings');
    for (const name of ['SCX_ADMISSIONS_KEY', 'SCX_ADMISSIONS_DB_URL', 'SCX_ADMISSIONS_DB_TEST_URL']) assert.ok(isSecretName(name), name);
    const example = fs.readFileSync(path.join(root, '..', '.env.example'), 'utf8');
    for (const name of ['SCX_ADMISSIONS_KEY', 'SCX_ADMISSIONS_DB_URL', 'SCX_ADMISSIONS_JSON_FILE', 'SCX_ADMISSIONS_DB_TEST_URL']) assert.match(example, new RegExp(`^${name}=$`, 'm'), name);
    const source = fs.readFileSync(path.join(root, 'server', 'lib', 'demo-reset.js'), 'utf8');
    for (const name of ['SCX_ADMISSIONS_DB_URL', 'SCX_ADMISSIONS_DB_TEST_URL', 'SCX_ADMISSIONS_JSON_FILE', 'SCX_ADMISSIONS_KEY']) assert.ok(source.includes(`'${name}'`), `the demo child does not get ${name}`);
  });

  await check('admissions: five rights, three of them protected; no built-in role holds them by default and admins hold none', async () => {
    const P = require('../../server/lib/permissions');
    const mine = P.PERMISSIONS.filter((p) => p.key.startsWith('admissions.'));
    assert.deepEqual(mine.map((p) => p.key), ['admissions.manage', 'admissions.view', 'admissions.review', 'admissions.decide', 'admissions.enrol']);
    for (const p of mine) {
      assert.equal(p.feature, 'admissions', p.key);
      assert.ok(p.name.en && p.name.th, p.key);
    }
    assert.deepEqual(mine.filter((p) => p.protected).map((p) => p.key), ['admissions.view', 'admissions.decide', 'admissions.enrol']);
    for (const k of ['admissions.view', 'admissions.decide', 'admissions.enrol']) assert.ok(P.PROTECTED.has(k), k);
    for (const role of P.BUILT_IN_ROLES) assert.ok(!role.permissions.some((k) => k.startsWith('admissions.')), role.id);
    assert.ok(!P.BUILT_IN_ROLES.find((r) => r.id === 'admin').permissions.some((k) => k.startsWith('admissions.')));
    assert.ok(!P.ADMIN_GRANTS.some((k) => k.startsWith('admissions.')));
  });

  await check('admissions: start-up gives staff and teachers their rights once, gives admissions.decide to nobody and never touches admin roles', async () => {
    const { createDb } = require('../../server/db');
    const { createAccess } = require('../../server/lib/access');
    const P = require('../../server/lib/permissions');
    const M = require('../../server/lib/admissions/migrate');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-admissions-mig-'));
    const db = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root });
    try {
      if (!(await db.listRoles()).length) for (const r of P.defaultRoles({})) await db.createRole(r);
      let overrides = {};
      const audits = [];
      const settings = { audit: (e) => audits.push(e), get: () => overrides, getOverrides: () => overrides, saveOverrides: (o) => { overrides = o; } };
      const access = createAccess({});
      await access.reload(db);
      const quiet = { log() {}, warn(t) { throw new Error(t); } };
      await M.migrateAdmissionsAtStart({ db, settings, access, log: quiet });
      const roles = new Map((await db.listRoles()).map((r) => [r.id, r]));
      const holds = (id) => roles.get(id).permissions.filter((k) => k.startsWith('admissions.')).sort();
      assert.deepEqual(holds('staff'), ['admissions.enrol', 'admissions.manage', 'admissions.view']);
      assert.deepEqual(holds('teacher'), ['admissions.review']);
      for (const r of roles.values()) if (!['staff', 'teacher'].includes(r.id)) assert.deepEqual(holds(r.id), [], r.id);
      assert.ok(![...roles.values()].some((r) => r.permissions.includes('admissions.decide')));
      assert.deepEqual(overrides.admissionsSetup.handled, ['admissions.enrol', 'admissions.manage', 'admissions.review', 'admissions.view']);
      assert.ok(audits.some((a) => a.action === 'admissions_roles_granted'));
      await db.updateRole('teacher', { permissions: roles.get('teacher').permissions.filter((k) => k !== 'admissions.review') });
      const before = audits.length;
      await M.migrateAdmissionsAtStart({ db, settings, access, log: quiet });
      assert.ok(!(await db.listRoles()).find((r) => r.id === 'teacher').permissions.includes('admissions.review'), 'a right the owner took away is not given back');
      assert.equal(audits.length, before);
      const R = require('../../server/lib/registration/migrate');
      for (const k of ['admissions.manage', 'admissions.review']) assert.ok(R.later().has(k), `the registry start-up leaves ${k} alone`);
    } finally {
      await db.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    const source = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
    assert.ok(source.indexOf('await migrateRegistryAtStart(') < source.indexOf('await migrateAdmissionsAtStart('));
  });

  await check('admissions: while the system is off or not ready, start-up gives no role an admissions right and marks nothing done; once on, it gives them', async () => {
    const { createDb } = require('../../server/db');
    const { createAccess } = require('../../server/lib/access');
    const P = require('../../server/lib/permissions');
    const M = require('../../server/lib/admissions/migrate');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-admissions-off-'));
    const db = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root });
    try {
      if (!(await db.listRoles()).length) for (const r of P.defaultRoles({})) await db.createRole(r);
      let overrides = {};
      const audits = [];
      const settings = { audit: (e) => audits.push(e), get: () => overrides, getOverrides: () => overrides, saveOverrides: (o) => { overrides = o; } };
      const quiet = { log() {}, warn(t) { throw new Error(t); } };
      const none = async () => (await db.listRoles()).filter((r) => r.permissions.some((k) => k.startsWith('admissions.'))).map((r) => r.id);
      const offAccess = createAccess({}, { features: { on: (k) => k !== 'admissions' } });
      await offAccess.reload(db);
      assert.deepEqual(await M.migrateAdmissionsAtStart({ db, settings, access: offAccess, log: quiet }), { roles: [], off: true });
      const access = createAccess({});
      await access.reload(db);
      assert.deepEqual(await M.migrateAdmissionsAtStart({ db, settings, access, on: () => false, log: quiet }), { roles: [], off: true }, 'switched on but not ready');
      assert.deepEqual(await none(), []);
      assert.equal(overrides.admissionsSetup, undefined);
      assert.deepEqual(audits, []);
      const out = await M.migrateAdmissionsAtStart({ db, settings, access, on: () => true, log: quiet });
      assert.equal(out.roles.length, 2, JSON.stringify(out));
      assert.deepEqual((await none()).sort(), ['staff', 'teacher']);
    } finally {
      await db.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    const source = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
    assert.match(source, /await migrateAdmissionsAtStart\(\{ db, settings, access, on: \(\) => admissionsGate\.forCtx\(apiCtx\)\.on\(\) \}\)/);
  });

  await check('admissions: the admissions database is never the main or the demo database, and the demo one adds _demo', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-admissions-sep-'));
    try {
      const json = { root, database: { adapter: 'json', json: { file: path.join(tmp, 'db.json') } } };
      withEnv({ SCX_ADMISSIONS_JSON_FILE: undefined }, () => {
        assert.equal(sm.admissionsJsonFile('real', json), path.join(tmp, 'admissions.json'));
        assert.equal(sm.admissionsJsonFile('demo', json), path.join(tmp, 'demo', 'admissions_demo.json'));
        assert.ok(sm.assertAdmissionsSeparate(json, 'real'));
        assert.ok(sm.assertAdmissionsSeparate(json, 'demo'));
      });
      withEnv({ SCX_ADMISSIONS_JSON_FILE: path.join(tmp, 'db.json') }, () => assert.throws(() => sm.assertAdmissionsSeparate(json, 'real'), { code: 'admissions_db_same' }));
      withEnv({ SCX_ADMISSIONS_JSON_FILE: path.join(tmp, 'demo', 'db.json') }, () => assert.throws(() => sm.assertAdmissionsSeparate(json, 'real'), { code: 'admissions_db_same' }));
      await withEnv({ SCX_ADMISSIONS_JSON_FILE: path.join(tmp, 'db.json') }, () => assert.rejects(createAdmissionsDb(json, { mode: 'real' }), { code: 'admissions_db_same' }));
      const pg = { root, database: { adapter: 'postgres', postgres: {} } };
      const main = 'postgres://scx:pw@db.example:5432/scholaryx';
      withEnv({ SCX_DB_URL: main, SCX_DEMO_DB_URL: undefined, SCX_ADMISSIONS_DB_URL: 'postgres://scx:pw@db.example:5432/scholaryx_admissions' }, () => {
        assert.match(sm.admissionsDbUrl('demo'), /\/scholaryx_admissions_demo$/);
        assert.equal(sm.admissionsIdentity('demo', pg), 'postgres:db.example:5432/scholaryx_admissions_demo');
        assert.ok(sm.assertAdmissionsSeparate(pg, 'real'));
        assert.ok(sm.assertAdmissionsSeparate(pg, 'demo'));
      });
      for (const same of [main, 'postgres://other:pw@DB.example:5432/scholaryx', 'postgres://scx:pw@db.example:5432/scholaryx_demo']) {
        withEnv({ SCX_DB_URL: main, SCX_DEMO_DB_URL: undefined, SCX_ADMISSIONS_DB_URL: same }, () => assert.throws(() => sm.assertAdmissionsSeparate(pg, 'real'), { code: 'admissions_db_same' }, same));
      }
      await withEnv({ SCX_DB_URL: main, SCX_ADMISSIONS_DB_URL: undefined }, async () => {
        assert.equal(sm.admissionsIdentity('real', pg), '');
        assert.throws(() => sm.assertAdmissionsSeparate(pg, 'real'), { code: 'admissions_db_missing' });
        assert.equal(await createAdmissionsDb(pg, { mode: 'real' }), null, 'no address: ctx.admissionsDb stays null');
      });
      assert.equal(await createAdmissionsDb({ root, database: { adapter: './mine.js' } }, { mode: 'real' }), null);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await check('admissions: a test database for check:postgres must end in _admissions_test and differ from every other database', async () => {
    const { admissionsTestUrl } = require('../check-postgres');
    const base = { SCX_DB_TEST_URL: 'postgres://u@h:5432/scx_test', SCX_DB_URL: 'postgres://u@h:5432/scx' };
    assert.equal(admissionsTestUrl(base), '');
    assert.equal(admissionsTestUrl({ ...base, SCX_ADMISSIONS_DB_TEST_URL: 'postgres://u@h:5432/scx_admissions_test' }), 'postgres://u@h:5432/scx_admissions_test');
    assert.throws(() => admissionsTestUrl({ ...base, SCX_ADMISSIONS_DB_TEST_URL: 'postgres://u@h:5432/scx_test' }), /_admissions_test/);
    assert.throws(() => admissionsTestUrl({ ...base, SCX_ADMISSIONS_DB_TEST_URL: 'postgres://u@h:5432/scx_admissions' }), /_admissions_test/);
    for (const other of ['SCX_DB_TEST_URL', 'SCX_DB_URL', 'SCX_ADMISSIONS_DB_URL', 'SCX_RESTORE_TEST_DB_URL']) {
      assert.throws(() => admissionsTestUrl({ ...base, [other]: 'postgres://x@localhost:5432/a_admissions_test', SCX_ADMISSIONS_DB_TEST_URL: 'postgres://y@127.0.0.1/a_admissions_test' }), new RegExp(other));
    }
    const source = fs.readFileSync(path.join(root, 'scripts', 'check-postgres.js'), 'utf8');
    assert.match(source, /if \(require\.main === module\)/, 'loading the script starts nothing');
    assert.match(source, /env\.SCX_ADMISSIONS_DB_URL = admissionsUrl/);
  });

  await check('admissions: without a good SCX_ADMISSIONS_KEY, an open database or every method, admissions are not ready and every route is gone', async () => {
    const methods = require('../../server/db/admissions').REQUIRED_METHODS;
    const fullDb = Object.fromEntries(methods.map((m) => [m, async () => null]));
    const key = newKey();
    const ctxOf = ({ on = true, secret = key, db = fullDb } = {}) => ({ features: { on: (k) => on && k === 'admissions' }, settings: { secret: (n) => (n === 'SCX_ADMISSIONS_KEY' ? secret : '') }, admissionsDb: db });
    assert.equal(gate.gone(ctxOf()), false);
    assert.equal(gate.forCtx(ctxOf()).ready(), true);
    assert.equal(gate.gone(ctxOf({ on: false })), true, 'switched off');
    assert.equal(gate.gone(ctxOf({ secret: '' })), true, 'no key');
    assert.equal(gate.forCtx(ctxOf({ secret: '' })).keyState(), 'missing');
    assert.equal(gate.forCtx(ctxOf({ secret: 'short' })).keyState(), 'bad');
    assert.equal(gate.forCtx(ctxOf({ secret: Buffer.alloc(32, 7).toString('base64url') })).keyState(), 'sample', 'a made-up key is refused');
    assert.equal(gate.gone(ctxOf({ secret: Buffer.alloc(32, 7).toString('base64url') })), true);
    assert.equal(gate.gone(ctxOf({ db: null })), true, 'no admissions database');
    const partial = Object.fromEntries(Object.entries(fullDb).filter(([m]) => m !== 'saveApplication'));
    assert.equal(gate.gone(ctxOf({ db: partial })), true, 'a method missing');
    assert.equal(gate.forCtx(ctxOf({ db: partial })).db(), null);
    for (const p of ['/api/apply', '/api/apply/rounds', '/api/admissions', '/api/admissions/rounds/x/export.xlsx']) assert.ok(gate.isAdmissionsApi(p), p);
    for (const p of ['/api/applyx', '/api/admissionsx', '/api/admin/features', '/apply']) assert.ok(!gate.isAdmissionsApi(p), p);
    for (const p of PAGES) assert.ok(gate.isAdmissionsPage(p), p);
    for (const p of ['/applying', '/admissions', '/api/apply']) assert.ok(!gate.isAdmissionsPage(p), p);
    const router = fs.readFileSync(path.join(root, 'server', 'router.js'), 'utf8');
    const d = router.indexOf('async function dispatch(');
    const at = router.indexOf('admissionsGate.isAdmissionsApi(url.pathname) && admissionsGate.gone(ctx)');
    assert.ok(d > 0 && at > d, 'the router gate is in dispatch');
    assert.ok(at < router.indexOf('for (const r of routes)', d), 'before any route is matched');
    assert.ok(at < router.indexOf('ctx.auth.currentUser(req)', d), 'before anyone is signed in');
    const index = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
    const pageGate = index.indexOf('admissionsGate.isAdmissionsPage(pathname) && admissionsGate.gone(apiCtx)');
    assert.ok(pageGate > 0 && pageGate < index.indexOf('const page = PAGES[pathname]'), 'pages are gone before the page lookup and its sign-in');
    assert.match(index, /features\.ready\('admissions', \(\) => admissionsGate\.forCtx\(apiCtx\)\.ready\(\)\)/);
    assert.match(index, /features\.locked\('admissions'\) \? null : await openAdmissionsDb\(config, mode, liveSite\)/, 'not opened when locked off (demo mode)');
    assert.match(index, /opened\.push\(\(\) => admissionsDb\.close\(\)\)/);
    assert.match(index, /closeSiteParts\(\{[^}]*admissionsDb/, 'closed with the rest and on a switch of data set');
  });

  await check('admissions: personal fields and documents are sealed with SCX_ADMISSIONS_KEY and stored owner-only under uploads/admissions', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-admissions-seal-'));
    try {
      const key = newKey();
      const ctx = { features: { on: () => true }, settings: { secret: () => key }, admissionsDb: null, uploads: { dir: path.join(tmp, 'uploads') } };
      const x = gate.forCtx(ctx);
      const sealed = x.seal('Somchai Jaidee 0812345678');
      assert.ok(!Buffer.from(sealed, 'base64').toString('latin1').includes('Somchai'));
      assert.equal(x.open(sealed), 'Somchai Jaidee 0812345678');
      assert.notEqual(x.seal('same'), x.seal('same'), 'a fresh nonce each time');
      assert.deepEqual(x.openJson(x.sealJson({ phone: '0812345678' })), { phone: '0812345678' });
      const raw = Buffer.from(sealed, 'base64');
      raw[raw.length - 1] ^= 1;
      assert.throws(() => x.open(raw.toString('base64')));
      assert.throws(() => x.open(Buffer.from('plain text').toString('base64')), /not sealed/);
      const other = gate.forCtx({ ...ctx, settings: { secret: () => newKey() } });
      assert.throws(() => other.open(sealed), 'another key opens nothing');
      assert.equal(x.emailHash(' Some.One@Example.org '), x.emailHash('some.one@example.org'));
      assert.notEqual(x.emailHash('some.one@example.org'), other.emailHash('some.one@example.org'));
      assert.ok(!x.emailHash('some.one@example.org').includes('example'));
      const applicantId = `ac_${crypto.randomUUID()}`;
      const doc = Buffer.from('%PDF-1.4 transcript of Somchai');
      const f = await x.writeFile(applicantId, doc);
      assert.match(f.id, /^ad_[0-9a-f]{32}$/);
      assert.equal(f.size, doc.length);
      assert.equal(f.sha256, crypto.createHash('sha256').update(doc).digest('hex'));
      const where = path.join(tmp, 'uploads', 'admissions', applicantId, f.id);
      assert.equal(x.filePath(applicantId, f.id), where);
      const stored = fs.readFileSync(where);
      assert.ok(!stored.includes(Buffer.from('Somchai')));
      if (process.platform !== 'win32') {
        assert.equal(fs.statSync(where).mode & 0o077, 0);
        assert.equal(fs.statSync(path.dirname(where)).mode & 0o077, 0);
      }
      assert.deepEqual(await x.readFile(applicantId, f.id), doc);
      assert.throws(() => x.filePath('../../etc', f.id), /bad applicant id/);
      assert.throws(() => x.filePath(applicantId, '../passwd'), /bad file id/);
      assert.equal(await x.removeFile(applicantId, f.id), true);
      assert.equal(await x.removeFile(applicantId, f.id), false);
      const none = gate.forCtx({ ...ctx, settings: { secret: () => '' } });
      assert.throws(() => none.seal('x'), /key missing/);
      const vault = require('../../server/lib/vault');
      assert.equal(vault.openWithKey(key, vault.sealWithKey(key, Buffer.from('v'))).toString(), 'v');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await check('admissions: a backup also dumps the admissions database into admissions/, encrypted with the backup key, and keeps the newest', async () => {
    const { ConflictError } = require('../../server/db');
    const createJson = require('../../server/db/admissions/admissions-json');
    const { backupsWorld, fakeSpawn, fakeClient, KEY } = require('./backups');
    const A = require('../../server/lib/backups/admissions');
    const w = await backupsWorld(root, { env: { SCX_BACKUP_KEY: KEY } });
    const adb = await createJson({ file: path.join(w.tmp, 'admissions.json') }, { ConflictError });
    try {
      await adb.saveRound({ code: 'BK1' });
      const admin = await w.user('admin');
      const plain = await w.x.run({ by: w.ids.admin, user: admin });
      assert.equal(plain.ok, true);
      assert.ok(!fs.existsSync(path.join(w.dir, 'admissions')), 'no admissions database: nothing more is made');
      assert.ok(!w.audits.some((a) => /^backup_admissions_/.test(a.action)));
      w.ctx.admissionsDb = adb;
      w.state.now += 2000;
      const row = await w.x.run({ by: w.ids.admin, user: admin });
      assert.equal(row.ok, true);
      const stamp = row.id.replace(/^bk_/, '');
      const folder = path.join(w.dir, 'admissions');
      assert.deepEqual(fs.readdirSync(folder), [`scholaryx-admissions-${stamp}.json.enc`]);
      const stored = fs.readFileSync(path.join(folder, `scholaryx-admissions-${stamp}.json.enc`));
      assert.ok(!stored.includes(Buffer.from('BK1')), 'encrypted');
      if (process.platform !== 'win32') assert.equal(fs.statSync(folder).mode & 0o077, 0);
      assert.match(w.audits.filter((a) => a.action === 'backup_admissions_made').pop().name, new RegExp(`^admissions[/\\\\]scholaryx-admissions-${stamp}\\.json\\.enc size=\\d+$`));
      assert.ok(!w.x.records.list().some((r) => r.file.includes('admissions')), 'the main backup list is unchanged');
      for (let i = 0; i < 3; i += 1) fs.writeFileSync(path.join(folder, `scholaryx-admissions-2020010${i + 1}-010000.json`), '{}');
      const kept = await A.makeAdmissions({ backupsDir: w.dir, stamp: '20990101-000000', driver: { name: 'json' }, admissionsDb: adb, keep: 2 });
      assert.equal(kept.ok, true);
      assert.deepEqual(fs.readdirSync(folder).sort(), [`scholaryx-admissions-${stamp}.json.enc`, 'scholaryx-admissions-20990101-000000.json'].sort());
      assert.equal(A.sourceOf({ driver: { name: 'postgres' }, env: {} }), null, 'postgres without SCX_ADMISSIONS_DB_URL: no second dump');
    } finally {
      await adb.close();
    }

    const cli = require('../backup-postgres');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-admissions-cli-'));
    try {
      const audits = [];
      const settings = { audit: (e) => audits.push(e), get: () => ({}), getOverrides: () => ({}), saveOverrides() {}, privateDir: path.join(tmp, 'private') };
      const paths = { mode: 'real', privateDir: settings.privateDir, backups: path.join(tmp, 'backups'), uploads: path.join(tmp, 'uploads'), forms: path.join(tmp, 'forms') };
      fs.mkdirSync(paths.privateDir, { recursive: true });
      const spawn = fakeSpawn();
      const env = { SCX_DB_URL: 'postgres://scx:Main-pw-1@db.example:5432/scholaryx', SCX_ADMISSIONS_DB_URL: 'postgres://adm:Adm-pw-2@db.example:5432/scholaryx_admissions' };
      const lines = [];
      const row = await cli.backup({ config: { database: { adapter: 'postgres', postgres: {} } }, env, settings, paths, spawnImpl: spawn.spawnImpl, clientImpl: fakeClient().clientImpl, log: { log: (t) => lines.push(t) } });
      assert.equal(row.ok, true);
      assert.equal(spawn.calls.length, 2);
      assert.ok(spawn.calls[1].args.includes('--dbname=postgres://adm@db.example:5432/scholaryx_admissions') || spawn.calls[1].args.some((a) => a.startsWith('--dbname=') && a.includes('scholaryx_admissions')));
      assert.equal(spawn.calls[1].env.PGPASSWORD, 'Adm-pw-2');
      assert.ok(!spawn.calls[1].args.join(' ').includes('Adm-pw-2'));
      assert.deepEqual(fs.readdirSync(path.join(paths.backups, 'admissions')), [`scholaryx-admissions-${row.id.replace(/^bk_/, '')}.dump`]);
      assert.deepEqual(audits.map((a) => a.action), ['backup_made', 'backup_admissions_made']);
      assert.ok(!lines.join('\n').includes('Adm-pw-2'));
      const failing = fakeSpawn({ status: 1 });
      let n = 0;
      const mixed = (f, a, o) => (n++ === 0 ? spawn.spawnImpl(f, a, o) : failing.spawnImpl(f, a, o));
      audits.length = 0;
      await assert.rejects(cli.backup({ config: { database: { adapter: 'postgres', postgres: {} } }, env, settings, paths: { ...paths, backups: path.join(tmp, 'b2') }, spawnImpl: mixed, clientImpl: fakeClient().clientImpl, log: { log() {} } }), { code: 'dump_failed' });
      assert.deepEqual(audits.map((a) => a.action), ['backup_made', 'backup_admissions_failed'], 'the main backup is kept and the failure is written down');
      assert.ok(!fs.readdirSync(path.join(tmp, 'b2', 'admissions')).length, 'no half-made dump is left');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

async function admissionsHttpChecks({ check, root }) {
  const gone = async (s, label) => {
    await s.signIn('admin', ADMIN);
    await s.signIn('student', STUDENT);
    for (const as of [null, 'student', 'admin']) {
      for (const [method, url] of ROUTES) {
        const r = await s.call(method, url, { as, body: method === 'GET' || method === 'DELETE' ? undefined : { email: 'someone@example.org' } });
        assert.equal(r.status, 404, `${label}: ${as || 'anonymous'} ${method} ${url} → ${r.status} ${JSON.stringify(r.data).slice(0, 200)}`);
        assert.equal(r.data.error, 'not_found', `${method} ${url}`);
      }
      for (const page of PAGES) assert.equal((await s.call('GET', page, { as })).status, 404, `${label}: ${as || 'anonymous'} page ${page}`);
    }
  };
  const admissionsState = async (s) => {
    await s.signIn('admin', ADMIN);
    const r = await s.call('GET', '/api/admin/features', { as: 'admin' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data.features.find((f) => f.key === 'admissions');
  };

  await check('admissions (server): switched on with its key and its own database, the system is ready and nothing is written before it is used', async () => {
    const s = await startAdmissionsServer(root);
    try {
      const f = await admissionsState(s);
      assert.equal(f.on, true);
      assert.equal(f.needsSetup, false);
      assert.equal(f.defaultOn, false);
      assert.ok(!fs.existsSync(s.admissionsFile), 'the admissions file is made on its first write');
      assert.ok(!/admissions\] the admissions database is not open/.test(s.log()));
    } finally {
      await s.stop();
    }
  });

  await check('admissions (server): switched off, every /api/apply and /api/admissions route and every page answers 404 before any sign-in check', async () => {
    const s = await startAdmissionsServer(root, { features: { admissions: false } });
    try {
      assert.equal((await admissionsState(s)).on, false);
      await gone(s, 'off');
    } finally {
      await s.stop();
    }
  });

  await check('admissions (server): switched off, staff and teacher roles get no admissions right; switching it on gives them once', async () => {
    const s = await startAdmissionsServer(root, { features: { admissions: false } });
    try {
      await s.signIn('admin', ADMIN);
      const granted = async () => (await s.call('GET', '/api/admin/audit', { as: 'admin' })).data.entries.filter((e) => e.action === 'admissions_roles_granted');
      const held = async (id) => (await s.call('GET', '/api/admin/roles', { as: 'admin' })).data.roles.find((r) => r.id === id).permissions.filter((k) => k.startsWith('admissions.')).sort();
      assert.deepEqual(await granted(), [], 'nothing given while off');
      const on = await s.call('POST', '/api/admin/features', { as: 'admin', body: { changes: { admissions: true }, password: ADMIN.password } });
      assert.equal(on.status, 200, JSON.stringify(on.data).slice(0, 300));
      assert.equal(on.data.features.find((f) => f.key === 'admissions').on, true);
      assert.equal((await granted()).length, 1);
      assert.deepEqual(await held('staff'), ['admissions.enrol', 'admissions.manage', 'admissions.view']);
      assert.deepEqual(await held('teacher'), ['admissions.review']);
      assert.equal((await s.call('POST', '/api/admin/features', { as: 'admin', body: { changes: { admissions: false }, password: ADMIN.password } })).status, 200);
      assert.equal((await s.call('POST', '/api/admin/features', { as: 'admin', body: { changes: { admissions: true }, password: ADMIN.password } })).status, 200);
      assert.equal((await granted()).length, 1, 'given once');
    } finally {
      await s.stop();
    }
  });

  await check('admissions (server): without SCX_ADMISSIONS_KEY the system needs setup and every route is 404', async () => {
    const s = await startAdmissionsServer(root, { key: '' });
    try {
      const f = await admissionsState(s);
      assert.equal(f.needsSetup, true);
      await gone(s, 'no key');
    } finally {
      await s.stop();
    }
  });

  await check('admissions (server): an admissions file that is the main database is refused at start; the site still starts and admissions stay off', async () => {
    let s = null;
    try {
      const tmpDb = path.join(os.tmpdir(), `scx-admissions-same-${crypto.randomBytes(4).toString('hex')}.json`);
      s = await startAdmissionsServer(root, { env: { SCX_JSON_FILE: tmpDb, SCX_ADMISSIONS_JSON_FILE: tmpDb } });
      assert.match(s.log(), /admissions\] the admissions database is not open \(admissions_db_same\)/);
      assert.equal((await admissionsState(s)).needsSetup, true);
      await gone(s, 'same database');
      fs.rmSync(tmpDb, { force: true });
    } finally {
      if (s) await s.stop();
    }
  });
}

module.exports = { admissionsUnitChecks, admissionsJsonChecks, admissionsPostgresChecks, admissionsHttpChecks, adapterSemantics, ROUTES, PAGES };
