'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

async function openAdapters(root) {
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-approvals-'));
  const list = [{ name: 'json', db: await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root }), made: null }];
  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) {
    const config = { ...loadConfig().database, adapter: 'postgres' };
    list.push({ name: 'postgres', db: await createDb(config, { root }), made: { users: [], units: [], types: [] }, opts: config.postgres || {} });
  }
  return list;
}

async function cleanupPostgres(entry) {
  if (!entry.made) return;
  const pg = require('pg');
  const opts = entry.opts || {};
  const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
  const { users, units, types } = entry.made;
  await client.query('DELETE FROM scx_cases WHERE type = ANY($1)', [types]);
  await client.query('DELETE FROM scx_workflow_flows WHERE type = ANY($1)', [types]);
  await client.query('DELETE FROM scx_delegations WHERE from_user_id = ANY($1) OR to_user_id = ANY($1)', [users]);
  await client.query('DELETE FROM scx_users WHERE id = ANY($1)', [users]);
  for (const id of [...units].reverse()) await client.query('DELETE FROM scx_org_units WHERE id = $1', [id]).catch(() => {});
  await client.end();
}

const step = (id, approvers, extra = {}) => ({
  id, name: { en: `Step ${id}`, th: `ขั้น ${id}` }, approvers, mode: 'any', parallel: false, slaHours: 0, escalateTo: null, requireProof: false, ...extra,
});
const ctxOf = (key) => ({ kind: 'context', key });

async function refused(promise, status, code) {
  let err = null;
  try {
    await promise;
  } catch (e) {
    err = e;
  }
  assert.ok(err, `expected ${status} ${code || ''}, but it went through`);
  assert.equal(err.status, status, `${err.status} ${err.code} (${err.message})`);
  if (code) assert.equal(err.code, code);
  return err;
}

async function orgFor(db, tag) {
  const { newUnitId } = require('../../server/lib/org');
  const P = require('../../server/lib/permissions');
  const made = [];
  let units = await db.listOrgUnits();
  let root = units.find((u) => u.kind === 'university' && !u.parentId);
  if (!root) {
    root = await db.createOrgUnit({ id: newUnitId(), kind: 'university', parentId: null, code: 'university', name: { en: 'University', th: 'มหาวิทยาลัย' }, subtype: '', siteCode: '', active: true, sort: 0 });
  }
  if (!(await db.listRoles()).length) {
    for (const r of P.defaultRoles({})) await db.createRole(r);
  }
  const unit = async (kind, parentId, code) => {
    const u = await db.createOrgUnit({ id: newUnitId(), kind, parentId, code: `${code}-${tag}`, name: { en: `${code} ${tag}`, th: `${code} ${tag}` }, subtype: kind === 'faculty' ? 'faculty' : '', siteCode: '', active: true, sort: 9 });
    made.push(u.id);
    return u;
  };
  const campus = await unit('campus', root.id, 'wc');
  const fac = await unit('faculty', campus.id, 'wf');
  const dept = await unit('department', fac.id, 'wd');
  const dept2 = await unit('department', fac.id, 'we');
  units = await db.listOrgUnits();
  return { root, campus, fac, dept, dept2, made };
}

async function engineChecks({ check, name, db, made }) {
  const { createAccess } = require('../../server/lib/access');
  const { createEngine } = require('../../server/lib/workflow/engine');
  const { ConflictError } = require('../../server/db');
  const tag = crypto.randomBytes(3).toString('hex');
  const access = createAccess({});
  const org = await orgFor(db, tag);
  if (made) made.units.push(...org.made);
  await access.reload(db);

  let n = 0;
  async function person(label, { roles = [], unit = org.dept.id } = {}) {
    n += 1;
    const id = `w${tag}${n}`;
    const u = await db.createUser({ studentId: id, email: `${id}@example.org`, name: `${label} ${tag}`, faculty: '', passwordHash: 'x', role: roles.length ? 'teacher' : 'student', orgUnitId: unit, roles: roles.length ? roles : [{ roleId: 'student', scopeUnitId: unit }] });
    if (made) made.users.push(u.id);
    return db.findUserById(u.id);
  }

  const clock = { at: Date.parse('2026-11-23T02:00:00.000Z') };
  const mails = [];
  const audits = [];
  const mail = new Proxy({}, { get: (_, kind) => (typeof kind === 'string' && kind.startsWith('case') ? (...args) => mails.push({ kind, to: args[0] && args[0].id, args }) : undefined) });
  const engine = createEngine({ db, access, settings: { audit: (e) => audits.push(e) }, mail, now: () => clock.at, types: new Map() });
  const T = (suffix) => {
    const type = `t${tag}.${suffix}`;
    if (made) made.types.push(type);
    return type;
  };

  const subject = await person('Student');
  const other = await person('Clerk');
  const a = await person('Approver A', { roles: [{ roleId: 'teacher', scopeUnitId: org.dept.id }] });
  const b = await person('Approver B', { roles: [{ roleId: 'teacher', scopeUnitId: org.dept.id }] });
  const c = await person('Approver C', { roles: [{ roleId: 'teacher', scopeUnitId: org.dept.id }] });
  const outsider = await person('Outsider', { roles: [{ roleId: 'teacher', scopeUnitId: org.dept2.id }] });
  const admin = await person('Admin', { roles: [{ roleId: 'admin', scopeUnitId: org.root.id }], unit: org.root.id });
  await access.reload(db);

  const open = (type, context, extra = {}) => engine.start({ type, subjectUserId: subject.id, createdBy: subject.id, unitId: org.dept.id, title: { en: 'Leave', th: 'ลา' }, payload: { days: 2, why: 'sick' }, context, ...extra });
  const ok = async () => {};
  const approve = (cs, user, extra = {}) => engine.decide(cs.id, user, { action: 'approve', version: cs.version, note: '', ...extra }, { prove: ok });
  const fresh = (cs) => db.getCase(cs.id);

  await check(`approvals (${name}): nobody approves a case they asked for or are the subject of, not even on someone's behalf`, async () => {
    const type = T('self');
    engine.registerType(type, { feature: 'workflow', name: { en: 'Self', th: 'ตนเอง' }, defaultSteps: [step('s1', [ctxOf('who')])] });
    const cs = await engine.start({ type, subjectUserId: b.id, createdBy: other.id, unitId: org.dept.id, title: { en: 'x', th: 'x' }, payload: { k: 1 }, context: { who: [b.id, other.id, a.id] } });
    assert.deepEqual(cs.steps[0].assignees, [a.id], 'the subject and the one who asked are never approvers');
    await refused(approve(cs, b), 403, 'own_case');
    await refused(approve(cs, other), 403, 'own_case');
    await refused(engine.delegate(a, { toUserId: subject.id, startsAt: new Date(clock.at - 1000).toISOString(), endsAt: new Date(clock.at + 3600e3).toISOString() }), 400);
    await engine.delegate(a, { toUserId: b.id, startsAt: new Date(clock.at - 1000).toISOString(), endsAt: new Date(clock.at + 3600e3).toISOString(), note: '' });
    await refused(approve(cs, b), 403, 'own_case');
    assert.equal((await fresh(cs)).steps[0].decisions.length, 0);
    for (const d of await db.listDelegations({ fromUserId: a.id })) await engine.revoke(a, d.id);
  });

  await check(`approvals (${name}): one person decides once per case, also in a later step and on behalf of someone else`, async () => {
    const type = T('twice');
    engine.registerType(type, { feature: 'workflow', name: { en: 'Twice', th: 'สองครั้ง' }, defaultSteps: [step('s1', [ctxOf('first')]), step('s2', [{ kind: 'role', roleId: 'teacher', scope: 'case' }])] });
    let cs = await open(type, { first: [a.id] });
    cs = await approve(cs, a);
    assert.equal(cs.steps[1].status, 'active');
    assert.ok(cs.steps[1].assignees.includes(b.id) && !cs.steps[1].assignees.includes(a.id), 'someone who decided already is not an approver again');
    await refused(approve(cs, a), 403);
    await engine.delegate(b, { toUserId: a.id, startsAt: new Date(clock.at - 1000).toISOString(), endsAt: new Date(clock.at + 3600e3).toISOString(), note: '' });
    await refused(approve(cs, a), 409, 'already_decided');
    assert.equal((await fresh(cs)).steps[1].decisions.length, 0);
    for (const d of await db.listDelegations({ fromUserId: b.id })) await engine.revoke(b, d.id);
    cs = await approve(cs, b);
    assert.equal(cs.status, 'approved');
  });

  await check(`approvals (${name}): people outside the case get "not found"; a past approver may look but not decide`, async () => {
    const type = T('outside');
    engine.registerType(type, { feature: 'workflow', name: { en: 'Out', th: 'นอก' }, defaultSteps: [step('s1', [ctxOf('first')]), step('s2', [ctxOf('second')])] });
    let cs = await open(type, { first: [a.id], second: [b.id] });
    await refused(engine.view(cs.id, outsider), 404, 'not_found');
    await refused(approve(cs, outsider), 404, 'not_found');
    await refused(engine.view(cs.id, c), 404, 'not_found');
    assert.ok(await engine.view(cs.id, subject), 'the subject sees it');
    assert.ok(await engine.view(cs.id, admin), 'an admin who manages approvals sees it');
    cs = await approve(cs, a);
    assert.ok(await engine.view(cs.id, a), 'a past approver sees it');
    await refused(approve(cs, a), 403);
    const inbox = await engine.inbox(outsider, {});
    assert.ok(!inbox.items.some((x) => x.id === cs.id));
  });

  await check(`approvals (${name}): a decision on an older version is refused; a change starts the chain again`, async () => {
    const type = T('version');
    engine.registerType(type, { feature: 'workflow', name: { en: 'Ver', th: 'รุ่น' }, defaultSteps: [step('s1', [ctxOf('first')]), step('s2', [ctxOf('second')])] });
    let cs = await open(type, { first: [a.id], second: [b.id] });
    const seen = cs.version;
    cs = await approve(cs, a);
    const changed = await engine.changePayload(cs.id, { days: 3, why: 'sick' }, subject);
    assert.notEqual(changed.version, seen);
    assert.equal(changed.steps[0].status, 'active', 'back to the first step');
    assert.equal(changed.steps[0].decisions.length, 0, 'the earlier approval no longer counts');
    await refused(engine.decide(cs.id, a, { action: 'approve', version: seen }, { prove: ok }), 409, 'case_changed');
    await refused(engine.changePayload(cs.id, { days: 4 }, outsider), 404);
    await refused(engine.changePayload(cs.id, { days: 4 }, a), 403);
  });

  await check(`approvals (${name}): a step that asks for the password does nothing without it`, async () => {
    const type = T('proof');
    engine.registerType(type, { feature: 'workflow', name: { en: 'Proof', th: 'ยืนยัน' }, defaultSteps: [step('s1', [ctxOf('first')], { requireProof: true })] });
    const cs = await open(type, { first: [a.id] });
    const { HttpError } = require('../../server/lib/http');
    await refused(engine.decide(cs.id, a, { action: 'approve', version: cs.version }, { prove: async () => { throw new HttpError(403, 'proof_needed'); } }), 403, 'proof_needed');
    assert.equal((await fresh(cs)).steps[0].decisions.length, 0);
    let asked = 0;
    const done = await engine.decide(cs.id, a, { action: 'approve', version: cs.version }, { prove: async () => { asked += 1; } });
    assert.equal(asked, 1);
    assert.equal(done.status, 'approved');
  });

  await check(`approvals (${name}): sent back with a reason → changed by the student → the chain starts again`, async () => {
    const type = T('return');
    engine.registerType(type, { feature: 'workflow', name: { en: 'Ret', th: 'ส่งกลับ' }, defaultSteps: [step('s1', [ctxOf('first')]), step('s2', [ctxOf('second')])] });
    let cs = await open(type, { first: [a.id], second: [b.id] });
    cs = await approve(cs, a);
    await refused(engine.decide(cs.id, b, { action: 'return', version: cs.version, note: '' }, { prove: ok }), 400, 'invalid_fields');
    await refused(engine.decide(cs.id, b, { action: 'reject', version: cs.version, note: '  ' }, { prove: ok }), 400, 'invalid_fields');
    cs = await engine.decide(cs.id, b, { action: 'return', version: cs.version, note: 'Attach the letter' }, { prove: ok });
    assert.equal(cs.status, 'returned');
    await refused(approve(cs, b), 409, 'case_closed');
    cs = await engine.changePayload(cs.id, { days: 2, why: 'sick', letter: true }, subject);
    assert.equal(cs.status, 'pending');
    assert.equal(cs.steps[0].status, 'active');
    assert.equal(cs.steps[1].status, 'waiting');
    cs = await approve(cs, a);
    cs = await approve(cs, b);
    assert.equal(cs.status, 'approved');
    const kinds = cs.history.map((e) => e.action);
    for (const k of ['started', 'approve', 'return', 'changed', 'approved']) assert.ok(kinds.includes(k), `history has ${k}: ${kinds}`);
    assert.ok(mails.some((m) => m.kind === 'caseDecided' && m.to === subject.id), 'the student hears of the outcome');
  });

  await check(`approvals (${name}): parallel steps run together; the next step waits for both`, async () => {
    const type = T('parallel');
    engine.registerType(type, { feature: 'workflow', name: { en: 'Par', th: 'ขนาน' }, defaultSteps: [step('p1', [ctxOf('x')], { parallel: true }), step('p2', [ctxOf('y')], { parallel: true }), step('s3', [ctxOf('z')])] });
    let cs = await open(type, { x: [a.id], y: [b.id], z: [c.id] });
    assert.deepEqual(cs.steps.map((s) => s.status), ['active', 'active', 'waiting']);
    cs = await approve(cs, b);
    assert.deepEqual(cs.steps.map((s) => s.status), ['active', 'done', 'waiting']);
    cs = await approve(cs, a);
    assert.deepEqual(cs.steps.map((s) => s.status), ['done', 'done', 'active']);
    cs = await approve(cs, c);
    assert.equal(cs.status, 'approved');
  });

  await check(`approvals (${name}): one person on two parallel steps decides once; the other step is never left waiting for them`, async () => {
    const type = T('same-parallel');
    engine.registerType(type, { feature: 'workflow', name: { en: 'Same', th: 'คนเดียวสองขั้น' }, defaultSteps: [step('p1', [ctxOf('x')], { parallel: true }), step('p2', [ctxOf('y')], { parallel: true }), step('s3', [ctxOf('z')])] });
    mails.length = 0;
    let cs = await open(type, { x: [a.id], y: [a.id], z: [c.id] });
    assert.deepEqual(cs.steps.map((s) => s.assignees), [[a.id], [a.id], []]);
    clock.at += 60e3;
    cs = await approve(cs, a);
    await refused(approve(cs, a), 403, 'not_your_step');
    cs = await fresh(cs);
    const left = cs.steps.find((s) => s.status === 'active');
    assert.ok(left, 'the other parallel step is still open, never skipped');
    assert.deepEqual(left.assignees, [], 'the one who decided is no longer waited for');
    assert.ok(mails.some((m) => m.kind === 'caseStuck' && m.to === admin.id), 'the admin is told the step has nobody');
    assert.ok(!(await engine.inbox(a, { type })).items.some((x) => x.id === cs.id), 'gone from their inbox');
    assert.ok(!(await db.listCases({ status: 'pending', assignee: a.id, limit: 5000 })).some((x) => x.id === cs.id), 'gone from the inbox index');
    const shown = await engine.view(cs.id, admin);
    assert.equal(shown.steps.find((s) => s.stepId === left.stepId).stuck, true);
    assert.equal(shown.steps.find((s) => s.stepId === left.stepId).stuckReason, 'only_approver_decided_other_step');
    assert.equal(left.stuckReason, 'only_approver_decided_other_step');
    const notes = await engine.notificationsFor(admin, clock.at - 1000);
    assert.ok(notes.some((x) => x.kind === 'case_stuck' && x.caseId === cs.id), 'the admin bell shows it');
    await db.setAdvisors([{ userId: subject.id, advisorId: a.id, confirmed: true }]);
    const two = T('same-parallel-shared');
    engine.registerType(two, { feature: 'workflow', name: { en: 'Shared', th: 'ร่วม' }, defaultSteps: [step('p1', [ctxOf('x')], { parallel: true }), step('p2', [ctxOf('y')], { parallel: true }), step('s3', [ctxOf('z'), { kind: 'advisor' }])] });
    let cs2 = await open(two, { x: [a.id], y: [a.id, b.id], z: [c.id] });
    cs2 = await approve(cs2, a);
    assert.deepEqual(cs2.steps[1].assignees, [b.id], 'the other people on the step stay');
    cs2 = await approve(cs2, b);
    assert.deepEqual(cs2.steps.map((s) => s.status), ['done', 'done', 'active']);
    assert.deepEqual(cs2.steps[2].assignees, [c.id], 'a later step leaves out people who decided already');
    cs2 = await approve(cs2, c);
    assert.equal(cs2.status, 'approved');
    const all = T('same-parallel-all');
    engine.registerType(all, { feature: 'workflow', name: { en: 'All', th: 'ทุกคน' }, defaultSteps: [step('p1', [ctxOf('x')], { parallel: true }), step('p2', [ctxOf('y')], { parallel: true, mode: 'all' })] });
    let cs3 = await open(all, { x: [a.id], y: [b.id, a.id] });
    cs3 = await approve(cs3, b);
    assert.equal(cs3.steps[1].status, 'active');
    cs3 = await approve(cs3, a);
    assert.equal(cs3.status, 'approved', 'an "all" step finishes once everyone still on it has approved');
  });

  await check(`approvals (${name}): a step left open by a refusal, a send-back or a withdrawal is shown as closed, not done`, async () => {
    const type = T('closed');
    engine.registerType(type, { feature: 'workflow', name: { en: 'Closed', th: 'ปิด' }, defaultSteps: [step('s1', [ctxOf('x')]), step('s2', [ctxOf('y')])] });
    for (const action of ['reject', 'return']) {
      let cs = await open(type, { x: [a.id], y: [b.id] });
      cs = await approve(cs, a);
      cs = await engine.decide(cs.id, b, { action, version: cs.version, note: 'No' }, { prove: ok });
      assert.deepEqual(cs.steps.map((s) => s.status), ['done', 'closed'], action);
      const shown = await engine.view(cs.id, subject);
      assert.equal(shown.steps[1].status, 'closed');
      assert.equal(shown.steps[1].stuck, false);
    }
    let cs = await open(type, { x: [a.id], y: [b.id] });
    cs = await engine.cancel(cs.id, subject);
    assert.deepEqual(cs.steps.map((s) => s.status), ['closed', 'skipped']);
    cs = await open(type, { x: [a.id], y: [b.id] });
    cs = await engine.decide(cs.id, a, { action: 'return', version: cs.version, note: 'Fix' }, { prove: ok });
    cs = await engine.changePayload(cs.id, { days: 5 }, subject);
    assert.deepEqual(cs.steps.map((s) => s.status), ['active', 'waiting'], 'a fresh round starts clean');
  });

  await check(`approvals (${name}): mode "all" needs everyone found, mode "any" one of them`, async () => {
    const all = T('all');
    engine.registerType(all, { feature: 'workflow', name: { en: 'All', th: 'ทุกคน' }, defaultSteps: [step('s1', [ctxOf('x')], { mode: 'all' })] });
    let cs = await open(all, { x: [a.id, b.id] });
    cs = await approve(cs, a);
    assert.equal(cs.steps[0].status, 'active');
    cs = await approve(cs, b);
    assert.equal(cs.status, 'approved');
    const any = T('any');
    engine.registerType(any, { feature: 'workflow', name: { en: 'Any', th: 'คนใดคนหนึ่ง' }, defaultSteps: [step('s1', [ctxOf('x')]), step('s2', [ctxOf('y')])] });
    cs = await open(any, { x: [a.id, b.id], y: [c.id] });
    cs = await approve(cs, b);
    assert.equal(cs.steps[0].status, 'done');
    await refused(approve(cs, a), 403, 'not_your_step');
  });

  await check(`approvals (${name}): a hand-over lets the stand-in decide "on behalf of", and ends by itself`, async () => {
    const type = T('delegate');
    engine.registerType(type, { feature: 'workflow', name: { en: 'Del', th: 'มอบ' }, defaultSteps: [step('s1', [{ kind: 'role', roleId: 'registrar', scope: 'case' }])] });
    await db.updateUser(a.id, { roles: [{ roleId: 'teacher', scopeUnitId: org.dept.id }, { roleId: 'registrar', scopeUnitId: org.dept.id }] });
    await access.reload(db);
    const cs = await open(type, {});
    assert.deepEqual(cs.steps[0].assignees, [a.id]);
    await db.updateUser(c.id, { roles: [{ roleId: 'teacher', scopeUnitId: org.dept.id }, { roleId: 'registrar', scopeUnitId: org.dept.id }] });
    await access.reload(db);
    const ra = await db.findUserById(a.id);
    const rc = await db.findUserById(c.id);
    const ctx = T('delegate-in-person');
    engine.registerType(ctx, { feature: 'workflow', name: { en: 'Named', th: 'ระบุตัว' }, defaultSteps: [step('s1', [ctxOf('x')])] });
    const named = await open(ctx, { x: [a.id] });
    await refused(engine.delegate(ra, { toUserId: a.id, startsAt: new Date(clock.at).toISOString(), endsAt: new Date(clock.at + 3600e3).toISOString() }), 400);
    await refused(engine.delegate(ra, { toUserId: rc.id, startsAt: new Date(clock.at).toISOString(), endsAt: new Date(clock.at - 1).toISOString() }), 400);
    for (const p of [ra, rc]) for (const d of await db.listDelegations({ fromUserId: p.id })) await engine.revoke(p, d.id);
    const first = await engine.delegate(ra, { toUserId: rc.id, startsAt: new Date(clock.at - 1000).toISOString(), endsAt: new Date(clock.at + 3600e3).toISOString(), note: 'on leave' });
    assert.ok((await engine.inbox(rc, {})).items.some((x) => x.id === cs.id), 'the stand-in sees the work');
    assert.ok(await engine.view(cs.id, rc));
    clock.at += 2 * 3600e3;
    assert.ok(!(await engine.inbox(rc, {})).items.some((x) => x.id === cs.id), 'gone when the hand-over ended');
    await refused(approve(cs, rc), 404);
    const removed = await engine.cleanDelegations();
    assert.ok(removed.removed >= 1);
    assert.ok(!(await db.listDelegations({ fromUserId: a.id })).some((d) => d.id === first.id), 'the ended hand-over was removed');
    assert.equal((await db.listDelegations({ fromUserId: a.id, at: new Date(clock.at).toISOString() })).length, 0);
    await engine.delegate(ra, { toUserId: rc.id, startsAt: new Date(clock.at - 1000).toISOString(), endsAt: new Date(clock.at + 3600e3).toISOString(), note: '' });
    const done = await approve(cs, rc);
    const d = done.steps[0].decisions[0];
    assert.equal(d.by, c.id);
    assert.equal(d.onBehalfOf, a.id);
    assert.equal(done.status, 'approved');
    assert.ok(!(await engine.inbox(rc, {})).items.some((x) => x.id === named.id), 'a step that names its approvers is not handed on');
    await refused(engine.view(named.id, rc), 404);
    for (const x of await db.listDelegations({ fromUserId: a.id })) await engine.revoke(a, x.id);
    for (const p of [a, c]) await db.updateUser(p.id, { roles: [{ roleId: 'teacher', scopeUnitId: org.dept.id }] });
    await access.reload(db);
  });

  await check(`approvals (${name}): a position nobody holds leaves the step waiting and tells the admins; never skipped`, async () => {
    const type = T('nobody');
    engine.registerType(type, { feature: 'workflow', name: { en: 'Nobody', th: 'ไม่มีผู้อนุมัติ' }, defaultSteps: [step('s1', [{ kind: 'role', roleId: 'dean', scope: 'case' }])] });
    mails.length = 0;
    let cs = await open(type, {});
    assert.equal(cs.status, 'pending');
    assert.equal(cs.steps[0].status, 'active');
    assert.deepEqual(cs.steps[0].assignees, []);
    assert.equal(cs.steps[0].stuckReason, 'no_holder');
    assert.equal((await engine.view(cs.id, admin)).steps[0].stuckReason, 'no_holder');
    assert.ok(mails.some((m) => m.kind === 'caseStuck' && m.to === admin.id), 'the admin is told');
    await db.updateUser(c.id, { roles: [{ roleId: 'teacher', scopeUnitId: org.dept.id }, { roleId: 'dean', scopeUnitId: org.fac.id }] });
    await access.reload(db);
    await engine.runSla();
    cs = await fresh(cs);
    assert.deepEqual(cs.steps[0].assignees, [c.id], 'found once someone holds the position');
    await db.updateUser(c.id, { roles: [{ roleId: 'teacher', scopeUnitId: org.dept.id }] });
    await access.reload(db);
  });

  await check(`approvals (${name}): the nearest holder of a position is chosen (department head of this department, else of the faculty)`, async () => {
    const type = T('nearest');
    engine.registerType(type, { feature: 'workflow', name: { en: 'Near', th: 'ใกล้' }, defaultSteps: [step('s1', [{ kind: 'role', roleId: 'department_head', scope: 'case' }])] });
    const near = await person('Head near', { roles: [{ roleId: 'department_head', scopeUnitId: org.dept.id }] });
    const far = await person('Head far', { roles: [{ roleId: 'department_head', scopeUnitId: org.fac.id }], unit: org.fac.id });
    await access.reload(db);
    const here = await open(type, {});
    assert.deepEqual(here.steps[0].assignees, [near.id]);
    const there = await open(type, {}, { unitId: org.dept2.id });
    assert.deepEqual(there.steps[0].assignees, [far.id]);
    await db.setAdvisors([{ userId: subject.id, advisorId: a.id, confirmed: true }]);
    const adv = T('advisor');
    engine.registerType(adv, { feature: 'workflow', name: { en: 'Adv', th: 'ที่ปรึกษา' }, defaultSteps: [step('s1', [{ kind: 'advisor' }])] });
    assert.deepEqual((await open(adv, {})).steps[0].assignees, [a.id]);
  });

  await check(`approvals (${name}): over the time limit the approvers are reminded; at twice the limit the next level is added`, async () => {
    const type = T('sla');
    engine.registerType(type, { feature: 'workflow', name: { en: 'Sla', th: 'กำหนดเวลา' }, defaultSteps: [step('s1', [ctxOf('x')], { slaHours: 1, escalateTo: ctxOf('boss') })] });
    let cs = await open(type, { x: [a.id], boss: [c.id] });
    assert.ok(cs.steps[0].dueAt);
    mails.length = 0;
    clock.at += 30 * 60e3;
    await engine.runSla();
    assert.equal(mails.filter((m) => m.args[1] && m.args[1].id === cs.id).length, 0, 'nothing before the limit');
    clock.at += 60 * 60e3;
    await engine.runSla();
    assert.ok(mails.some((m) => m.kind === 'caseTask' && m.to === a.id), 'reminded');
    await engine.runSla();
    assert.equal(mails.filter((m) => m.to === a.id).length, 1, 'reminded once');
    await refused(approve(cs, c), 404);
    clock.at += 60 * 60e3;
    await engine.runSla();
    cs = await fresh(cs);
    assert.ok(cs.steps[0].assignees.includes(c.id), 'escalated');
    assert.ok(mails.some((m) => m.kind === 'caseTask' && m.to === c.id));
    cs = await approve(cs, c);
    assert.equal(cs.status, 'approved');
  });

  await check(`approvals (${name}): bulk approval asks for the password once and answers per case`, async () => {
    const type = T('bulk');
    engine.registerType(type, { feature: 'workflow', name: { en: 'Bulk', th: 'หลายเรื่อง' }, defaultSteps: [step('s1', [ctxOf('x')], { requireProof: true })] });
    const one = await open(type, { x: [a.id] });
    const two = await open(type, { x: [a.id] });
    const notMine = await open(type, { x: [b.id] });
    let asked = 0;
    const results = await engine.bulk(a, [{ id: one.id, version: one.version }, { id: two.id, version: 'old' }, { id: notMine.id, version: notMine.version }, { id: 'nope', version: 'x' }], { action: 'approve', prove: async () => { asked += 1; } });
    assert.equal(asked, 1);
    assert.deepEqual(results.map((r) => [r.ok, r.error || '']), [[true, ''], [false, 'case_changed'], [false, 'not_found'], [false, 'not_found']]);
    assert.equal((await fresh(one)).status, 'approved');
    assert.equal((await fresh(two)).status, 'pending');
    await refused(engine.bulk(a, [{ id: two.id, version: two.version }], { action: 'reject', prove: ok }), 400);
  });

  await check(`approvals (${name}): two people deciding at the same moment never both count`, async () => {
    const type = T('race');
    engine.registerType(type, { feature: 'workflow', name: { en: 'Race', th: 'พร้อมกัน' }, defaultSteps: [step('s1', [ctxOf('x')]), step('s2', [ctxOf('y')])] });
    const cs = await open(type, { x: [a.id, b.id], y: [c.id] });
    const settled = await Promise.allSettled([approve(cs, a), approve(cs, b)]);
    assert.equal(settled.filter((s) => s.status === 'fulfilled').length, 1, JSON.stringify(settled.map((s) => s.reason && s.reason.code)));
    const after = await fresh(cs);
    assert.equal(after.steps[0].decisions.length, 1);
    assert.equal(after.steps[1].status, 'active');
    const all = T('race-all');
    engine.registerType(all, { feature: 'workflow', name: { en: 'Race all', th: 'พร้อมกันทุกคน' }, defaultSteps: [step('s1', [ctxOf('x')], { mode: 'all' })] });
    const both = await open(all, { x: [a.id, b.id] });
    await Promise.all([approve(both, a), approve(both, b)]);
    const end = await fresh(both);
    assert.equal(end.steps[0].decisions.length, 2);
    assert.equal(end.status, 'approved');
    const stale = await fresh(both);
    await db.updateCase(stale.id, { history: [...stale.history, { at: new Date().toISOString(), action: 'note' }] }, { expectedUpdatedAt: stale.updatedAt });
    await assert.rejects(db.updateCase(stale.id, { history: [] }, { expectedUpdatedAt: stale.updatedAt }), (e) => e instanceof ConflictError && e.field === 'case');
  });

  await check(`approvals (${name}): only the student or who asked may withdraw, and only while it is open; every step is in the history`, async () => {
    const type = T('cancel');
    engine.registerType(type, { feature: 'workflow', name: { en: 'Cancel', th: 'ยกเลิก' }, defaultSteps: [step('s1', [ctxOf('x')])] });
    const cs = await open(type, { x: [a.id] });
    await refused(engine.cancel(cs.id, a), 403);
    await refused(engine.cancel(cs.id, outsider), 404);
    const gone = await engine.cancel(cs.id, subject);
    assert.equal(gone.status, 'cancelled');
    await refused(engine.cancel(cs.id, subject), 409, 'case_closed');
    await refused(approve(gone, a), 409, 'case_closed');
    for (const action of ['workflow_started', 'workflow_decided', 'workflow_cancelled', 'workflow_changed']) assert.ok(audits.some((e) => e.action === action), action);
    const mine = await engine.mine(subject, {});
    assert.ok(mine.items.some((x) => x.id === cs.id && x.status === 'cancelled'));
  });

  await check(`approvals (${name}): the inbox lists only the work waiting for me, and filters by type`, async () => {
    const type = T('inbox');
    engine.registerType(type, { feature: 'workflow', name: { en: 'Inbox', th: 'กล่อง' }, defaultSteps: [step('s1', [ctxOf('x')])] });
    const cs = await open(type, { x: [b.id] });
    const box = await engine.inbox(b, { type });
    assert.deepEqual(box.items.map((x) => x.id), [cs.id]);
    assert.equal(box.total, 1);
    assert.equal((await engine.inbox(a, { type })).total, 0);
    assert.equal((await engine.summary(b)).waiting >= 1, true);
  });
}

async function jobChecks({ check }) {
  const { createJobs } = require('../../server/lib/jobs');
  await check('jobs: a job never runs twice at once, is skipped while its system is off, and its last run is kept', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-jobs-'));
    let off = false;
    const jobs = createJobs({ privateDir: dir, features: () => ({ on: (k) => !(off && k === 'workflow') }), start: false });
    let runs = 0;
    let release;
    jobs.every('test.slow', { minutes: 15, feature: 'workflow' }, async () => {
      runs += 1;
      await new Promise((r) => { release = r; });
      return { done: true };
    });
    const first = jobs.run('test.slow');
    const second = await jobs.run('test.slow');
    assert.equal(second.skipped, 'running');
    release();
    await first;
    assert.equal(runs, 1);
    jobs.every('test.fail', { minutes: 5 }, async () => { throw new Error('boom'); });
    await jobs.run('test.fail');
    off = true;
    assert.equal((await jobs.run('test.slow')).skipped, 'feature_off');
    const status = jobs.status();
    const slow = status.find((s) => s.name === 'test.slow');
    assert.equal(slow.lastOk, true);
    assert.deepEqual(slow.lastResult, { done: true });
    assert.equal(status.find((s) => s.name === 'test.fail').lastError, 'boom');
    jobs.stop();
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'jobs.json'), 'utf8'));
    assert.ok(saved['test.slow'].lastRunAt && saved['test.fail'].lastError === 'boom');
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

async function approvalHttpChecks({ check, call, signIn, signOut }) {
  const asStudent = () => signIn('64000001', 'scholaryx-demo');
  const asTeacher = () => signIn('teacher-001', 'scholaryx-teacher');
  const asAdmin = () => signIn('admin', 'scholaryx-admin');
  const ctx = {};

  await check('approvals http: signed out is refused; the inbox page opens for everyone signed in', async () => {
    signOut();
    assert.equal((await call('GET', '/api/workflow/inbox')).status, 401);
    await asStudent();
    assert.equal((await call('GET', '/inbox')).status, 200);
    const box = await call('GET', '/api/workflow/inbox');
    assert.equal(box.status, 200);
    assert.ok(Array.isArray(box.data.items));
  });

  await check('approvals http: a sample leave reaches the advisor; the student cannot decide; others get "not found"', async () => {
    await asStudent();
    const made = await call('POST', '/api/workflow/demo/leave', { body: { reason: 'ป่วย มีใบรับรองแพทย์', from: '2026-12-01', to: '2026-12-02' } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    ctx.case = made.data.case;
    assert.equal((await call('POST', `/api/workflow/cases/${ctx.case.id}/decide`, { body: { action: 'approve', version: ctx.case.version } })).data.error, 'own_case');
    const mine = await call('GET', '/api/workflow/mine');
    assert.ok(mine.data.items.some((x) => x.id === ctx.case.id));
    await signIn('staff-002', 'scholaryx-staff2');
    assert.equal((await call('GET', `/api/workflow/cases/${ctx.case.id}`)).status, 404);
    assert.equal((await call('POST', `/api/workflow/cases/${ctx.case.id}/decide`, { body: { action: 'approve', version: ctx.case.version } })).status, 404);
    await signIn('teacher-002', 'scholaryx-teacher2');
    assert.equal((await call('GET', `/api/workflow/cases/${ctx.case.id}`)).status, 404);
    await asTeacher();
    const box = await call('GET', '/api/workflow/inbox');
    assert.ok(box.data.items.some((x) => x.id === ctx.case.id), 'in the advisor inbox');
    assert.ok((await call('GET', '/api/workflow/summary')).data.waiting >= 1);
    const seen = await call('GET', `/api/workflow/cases/${ctx.case.id}`);
    assert.equal(seen.status, 200);
    assert.equal(seen.data.case.can.decide, true);
    assert.ok(seen.data.case.details.length >= 1);
    assert.equal((await call('POST', `/api/workflow/cases/${ctx.case.id}/decide`, { body: { action: 'approve', version: 'not-it' } })).data.error, 'case_changed');
    const done = await call('POST', `/api/workflow/cases/${ctx.case.id}/decide`, { body: { action: 'approve', version: ctx.case.version, note: 'เห็นควรอนุมัติ' } });
    assert.equal(done.status, 200, JSON.stringify(done.data));
    assert.equal((await call('POST', `/api/workflow/cases/${ctx.case.id}/decide`, { body: { action: 'approve', version: ctx.case.version } })).status, 403);
  });

  await check('approvals http: the admin sees the waiting step, edits flows only with the password, and it is in the history', async () => {
    await asAdmin();
    const seen = await call('GET', `/api/workflow/cases/${ctx.case.id}`);
    assert.equal(seen.status, 200);
    const types = await call('GET', '/api/admin/workflow/types');
    assert.equal(types.status, 200);
    const leave = types.data.types.find((x) => x.type === 'demo.leave');
    assert.ok(leave && leave.steps.length === 3);
    const steps = leave.steps.map((s) => ({ ...s, slaHours: 48 }));
    assert.equal((await call('POST', '/api/admin/workflow/flows/demo.leave', { body: { steps } })).data.error, 'proof_needed');
    assert.equal((await call('POST', '/api/admin/workflow/flows/demo.leave', { body: { steps: [{ ...steps[0], approvers: [{ kind: 'role', roleId: 'no_such_role' }] }], password: 'scholaryx-admin' } })).status, 400);
    const saved = await call('POST', '/api/admin/workflow/flows/demo.leave', { body: { steps, password: 'scholaryx-admin' } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.flow.steps[0].slaHours, 48);
    const audit = await call('GET', '/api/admin/audit/search?action=workflow_flow_changed&limit=5');
    assert.ok(audit.data.entries.length >= 1);
    const reset = await call('POST', '/api/admin/workflow/flows/demo.leave', { body: { reset: true, password: 'scholaryx-admin' } });
    assert.equal(reset.status, 200);
    assert.equal(reset.data.flow.custom, false);
    await asTeacher();
    assert.equal((await call('GET', '/api/admin/workflow/types')).status, 403);
  });

  await check('approvals http: hand over approvals to a colleague for a while, then take it back', async () => {
    const asStaff = () => signIn('staff-001', 'scholaryx-staff');
    await asStaff();
    const start = new Date(Date.now() - 60e3).toISOString();
    const end = new Date(Date.now() + 3 * 864e5).toISOString();
    assert.equal((await call('POST', '/api/me/delegations', { body: { to: 'staff-001', startsAt: start, endsAt: end } })).status, 400);
    assert.equal((await call('POST', '/api/me/delegations', { body: { to: '64000001', startsAt: start, endsAt: end } })).status, 400);
    assert.equal((await call('POST', '/api/me/delegations', { body: { to: 'teacher-003', startsAt: start, endsAt: end } })).data.fields.to, 'no_shared_duty');
    assert.equal((await call('POST', '/api/me/delegations', { body: { to: 'staff-002', startsAt: start, endsAt: end } })).data.error, 'proof_needed');
    const made = await call('POST', '/api/me/delegations', { body: { to: 'staff-002', startsAt: start, endsAt: end, note: 'ลาประชุม', password: 'scholaryx-staff' } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const list = await call('GET', '/api/me/delegations');
    assert.equal(list.data.canDelegate, true);
    assert.ok(list.data.given.some((d) => d.id === made.data.delegation.id && d.to.name));
    await signIn('staff-002', 'scholaryx-staff2');
    assert.ok((await call('GET', '/api/me/delegations')).data.received.some((d) => d.id === made.data.delegation.id));
    assert.equal((await call('POST', `/api/me/delegations/${made.data.delegation.id}/delete`, { body: {} })).status, 404);
    await asStaff();
    assert.equal((await call('POST', `/api/me/delegations/${made.data.delegation.id}/delete`, { body: {} })).status, 200);
    assert.equal((await call('GET', '/api/me/delegations')).data.given.length, 0);
  });

  await check('approvals http: sent back → changed by the student → starts again; bulk approval answers per case; the bell tells both sides', async () => {
    await asStudent();
    assert.equal((await call('POST', '/api/workflow/demo/leave', { body: { reason: 'x', from: '2026-12-14', to: '2026-12-01' } })).status, 400);
    const one = (await call('POST', '/api/workflow/demo/leave', { body: { reason: 'ไปต่างจังหวัด', from: '2026-12-10', to: '2026-12-11' } })).data.case;
    const two = (await call('POST', '/api/workflow/demo/leave', { body: { reason: 'ธุระครอบครัว', from: '2026-12-14', to: '2026-12-14' } })).data.case;
    await asTeacher();
    assert.equal((await call('POST', `/api/workflow/cases/${one.id}/decide`, { body: { action: 'return', version: one.version } })).status, 400);
    const back = await call('POST', `/api/workflow/cases/${one.id}/decide`, { body: { action: 'return', version: one.version, note: 'แนบหลักฐาน' } });
    assert.equal(back.data.case.status, 'returned');
    await asStudent();
    assert.ok((await call('GET', '/api/notifications')).data.items.some((n) => n.kind === 'case_decided' && n.caseId === one.id));
    const again = await call('POST', `/api/workflow/demo/leave/${one.id}`, { body: { reason: 'ไปต่างจังหวัด แนบหลักฐานแล้ว', from: '2026-12-10', to: '2026-12-11' } });
    assert.equal(again.status, 200, JSON.stringify(again.data));
    assert.equal(again.data.case.status, 'pending');
    assert.notEqual(again.data.case.version, one.version);
    assert.equal(again.data.case.steps[0].status, 'active');
    await asTeacher();
    assert.ok((await call('GET', '/api/notifications')).data.items.some((n) => n.kind === 'case_task'));
    const items = [{ id: one.id, version: one.version }, { id: two.id, version: two.version }, { id: one.id, version: again.data.case.version }];
    assert.equal((await call('POST', '/api/workflow/bulk', { body: { items, action: 'approve' } })).data.error, 'proof_needed', 'approving many at once needs the password');
    const bulk = await call('POST', '/api/workflow/bulk', { body: { items, action: 'approve', password: 'scholaryx-teacher' } });
    assert.equal(bulk.status, 200, JSON.stringify(bulk.data));
    assert.deepEqual(bulk.data.results.map((r) => [r.ok, r.error || '']), [[false, 'case_changed'], [true, ''], [true, '']]);
    assert.equal((await call('POST', '/api/workflow/bulk', { body: { items: [], action: 'approve' } })).status, 400);
    assert.equal((await call('GET', '/api/workflow/cases/nope')).status, 404);
    await asStudent();
    assert.equal((await call('POST', `/api/workflow/cases/${two.id}/cancel`, { body: {} })).data.case.status, 'cancelled');
    assert.equal((await call('POST', `/api/workflow/cases/${two.id}/cancel`, { body: {} })).data.error, 'case_closed');
  });
}

async function approvalChecks({ check, root, call, signIn, signOut }) {
  for (const entry of await openAdapters(root)) {
    try {
      await engineChecks({ check, name: entry.name, db: entry.db, made: entry.made });
    } finally {
      if (entry.made) await cleanupPostgres(entry).catch(() => {});
    }
  }
  await jobChecks({ check });
  if (call) await approvalHttpChecks({ check, call, signIn, signOut });
}

module.exports = { approvalChecks };
