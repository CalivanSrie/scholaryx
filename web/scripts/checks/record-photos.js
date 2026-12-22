'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { world, refused } = require('./request-approvals');
const { makeWebp } = require('../lib/test-files');
const { recordPhotoGuardChecks } = require('./record-photo-guard');

const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');

async function unitChecks({ check, w }) {
  const RP = require('../../server/lib/record-photos');
  const workflow = require('../../server/lib/workflow');
  const vault = require('../../server/lib/vault');
  const { createFileStore } = require('../../server/lib/uploads');
  const { db, access, people: p, units } = w;
  RP.registerType(workflow);
  const uploads = createFileStore(path.join(w.tmp, 'uploads'));
  const locked = new Set();
  const demoGuard = { isProtected: (u) => Boolean(u) && locked.has(u.id) };
  const audits = w.audits;
  const flow = RP.attach({ ...w.ctx, uploads, demoGuard, features: { on: () => true } });

  await db.createRole({ id: 'rp_registrar', name: { en: 'Record approver', th: 'ผู้อนุมัติระเบียน' }, permissions: ['records.approve', 'records.view'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  await db.createRole({ id: 'rp_viewer', name: { en: 'Record viewer', th: 'ผู้ดูระเบียน' }, permissions: ['records.view'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  const person = async (label, roles, home) => {
    const id = `rp${crypto.randomBytes(3).toString('hex')}`;
    const u = await db.createUser({ studentId: id, email: `${id}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'student', orgUnitId: home, roles });
    await require('../lib/grant-keeper').confirmHolders(db, u.id);
    return db.findUserById(u.id);
  };
  const approver = await person('Approver A', [{ roleId: 'rp_registrar', scopeUnitId: units.fac.id }], units.fac.id);
  const viewer = await person('Viewer V', [{ roleId: 'rp_viewer', scopeUnitId: units.dept.id }], units.dept.id);
  const { newUnitId } = require('../../server/lib/org');
  const otherFaculty = await db.createOrgUnit({ id: newUnitId(), kind: 'faculty', parentId: units.campus.id, code: 'rp-other', name: { en: 'rp-other', th: 'rp-other' }, subtype: 'faculty', siteCode: '', active: true, sort: 9 });
  const farViewer = await person('Viewer Far', [{ roleId: 'rp_viewer', scopeUnitId: otherFaculty.id }], otherFaculty.id);
  const selfApprover = await person('Student Approver', [{ roleId: 'student', scopeUnitId: units.dept.id }, { roleId: 'rp_registrar', scopeUnitId: units.dept.id }], units.dept.id);
  const student = await person('Student Photo', [{ roleId: 'student', scopeUnitId: units.dept.id }], units.dept.id);
  await access.reload(db);

  const photo = await makeWebp(600, 800);
  const square = await makeWebp(128, 128);
  const body = (a = photo, b = square) => Buffer.concat([a, b]);
  const userOf = (u) => db.findUserById(u.id);
  const decide = async (photoView, user, action, note = '') => {
    const c = await db.getCase(photoView.caseId);
    return w.engine.decide(c.id, user, { action, version: c.version, note }, { prove: async () => {} });
  };

  await check('record photo: only a 3:4 WebP of at least 600 × 800 with a square profile picture and a crop inside it is accepted', async () => {
    const s = await userOf(student);
    await refused(flow.submit(s, body(await makeWebp(600, 600)), '0,0,600'), 422, 'photo_shape');
    await refused(flow.submit(s, body(await makeWebp(300, 400)), '0,0,300'), 422, 'photo_shape');
    await refused(flow.submit(s, photo, '0,0,600'), 422, 'avatar_missing');
    await refused(flow.submit(s, body(photo, await makeWebp(120, 100)), '0,0,600'), 422, 'image_not_square');
    await refused(flow.submit(s, body(), '100,300,600'), 422, 'crop_invalid');
    await refused(flow.submit(s, body(), 'x'), 422, 'crop_invalid');
    await refused(flow.submit(await userOf(p.teacher), body(), '0,100,600'), 403, 'records_students_only');
    assert.equal((await db.listRecordPhotos(s.id)).length, 0);
  });

  let first;
  await check('record photo: a sent photo waits for approval, encrypted at rest in record-photo; the avatar stays as it was; one pending photo per student', async () => {
    const s = await userOf(student);
    first = await flow.submit(s, body(), '0,100,600');
    assert.equal(first.status, 'pending');
    assert.ok(first.caseId);
    const row = await db.getRecordPhoto(first.id);
    for (const id of [row.storeId, row.avatarStoreId]) {
      assert.match(id, new RegExp(`^${s.studentId}/record-photo/[a-f0-9]{32}\\.webp$`));
      const raw = fs.readFileSync(uploads.path(id));
      assert.ok(vault.isSealed(raw), 'sealed on disk');
      assert.ok(!raw.includes(photo.subarray(0, 64)), 'no plain bytes');
    }
    assert.equal((await userOf(student)).avatar, undefined);
    await refused(flow.submit(s, body(), '0,100,600'), 409, 'photo_pending');
    await assert.rejects(db.createRecordPhoto({ userId: s.id, status: 'pending' }), (e) => e.code === 'SCX_CONFLICT');
    assert.deepEqual((await flow.mine(s)).pending.id, first.id);
    assert.equal((await flow.mine(s)).current, null);
  });

  await check('record photo: a pending photo survives clearArea of the profile folder', async () => {
    const s = await userOf(student);
    const row = await db.getRecordPhoto(first.id);
    await uploads.clearArea(s.studentId, 'profile');
    assert.ok(uploads.exists(row.storeId) && uploads.exists(row.avatarStoreId));
  });

  await check('record photo: only the owner, the approver of its case and records.view holders in scope open it; every read by someone else is logged', async () => {
    const s = await userOf(student);
    const own = await flow.open(s, first.id, '');
    assert.equal(own.own, true);
    assert.ok((await uploads.read(own.file.storeId, own.file.sha256)).equals(photo));
    const sq = await flow.open(s, first.id, 'avatar');
    assert.ok((await uploads.read(sq.file.storeId, sq.file.sha256)).equals(square));
    const c = await db.getCase(first.caseId);
    assert.ok(c.steps[0].assignees.includes(approver.id), 'the approver is asked');
    assert.ok(!c.steps[0].assignees.includes(s.id));
    assert.equal((await flow.open(approver, first.id, '')).own, false);
    assert.equal((await flow.open(viewer, first.id, '')).own, false);
    await refused(flow.open(farViewer, first.id, ''), 404, 'not_found');
    await refused(flow.open(p.other, first.id, ''), 404, 'not_found');
    await refused(flow.open(p.staff, first.id, ''), 404, 'not_found');
    await refused(flow.of(p.other, s.id), 404, 'not_found');
    assert.equal((await flow.of(viewer, s.id)).pending.id, first.id);
    const before = audits.length;
    await flow.logView(viewer, await db.getRecordPhoto(first.id), '127.0.0.1');
    const logged = audits.slice(before);
    assert.deepEqual(logged.map((a) => [a.action, a.by, a.name]), [['record_photo_viewed', viewer.id, first.id]]);
  });

  await check('record photo: nobody approves their own photo, even holding records.approve', async () => {
    const me = await userOf(selfApprover);
    const mine = await flow.submit(me, body(), '0,0,600');
    const c = await db.getCase(mine.caseId);
    assert.ok(!c.steps[0].assignees.includes(me.id), 'not asked to decide their own photo');
    await refused(w.engine.decide(c.id, me, { action: 'approve', version: c.version, note: '' }, { prove: async () => {} }), 403, 'own_case');
    await refused(flow.guard(c, { action: 'approve', user: me }), 403, 'own_case');
    assert.equal((await db.getRecordPhoto(mine.id)).status, 'pending');
    assert.equal((await userOf(me)).avatar, undefined);
    await flow.withdraw(me, mine.id);
  });

  await check('record photo: approval sets the profile picture from the square; a later rejection and a withdrawal leave it as it was', async () => {
    const s = await userOf(student);
    await refused(flow.withdraw(p.other, first.id), 404, 'not_found');
    const done = await decide(first, approver, 'approve');
    assert.equal(done.status, 'approved');
    await w.engine.runEffect(await db.getCase(first.caseId));
    const row = await db.getRecordPhoto(first.id);
    assert.equal(row.status, 'applied');
    assert.equal(row.decidedBy, approver.id);
    const after = await userOf(student);
    const firstAvatar = { ...after.avatar };
    assert.equal(after.avatar.sha256, row.avatarSha256);
    assert.match(after.avatar.storeId, new RegExp(`^${s.studentId}/profile/`));
    assert.ok((await uploads.read(after.avatar.storeId, after.avatar.sha256)).equals(square));
    assert.equal((await flow.mine(s)).current.id, first.id);

    const second = await flow.submit(after, body(photo, await makeWebp(96, 96)), '0,0,600');
    await refused(decide(second, approver, 'reject', ''), 400, 'invalid_fields');
    await decide(second, approver, 'reject', 'Face not clear');
    await w.engine.runEffect(await db.getCase(second.caseId));
    const rejected = await db.getRecordPhoto(second.id);
    assert.equal(rejected.status, 'rejected');
    assert.deepEqual([rejected.storeId, rejected.avatarStoreId], ['', '']);
    assert.equal((await userOf(student)).avatar.sha256, firstAvatar.sha256, 'rejected: the old picture stays');

    const third = await flow.submit(after, body(photo, await makeWebp(80, 80)), '0,0,600');
    const thirdRow = await db.getRecordPhoto(third.id);
    const out = await flow.withdraw(after, third.id);
    assert.equal(out.status, 'withdrawn');
    assert.equal((await db.getCase(third.caseId)).status, 'cancelled');
    assert.ok(!uploads.exists(thirdRow.storeId) && !uploads.exists(thirdRow.avatarStoreId), 'withdrawn files are deleted');
    assert.equal((await userOf(student)).avatar.sha256, firstAvatar.sha256, 'withdrawn: the old picture stays');
    await refused(flow.withdraw(after, third.id), 409, 'not_pending');
    assert.equal((await flow.mine(after)).current.id, first.id);

    const fourth = await flow.submit(after, body(photo, await makeWebp(72, 72)), '0,0,600');
    await decide(fourth, approver, 'approve');
    await w.engine.runEffect(await db.getCase(fourth.caseId));
    assert.equal((await db.getRecordPhoto(fourth.id)).status, 'applied');
    assert.notEqual((await userOf(student)).avatar.sha256, firstAvatar.sha256, 'the newly approved picture is used');
    const replaced = await db.getRecordPhoto(first.id);
    assert.equal(replaced.status, 'replaced');
    assert.ok(!uploads.exists(row.storeId), 'the replaced photo is deleted');
    assert.ok(!uploads.exists(firstAvatar.storeId), 'the old profile picture file is deleted');
    await w.engine.runEffect(await db.getCase(fourth.caseId), { force: true });
    assert.equal((await db.getRecordPhoto(fourth.id)).status, 'applied', 'applied once');
  });

  await check('record photo: photos of protected demo accounts are locked: no sending, withdrawing or approving', async () => {
    const s = await userOf(student);
    const pending = await flow.submit(s, body(), '0,0,600');
    locked.add(s.id);
    try {
      await refused(flow.submit(s, body(), '0,0,600'), 403, 'demo_locked');
      await refused(flow.withdraw(s, pending.id), 403, 'demo_locked');
      const c = await db.getCase(pending.caseId);
      await refused(w.engine.decide(c.id, approver, { action: 'approve', version: c.version, note: '' }, { prove: async () => {} }), 403, 'demo_locked');
      assert.equal((await db.getRecordPhoto(pending.id)).status, 'pending');
    } finally {
      locked.delete(s.id);
    }
    await flow.withdraw(s, pending.id);
  });

  await check('record photo: with studentRecords on, students cannot set or remove the avatar themselves; staff and teachers can; off = as before', async () => {
    const on = { on: () => true };
    const off = { on: (k) => k !== 'studentRecords' };
    assert.equal(RP.avatarByRecord(on, access, await userOf(student)), true);
    assert.equal(RP.avatarByRecord(on, access, p.teacher), false);
    assert.equal(RP.avatarByRecord(on, access, p.staff), false);
    assert.equal(RP.avatarByRecord(off, access, await userOf(student)), false);
    const offFlow = RP.createRecordPhotoFlow({ db, access, uploads, settings: w.settings, features: off, engine: () => w.engine });
    await refused(offFlow.mine(await userOf(student)), 404, 'not_found');
  });
}

async function staticChecks({ check, root }) {
  await check('record photo: routes, demo locks, storage and texts are wired', async () => {
    const { OWN_ACCOUNT_ROUTES } = require('../../server/lib/demo-guard');
    const locks = (p) => OWN_ACCOUNT_ROUTES.some(([m, re]) => m === 'POST' && re.test(p));
    assert.ok(locks('/api/records/me/photo'));
    assert.ok(locks('/api/records/me/photo/removal'));
    assert.ok(locks('/api/records/photos/abc/withdraw'));
    assert.ok(read(root, 'server/db/schema.postgres.sql').includes('CREATE UNIQUE INDEX IF NOT EXISTS scx_record_photos_one_pending'));
    assert.ok(read(root, 'server/db/CONTRACT.md').includes('createRecordPhoto(row)'));
    assert.ok(read(root, 'server/db/schema.postgres.sql').includes('ALTER TABLE scx_record_photos ADD COLUMN IF NOT EXISTS kind'));
    assert.match(read(root, 'server/db/adapters/postgres.js'), /crop, case_id, created_at, kind\)/);
    assert.ok(read(root, 'server/router.js').includes("require('./api/record-photos')"));
    const avatar = read(root, 'server/api/avatar.js');
    assert.equal((avatar.match(/refuseStudents\(user\)/g) || []).length, 2, 'both avatar writes refuse students');
    for (const lang of ['en', 'th']) {
      const dict = JSON.parse(read(root, `public/i18n/${lang}.json`));
      for (const key of ['recphoto.send', 'recphoto.remove', 'recphoto.removeSend', 'recphoto.error.nothingToRemove', 'recphoto.error.alreadyDecided', 'admin.audit.record_photo_removed', 'admin.audit.record_photo_removal_sent', 'recphoto.error.photoPending', 'admin.audit.record_photo_viewed']) assert.ok(dict[key], `${lang} ${key}`);
    }
  });
}

async function httpChecks({ check, call, upload, signIn, student }) {
  const photo = await makeWebp(600, 800);
  const square = await makeWebp(128, 128);
  await check('record photo http: a student cannot change or remove the avatar at /api/me/avatar*; a teacher still can', async () => {
    await signIn(student.id, student.password);
    assert.equal((await call('GET', '/api/me')).data.canSetAvatar, false);
    const up = await upload('/api/me/avatar', square, 'me.webp');
    assert.deepEqual([up.status, up.data.error], [403, 'avatar_by_record']);
    const del = await call('POST', '/api/me/avatar/delete', { body: {} });
    assert.deepEqual([del.status, del.data.error], [403, 'avatar_by_record']);
    await signIn('teacher-001', 'scholaryx-teacher');
    assert.equal((await call('GET', '/api/me')).data.canSetAvatar, true);
    assert.equal((await upload('/api/me/avatar', square, 'me.webp')).status, 200);
    assert.equal((await call('POST', '/api/me/avatar/delete', { body: {} })).status, 200);
    assert.equal((await upload('/api/records/me/photo', Buffer.concat([photo, square]), 'p.webp', { headers: { 'X-Photo-Crop': '0,0,600' } })).status, 403);
  });

  await check('record photo http: a student sends a photo, sees it pending, opens it, cannot send a second, and withdraws it', async () => {
    await signIn(student.id, student.password);
    const sent = await upload('/api/records/me/photo', Buffer.concat([photo, square]), 'p.webp', { headers: { 'X-Photo-Crop': '0,100,600' } });
    assert.equal(sent.status, 200, JSON.stringify(sent.data));
    const id = sent.data.photo.id;
    const mine = await call('GET', '/api/records/me/photo');
    assert.equal(mine.headers.get('cache-control'), 'no-store');
    assert.equal(mine.data.pending.id, id);
    const shown = await call('GET', `/api/records/photos/${id}?part=avatar`, { raw: true });
    assert.equal(shown.status, 200);
    assert.ok(Buffer.from(shown.data).equals(square));
    assert.match(shown.headers.get('cache-control'), /no-store/);
    assert.equal((await upload('/api/records/me/photo', Buffer.concat([photo, square]), 'p.webp', { headers: { 'X-Photo-Crop': '0,100,600' } })).status, 409);
    await signIn('staff-001', 'scholaryx-staff');
    assert.equal((await call('GET', `/api/records/photos/${id}`, { raw: true })).status, 404);
    assert.equal((await call('POST', `/api/records/photos/${id}/withdraw`, { body: {} })).status, 404);
    await signIn(student.id, student.password);
    const out = await call('POST', `/api/records/photos/${id}/withdraw`, { body: {} });
    assert.equal(out.data.photo.status, 'withdrawn');
    assert.equal((await call('GET', '/api/records/me/photo')).data.pending, null);
    assert.equal((await call('GET', '/api/me')).data.user.avatar, null);
  });
}

async function recordPhotoChecks({ check, root, call, upload, signIn, student = { id: '64000001', password: 'scholaryx-demo' } }) {
  const w = await world(root);
  try {
    await unitChecks({ check, w });
  } finally {
    await w.db.close();
    fs.rmSync(w.tmp, { recursive: true, force: true });
  }
  await staticChecks({ check, root });
  await recordPhotoGuardChecks({ check, root });
  if (call) await httpChecks({ check, call, upload, signIn, student });
}

module.exports = { recordPhotoChecks };
