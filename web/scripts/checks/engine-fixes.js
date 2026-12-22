'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { world } = require('./records');

const quietLog = { log() {}, warn() {}, error() {} };
const mailbox = (list) => new Proxy({}, { get: (_, kind) => (typeof kind === 'string' ? (...a) => list.push({ kind, to: a[0] && a[0].id }) : undefined) });

async function engineFixChecks({ check, root }) {
  const { createEngine } = require('../../server/lib/workflow/engine');
  const { defineType } = require('../../server/lib/workflow/types');
  const { HttpError } = require('../../server/lib/http');
  const grants = require('../../server/lib/grants');
  const w = await world(root);
  const { db, access, units, ids, settings } = w;
  const features = { on: () => true };
  let n = 0;
  async function person(label, roles, home) {
    n += 1;
    const id = `ef${n}${crypto.randomBytes(3).toString('hex')}`;
    const made = await db.createUser({ studentId: id, email: `${id}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: home, roles });
    await access.reload(db);
    return made.id;
  }
  const user = (id) => db.findUserById(id);
  const step = (id, extra = {}) => ({ id, name: { en: `Step ${id}`, th: `ขั้น ${id}` }, approvers: [{ kind: 'context', key: 'who' }], mode: 'any', slaHours: 0, ...extra });
  function engineWith(defs) {
    const types = new Map();
    for (const [type, def] of Object.entries(defs)) defineType(types, type, { feature: 'workflow', name: { en: type, th: type }, ...def });
    const mails = [];
    const engine = createEngine({ db, access, settings, mail: mailbox(mails), types, features: () => features, log: quietLog });
    return { engine, mails, types };
  }
  const approve = async (engine, caseId, who, opts = {}) => {
    const c = await db.getCase(caseId);
    return engine.decide(caseId, await user(who), { action: 'approve', version: c.version }, { prove: async () => {}, ...opts });
  };

  await check('engine fixes: a protected-right confirmation always asks for the password, whatever a saved flow or an open case says, and the editor shows it is fixed', async () => {
    const engine = w.engine;
    const admin = await user(ids.admin);
    const soft = grants.STEPS.map((s) => ({ ...s, requireProof: false }));
    const saved = await engine.saveFlow(grants.TYPE, soft, admin);
    assert.ok(saved.steps.every((s) => s.requireProof === true), 'the saved steps keep the password step');
    assert.ok((await db.getWorkflowFlow(grants.TYPE)).steps.every((s) => s.requireProof === true), 'and are stored with it');
    const listed = (await engine.typeList()).find((t) => t.type === grants.TYPE);
    assert.equal(listed.forceProof, true, 'the editor API says the password step is fixed');
    assert.ok(listed.steps.every((s) => s.requireProof === true));
    assert.equal((await engine.typeList()).find((t) => t.type === 'docgen.certificate').forceProof, false, 'other kinds stay free to choose');

    const asked = async () => {
      const home = units.dept.id;
      const to = await person('Grant Receiver', [{ roleId: 'registrar', scopeUnitId: home }], home);
      const caseId = `wf_grfix${crypto.randomBytes(6).toString('base64url')}`;
      const entries = [{ roleId: 'registrar', scopeUnitId: home, rights: ['records.view'], caseId }];
      await db.updateUser(to, { withheld: entries });
      await access.reload(db);
      const opened = await grants.ctxOf(db).askFor(await user(to), to, entries);
      return { c: await db.getCase(opened.id), to };
    };
    const mustProve = async (caseId) => {
      let proved = 0;
      const c = await db.getCase(caseId);
      await assert.rejects(engine.decide(caseId, await user(ids.registrar), { action: 'approve', version: c.version }, { prove: async () => { proved += 1; throw new HttpError(403, 'proof_needed'); } }), (e) => e.code === 'proof_needed');
      assert.equal(proved, 1);
      const view = await engine.view(caseId, await user(ids.registrar));
      assert.equal(view.can.requireProof, true, 'the inbox asks for the password');
      assert.ok(view.steps.every((s) => s.requireProof === true));
      const inbox = await engine.inbox(await user(ids.registrar), { type: grants.TYPE });
      assert.ok(inbox.items.filter((i) => i.id === caseId).every((i) => i.step.requireProof === true));
      await assert.rejects(engine.bulk(await user(ids.registrar), [{ id: caseId, version: c.version }], { prove: async () => { throw new HttpError(403, 'proof_needed'); } }), (e) => e.code === 'proof_needed');
    };
    const fresh = await asked();
    assert.ok(fresh.c.steps[0].assignees.includes(ids.registrar), 'the registrar is asked');
    await mustProve(fresh.c.id);
    const old = await asked();
    const stored = await db.getCase(old.c.id);
    await db.updateCase(stored.id, { steps: stored.steps.map((s) => ({ ...s, requireProof: false })) }, { expectedUpdatedAt: stored.updatedAt });
    await mustProve(old.c.id);
    const done = await approve(engine, old.c.id, ids.registrar);
    assert.equal(done.status, 'approved', 'with the password it goes through');

    await engine.saveFlow(grants.TYPE, [{ ...soft[0], approvers: [{ kind: 'role', roleId: 'admin', scope: 'case' }, { kind: 'permission', permission: 'workflow.manage' }], mode: 'any', escalateTo: { kind: 'role', roleId: 'admin' } }], admin);
    const loose = await asked();
    assert.ok(!loose.c.steps[0].assignees.includes(ids.admin), 'a flow naming admins does not ask the admin');
    for (const id of loose.c.steps[0].assignees) assert.equal(await grants.ctxOf(db).eligible(loose.c, await user(id)), true, 'a flow naming admins asks nobody who does not hold the right');
    await assert.rejects(approve(engine, loose.c.id, ids.admin), (e) => e.code === 'not_your_step' || e.status === 404);
    await engine.saveFlow(grants.TYPE, null, admin);
  });

  await check('engine fixes: when an approver of an "all" step loses the right after another approved, the step is marked stuck, managers are told, and nothing is approved by itself', async () => {
    const a = await person('All A', [], units.dept.id);
    const b = await person('All B', [], units.dept.id);
    const allowed = new Set([a, b]);
    const eligible = async (c, u) => allowed.has(u.id);
    for (const routed of [true, false]) {
      allowed.add(b);
      const { engine, mails } = engineWith({ 'check.allmode': { defaultSteps: [step('both', { mode: 'all' })], eligible, ...(routed ? { currentUnit: (c) => c.unitId } : {}) } });
      const c = await engine.start({ type: 'check.allmode', subjectUserId: ids.student, createdBy: ids.student, unitId: units.dept.id, payload: { routed }, context: { who: [a, b] } });
      assert.deepEqual(c.steps[0].assignees.sort(), [a, b].sort());
      await approve(engine, c.id, a);
      allowed.delete(b);
      mails.length = 0;
      if (routed) await engine.refresh(c.id);
      else await engine.runSla();
      const after = await db.getCase(c.id);
      assert.equal(after.status, 'pending', `never approved by itself (${routed ? 'routed' : 'sla'})`);
      assert.equal(after.steps[0].status, 'active');
      const view = await engine.view(c.id, await user(ids.admin));
      assert.equal(view.steps[0].stuck, true, `the step shows as stuck (${routed ? 'routed' : 'sla'})`);
      assert.ok(mails.some((m) => m.kind === 'caseStuck' && m.to === ids.admin), `managers are told (${routed ? 'routed' : 'sla'})`);
      const since = Date.now() - 60e3;
      assert.ok((await engine.notificationsFor(await user(ids.admin), since)).some((x) => x.kind === 'case_stuck' && x.caseId === c.id), 'the bell shows it');
      mails.length = 0;
      if (routed) await engine.refresh(c.id);
      else await engine.runSla();
      assert.equal(mails.filter((m) => m.kind === 'caseStuck').length, 0, 'told once');
      await assert.rejects(approve(engine, c.id, a), (e) => e.status === 409 || e.status === 403);
      allowed.add(b);
      if (routed) await engine.refresh(c.id);
      else await engine.runSla();
      const back = await engine.view(c.id, await user(ids.admin));
      assert.equal(back.steps[0].stuck, false, 'a holder again takes the step back');
      assert.equal((await approve(engine, c.id, b)).status, 'approved');
    }
  });

  await check('engine fixes: a title or a note cut at its limit never leaves half of an emoji behind', async () => {
    const lone = /[�-�](?![�-�])|(?<![�-�])[�-�]/;
    const r = await person('Emoji Approver', [], units.dept.id);
    const { engine } = engineWith({ 'check.emoji': { defaultSteps: [step('one')] } });
    const title = 'a'.repeat(199) + '😀';
    const c = await engine.start({ type: 'check.emoji', subjectUserId: ids.student, createdBy: ids.student, unitId: units.dept.id, title: { en: title, th: title }, payload: {}, context: { who: [r] } });
    for (const lang of ['en', 'th']) {
      assert.ok(!lone.test(c.title[lang]), 'no broken character in the title');
      assert.equal(c.title[lang], 'a'.repeat(199) + '😀', 'a title of exactly 200 characters stays whole');
    }
    const long = 'a'.repeat(999) + '😀';
    const done = await engine.decide(c.id, await user(r), { action: 'reject', note: long + 'tail', version: c.version }, { prove: async () => {} });
    const kept = done.history.find((h) => h.action === 'reject').note;
    assert.ok(!lone.test(kept), 'no broken character in the note');
    assert.equal(kept, long, 'a note of exactly 1000 characters stays whole');
    const cut = 'a'.repeat(999) + '😀😁';
    const second = await engine.start({ type: 'check.emoji', subjectUserId: ids.student, createdBy: ids.student, unitId: units.dept.id, title: { en: 'x'.repeat(199) + '😀😁' }, payload: {}, context: { who: [r] } });
    assert.equal(second.title.en, 'x'.repeat(199) + '😀');
    const ended = await engine.decide(second.id, await user(r), { action: 'reject', note: cut, version: second.version }, { prove: async () => {} });
    assert.equal(ended.history.find((h) => h.action === 'reject').note, 'a'.repeat(999) + '😀');
  });

  await check('engine fixes: the notifications poll looks up nobody for old waiting cases and still checks the right of the new ones', async () => {
    const r = await person('Poll Approver', [], units.dept.id);
    const allowed = new Set([r]);
    const raw = w.raw;
    const { engine } = engineWith({
      'check.poll': {
        defaultSteps: [step('one')],
        eligible: async (c, u) => Boolean(await db.findUserById(c.subjectUserId)) && allowed.has(u.id),
      },
    });
    const subjects = [ids.student, ids.student2];
    for (let i = 0; i < 30; i += 1) await engine.start({ type: 'check.poll', subjectUserId: subjects[i % 2], createdBy: subjects[i % 2], unitId: units.dept.id, payload: { i }, context: { who: [r] } });
    const was = raw.findUserById;
    let lookups = 0;
    raw.findUserById = function counted(...args) {
      lookups += 1;
      return was.apply(this, args);
    };
    try {
      const me = await user(r);
      lookups = 0;
      const none = await engine.notificationsFor(me, Date.now() + 1000);
      assert.equal(none.length, 0);
      assert.ok(lookups <= 2, `old cases cost no lookups (${lookups})`);
      const all = await engine.notificationsFor(me, 0);
      assert.equal(all.filter((x) => x.kind === 'case_task').length, 30);
      allowed.delete(r);
      assert.equal((await engine.notificationsFor(me, 0)).filter((x) => x.kind === 'case_task').length, 0, 'the right is still checked');
      assert.equal((await engine.summary(me)).waiting, 0);
    } finally {
      raw.findUserById = was;
    }
  });

  await check('engine fixes: a pause on the student or the requester makes an approved document wait without counting tries; it is issued by itself when the pause ends, after a restart too; other errors still count', async () => {
    let held = true;
    let other = 0;
    const pausedUntil = new Date(Date.now() + 3600e3).toISOString();
    const hold = () => {
      const err = new HttpError(403, 'protected_hold');
      err.detail = pausedUntil;
      throw err;
    };
    const defs = {
      'check.effect': { defaultSteps: [step('one')], onDecided: async (c) => { if (c.status === 'approved' && held) hold(); } },
      'check.broken': { defaultSteps: [step('one')], onDecided: async (c) => { if (c.status === 'approved') { other += 1; throw new Error('boom'); } } },
    };
    const first = engineWith(defs);
    const r = await person('Effect Approver', [], units.dept.id);
    const waits = await first.engine.start({ type: 'check.effect', subjectUserId: ids.student, createdBy: ids.student, unitId: units.dept.id, payload: { x: 1 }, context: { who: [r] } });
    const breaks = await first.engine.start({ type: 'check.broken', subjectUserId: ids.student, createdBy: ids.student, unitId: units.dept.id, payload: { x: 2 }, context: { who: [r] } });
    await approve(first.engine, waits.id, r);
    await approve(first.engine, breaks.id, r);
    for (let i = 0; i < 12; i += 1) await first.engine.runEffects();
    const state = first.engine.effectOf(await db.getCase(waits.id));
    assert.notEqual(state.state, 'stuck', 'a pause never makes it stuck');
    assert.equal(state.attempts, 0, 'and counts no try');
    assert.equal(state.state, 'waiting');
    assert.ok(Date.parse(state.until) > Date.now(), 'it says until when');
    const history = (await db.getCase(waits.id)).history.filter((h) => h.action === 'effect');
    assert.ok(history.length <= 2, `the waiting is written once, not on every round (${history.length})`);
    assert.equal(first.mails.filter((m) => m.kind === 'caseEffectStuck' && m.to === ids.admin).length, 1, 'only the broken one is reported');
    assert.equal(first.engine.effectOf(await db.getCase(breaks.id)).state, 'stuck', 'other errors still count and stop');
    assert.equal(other, 8);
    held = false;
    const restarted = engineWith(defs);
    await restarted.engine.runEffects();
    assert.equal(restarted.engine.effectOf(await db.getCase(waits.id)).state, 'done', 'issued by itself when the pause ends, after a restart');

    const docgen = require('../../server/lib/docgen');
    require('../../server/lib/records/docgen');
    const src = docgen.SOURCES.get('record.faculty');
    const ctx = (viewer) => ({ lang: 'en', db, access, settings: { get: () => ({}) }, viewer, preview: false });
    const student = await user(ids.student);
    const registrar = await user(ids.registrar);
    await src.resolve(student, ctx(registrar));
    try {
      access.useHolds((u) => (u && u.id === ids.registrar ? Date.now() + 3600e3 : 0));
      await assert.rejects(src.resolve(student, ctx(registrar)), (e) => e.code === 'protected_hold', 'a paused requester waits');
      access.useHolds((u) => (u && u.id === ids.student ? Date.now() + 3600e3 : 0));
      await assert.rejects(src.resolve(student, ctx(registrar)), (e) => e.code === 'protected_hold', 'a paused student waits');
      access.useHolds(() => 0);
      await assert.rejects(src.resolve(student, ctx(await user(ids.teacher2))), (e) => e.code === 'docgen_record_hidden', 'no right is still no right');
    } finally {
      access.useHolds(() => 0);
    }
  });

  await check('engine fixes: the start-up step backs up before it touches roles or held-back rights, and changes nothing when the backup fails', async () => {
    const { createDb } = require('../../server/db');
    const { createAccess } = require('../../server/lib/access');
    const P = require('../../server/lib/permissions');
    const { migrateRecordsAtStart } = require('../../server/lib/records/migrate');
    const store = require('../../server/lib/records/store');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-engine-fixes-'));
    const file = path.join(tmp, 'db.json');
    const backupWas = process.env.SCX_BACKUP_DIR;
    try {
      const seeded = await createDb({ adapter: 'json', json: { file, seed: require('../lib/fixtures').SAMPLE_SEED } }, { root });
      if (!(await seeded.listRoles()).length) for (const r of P.defaultRoles({})) await seeded.createRole(r);
      const plain = P.BUILT_IN_ROLES.find((r) => r.id === 'registrar').permissions.filter((k) => !k.startsWith('records.'));
      await seeded.updateRole('registrar', { permissions: plain });
      const { newUnitId } = require('../../server/lib/org');
      let top = (await seeded.listOrgUnits()).find((u) => u.kind === 'university' && !u.parentId);
      if (!top) top = await seeded.createOrgUnit({ id: newUnitId(), kind: 'university', parentId: null, code: 'university', name: { en: 'U', th: 'U' }, subtype: '', siteCode: '', active: true, sort: 0 });
      const both = await seeded.createUser({ studentId: 'ef-admin-reg', email: 'ef-admin-reg@example.org', name: 'Admin Registrar', faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: top.id, roles: [{ roleId: 'admin', scopeUnitId: top.id }, { roleId: 'registrar', scopeUnitId: top.id }] });
      if (typeof seeded.close === 'function') await seeded.close();
      const db2 = await createDb({ adapter: 'json', json: { file } }, { root });
      assert.equal(Boolean(db2.createdFromSeed), false);
      let overrides = {};
      const settings2 = { audit() {}, get: () => overrides, getOverrides: () => JSON.parse(JSON.stringify(overrides)), saveOverrides: (o) => { overrides = o; } };
      const access2 = createAccess({});
      await access2.reload(db2);
      const engine2 = createEngine({ db: db2, access: access2, settings: settings2, log: quietLog });
      grants.attach({ db: db2, settings: settings2, access: access2, workflow: engine2 });
      const records = { shapeOf: store.shapeOf, initialValues: store.initialValues };
      const snapshot = async () => JSON.stringify([(await db2.listRoles()).map((r) => [r.id, r.permissions]), (await db2.findUserById(both.id)).withheld || null, await db2.listCases({ limit: 50 })]);
      const before = await snapshot();
      const blocker = path.join(tmp, 'not-a-folder');
      fs.writeFileSync(blocker, 'x');
      process.env.SCX_BACKUP_DIR = path.join(blocker, 'backups');
      await migrateRecordsAtStart({ db: db2, config: { root }, settings: settings2, access: access2, records, jsonFile: file, backup: true, log: quietLog });
      assert.equal(await snapshot(), before, 'nothing changed without a backup');
      assert.notEqual((overrides.recordsSetup || {}).roles, true, 'and it runs again at the next start');
      const dir = path.join(tmp, 'backups');
      process.env.SCX_BACKUP_DIR = dir;
      await migrateRecordsAtStart({ db: db2, config: { root }, settings: settings2, access: access2, records, jsonFile: file, backup: true, log: quietLog });
      assert.ok((await db2.listRoles()).find((r) => r.id === 'registrar').permissions.includes('records.view'), 'with a backup the rights are given');
      const copies = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
      assert.equal(copies.length, 1, 'one backup');
      const copy = JSON.parse(fs.readFileSync(path.join(dir, copies[0]), 'utf8'));
      assert.deepEqual(copy.roles.find((r) => r.id === 'registrar').permissions.filter((k) => k.startsWith('records.')), [], 'the backup is from before the change');
      assert.ok(!(copy.users.find((u) => u.id === both.id).withheld || []).length, 'before the rights were held back too');
      if (typeof db2.close === 'function') await db2.close();
    } finally {
      if (backupWas === undefined) delete process.env.SCX_BACKUP_DIR;
      else process.env.SCX_BACKUP_DIR = backupWas;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await check('engine fixes: a case reference is never given twice: the database refuses a taken one and a new case draws again', async () => {
    const r = await person('Reference Approver', [], units.dept.id);
    const { engine } = engineWith({ 'check.reference': { defaultSteps: [step('one')] } });
    const first = await engine.start({ type: 'check.reference', subjectUserId: ids.student, createdBy: ids.student, unitId: units.dept.id, payload: { n: 1 }, context: { who: [r] } });
    const twin = { ...first, id: `wf_reftwin${crypto.randomBytes(6).toString('base64url')}` };
    await assert.rejects(db.createCase(twin), (err) => err.code === 'SCX_CONFLICT' && err.field === 'reference');
    const original = db.createCase;
    const tried = [];
    db.createCase = async function createCase(c) {
      tried.push(c.reference);
      return original.call(this, tried.length < 3 ? { ...c, reference: first.reference } : c);
    };
    let second;
    try {
      second = await engine.start({ type: 'check.reference', subjectUserId: ids.student, createdBy: ids.student, unitId: units.dept.id, payload: { n: 2 }, context: { who: [r] } });
    } finally {
      db.createCase = original;
    }
    assert.equal(tried.length, 3, tried.join(', '));
    assert.equal(new Set(tried).size, 3, 'each try draws a new reference');
    assert.notEqual(second.reference, first.reference);
    assert.match(second.reference, /^WF-[0-9A-F]{8}$/);
    assert.equal((await db.getCase(second.id)).reference, second.reference);
  });
}

async function vaultFixChecks({ check, root }) {
  const { startServer, send } = require('./fuzz-server');
  const { testPort } = require('../lib/ports');
  const vault = require('../../server/lib/vault');
  let site = null;
  const cookies = new Map();
  const request = async (who, method, url, body) => {
    const res = await send(site.port, { method, path: url, body, timeout: 30000, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cookies.has(who) ? { Cookie: cookies.get(who) } : {}) } });
    for (const line of [].concat(res.headers['set-cookie'] || [])) if (line.startsWith('scx_sid=')) cookies.set(who, line.split(';')[0]);
    return res;
  };
  const signIn = async () => {
    cookies.clear();
    const res = await request('student', 'POST', '/api/auth/login', { identifier: '64000001', password: 'scholaryx-demo' });
    assert.equal(res.status, 200, res.text);
  };
  const secretsFile = () => path.join(site.dirs.private, 'secrets.env');
  const keyLine = () => (fs.readFileSync(secretsFile(), 'utf8').split(/\r?\n/).find((l) => l.startsWith('SCX_RECORDS_KEY=')) || '');
  const setKey = (value) => {
    const lines = fs.readFileSync(secretsFile(), 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('SCX_RECORDS_KEY='));
    if (value) lines.push(`SCX_RECORDS_KEY=${value}`);
    fs.writeFileSync(secretsFile(), `${lines.join('\n')}\n`);
  };
  const write = () => request('student', 'POST', '/api/records/me/consent', { given: true });
  const restart = async () => {
    await site.halt();
    await site.restart();
    await signIn();
  };

  await check('vault fix: a start after a restore without the records key never makes a new one while sealed records exist; a wrong key refuses record writes with a clear message; the right key brings them back; the rest of the site works', async () => {
    const port = await testPort(3977, 'vault fix');
    site = await startServer({ root, port, env: { SCX_BACKUP_DIR: path.join(os.tmpdir(), `scx-vault-fix-backups-${process.pid}`) } });
    try {
      const line = keyLine();
      assert.ok(line, 'a new installation with no records gets its key');
      const right = line.slice('SCX_RECORDS_KEY='.length).replace(/^"|"$/g, '');
      await signIn();
      const ok = await write();
      assert.equal(ok.status, 200, ok.text);
      await site.halt();
      const data = JSON.parse(fs.readFileSync(site.dirs.db, 'utf8'));
      assert.ok((data.studentRecords || []).some((r) => r.sealed), 'a sealed record exists');
      setKey('');
      let from = site.logPos();
      await site.restart();
      await signIn();
      assert.equal(keyLine(), '', 'no new key is made');
      assert.match(site.logSince(from), /SCX_RECORDS_KEY/, 'the log tells the operator');
      const missing = await write();
      assert.equal(missing.status, 503, missing.text);
      assert.equal((await request('student', 'GET', '/api/me')).status, 200, 'the rest of the site works');
      setKey(crypto.randomBytes(32).toString('base64url'));
      from = site.logPos();
      await restart();
      const wrong = await write();
      assert.equal(wrong.status, 503, wrong.text);
      assert.equal(wrong.data.error, 'records_key_mismatch');
      assert.match(site.logSince(from), /SCX_RECORDS_KEY/);
      assert.equal((await request('student', 'GET', '/api/me')).status, 200);
      setKey(right);
      await restart();
      const back = await write();
      assert.equal(back.status, 200, back.text);
      await site.halt();
      const kept = JSON.parse(fs.readFileSync(site.dirs.db, 'utf8'));
      const check = (kept.vaultChecks || []).find((x) => x.name === 'records');
      assert.ok(check && check.check, 'a check value is kept with the data');
      assert.ok(!check.check.includes(right) && !JSON.stringify(kept).includes(right), 'the key is not in the data');
    } finally {
      await site.stop();
      fs.rmSync(path.join(os.tmpdir(), `scx-vault-fix-backups-${process.pid}`), { recursive: true, force: true });
    }
  });

  await check('vault fix: the check value is salted and slow, so it never helps to find the key', async () => {
    assert.equal(typeof vault.checkValue, 'function');
    const key = crypto.randomBytes(32).toString('base64url');
    const a = vault.checkValue(key);
    const b = vault.checkValue(key);
    assert.notEqual(a, b, 'a fresh salt each time');
    assert.ok(vault.checkMatches(key, a) && vault.checkMatches(key, b));
    assert.equal(vault.checkMatches(crypto.randomBytes(32).toString('base64url'), a), false);
    const fast = [crypto.createHmac('sha256', Buffer.from(key, 'base64url')).update('records').digest('base64url'), crypto.createHash('sha256').update(key).digest('base64url')];
    for (const f of fast) assert.ok(!a.includes(f));
  });
}

module.exports = { engineFixChecks, vaultFixChecks };
