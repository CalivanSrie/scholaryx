'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { world, refused } = require('./request-approvals');
const { makeWebp } = require('../lib/test-files');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');
const { confirmGrants } = require('../lib/grant-keeper');

const TYPE = 'record.photo';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const step = (id, approvers, extra = {}) => ({
  id, name: { en: `Step ${id}`, th: `ขั้น ${id}` }, approvers, mode: 'any', parallel: false, slaHours: 0, escalateTo: null, requireProof: false, ...extra,
});
const byRole = (roleId) => ({ kind: 'role', roleId });

function holdNext(target, method) {
  const original = target[method];
  let release;
  let arrived;
  const held = new Promise((resolve) => { release = resolve; });
  const reached = new Promise((resolve) => { arrived = resolve; });
  target[method] = async function held_(...args) {
    target[method] = original;
    arrived();
    await held;
    return original.apply(this, args);
  };
  return {
    reached: Promise.race([reached, pause(5000).then(() => assert.fail(`${method} was never reached`))]),
    release() {
      target[method] = original;
      release();
    },
  };
}

function failNext(target, method) {
  const original = target[method];
  target[method] = async () => {
    target[method] = original;
    throw Object.assign(new Error('boom'), { code: 'boom' });
  };
  return () => { target[method] = original; };
}

async function guardUnitChecks({ check, w }) {
  const RP = require('../../server/lib/record-photos');
  const workflow = require('../../server/lib/workflow');
  const { createFileStore } = require('../../server/lib/uploads');
  const { db, access, engine, units } = w;
  RP.registerType(workflow);
  const uploads = createFileStore(path.join(w.tmp, 'uploads'));
  const switches = { studentRecords: true, workflow: true };
  const locked = new Set();
  const flow = RP.attach({
    ...w.ctx, uploads, features: { on: (key) => switches[key] !== false }, demoGuard: { isProtected: (u) => Boolean(u) && locked.has(u.id) },
  });
  await db.createRole({ id: 'pg_approver', name: { en: 'Approver', th: 'ผู้อนุมัติ' }, permissions: ['records.approve'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  const person = async (name, roles, home = units.dept.id) => {
    const id = `pg${crypto.randomBytes(4).toString('hex')}`;
    const u = await db.createUser({ studentId: id, email: `${id}@example.org`, name, faculty: '', passwordHash: 'x', role: 'student', orgUnitId: home, roles });
    await require('../lib/grant-keeper').confirmHolders(db, u.id);
    return db.findUserById(u.id);
  };
  const newStudent = () => person('Photo Student', [{ roleId: 'student', scopeUnitId: units.dept.id }]);
  const approverRoles = [{ roleId: 'pg_approver', scopeUnitId: units.fac.id }];
  const first = await person('Approver One', approverRoles, units.fac.id);
  const second = await person('Approver Two', approverRoles, units.fac.id);
  await access.reload(db);

  const photo = await makeWebp(600, 800);
  const square = await makeWebp(128, 128);
  const fresh = (u) => db.findUserById(u.id);
  const submit = async (s) => flow.submit(await fresh(s), Buffer.concat([photo, square]), '0,0,600');
  const decide = async (view, user, action = 'approve', note = '') => {
    const c = await db.getCase(view.caseId);
    return engine.decide(c.id, await fresh(user), { action, version: c.version, note }, { prove: async () => {} });
  };
  const statusOf = async (view) => (await db.getRecordPhoto(view.id)).status;
  const avatarOf = async (s) => (await fresh(s)).avatar || null;
  const effect = async (view, opts) => engine.runEffect(await db.getCase(view.caseId), opts);
  const filesIn = (s, area) => {
    const dir = path.join(uploads.dir, s.studentId, area);
    return fs.existsSync(dir) ? fs.readdirSync(dir).length : 0;
  };
  const approved = async (s) => {
    const sent = await submit(s);
    await decide(sent, first);
    assert.equal(await statusOf(sent), 'applied');
    return sent;
  };

  await check('record photo guard: every decision needs records.approve held at that moment, also when the workflow names the person', async () => {
    await engine.saveFlow(TYPE, [step('anyone', [byRole('admin'), byRole('pg_approver')])], first);
    try {
      const s = await newStudent();
      const sent = await submit(s);
      const admin = await fresh(w.people.admin);
      const asked = (await db.getCase(sent.caseId)).steps.flatMap((x) => x.assignees);
      assert.ok(!asked.includes(admin.id), 'a case is never given or mailed to someone without the right');
      assert.ok(asked.includes(first.id), 'it is given to the holder of the right');
      await refused(decide(sent, admin), 403, 'not_your_step');
      await refused(decide(sent, admin, 'reject', 'No'), 403, 'not_your_step');
      await refused(flow.open(admin, sent.id, ''), 404, 'not_found');
      await refused(flow.of(admin, s.id), 404, 'not_found');
      assert.equal(await statusOf(sent), 'pending');
      assert.equal((await flow.open(await fresh(first), sent.id, '')).own, false, 'the assignee who holds the right opens it');
    } finally {
      await engine.saveFlow(TYPE, null, first);
    }
  });

  await check('record photo guard: the person who sent it on someone\'s behalf never approves it, nor does anyone deciding for them', async () => {
    const s = await newStudent();
    const id = `wf_${crypto.randomBytes(12).toString('base64url')}`;
    const avatarStoreId = await uploads.save(square, { owner: s.studentId, area: 'record-photo', ext: 'webp' });
    const row = await db.createRecordPhoto({
      userId: s.id, status: 'pending', caseId: id, avatarStoreId, avatarSha256: crypto.createHash('sha256').update(square).digest('hex'),
    });
    const c = await engine.start({ id, type: TYPE, subjectUserId: s.id, createdBy: first.id, unitId: s.orgUnitId, payload: { photoId: row.id } });
    await refused(flow.guard(c, { action: 'approve', user: await fresh(first), onBehalfOf: null }), 403, 'own_case');
    await refused(flow.guard(c, { action: 'approve', user: await fresh(second), onBehalfOf: first.id }), 403, 'own_case');
    const forged = JSON.parse(JSON.stringify(c));
    forged.status = 'approved';
    forged.steps[0].decisions.push({ by: first.id, byName: '', onBehalfOf: null, action: 'approve', note: '', at: new Date().toISOString() });
    forged.history.push({ at: new Date().toISOString(), action: 'approve', by: first.id });
    await assert.rejects(flow.onDecided(forged));
    assert.equal(await avatarOf(s), null);
  });

  await check('record photo guard: applying checks the approver\'s right again; a failed one waits and the student may withdraw it', async () => {
    const s = await newStudent();
    const leaving = await person('Approver Leaving', approverRoles, units.fac.id);
    const sent = await submit(s);
    const undo = failNext(uploads, 'read');
    await decide(sent, leaving).finally(undo);
    await db.updateUser(leaving.id, { roles: [{ roleId: 'teacher', scopeUnitId: units.fac.id }] });
    await effect(sent);
    assert.equal(await statusOf(sent), 'pending', 'not applied without the right');
    assert.equal(await avatarOf(s), null);
    assert.equal((await flow.withdraw(await fresh(s), sent.id)).status, 'withdrawn');
  });

  await check('record photo guard: a waiting photo follows the student to another unit', async () => {
    const campus = (await db.getOrgUnit?.(units.fac.id)) || units.fac;
    const other = await db.createOrgUnit({
      id: require('../../server/lib/org').newUnitId(), kind: 'faculty', parentId: campus.parentId, code: 'pg-other', name: { en: 'Other faculty', th: 'คณะอื่น' }, subtype: 'faculty', siteCode: '', active: true, sort: 90,
    });
    await access.reload(db);
    const there = await person('Approver There', [{ roleId: 'pg_approver', scopeUnitId: other.id }], other.id);
    await access.reload(db);
    const s = await newStudent();
    const sent = await submit(s);
    await db.updateUser(s.id, { orgUnitId: other.id });
    await engine.followSubject(s.id);
    const asked = (await db.getCase(sent.caseId)).steps.flatMap((x) => x.assignees);
    assert.ok(asked.includes(there.id), 'the approver of the new unit is asked');
    assert.ok(!asked.includes(first.id), 'the approver of the old unit is not');
  });

  await check('record photo guard: only a student\'s photo is approved', async () => {
    const s = await newStudent();
    const sent = await submit(s);
    await db.updateUser(s.id, { roles: [{ roleId: 'teacher', scopeUnitId: units.dept.id }] });
    await refused(decide(sent, first), 409, 'records_students_only');
    await decide(sent, first, 'reject', 'No longer a student');
    assert.equal(await statusOf(sent), 'rejected');
  });

  await check('record photo race: two approvals at once decide once and set one picture', async () => {
    const s = await newStudent();
    const sent = await submit(s);
    const out = await Promise.allSettled([decide(sent, first), decide(sent, second)]);
    assert.equal(out.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(await statusOf(sent), 'applied');
    assert.ok(uploads.exists((await avatarOf(s)).storeId));
    assert.equal(filesIn(s, 'profile'), 1);
  });

  await check('record photo race: carrying out one approval twice at once is done once', async () => {
    const s = await newStudent();
    const sent = await submit(s);
    const undo = failNext(uploads, 'read');
    await decide(sent, first).finally(undo);
    await Promise.all([effect(sent), effect(sent)]);
    assert.equal(await statusOf(sent), 'applied');
    assert.ok(uploads.exists((await avatarOf(s)).storeId));
    assert.equal(filesIn(s, 'profile'), 1);
  });

  await check('record photo race: an approval that stopped after marking the photo approved still sets the picture when tried again', async () => {
    const s = await newStudent();
    const sent = await submit(s);
    const set = db.setUserAvatar;
    const update = db.updateRecordPhoto;
    let stopped = false;
    db.setUserAvatar = async () => {
      stopped = true;
      throw Object.assign(new Error('stopped'), { code: 'stopped' });
    };
    db.updateRecordPhoto = async function update_(id, patch, opts) {
      if (stopped) throw Object.assign(new Error('stopped'), { code: 'stopped' });
      return update.call(this, id, patch, opts);
    };
    try {
      await decide(sent, first);
    } finally {
      db.setUserAvatar = set;
      db.updateRecordPhoto = update;
    }
    await effect(sent);
    assert.equal(await statusOf(sent), 'applied');
    assert.ok(await avatarOf(s), 'approved means the picture is set');
    assert.equal(filesIn(s, 'profile'), 1);
  });

  await check('record photo race: a withdrawal that meets an approval changes nothing', async () => {
    const s = await newStudent();
    const sent = await submit(s);
    const held = holdNext(uploads, 'read');
    const deciding = decide(sent, first);
    let out;
    try {
      await held.reached;
      out = flow.withdraw(await fresh(s), sent.id).then(() => 'withdrawn', (err) => err.status);
      await pause(50);
    } finally {
      held.release();
      await deciding;
    }
    assert.equal(await out, 409);
    assert.equal(await statusOf(sent), 'applied');
    assert.ok(await avatarOf(s));
  });

  await check('record photo race: an approved photo not applied yet is not withdrawn', async () => {
    const s = await newStudent();
    const sent = await submit(s);
    await db.updateCase(sent.caseId, { status: 'approved' }, { expectedUpdatedAt: (await db.getCase(sent.caseId)).updatedAt });
    await refused(flow.withdraw(await fresh(s), sent.id), 409, 'already_decided');
    assert.equal(await statusOf(sent), 'pending');
  });

  await check('record photo race: withdrawing while the photo is being sent closes its case too', async () => {
    const s = await newStudent();
    const held = holdNext(engine, 'start');
    const sending = submit(s);
    let out;
    try {
      await held.reached;
      const [row] = await db.listRecordPhotos(s.id, { status: 'pending' });
      out = flow.withdraw(await fresh(s), row.id);
      await pause(50);
    } finally {
      held.release();
    }
    await sending;
    await out;
    const [row] = await db.listRecordPhotos(s.id);
    assert.equal(row.status, 'withdrawn');
    const waiting = await db.listCases({ owner: s.id, status: 'pending', limit: 10 });
    assert.deepEqual(waiting.map((c) => c.reference), [], 'no case is left waiting');
  });

  await check('record photo race: a photo whose case was made stays pending when announcing the case fails', async () => {
    const s = await newStudent();
    const start = engine.start;
    engine.start = async (opts) => {
      engine.start = start;
      await start(opts);
      throw new Error('announce failed');
    };
    await submit(s).catch(() => {}).finally(() => { engine.start = start; });
    const [row] = await db.listRecordPhotos(s.id);
    assert.equal(row.status, 'pending');
    assert.equal((await db.getCase(row.caseId)).status, 'pending');
  });

  await check('record photo race: an approval that meets the system being switched off waits until it is on again', async () => {
    const s = await newStudent();
    const sent = await submit(s);
    const decided = holdNext(db, 'updateCase');
    const deciding = decide(sent, first);
    try {
      await decided.reached;
      switches.studentRecords = false;
      decided.release();
      await deciding;
      assert.equal(await statusOf(sent), 'pending');
      assert.equal(await avatarOf(s), null, 'nothing changes while the system is off');
    } finally {
      decided.release();
      switches.studentRecords = true;
    }
    await effect(sent);
    assert.equal(await statusOf(sent), 'applied');
  });

  await check('record photo: withdrawing is only possible before the first decision', async () => {
    await engine.saveFlow(TYPE, [
      step('one', [{ kind: 'permission', permission: 'records.approve' }]),
      step('two', [{ kind: 'permission', permission: 'records.approve' }]),
    ], first);
    try {
      const s = await newStudent();
      const sent = await submit(s);
      await decide(sent, first);
      await refused(flow.withdraw(await fresh(s), sent.id), 409, 'already_decided');
      await refused(engine.cancel(sent.caseId, s.id), 409, 'already_decided');
      await decide(sent, second);
      assert.equal(await statusOf(sent), 'applied');
    } finally {
      await engine.saveFlow(TYPE, null, first);
    }
  });

  await check('record photo: a protected try-out account cannot cancel its photo through the approvals route either', async () => {
    const s = await newStudent();
    const sent = await submit(s);
    locked.add(s.id);
    try {
      await refused(engine.cancel(sent.caseId, s.id), 403, 'demo_locked');
    } finally {
      locked.delete(s.id);
    }
    assert.equal(await statusOf(sent), 'pending');
  });

  await check('record photo files: a file that could not be deleted is never served and is deleted later', async () => {
    const s = await newStudent();
    const sent = await submit(s);
    const { storeId, avatarStoreId } = await db.getRecordPhoto(sent.id);
    const remove = uploads.remove;
    uploads.remove = async () => {
      throw new Error('busy');
    };
    try {
      await flow.withdraw(await fresh(s), sent.id);
    } finally {
      uploads.remove = remove;
    }
    assert.equal(await statusOf(sent), 'withdrawn');
    await refused(flow.open(await fresh(s), sent.id, ''), 404);
    await submit(s);
    assert.ok(!uploads.exists(storeId) && !uploads.exists(avatarStoreId), 'no file is left behind');
  });

  await check('record photo files: a file that was only partly written is deleted', async () => {
    const s = await newStudent();
    const fsp = require('node:fs/promises');
    const write = fsp.writeFile;
    fsp.writeFile = async (file, data, opts) => {
      if (!String(file).includes('record-photo')) return write(file, data, opts);
      await write(file, data.subarray(0, 8), opts);
      throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
    };
    try {
      await assert.rejects(submit(s));
    } finally {
      fsp.writeFile = write;
    }
    assert.equal(filesIn(s, 'record-photo'), 0);
    assert.equal((await db.listRecordPhotos(s.id)).length, 0);
  });

  await check('record photo files: a pending photo survives the clearing that follows an approval', async () => {
    const s = await newStudent();
    await approved(s);
    const next = await submit(s);
    const row = await db.getRecordPhoto(next.id);
    await uploads.clearArea(s.studentId, 'profile', (await avatarOf(s)).storeId);
    assert.ok(uploads.exists(row.storeId) && uploads.exists(row.avatarStoreId));
    assert.equal(filesIn(s, 'record-photo'), 4, 'current and pending');
    await decide(next, first);
    assert.equal(filesIn(s, 'record-photo'), 2, 'only the current one');
  });

  await check('record photo removal: it waits for approval like a change; rejecting or withdrawing it changes nothing', async () => {
    const s = await newStudent();
    await refused(flow.remove(await fresh(s)), 409, 'nothing_to_remove');
    await refused(flow.remove(await fresh(w.people.teacher)), 403, 'records_students_only');
    const current = await approved(s);
    const avatar = await avatarOf(s);
    const currentRow = await db.getRecordPhoto(current.id);
    assert.equal((await flow.mine(await fresh(s))).canRemove, true);
    const asked = await flow.remove(await fresh(s));
    assert.equal(asked.kind, 'removal');
    assert.equal(asked.status, 'pending');
    assert.deepEqual(await avatarOf(s), avatar, 'nothing changes until approved');
    await refused(flow.remove(await fresh(s)), 409, 'photo_pending');
    await refused(submit(s), 409, 'photo_pending');
    const mine = await flow.mine(await fresh(s));
    assert.equal(mine.canRemove, false);
    assert.equal(mine.current.id, current.id);
    assert.equal(mine.pending.id, asked.id);
    assert.equal((await flow.open(await fresh(second), current.id, '')).own, false, 'the approver sees the photo to be removed');
    assert.equal((await flow.of(await fresh(second), s.id)).pending.id, asked.id);

    await decide(asked, second, 'reject', 'Needed for the student card');
    assert.equal(await statusOf(asked), 'rejected');
    assert.deepEqual(await avatarOf(s), avatar, 'rejected: the picture stays');
    const again = await flow.remove(await fresh(s));
    await flow.withdraw(await fresh(s), again.id);
    assert.equal((await db.getCase(again.caseId)).status, 'cancelled');
    assert.deepEqual(await avatarOf(s), avatar, 'withdrawn: the picture stays');
    assert.equal(await statusOf(current), 'applied');

    const last = await flow.remove(await fresh(s));
    await decide(last, second);
    assert.equal(await statusOf(last), 'applied');
    assert.equal(await avatarOf(s), null, 'cleared on approval');
    assert.equal(await statusOf(current), 'replaced');
    assert.ok(!uploads.exists(avatar.storeId) && !uploads.exists(currentRow.storeId) && !uploads.exists(currentRow.avatarStoreId));
    const after = await flow.mine(await fresh(s));
    assert.deepEqual([after.current, after.pending, after.canRemove], [null, null, false]);
    const next = await approved(s);
    assert.equal((await flow.mine(await fresh(s))).current.id, next.id, 'a new photo can follow a removal');
  });

  await check('record photo removal: a profile picture from before the first approved photo is removed through a request too', async () => {
    const s = await newStudent();
    const storeId = await uploads.save(square, { owner: s.studentId, area: 'profile', ext: 'webp' });
    await db.setUserAvatar(s.id, { storeId, sha256: 'old', size: square.length, updatedAt: new Date().toISOString() });
    const asked = await flow.remove(await fresh(s));
    assert.ok(await avatarOf(s));
    await decide(asked, first);
    assert.equal(await avatarOf(s), null);
    assert.ok(!uploads.exists(storeId));
  });
}

async function prepare(root, tmp) {
  const { createDb } = require('../../server/db');
  const { newUnitId } = require('../../server/lib/org');
  const { hashPassword } = require('../../server/lib/password');
  const P = require('../../server/lib/permissions');
  const file = path.join(tmp, 'db.json');
  const db = await createDb({ adapter: 'json', json: { file, seed: SAMPLE_SEED } }, { root });
  let top = (await db.listOrgUnits()).find((u) => u.kind === 'university' && !u.parentId);
  if (!top) top = await db.createOrgUnit({ id: newUnitId(), kind: 'university', parentId: null, code: 'university', name: { en: 'University', th: 'มหาวิทยาลัย' }, subtype: '', siteCode: '', active: true, sort: 0 });
  if (!(await db.listRoles()).length) {
    for (const role of P.defaultRoles({ security: { twoFactor: { requiredRoles: [] } } })) await db.createRole(role);
  }
  const unit = (kind, parentId, code) => db.createOrgUnit({ id: newUnitId(), kind, parentId, code, name: { en: code, th: code }, subtype: kind === 'faculty' ? 'faculty' : '', siteCode: '', active: true, sort: 9 });
  const campus = await unit('campus', top.id, 'pg-campus');
  const fac = await unit('faculty', campus.id, 'pg-faculty');
  const far = await unit('faculty', campus.id, 'pg-far');
  const dept = await unit('department', fac.id, 'pg-dept');
  for (const [id, permissions] of [
    ['pg_main', ['staff.requests', 'records.approve']], ['pg_second', ['staff.requests', 'records.approve']],
    ['pg_clerk', ['staff.requests']], ['pg_viewer', ['records.view']],
  ]) await db.createRole({ id, name: { en: id, th: id }, permissions, builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  await db.updateRole('admin', { requireTwoFactor: false });
  const password = crypto.randomBytes(12).toString('base64url');
  const passwordHash = await hashPassword(password);
  const people = {};
  const add = async (key, role, roles, home) => {
    const studentId = `pg-${key}`;
    const made = await db.createUser({ studentId, email: `${studentId}@example.org`, name: `Photo ${key}`, faculty: '', passwordHash, role, orgUnitId: home, roles });
    await require('../lib/grant-keeper').confirmHolders(db, made.id);
    people[key] = { id: made.id, studentId, home, roles };
  };
  await add('admin', 'admin', [{ roleId: 'admin', scopeUnitId: top.id }], top.id);
  await add('main', 'staff', [{ roleId: 'pg_main', scopeUnitId: fac.id }], fac.id);
  await add('main2', 'staff', [{ roleId: 'pg_main', scopeUnitId: fac.id }], fac.id);
  await add('second', 'staff', [{ roleId: 'pg_second', scopeUnitId: fac.id }], fac.id);
  await add('clerk', 'staff', [{ roleId: 'pg_clerk', scopeUnitId: fac.id }], fac.id);
  await add('far', 'staff', [{ roleId: 'pg_main', scopeUnitId: far.id }], far.id);
  await add('viewer', 'staff', [{ roleId: 'pg_viewer', scopeUnitId: fac.id }], fac.id);
  for (let i = 1; i <= 10; i += 1) await add(`s${i}`, 'student', [{ roleId: 'student', scopeUnitId: dept.id }], dept.id);
  await db.close();
  return { file, password, people, units: { top, fac, far, dept } };
}

async function escalateNow(root, file, hours) {
  const { createDb } = require('../../server/db');
  const { createAccess } = require('../../server/lib/access');
  const { createEngine } = require('../../server/lib/workflow/engine');
  require('../../server/lib/record-photos').registerType(require('../../server/lib/workflow'));
  const db = await createDb({ adapter: 'json', json: { file, seed: SAMPLE_SEED } }, { root });
  try {
    const access = createAccess({});
    await access.reload(db);
    require('../../server/lib/record-photos').attach({ db, access, settings: { audit() {} }, features: { on: () => true } });
    return await createEngine({ db, access, now: () => Date.now() + hours * 3600e3 }).runSla();
  } finally {
    await db.close();
  }
}

async function guardHttpChecks({ check, root }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-photo-guard-'));
  const { file, password, people, units } = await prepare(root, tmp);
  const privateDir = path.join(tmp, 'private');
  fs.mkdirSync(privateDir, { recursive: true });
  useSampleConfig(privateDir);
  const port = await testPort(process.env.SCX_RECORD_PHOTO_PORT, 'SCX_RECORD_PHOTO_PORT');
  const base = `http://127.0.0.1:${port}`;
  let server = null;
  let log = '';
  const jars = new Map();

  async function startServer() {
    server = spawn(process.execPath, ['server/index.js'], {
      cwd: root,
      env: {
        ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json', SCX_NO_DOTENV: '1', SCX_JSON_FILE: file,
        SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'),
        SCX_SITE_DIR: path.join(tmp, 'site'), SCX_TWO_FACTOR_ROLES: '', SCX_SMTP_URL: '', SCX_JOBS: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    server.stdout.on('data', (d) => { log += d; });
    server.stderr.on('data', (d) => { log += d; });
    await waitForServer(server, port, () => log);
  }
  async function stopServer() {
    if (!server || server.exitCode !== null || server.signalCode !== null) return;
    const gone = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await gone;
  }

  async function send(who, method, url, { body, bytes, headers = {}, raw = false } = {}) {
    if (!jars.has(who) && url !== '/api/auth/login') await signIn(who);
    const res = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(bytes ? { 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': 'photo.webp' } : {}),
        ...(jars.has(who) ? { Cookie: jars.get(who) } : {}),
        ...headers,
      },
      body: bytes || (body !== undefined ? JSON.stringify(body) : undefined),
    });
    for (const line of res.headers.getSetCookie()) if (line.startsWith('scx_sid=')) jars.set(who, line.split(';')[0]);
    const type = res.headers.get('content-type') || '';
    const data = raw ? Buffer.from(await res.arrayBuffer()) : type.includes('json') ? await res.json() : await res.text();
    return { status: res.status, headers: res.headers, data };
  }
  async function signIn(who) {
    jars.delete(who);
    const r = await send(who, 'POST', '/api/auth/login', { body: { identifier: people[who].studentId, password } });
    assert.equal(r.status, 200, `${who} signs in: ${JSON.stringify(r.data)}`);
  }
  const get = (who, url) => send(who, 'GET', url);
  const post = (who, url, body = {}) => send(who, 'POST', url, { body });
  const ok = async (promise) => {
    const r = await promise;
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data;
  };

  const photo = await makeWebp(600, 800);
  const square = await makeWebp(128, 128);
  const sendPhoto = async (who) => (await ok(send(who, 'POST', '/api/records/me/photo', { bytes: Buffer.concat([photo, square]), headers: { 'X-Photo-Crop': '0,0,600' } }))).photo;
  const opened = async (who, id) => (await send(who, 'GET', `/api/records/photos/${id}`, { raw: true })).status;
  const decide = async (who, p, action = 'approve', versionFrom = 'admin') => {
    const { version } = (await ok(get(versionFrom, `/api/workflow/cases/${p.caseId}`))).case;
    return post(who, `/api/workflow/cases/${p.caseId}/decide`, { action, version, note: action === 'approve' ? '' : 'No', password });
  };
  const refusedPhoto = async (who, p) => {
    assert.equal(await opened(who, p.id), 404, `${who} must not open the photo`);
    for (const action of ['approve', 'reject']) {
      const r = await decide(who, p, action);
      assert.ok(r.status === 403 || r.status === 404, `${who} must not ${action}: ${r.status}`);
    }
  };
  const pendingOf = async (who) => (await ok(get(who, '/api/records/me/photo'))).pending;
  const hasAvatar = async (who) => Boolean((await ok(get(who, '/api/me'))).user.avatar);
  const setSteps = (steps) => ok(post('admin', `/api/admin/workflow/flows/${TYPE}`, steps ? { steps, password } : { reset: true, password }));
  const keep = (data) => confirmGrants((who, method, url, body) => send(who, method, url, body === undefined ? {} : { body }), 'main2', password, { data });
  const setRoles = async (key, roles, orgUnitId) => {
    await keep(await ok(post('admin', `/api/admin/users/${people[key].id}/roles`, { roles, orgUnitId, password })));
    jars.delete(key);
  };

  try {
    await startServer();

    await check('record photo guard http: an admin who edits the workflow to the admin role neither sees, is linked to, nor decides a photo', async () => {
      await setSteps([step('admins', [byRole('admin')])]);
      try {
        const p = await sendPhoto('s1');
        const inbox = await ok(get('admin', '/api/workflow/inbox'));
        assert.ok(!inbox.items.some((x) => x.id === p.caseId), 'naming the admin in the workflow does not give them the case');
        assert.equal(await opened('admin', p.id), 404, 'the admin must not open the photo');
        assert.equal((await get('admin', `/api/records/${people.s1.id}/photo`)).status, 404);
        const shown = await ok(get('admin', `/api/workflow/cases/${p.caseId}`));
        assert.ok(!JSON.stringify([shown, inbox]).includes(p.id), 'no photo id in the case or the inbox');
        assert.equal(shown.case.href, '', 'no link to the record');
        const bell = await get('admin', '/api/notifications');
        assert.ok(!JSON.stringify(bell.data).includes(p.id), 'no photo id in notifications');
        await refusedPhoto('admin', p);
        const bulk = await post('admin', '/api/workflow/bulk', { items: [{ id: p.caseId, version: shown.case.version }], action: 'approve', password });
        assert.equal(bulk.data.results[0].ok, false, 'not in bulk either');
        assert.equal((await pendingOf('s1')).id, p.id);
        assert.equal(await hasAvatar('s1'), false);
      } finally {
        await setSteps(null);
      }
    });

    await check('record photo guard http: taking the role, or the right from the role, takes away opening and deciding at once', async () => {
      const p = await sendPhoto('s2');
      assert.equal(await opened('main', p.id), 200);
      const summary = await ok(get('main', `/api/records/${people.s2.id}/photo`));
      assert.equal(summary.pending.id, p.id, 'an approver without records.view finds the photo to decide');
      await setRoles('main', [{ roleId: 'pg_clerk', scopeUnitId: units.fac.id }], units.fac.id);
      try {
        await refusedPhoto('main', p);
        assert.equal((await get('main', `/api/records/${people.s2.id}/photo`)).status, 404);
      } finally {
        await setRoles('main', people.main.roles, units.fac.id);
      }
      await ok(post('admin', '/api/admin/roles/pg_second', { permissions: ['staff.requests'], password }));
      try {
        await refusedPhoto('second', p);
      } finally {
        await keep(await ok(post('admin', '/api/admin/roles/pg_second', { permissions: ['staff.requests', 'records.approve'], password })));
      }
      assert.equal((await pendingOf('s2')).id, p.id);
    });

    await check('record photo guard http: moving the student to another unit takes the right away from the old unit', async () => {
      const p = await sendPhoto('s3');
      assert.equal(await opened('main', p.id), 200);
      await setRoles('s3', people.s3.roles, units.far.id);
      try {
        await refusedPhoto('main', p);
        assert.equal((await get('main', `/api/records/${people.s3.id}/photo`)).status, 404);
        assert.equal((await get('viewer', `/api/records/${people.s3.id}/photo`)).status, 404);
        assert.equal(await opened('far', p.id), 200, 'the approver of the new unit is asked');
        assert.equal((await pendingOf('s3')).id, p.id);
      } finally {
        await setRoles('s3', people.s3.roles, units.dept.id);
      }
      await ok(decide('main', p));
      assert.equal(await hasAvatar('s3'), true);
    });

    await check('record photo guard http: a delegate needs the right of their own, and the one who delegated must still hold it', async () => {
      await setSteps([step('main', [byRole('pg_main')])]);
      try {
        const p = await sendPhoto('s4');
        assert.equal(await opened('second', p.id), 404, 'the right alone does not make an approver');
        const endsAt = new Date(Date.now() + 3 * 864e5).toISOString();
        for (const to of ['clerk', 'second']) {
          const made = await post('main', '/api/me/delegations', { to: people[to].studentId, endsAt, password });
          assert.equal(made.status, 201, JSON.stringify(made.data));
        }
        await refusedPhoto('clerk', p);
        assert.equal(await opened('second', p.id), 200, 'a delegate with the right opens it');
        await setRoles('main', [{ roleId: 'pg_clerk', scopeUnitId: units.fac.id }], units.fac.id);
        try {
          await refusedPhoto('second', p);
        } finally {
          await setRoles('main', people.main.roles, units.fac.id);
        }
        await ok(decide('second', p));
        assert.equal(await hasAvatar('s4'), true);
      } finally {
        await setSteps(null);
      }
    });

    await check('record photo guard http: two approvals at once decide once', async () => {
      const p = await sendPhoto('s5');
      const both = await Promise.all([decide('main', p), decide('main2', p)]);
      assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
      assert.equal(await pendingOf('s5'), null);
      assert.equal(await hasAvatar('s5'), true);
      const { current } = await ok(get('s5', '/api/records/me/photo'));
      assert.equal(current.id, p.id);
    });

    await check('record photo guard http: withdrawing during an approval ends in one of the two, never both', async () => {
      const p = await sendPhoto('s6');
      const [done, out] = await Promise.all([decide('main', p), post('s6', `/api/records/photos/${p.id}/withdraw`)]);
      assert.equal([done.status, out.status].filter((s) => s === 200).length, 1, `${done.status} ${out.status}`);
      assert.equal(await hasAvatar('s6'), done.status === 200);
    });

    await check('record photo removal http: the request waits for approval; only approval clears the profile picture', async () => {
      assert.equal((await post('s7', '/api/records/me/photo/removal')).status, 409, 'nothing to remove');
      assert.equal((await post('main', '/api/records/me/photo/removal')).status, 403, 'students only');
      const p = await sendPhoto('s7');
      await ok(decide('main', p));
      assert.equal((await ok(get('s7', '/api/records/me/photo'))).canRemove, true);
      const asked = (await ok(post('s7', '/api/records/me/photo/removal'))).photo;
      assert.deepEqual([asked.kind, asked.status], ['removal', 'pending']);
      assert.equal(await hasAvatar('s7'), true, 'nothing changes until approved');
      assert.equal((await post('s7', '/api/records/me/photo/removal')).status, 409, 'one pending request');
      assert.equal(await opened('main2', p.id), 200, 'the approver sees what would be removed');
      assert.equal(await opened('admin', p.id), 404);
      await ok(post('s7', `/api/records/photos/${asked.id}/withdraw`));
      assert.equal(await hasAvatar('s7'), true);
      const again = (await ok(post('s7', '/api/records/me/photo/removal'))).photo;
      await refusedPhoto('clerk', again);
      await ok(decide('main', again));
      assert.equal(await hasAvatar('s7'), false);
      assert.equal((await ok(get('s7', '/api/records/me/photo'))).current, null);
      assert.equal(await opened('s7', p.id), 404, 'the removed photo is gone');
    });

    await check('record photo guard http: switched off, nothing is opened, sent or approved; switched on, the request still waits', async () => {
      const p = await sendPhoto('s8');
      const { version } = (await ok(get('main', `/api/workflow/cases/${p.caseId}`))).case;
      await ok(post('admin', '/api/admin/features', { changes: { studentRecords: false }, password }));
      try {
        assert.equal(await opened('main', p.id), 404);
        assert.equal((await post('main', `/api/workflow/cases/${p.caseId}/decide`, { action: 'approve', version, password })).status, 404);
        assert.equal((await post('s8', '/api/records/me/photo/removal')).status, 404);
        assert.equal(await hasAvatar('s8'), false);
      } finally {
        await ok(post('admin', '/api/admin/features', { changes: { studentRecords: true }, password }));
      }
      assert.equal((await pendingOf('s8')).id, p.id);
    });

    await check('record photo guard http: the change history holds no file, and the student sees who opened the photo', async () => {
      const history = await ok(get('admin', '/api/admin/audit/search?limit=2000'));
      assert.ok(!/record-photo\/[a-f0-9]{32}/.test(JSON.stringify(history)), 'no file in the history');
      const { views } = await ok(get('s3', '/api/records/me/views'));
      assert.ok(views.some((v) => v.what === 'photo' && v.viewer.name === 'Photo main'));
    });

    await check('record photo guard http: escalation hands a photo only to someone who holds the right', async () => {
      try {
        await setSteps([step('main', [byRole('pg_main')], { slaHours: 1, escalateTo: byRole('admin') })]);
        const toAdmin = await sendPhoto('s9');
        await setSteps([step('main', [byRole('pg_main')], { slaHours: 1, escalateTo: byRole('pg_second') })]);
        const toSecond = await sendPhoto('s10');
        await stopServer();
        assert.ok((await escalateNow(root, file, 3)).escalated >= 1, 'the one with a holder of the right was escalated');
        await startServer();
        jars.clear();
        assert.ok(!(await ok(get('admin', '/api/workflow/inbox'))).items.some((x) => x.id === toAdmin.caseId), 'escalation never hands it to an admin without the right');
        await refusedPhoto('admin', toAdmin);
        assert.equal(await opened('second', toSecond.id), 200);
        await ok(decide('second', toSecond));
        assert.equal(await hasAvatar('s10'), true);
      } finally {
        await setSteps(null);
      }
    });
  } finally {
    await stopServer();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

async function recordPhotoGuardChecks({ check, root }) {
  const w = await world(root);
  try {
    await guardUnitChecks({ check, w });
  } finally {
    await w.db.close();
    fs.rmSync(w.tmp, { recursive: true, force: true });
  }
  await guardHttpChecks({ check, root });
}

module.exports = { recordPhotoGuardChecks };
