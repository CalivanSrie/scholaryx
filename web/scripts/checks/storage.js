'use strict';

/**
 * Storage: each student may send only so much in a while (SCX_UPLOAD_QUOTA_MB in SCX_UPLOAD_QUOTA_HOURS), files of
 * cancelled requests included, so sending, cancelling and sending again cannot fill the disk; a cancelled request's
 * files are deleted; form answers longer than the question allows are refused; a message thread has an end.
 */

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const filesApi = require('../../server/api/files');
const { threadRoom } = require('../../server/api/requests');
const { cleanFields, checkAnswers } = require('../../server/lib/form-fields');

function quotaRoutes(maxBytes) {
  const saved = { mb: process.env.SCX_UPLOAD_QUOTA_MB, hours: process.env.SCX_UPLOAD_QUOTA_HOURS };
  process.env.SCX_UPLOAD_QUOTA_MB = String(maxBytes / (1024 * 1024));
  delete process.env.SCX_UPLOAD_QUOTA_HOURS;
  const requests = new Map();
  const stored = [];
  const db = {
    getRequest: async (userId, id) => {
      const r = requests.get(id);
      return r && r.userId === userId ? r : null;
    },
    listRequests: async (userId) => [...requests.values()].filter((r) => r.userId === userId),
    listFiles: async (ids) => stored.filter((f) => ids.includes(f.requestId)),
    addFile: async (f) => {
      await new Promise((done) => { setTimeout(done, 5); });
      stored.push(f);
      return f;
    },
  };
  const uploads = { save: async () => `64000099/requests/SCX-TEST0001/${stored.length}.pdf`, remove: async () => {} };
  const routes = {};
  try {
    filesApi.register((method, pattern, fn) => { routes[`${method} ${pattern}`] = fn; }, {
      db, uploads, access: { require() {} }, settings: { audit() {} }, config: { app: { server: {} } },
    });
  } finally {
    for (const [name, value] of [['SCX_UPLOAD_QUOTA_MB', saved.mb], ['SCX_UPLOAD_QUOTA_HOURS', saved.hours]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  return { routes, requests, stored };
}

async function storageChecks({ check, call, upload, signIn, files, uploadDir }) {
  const asStudent = () => signIn('test@example.org', 'long-enough-pw');
  const asStaff = () => signIn('staff-001', 'scholaryx-staff');

  async function newItem(fields = null) {
    await asStaff();
    const categoryId = (await call('GET', '/api/categories')).data.categories[0].id;
    const made = await call('POST', '/api/staff/items', { body: { kind: 'form', categoryId, titleTh: `ทดสอบพื้นที่ ${Date.now()}-${Math.random()}`, titleEn: 'Storage check', ...(fields ? { fields } : {}) } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    return made.data.item;
  }

  await check('storage: a student can send only so much in a while; cancelling a request does not give it back', async () => {
    const size = files.PDF.ok.length;
    const { routes, requests, stored } = quotaRoutes(size * 3 + 10);
    const user = { id: 'u1', studentId: '64000099' };
    const send = (id) => routes['POST /api/requests/:id/files']({
      req: { headers: { 'x-file-name': 'scan.pdf' } }, res: {}, user, params: { id }, body: files.PDF.ok, purpose: 'student',
    }).then(() => 201, (e) => e.code || e.message);
    requests.set('r1', { id: 'r1', userId: 'u1', reference: 'SCX-TEST0001', status: 'submitted' });
    for (let i = 0; i < 3; i++) assert.equal(await send('r1'), 201);
    assert.equal(await send('r1'), 'upload_quota_full');
    requests.get('r1').status = 'cancelled';
    requests.set('r2', { id: 'r2', userId: 'u1', reference: 'SCX-TEST0002', status: 'submitted' });
    assert.equal(await send('r2'), 'upload_quota_full', 'files of a cancelled request still count');
    requests.get('r1').status = 'approved';
    assert.equal(await send('r2'), 201, 'files of approved requests do not count');
    const old = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
    for (const f of stored) f.createdAt = old;
    requests.get('r1').status = 'cancelled';
    assert.equal(await send('r2'), 201, 'files sent more than 24 hours ago do not count');

    const again = quotaRoutes(size * 3 + 10);
    again.requests.set('r1', { id: 'r1', userId: 'u1', reference: 'SCX-TEST0001', status: 'submitted' });
    const sendAgain = () => again.routes['POST /api/requests/:id/files']({
      req: { headers: { 'x-file-name': 'scan.pdf' } }, res: {}, user, params: { id: 'r1' }, body: files.PDF.ok, purpose: 'student',
    }).then(() => 201, (e) => e.code || e.message);
    const answers = await Promise.all([sendAgain(), sendAgain(), sendAgain(), sendAgain(), sendAgain()]);
    assert.equal(answers.filter((a) => a === 201).length, 3, `sent at the same moment: ${answers}`);
    assert.equal(again.stored.length, 3);
  });

  await check('storage: a cancelled request\'s files are deleted from the disk and no longer listed', async () => {
    const item = await newItem();
    await asStudent();
    const made = (await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: item.id } })).data.request;
    const sent = await upload(`/api/requests/${made.id}/files`, files.PDF.ok, 'ใบลา.pdf');
    assert.equal(sent.status, 201);
    const folder = path.join(uploadDir, '65000099', 'requests', made.reference);
    assert.equal(fs.readdirSync(folder).length, 1);
    const cancelled = await call('POST', `/api/requests/${made.id}/cancel`, { body: {} });
    assert.equal(cancelled.status, 200);
    assert.deepEqual(cancelled.data.request.files, []);
    assert.equal(fs.existsSync(folder) ? fs.readdirSync(folder).length : 0, 0, 'the stored file is gone');
    await asStaff();
    assert.deepEqual((await call('GET', `/api/staff/requests/${made.id}`)).data.request.files, []);
    assert.equal((await call('GET', `/api/files/${sent.data.file.id}`)).status, 404);
  });

  await check('storage: the running server keeps the upload folder and what it saved there readable by its own account only', async () => {
    const { ownerOnlyProblems } = require('../../server/lib/owner-only');
    assert.ok(fs.readdirSync(uploadDir).length > 0);
    assert.deepEqual(ownerOnlyProblems(uploadDir).filter((p) => !p.endsWith('still takes rights from the folder above')), []);
    const closedAtStart = fs.existsSync(path.join(path.dirname(uploadDir), 'db.json')) ? path.dirname(uploadDir) : uploadDir;
    assert.deepEqual(ownerOnlyProblems(closedAtStart, { deep: false }), [], 'closed by the server, not only by the folder above');
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'index.js'), 'utf8');
    assert.match(source, /dropCancelledFiles\(db, uploads\)\.then/, 'files of requests cancelled earlier are deleted at start');
  });

  await check('storage: a question cannot take a name every object has, and only a plain option number chooses an option', async () => {
    const label = { th: 'ยอมรับ', en: 'Agree' };
    const named = cleanFields([{ id: '__proto__', type: 'checkbox', label, required: true }, { id: 'constructor', type: 'text', label }]);
    assert.deepEqual(named.map((f) => f.id), ['q1', 'q2']);
    assert.throws(() => checkAnswers(named, {}), (e) => e.fields.q1 === 'required' && !e.fields.q2);
    const pick = cleanFields([{ type: 'select', label, required: true, options: [label, label] }]);
    for (const wrong of ['   ', '\t', '0x0', '1e0', '2', '-1', ' 1']) assert.throws(() => checkAnswers(pick, { q1: wrong }), (e) => e.fields.q1 === 'option', JSON.stringify(wrong));
    for (const right of ['1', 1]) assert.equal(checkAnswers(pick, { q1: right }).answers.q1, 1);
  });

  await check('storage: answers longer than the question allows are refused, not cut; a thread holds 200 messages', async () => {
    const fields = cleanFields([
      { type: 'text', label: { th: 'เหตุผล' } },
      { type: 'textarea', label: { th: 'รายละเอียด' } },
      { type: 'number', label: { th: 'จำนวนวัน' } },
      { type: 'date', label: { th: 'วันที่' } },
    ]);
    assert.throws(() => checkAnswers(fields, { q1: 'ก'.repeat(201), q2: 'ข'.repeat(2001), q3: '3'.repeat(31), q4: '2026-11-150' }),
      (e) => e.fields.q1 === 'too_long' && e.fields.q2 === 'too_long' && e.fields.q3 === 'number' && e.fields.q4 === 'date');
    const longest = checkAnswers(fields, { q1: 'ก'.repeat(200), q2: 'ข'.repeat(2000), q3: '3'.repeat(30) }).answers;
    assert.deepEqual([longest.q1.length, longest.q2.length, longest.q3.length], [200, 2000, 30]);
    assert.doesNotThrow(() => threadRoom({ history: Array.from({ length: 199 }, () => ({ type: 'message' })) }));
    assert.throws(() => threadRoom({ history: Array.from({ length: 200 }, () => ({ type: 'message' })) }), (e) => e.status === 409 && e.code === 'thread_full');

    const item = await newItem([{ type: 'text', label: { th: 'เหตุผล', en: 'Reason' } }]);
    await asStudent();
    const tooLong = await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: item.id, answers: { [item.fields[0].id]: 'ก'.repeat(5000) } } });
    assert.equal(tooLong.status, 400);
    assert.equal(tooLong.data.fields[item.fields[0].id], 'too_long');
  });
}

module.exports = { storageChecks };
