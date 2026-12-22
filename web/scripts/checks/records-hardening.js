'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { world, refused, pdf } = require('./records');
const { makeWebp } = require('../lib/test-files');

const DAY = 864e5;
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

async function recordHardeningChecks({ check, root }) {
  const F = require('../../server/lib/records/fields');
  const R = require('../../server/lib/records/rights');
  const S = require('../../server/lib/records/store');
  const { readList } = require('../../server/lib/records/lists');
  const { createAdviseeCheck } = require('../../server/lib/records/advisees');
  const { createProtectedHolds } = require('../../server/lib/protected-holds');
  const { createFileStore } = require('../../server/lib/uploads');
  const workflow = require('../../server/lib/workflow');
  const RP = require('../../server/lib/record-photos');
  const said = [];
  const consoleWas = { log: console.log, warn: console.warn, error: console.error };
  const quiet = (fn) => async () => {
    for (const k of Object.keys(consoleWas)) console[k] = (...parts) => said.push(parts.map(String).join(' '));
    try {
      return await fn();
    } finally {
      Object.assign(console, consoleWas);
    }
  };
  const w = await world(root);
  const { db, raw, records, engine, access, ids, units, settings } = w;
  const held = new Set();
  access.useHolds((u) => (u && held.has(u.id) ? Date.now() + 3600e3 : 0));
  const fresh = (s) => db.findUserById(s.id || s);
  const valuesOf = async (s) => (await records.readRecord(await fresh(s))).values;
  const decide = async (who, caseId, action, note = 'a reason') => {
    const c = await db.getCase(caseId);
    return engine.decide(caseId, await fresh(who), { action, version: c.version, note }, { prove: async () => {} });
  };
  async function person(label, roles, home, extra = {}) {
    const id = `hd${crypto.randomBytes(4).toString('hex')}`;
    const made = await db.createUser({ studentId: id, email: `${id}@example.org`, name: label, faculty: '', passwordHash: 'x', role: extra.role || 'student', orgUnitId: home, roles });
    const patch = { ...extra };
    delete patch.role;
    if (Object.keys(patch).length) await db.updateUser(made.id, patch);
    await access.reload(db);
    return fresh(made.id);
  }
  const pupil = (label = 'Hardening Pupil') => person(label, [{ roleId: 'student', scopeUnitId: units.dept.id }], units.dept.id);
  const maker = await fresh(ids.registrar);
  const judge = ids.registrar2;
  const rowsOf = (caseId) => db.listRecordChanges({ caseId, limit: 5000 });
  const approvedBy = (c, who) => ({
    ...c,
    status: 'approved',
    steps: c.steps.map((s) => ({ ...s, status: 'done', decisions: [{ by: who, byName: '', onBehalfOf: null, action: 'approve', note: '', version: c.version, at: new Date().toISOString() }] })),
  });
  const evidenceId = async (s) => (await records.saveEvidence(await fresh(s), pdf())).evidence.id;
  const evidenceDir = (s) => path.join(w.tmp, 'uploads', s.studentId, 'record-evidence');
  const evidenceFiles = (s) => (fs.existsSync(evidenceDir(s)) ? fs.readdirSync(evidenceDir(s)) : []);

  await check('records hardening: an import approved while it is being sent leaves no row waiting on a closed case', quiet(async () => {
    const students = [await pupil('Import Race A'), await pupil('Import Race B'), await pupil('Import Race C')];
    const original = raw.createCase;
    let fired = false;
    let failed = null;
    raw.createCase = async function createCase(c) {
      const saved = await original.call(this, c);
      if (!fired && c.type === 'record.import') {
        fired = true;
        await decide(judge, saved.id, 'approve').catch((err) => { failed = err; });
      }
      return saved;
    };
    let out;
    try {
      out = await records.importBatch(maker, students.map((student) => ({ student, values: { 'other.interests': 'sent during the commit' }, resultsAsOf: null })));
    } finally {
      raw.createCase = original;
    }
    assert.ok(fired, 'the approval ran while the case was being made');
    const c = await db.getCase(out.caseId);
    const rows = await rowsOf(out.caseId);
    assert.equal(rows.length, 3, 'every row carries the case id');
    if (c.status !== 'pending') for (const row of rows) assert.notEqual(row.status, 'pending', `a row waits on a ${c.status} case`);
    if (c.status === 'approved') {
      for (const s of students) assert.equal((await valuesOf(s))['other.interests'], 'sent during the commit');
    } else {
      assert.ok(failed, 'the case stays open only when the early approval was refused');
    }
  }));

  await check('records hardening: carrying out an import checks every row again: an approver\'s own row or a row outside their units is never applied', quiet(async () => {
    const other = await pupil('Import Other');
    const self = await fresh(ids.studentRegistrar);
    const before = (await valuesOf(self))['other.interests'];
    const out = await records.importBatch(maker, [
      { student: other, values: { 'other.interests': 'from the file' }, resultsAsOf: null },
      { student: self, values: { 'other.interests': 'own row from the file' }, resultsAsOf: null },
    ]);
    await records.onDecided(approvedBy(await db.getCase(out.caseId), ids.studentRegistrar));
    const rows = await rowsOf(out.caseId);
    assert.notEqual(rows.find((r) => r.userId === self.id).status, 'applied', 'the approver\'s own row');
    assert.equal((await valuesOf(self))['other.interests'], before);
    assert.equal(rows.find((r) => r.userId === other.id).status, 'applied', 'the other row is the approver\'s to approve');

    const far = await pupil('Import Far');
    const second = await records.importBatch(maker, [{ student: far, values: { 'other.interests': 'outside the approver units' }, resultsAsOf: null }]);
    await records.onDecided(approvedBy(await db.getCase(second.caseId), ids.registrarOut));
    assert.notEqual((await rowsOf(second.caseId))[0].status, 'applied', 'a registrar of another faculty');
    assert.notEqual((await valuesOf(far))['other.interests'], 'outside the approver units');
  }));

  await check('records hardening: an import case binds its row count and row ids; a row added later stops the approval', quiet(async () => {
    const a = await pupil('Bound A');
    const b = await pupil('Bound B');
    const out = await records.importBatch(maker, [{ student: a, values: { 'other.interests': 'bound row' }, resultsAsOf: null }]);
    const p = (await db.getCase(out.caseId)).payload;
    assert.equal(p.count, 1);
    assert.ok(typeof p.digest === 'string' && p.digest.length >= 20, 'the payload carries a digest of the row ids');
    const rec = await records.readRecord(b);
    await db.createRecordChange({
      id: `rc_${crypto.randomBytes(12).toString('base64url')}`, userId: b.id, kind: 'import', group: 'import', fields: ['other.interests'],
      sealed: records.seal({ values: { 'other.interests': 'smuggled row' }, before: {} }), baseVersion: rec.version, baseHash: S.hashOf(b.id, rec.values, ['other.interests']),
      caseId: out.caseId, status: 'pending', createdBy: ids.registrar, createdAt: new Date().toISOString(),
    });
    await refused(decide(judge, out.caseId, 'approve'), 409, 'record_import_mismatch');
    await records.onDecided(approvedBy(await db.getCase(out.caseId), judge));
    assert.notEqual((await valuesOf(b))['other.interests'], 'smuggled row');
    assert.notEqual((await valuesOf(a))['other.interests'], 'bound row', 'nothing of a mismatched case is applied');
    for (const row of await rowsOf(out.caseId)) assert.notEqual(row.status, 'pending');
  }));

  await check('records hardening: an import that stopped half way leaves rows the regular sweep closes; an import case of the old shape still works', quiet(async () => {
    const v = await pupil('Import Crash');
    const createCase = raw.createCase;
    const update = raw.updateRecordChange;
    raw.createCase = async () => { throw Object.assign(new Error('stopped'), { code: 'stopped' }); };
    raw.updateRecordChange = async () => { throw Object.assign(new Error('stopped'), { code: 'stopped' }); };
    try {
      await assert.rejects(records.importBatch(maker, [{ student: v, values: { 'other.interests': 'never sent' }, resultsAsOf: null }]));
    } finally {
      raw.createCase = createCase;
      raw.updateRecordChange = update;
    }
    const left = await db.listRecordChanges({ userId: v.id, status: 'pending', limit: 10 });
    assert.equal(left.length, 1);
    await records.sweep({ now: Date.now() + 3600e3 });
    assert.equal((await db.getRecordChange(left[0].id)).status, 'withdrawn');

    const o = await pupil('Old Shape');
    const rec = await records.readRecord(o);
    const row = await db.createRecordChange({
      id: `rc_${crypto.randomBytes(12).toString('base64url')}`, userId: o.id, kind: 'import', group: 'import', fields: ['other.interests'],
      sealed: records.seal({ values: { 'other.interests': 'old shape' }, before: {} }), baseVersion: rec.version, baseHash: S.hashOf(o.id, rec.values, ['other.interests']),
      caseId: null, status: 'pending', createdBy: ids.registrar, createdAt: new Date().toISOString(),
    });
    const c = await engine.start({
      type: 'record.import', subjectUserId: ids.registrar, createdBy: ids.registrar, unitId: units.dept.id, title: { en: 'Old', th: 'เก่า' },
      payload: { changeId: row.id, kind: 'import', group: 'import', count: 1, fields: ['other.interests'] }, context: {},
    });
    await db.updateRecordChange(row.id, { caseId: c.id }, { from: 'pending' });
    await decide(judge, c.id, 'approve');
    assert.equal((await db.getRecordChange(row.id)).status, 'applied');
    assert.equal((await valuesOf(o))['other.interests'], 'old shape');
  }));

  await check('records hardening: a paused confirmed advisor sees no record anywhere, is not offered the advisees menu, and is told about the pause', quiet(async () => {
    const teacher = await person('Paused Advisor', [{ roleId: 'teacher', scopeUnitId: units.dept.id }], units.dept.id, { role: 'teacher' });
    const student = await pupil('Advised Pupil');
    await db.updateUser(student.id, { advisorId: teacher.id, advisorRecords: teacher.id });
    const s = await fresh(student);
    assert.ok(R.isAdvisor(access, teacher, s));
    assert.ok(R.visibleKeys(access, teacher, s).size > 0);
    held.add(teacher.id);
    try {
      assert.equal(R.isAdvisor(access, teacher, s), false);
      assert.equal(R.visibleKeys(access, teacher, s).size, 0);
      assert.equal(R.canOpen(access, teacher, s), false);
      await refused(records.view(teacher, s), 404);
      await refused(records.historyOf(teacher, s), 404);
      assert.equal(await records.exportValues(teacher, s), null);
      assert.equal(await createAdviseeCheck()(db, teacher, access), false, '/api/me offers no advisees');
    } finally {
      held.delete(teacher.id);
    }
    assert.equal(await createAdviseeCheck()(db, teacher, access), true);
    assert.ok((await records.view(teacher, s)).record);
    const holds = createProtectedHolds({ db, settings, access });
    assert.equal(await holds.applies(teacher), true, 'a confirmed advisor is told about a pause');
    const plain = await person('Teacher Without Advisees', [{ roleId: 'teacher', scopeUnitId: units.dept.id }], units.dept.id, { role: 'teacher' });
    assert.equal(await holds.applies(plain), false);
  }));

  await check('records hardening: a paused student cannot withdraw a record or photo case through the approval routes and sees no details or notes of it', quiet(async () => {
    const s = await pupil('Paused Owner');
    const open = (await records.submit(await fresh(s), { group: 'current', values: { 'current.soi': 'Soi One' } })).change;
    held.add(s.id);
    try {
      await refused(engine.cancel(open.caseId, await fresh(s)), 403, 'protected_hold');
    } finally {
      held.delete(s.id);
    }
    assert.equal((await db.getCase(open.caseId)).status, 'pending');
    await decide(judge, open.caseId, 'return', 'NOTE-FOR-THE-OWNER');
    assert.ok((await engine.view(open.caseId, await fresh(s))).details.length, 'the owner sees the details when not paused');
    held.add(s.id);
    try {
      const v = await engine.view(open.caseId, await fresh(s));
      assert.deepEqual(v.details, []);
      assert.equal(v.href, '');
      assert.ok(!JSON.stringify(v).includes('NOTE-FOR-THE-OWNER'), 'no note while paused');
      const notes = await engine.notificationsFor(await fresh(s), 0);
      assert.ok(notes.some((n) => n.caseId === open.caseId), 'the notice itself stays');
      assert.ok(!JSON.stringify(notes).includes('NOTE-FOR-THE-OWNER'));
    } finally {
      held.delete(s.id);
    }
    assert.ok(JSON.stringify(await engine.view(open.caseId, await fresh(s))).includes('NOTE-FOR-THE-OWNER'));

    RP.registerType(workflow);
    const uploads = createFileStore(path.join(w.tmp, 'photo-uploads'));
    const flow = RP.attach({ db, settings, access, features: { on: () => true }, workflow: engine, uploads, mail: w.mails });
    const photo = Buffer.concat([await makeWebp(600, 800), await makeWebp(128, 128)]);
    const sent = await flow.submit(await fresh(s), photo, '0,0,600');
    held.add(s.id);
    try {
      await refused(engine.cancel(sent.caseId, await fresh(s)), 403, 'protected_hold');
      assert.deepEqual((await engine.view(sent.caseId, await fresh(s))).details, []);
    } finally {
      held.delete(s.id);
    }
    assert.equal((await db.getCase(sent.caseId)).status, 'pending');
  }));

  await check('records hardening: /api/me/avatar does not serve the record photo square to a paused student', quiet(async () => {
    const s = await pupil('Paused Picture');
    const uploads = createFileStore(path.join(w.tmp, 'avatar-uploads'));
    const square = await makeWebp(128, 128);
    const storeId = await uploads.save(square, { owner: s.studentId, area: 'profile', ext: 'webp' });
    const avatar = { storeId, sha256: crypto.createHash('sha256').update(square).digest('hex'), size: square.length, updatedAt: new Date().toISOString() };
    const routes = new Map();
    require('../../server/api/avatar').register((method, url, fn) => routes.set(`${method} ${url}`, fn), {
      db: { setUserAvatar: async () => null }, uploads, rateLimits: { take: () => {} }, features: { on: () => true }, access,
    });
    const get = routes.get('GET /api/me/avatar');
    const user = { ...(await fresh(s)), avatar };
    const sent = [];
    const res = { writeHead: (status) => sent.push(status), end: () => {} };
    await get({ req: { method: 'GET', headers: {} }, res, user });
    assert.deepEqual(sent, [200]);
    held.add(s.id);
    try {
      await refused(get({ req: { method: 'GET', headers: {} }, res, user }), 404);
    } finally {
      held.delete(s.id);
    }
  }));

  await check('records hardening: record text with half of a surrogate pair is refused; list names stay well formed', quiet(async () => {
    const text = F.BY_KEY.get('current.soi');
    for (const bad of ['Soi \uD800 One', 'Soi \uDC00', '\uDBFF']) assert.throws(() => F.cleanValue(text, bad), (e) => e.code === 'invalid', JSON.stringify(bad));
    assert.equal(F.cleanValue(text, 'Soi 😀 One'), 'Soi 😀 One');
    assert.throws(() => F.cleanValue(F.BY_KEY.get('name.th'), 'ชื่อ\uD800'), (e) => e.code === 'invalid');
    assert.throws(() => F.cleanValue(F.BY_KEY.get('guardian.name'), { th: 'ผู้ปกครอง', en: 'Guard\uDC00' }), (e) => e.code === 'invalid' || e.code === 'too_long');
    assert.throws(() => F.cleanValue(F.BY_KEY.get('father.occupation'), { other: 'Work\uD800' }), (e) => e.code === 'invalid');
    assert.throws(() => F.cleanValue(F.BY_KEY.get('current.province'), { abroad: true, typed: 'Town\uD800' }), (e) => e.code === 'invalid');
    const s = await pupil('Surrogate Pupil');
    await refused(records.submit(await fresh(s), { group: 'current', values: { 'current.soi': 'Soi \uD800' } }), 400, 'invalid_fields');
    const long = readList({ list: 'level', items: [{ key: 'k1', name: { en: `${'a'.repeat(119)}😀`, th: 'ระดับ' } }] }, settings);
    assert.ok(!LONE.test(long.items[0].name.en), 'a cut name keeps whole characters');
    assert.throws(() => readList({ list: 'level', items: [{ key: 'k1', name: { en: 'Level\uD800', th: 'ระดับ' } }] }, settings), (e) => e.status === 400);
  }));

  await check('records hardening: a change gets its case id before the case starts; a change left without a case can be withdrawn and replaced', quiet(async () => {
    const s = await pupil('Case First');
    const start = engine.start;
    let atStart = null;
    engine.start = async (args) => {
      if (args.payload && args.payload.changeId) atStart = { row: await db.getRecordChange(args.payload.changeId), id: args.id };
      return start(args);
    };
    let made;
    try {
      made = (await records.submit(await fresh(s), { group: 'current', values: { 'current.road': 'Road One' } })).change;
    } finally {
      engine.start = start;
    }
    assert.ok(atStart && atStart.row.caseId, 'the change carries its case id before the case starts');
    assert.equal(atStart.id, atStart.row.caseId);
    assert.equal(made.caseId, atStart.row.caseId);

    const t = await pupil('Caseless');
    const rec = await records.readRecord(t);
    const stuck = await db.createRecordChange({
      id: `rc_${crypto.randomBytes(12).toString('base64url')}`, userId: t.id, kind: 'change', group: 'current', fields: ['current.road'],
      sealed: records.seal({ values: { 'current.road': 'Stuck Road' }, before: {} }), baseVersion: rec.version, baseHash: S.hashOf(t.id, rec.values, ['current.road']),
      caseId: null, status: 'pending', createdBy: t.id, createdAt: new Date(Date.now() - DAY).toISOString(),
    });
    assert.equal((await records.withdraw(await fresh(t), stuck.id)).change.status, 'withdrawn');

    const lost = await db.createRecordChange({
      id: `rc_${crypto.randomBytes(12).toString('base64url')}`, userId: t.id, kind: 'change', group: 'current', fields: ['current.road'],
      sealed: records.seal({ values: { 'current.road': 'Lost Road' }, before: {} }), baseVersion: rec.version, baseHash: S.hashOf(t.id, rec.values, ['current.road']),
      caseId: 'wf_neverstartedcase0', status: 'pending', createdBy: t.id, createdAt: new Date(Date.now() - DAY).toISOString(),
    });
    const next = (await records.submit(await fresh(t), { group: 'current', values: { 'current.road': 'New Road' } })).change;
    assert.equal((await db.getRecordChange(lost.id)).status, 'withdrawn', 'a change whose case never started makes way');
    assert.ok(next.caseId);

    const u = await pupil('Unlinked');
    const urec = await records.readRecord(u);
    const unlinked = await db.createRecordChange({
      id: `rc_${crypto.randomBytes(12).toString('base64url')}`, userId: u.id, kind: 'change', group: 'current', fields: ['current.road'],
      sealed: records.seal({ values: { 'current.road': 'Unlinked Road' }, before: {} }), baseVersion: urec.version, baseHash: S.hashOf(u.id, urec.values, ['current.road']),
      caseId: null, status: 'pending', createdBy: u.id, createdAt: new Date(Date.now() - DAY).toISOString(),
    });
    const c = await engine.start({
      type: 'record.change', subjectUserId: u.id, createdBy: u.id, unitId: units.dept.id, title: { en: 'Old', th: 'เก่า' },
      payload: { changeId: unlinked.id, kind: 'change', group: 'current', fields: ['current.road'] }, context: {},
    });
    assert.equal((await records.withdraw(await fresh(u), unlinked.id)).change.status, 'withdrawn');
    assert.equal((await db.getCase(c.id)).status, 'cancelled', 'its case is withdrawn with it');
  }));

  await check('records hardening: evidence of withdrawn, rejected and stale changes expires; applied evidence stays; a student has a byte quota', quiet(async () => {
    const s = await pupil('Evidence Owner');
    const first = (await records.submit(await fresh(s), { group: 'education', values: { 'name.en': 'Evidence Owner Two' }, evidenceFileId: await evidenceId(s) })).change;
    await records.withdraw(await fresh(s), first.id);
    const second = (await records.submit(await fresh(s), { group: 'education', values: { 'name.en': 'Evidence Owner Three' }, evidenceFileId: await evidenceId(s) })).change;
    await decide(judge, second.caseId, 'approve');
    assert.equal(evidenceFiles(s).length, 2);
    const old = new Date(Date.now() - 30 * DAY).toISOString();
    await db.updateRecordChange(first.id, { decidedAt: old });
    await db.updateRecordChange(second.id, { decidedAt: old });
    await records.sweep();
    const left = evidenceFiles(s);
    assert.equal(left.length, 1, 'the withdrawn change\'s evidence is gone');
    assert.ok((await records.evidenceOf(await fresh(judge), second.id)).buffer.length, 'the applied change keeps its evidence');

    const q = await pupil('Quota Owner');
    fs.mkdirSync(evidenceDir(q), { recursive: true });
    for (let i = 0; i < 6; i += 1) fs.writeFileSync(path.join(evidenceDir(q), `${crypto.randomBytes(16).toString('hex')}.pdf`), Buffer.alloc(10 * 1024 * 1024));
    await refused(records.saveEvidence(await fresh(q), pdf()), 409, 'record_evidence_quota');
  }));

  await check('records hardening: a name follows the account name only in the same language and never silently', quiet(async () => {
    const thai = await pupil('ชื่อไทย เดิม');
    const a = (await records.submit(await fresh(thai), { group: 'education', values: { 'name.th': 'Latin In The Thai Box' }, evidenceFileId: await evidenceId(thai) })).change;
    await decide(judge, a.caseId, 'approve');
    assert.equal((await fresh(thai)).name, 'ชื่อไทย เดิม', 'a Latin name never replaces a Thai account name');

    const moved = await pupil('Old English');
    const stored = (await records.submit(await fresh(moved), { group: 'current', values: { 'current.soi': 'Soi Stored' } })).change;
    await decide(judge, stored.caseId, 'approve');
    assert.equal((await valuesOf(moved))['name.en'], 'Old English');
    await db.updateUser(moved.id, { name: 'Renamed Elsewhere' });
    const b = (await records.submit(await fresh(moved), { group: 'education', values: { 'name.th': 'ชื่อใหม่ ไทย' }, evidenceFileId: await evidenceId(moved) })).change;
    await decide(judge, b.caseId, 'approve');
    assert.equal((await valuesOf(moved))['name.en'], 'Renamed Elsewhere');
    const history = (await records.historyOf(await fresh(judge), await fresh(moved))).history;
    const from = history.find((h) => h.action === 'from_account');
    assert.ok(from, 'the history says the English name came from the account');
    assert.deepEqual(from.fields, ['name.en']);
  }));

  await check('records hardening: an import that meets a consent withdrawal keeps no sealed sensitive value', quiet(async () => {
    const s = await pupil('Consent Race');
    await records.setConsent(await fresh(s), true);
    const one = raw.createRecordChange;
    const many = raw.createRecordChanges;
    let fired = false;
    const first = async () => {
      if (fired) return;
      fired = true;
      await records.setConsent(await fresh(s), false);
    };
    raw.createRecordChange = async function createRecordChange(...args) {
      await first();
      return one.apply(this, args);
    };
    if (many) {
      raw.createRecordChanges = async function createRecordChanges(...args) {
        await first();
        return many.apply(this, args);
      };
    }
    try {
      await records.importBatch(maker, [{ student: await fresh(s), values: { religion: 'islam' }, resultsAsOf: null }]);
    } finally {
      raw.createRecordChange = one;
      if (many) raw.createRecordChanges = many;
    }
    assert.ok(fired);
    for (const row of await db.listRecordChanges({ userId: s.id, limit: 50 })) {
      const inner = records.unseal(row.sealed);
      assert.ok(!inner.values || inner.values.religion === undefined, `row ${row.status} keeps a sealed religion`);
      assert.notEqual(row.status, 'pending');
    }
  }));

  await check('records hardening: import rows are written in bulk and the unit of an import case and the advisees check use targeted queries', quiet(async () => {
    const students = [];
    for (let i = 0; i < 5; i += 1) students.push(await pupil(`Bulk ${i}`));
    const counted = ['createRecordChange', 'createRecordChanges', 'updateRecordChange', 'addRecordHistory', 'listUsers', 'findUserById'];
    const calls = Object.fromEntries(counted.map((k) => [k, []]));
    const kept = Object.fromEntries(counted.map((k) => [k, raw[k]]));
    const watch = () => {
      for (const k of counted) {
        if (typeof kept[k] !== 'function') continue;
        raw[k] = function counting(...args) {
          calls[k].push(args);
          return kept[k].apply(this, args);
        };
      }
    };
    const unwatch = () => { for (const k of counted) if (kept[k]) raw[k] = kept[k]; };
    watch();
    let out;
    try {
      out = await records.importBatch(maker, students.map((student) => ({ student, values: { 'other.interests': 'bulk' }, resultsAsOf: null })));
    } finally {
      unwatch();
    }
    const rowWrites = calls.createRecordChange.length + calls.createRecordChanges.length + calls.updateRecordChange.length + calls.addRecordHistory.length;
    assert.ok(rowWrites <= 2, `writes for five rows: ${rowWrites}`);
    const teacher = await fresh(ids.teacher);
    const imported = await db.getCase(out.caseId);
    for (const k of counted) calls[k].length = 0;
    watch();
    try {
      const unit = await records.currentUnit(imported);
      assert.equal(unit, units.dept.id);
      await createAdviseeCheck()(db, teacher, access);
    } finally {
      unwatch();
    }
    assert.equal(calls.findUserById.length, 0, 'no lookup per row');
    for (const [filter] of calls.listUsers) assert.ok(filter && (Array.isArray(filter.ids) || filter.advisorId || filter.advisorRecords), `listUsers ${JSON.stringify(filter)}`);
  }));
}

module.exports = { recordHardeningChecks };
