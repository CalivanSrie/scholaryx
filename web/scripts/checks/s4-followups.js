'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { world, refused } = require('./request-approvals');

const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');

async function rejectUnitChecks({ check, w }) {
  const approvals = require('../../server/lib/approvals');
  const R = approvals.requests;
  const { createMailNotices } = require('../../server/lib/mail-notices');
  const { db, people: p } = w;
  const told = [];
  const ctx = { ...w.ctx, mail: { statusChanged: (r, status, note) => told.push({ id: r.id, status, note }) } };
  const flows = approvals.attach(ctx);
  const item = (await db.listItems({ limit: 100 })).find((i) => !i.fields && !i.signing);

  await check('s4 reject: an approver turns a request down with a reason; the case and the request end as not approved, the mail carries no reason', async () => {
    const made = await db.createRequest({ userId: p.other.id, itemId: item.id });
    const c = await flows.requests.sync(made.id);
    assert.ok(c && c.status === 'pending');
    const staffStep = c.steps.find((s) => s.status === 'active');
    assert.deepEqual(R.actions(c, staffStep).sort(), ['approve', 'reject', 'return']);
    await refused(w.engine.decide(c.id, p.staff, { action: 'reject', version: c.version, note: '' }, { prove: async () => {} }), 400, 'invalid_fields');
    await refused(w.engine.decide(c.id, p.other, { action: 'reject', version: c.version, note: 'mine' }, { prove: async () => {} }), 403, 'own_case');
    const done = await w.engine.decide(c.id, p.staff, { action: 'reject', version: c.version, note: 'The letter is missing' }, { prove: async () => {} });
    assert.equal(done.status, 'rejected');
    await w.engine.runEffect(await db.getCase(c.id));
    const r = await db.getRequestById(made.id);
    assert.equal(r.status, 'rejected');
    assert.equal(r.note, 'The letter is missing');
    const last = r.history[r.history.length - 1];
    assert.deepEqual([last.status, last.by, last.note], ['rejected', p.staff.id, 'The letter is missing']);
    assert.deepEqual(told.filter((x) => x.id === made.id), [{ id: made.id, status: 'rejected', note: '' }]);
    await w.engine.runEffect(await db.getCase(c.id), { force: true });
    assert.equal((await db.getRequestById(made.id)).history.length, r.history.length, 'done once');
    const again = await db.createRequest({ userId: p.other.id, itemId: item.id });
    assert.equal(again.status, 'submitted', 'the student may ask again');
    assert.ok((await db.countRequestsByStatus()).rejected >= 1);
  });

  await check('s4 reject: a step that needs proof asks for it before turning a request down, as for an approval', async () => {
    const { createEngine } = require('../../server/lib/workflow/engine');
    const engine = createEngine({ db, access: w.access, settings: { audit() {} }, types: new Map() });
    engine.registerType('s4.proof', {
      name: { en: 'Proof', th: 'ยืนยัน' },
      defaultSteps: [{ id: 's1', name: { en: 'S1', th: 'S1' }, approvers: [{ kind: 'context', key: 'x' }], mode: 'any', parallel: false, slaHours: 0, escalateTo: null, requireProof: true }],
      actions: ['approve', 'return', 'reject'],
    });
    const c = await engine.start({ type: 's4.proof', subjectUserId: p.student.id, createdBy: p.student.id, unitId: w.units.dept.id, title: { en: 'x', th: 'x' }, payload: { v: 1 }, context: { x: [p.teacher.id] } });
    let asked = 0;
    await refused(engine.decide(c.id, p.teacher, { action: 'reject', version: c.version, note: 'no' }, { prove: async () => { asked += 1; const e = new Error('proof_needed'); e.status = 403; e.code = 'proof_needed'; throw e; } }), 403, 'proof_needed');
    assert.equal(asked, 1);
    assert.equal((await db.getCase(c.id)).status, 'pending');
    assert.equal((await engine.decide(c.id, p.teacher, { action: 'reject', version: c.version, note: 'no' }, { prove: async () => { asked += 1; } })).status, 'rejected');
    assert.equal(asked, 2);
  });

  await check('s4 reject: the status mail names the request and "not approved", never the reason', async () => {
    const sent = [];
    const notices = createMailNotices({ mailer: { enabled: true, send: (m) => sent.push(m) }, settings: { get: () => ({ site: {} }), audit() {} }, branding: {} });
    notices.statusChanged({ reference: 'RQ-S4', student: { email: 's4@example.org', name: 'S4' }, item: { title: { en: 'Transcript', th: 'ใบแสดงผล' } } }, 'rejected', '', null);
    assert.equal(sent.length, 1);
    assert.ok(sent[0].subject.includes('RQ-S4') && sent[0].subject.includes('Not approved'));
    assert.ok(!/letter is missing/i.test(sent[0].text));
  });
}

async function templateUnitChecks({ check, w }) {
  const C = require('../../server/lib/approvals/certificates');
  const T = require('../../server/lib/docgen/templates');
  const { db } = w;
  await check('s4 templates: templates saved before the approval choice keep issuing at once, once; new ones need the registrar', async () => {
    const { approval, ...old } = T.DEFAULT_TEMPLATES[0];
    assert.equal(approval, 'none');
    await db.saveDocTemplate({ ...old, key: 's4_old', updatedAt: '2026-01-02T03:04:05.000Z', updatedBy: 'Earlier' });
    await db.saveDocTemplate({ ...old, key: 's4_new', approval: 'registrar', updatedAt: '2026-01-02T03:04:05.000Z', updatedBy: 'Later' });
    const audits = [];
    assert.equal(await C.keepEarlierTemplates(db, { audit: (e) => audits.push(e) }), 1);
    const kept = await db.getDocTemplate('s4_old');
    assert.equal(kept.approval, 'none');
    assert.equal(C.needsApproval(kept), false);
    assert.deepEqual([kept.updatedAt, kept.updatedBy], ['2026-01-02T03:04:05.000Z', 'Earlier'], 'who changed it last stays');
    assert.equal((await db.getDocTemplate('s4_new')).approval, 'registrar');
    assert.equal(await C.keepEarlierTemplates(db, { audit: (e) => audits.push(e) }), 0, 'a second start changes nothing');
    assert.equal(audits.length, 1);
    assert.equal(T.cleanTemplate({ ...old, key: 's4_fresh' }, { key: 's4_fresh' }).approval, 'registrar');
  });
}

async function creditUnitChecks({ check, w }) {
  const AR = require('../../server/lib/academics/rules');
  const E = require('../../server/lib/approvals/enrolment');
  await check('s4 credit limit: a setting from 1 to 60, 22 when unset; what the registration check uses', async () => {
    const s = (academics) => ({ get: () => ({ academics }) });
    assert.equal(AR.settingsOf(s({})).creditLimit, 22);
    assert.equal(AR.settingsOf(s({ creditLimit: 30 })).creditLimit, 30);
    for (const bad of [0, 61, 2.5, 'x', -3]) assert.equal(AR.settingsOf(s({ creditLimit: bad })).creditLimit, 22, String(bad));
    assert.equal(E.creditLimit(s({ creditLimit: 9 })), 9);
    const base = { pattern: 'two_summer', timezone: 'Asia/Bangkok', yearEra: 'BE' };
    assert.equal(AR.readSettings(base, { creditLimit: 18 }).creditLimit, 18, 'left out: kept');
    assert.equal(AR.readSettings({ ...base, creditLimit: '24' }).creditLimit, 24);
    for (const bad of [0, 61, '2.5', 'abc', true, '']) assert.throws(() => AR.readSettings({ ...base, creditLimit: bad }), (e) => e.fields && e.fields.creditLimit === 'invalid', String(bad));
    assert.ok(w);
  });
}

async function meUnitChecks({ check, root }) {
  const { createDb } = require('../../server/db');
  const { createAccess } = require('../../server/lib/access');
  const { SECRET_NAME } = require('../../server/api/sso');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-s4-me-'));
  const db = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root });
  try {
    const access = createAccess({});
    await access.reload(db);
    const data = { auth: { sso: { enabled: true, provider: 'other', issuer: 'https://idp.example.edu', clientId: 'scholaryx' } } };
    const secrets = new Map([[SECRET_NAME, 'shh']]);
    const on = new Set(['accounts', 'sso']);
    const settings = { get: () => data, getOverrides: () => ({}), saveOverrides() {}, audit() {}, secret: (n) => secrets.get(n) || '', privateDir: tmp };
    const routes = new Map();
    const route = (m, p, h) => routes.set(`${m} ${p}`, h);
    require('../../server/api/auth').register(route, {
      db, auth: {}, config: { app: { server: {}, security: {} } }, settings, access, features: { on: (k) => [].concat(k).some((x) => on.has(x)) }, secondStep: {}, network: require('../../server/lib/network').createNetwork({ settings }),
    });
    const me = routes.get('GET /api/me');
    const student = (await db.listUsers({ limit: 500 })).find((u) => u.role === 'student' && !u.ssoSubject);
    const ask = async (u) => (await me({ user: u, req: { headers: {} }, query: new URLSearchParams() })).canLinkSso;

    await check('s4 profile: "Link university account" is offered only while university sign-in is on and set up, to an account not linked yet', async () => {
      assert.equal(await ask(student), true);
      assert.equal(await ask({ ...student, ssoSubject: 'https://idp.example.edu|abc' }), false, 'already linked');
      secrets.clear();
      assert.equal(await ask(student), false, 'not set up');
      secrets.set(SECRET_NAME, 'shh');
      on.delete('sso');
      assert.equal(await ask(student), false, 'off');
      on.add('sso');
      const html = read(root, 'views/profile.html');
      assert.ok(/<li id="sso-link-row" hidden>/.test(html), 'hidden until the page knows');
      assert.ok(/id="sso-link" href="\/api\/auth\/sso"/.test(html));
      assert.ok(/canLinkSso !== true/.test(read(root, 'public/js/pages/profile.js')));
    });
  } finally {
    await db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function staticChecks({ check, root }) {
  await check('s4 site mode: the two-step code field says a backup code also works, in English and Thai', async () => {
    const html = read(root, 'views/site-mode.html');
    assert.ok(/id="code"[^>]*aria-describedby="code-hint( code-note)?"/.test(html));
    assert.ok(/<p class="field__hint" id="code-hint" data-i18n="s4.siteModeBackupHint"><\/p>/.test(html));
    assert.ok(!/id="code"[^>]*inputmode="numeric"/.test(html), 'letters of a backup code can be typed');
    for (const lang of ['en', 'th']) {
      const dict = JSON.parse(read(root, `public/i18n/${lang}.json`));
      for (const k of ['s4.siteModeBackupHint', 'status.step.rejected', 'staff.do.rejected', 'staff.done.rejected', 's4.rejectedReason', 's4.creditLimit', 's4.linkSso', 's4.tplNeedsApproval', 's4.tplIssuesAtOnce']) assert.ok(dict[k], `${lang} ${k}`);
    }
  });
}

async function httpChecks({ check, call, signIn }) {
  const asStudent = () => signIn('64000001', 'scholaryx-demo');
  const asStaff = () => signIn('staff-001', 'scholaryx-staff');
  const asAdmin = () => signIn('admin', 'scholaryx-admin');
  const contact = { phone: '0861234571', email: 's4.reject@example.edu' };

  async function newRequest() {
    await asStaff();
    const categoryId = (await call('GET', '/api/categories')).data.categories[0].id;
    const made = await call('POST', '/api/staff/items', { body: { kind: 'form', categoryId, titleTh: `ไม่อนุมัติ ${Date.now()}-${Math.random()}`, titleEn: 'Reject check' } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    await asStudent();
    const r = await call('POST', '/api/requests', { body: { itemId: made.data.item.id, contact } });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    return { item: made.data.item, id: r.data.request.id };
  }

  await check('s4 reject http: staff turn a request down on the staff page with a reason; the student sees it and may ask again', async () => {
    const { item, id } = await newRequest();
    await asStaff();
    const seen = (await call('GET', `/api/staff/requests/${id}`)).data.request;
    const empty = await call('POST', `/api/staff/requests/${id}/status`, { body: { status: 'rejected', note: '', version: seen.version } });
    assert.equal(empty.status, 400);
    assert.equal(empty.data.fields.note, 'required');
    const done = await call('POST', `/api/staff/requests/${id}/status`, { body: { status: 'rejected', note: 'Not eligible this term', version: seen.version } });
    assert.equal(done.status, 200, JSON.stringify(done.data));
    assert.equal(done.data.request.status, 'rejected');
    const caseId = require('../../server/lib/approvals/requests').caseIdOf(id);
    const c = (await call('GET', `/api/workflow/cases/${caseId}`)).data.case;
    assert.equal(c.status, 'rejected');
    assert.equal(c.effect.state, 'done');
    assert.equal((await call('POST', `/api/staff/requests/${id}/status`, { body: { status: 'approved', version: seen.version } })).status, 409);
    assert.equal((await call('POST', `/api/staff/requests/${id}/assign`, { body: { to: 'me' } })).status, 409);
    const listed = (await call('GET', '/api/staff/requests?status=rejected&limit=200')).data;
    assert.ok(JSON.stringify(listed).includes(id));
    await asStudent();
    const mine = (await call('GET', '/api/requests?status=rejected')).data.requests.find((r) => r.id === id);
    assert.ok(mine, 'the student sees it under "not approved"');
    assert.equal(mine.note, 'Not eligible this term');
    assert.equal((await call('POST', `/api/requests/${id}/cancel`, { body: {} })).status, 409);
    const again = await call('POST', '/api/requests', { body: { itemId: item.id, contact } });
    assert.equal(again.status, 201, JSON.stringify(again.data));
  });

  await check('s4 reject http: an approver turns a request down from the approvals inbox; the request follows', async () => {
    const { id } = await newRequest();
    const caseId = require('../../server/lib/approvals/requests').caseIdOf(id);
    await asStudent();
    const own = (await call('GET', `/api/workflow/cases/${caseId}`)).data.case;
    assert.notEqual((await call('POST', `/api/workflow/cases/${caseId}/decide`, { body: { action: 'reject', version: own.version, note: 'x' } })).status, 200);
    await asStaff();
    const view = (await call('GET', `/api/workflow/cases/${caseId}`)).data.case;
    assert.ok(view.can.actions.includes('reject'));
    const out = await call('POST', `/api/workflow/cases/${caseId}/decide`, { body: { action: 'reject', version: view.version, note: 'Duplicate of an earlier request' } });
    assert.equal(out.status, 200, JSON.stringify(out.data));
    const r = (await call('GET', `/api/staff/requests/${id}`)).data.request;
    assert.deepEqual([r.status, r.note], ['rejected', 'Duplicate of an earlier request']);
  });

  await check('s4 templates http: Document templates show whether each one needs approval; changing it is for template managers, with proof', async () => {
    await asAdmin();
    const list = (await call('GET', '/api/admin/docgen/templates')).data.templates;
    assert.ok(list.every((t) => t.approval === 'none' || t.approval === 'registrar'));
    const full = (await call('GET', '/api/admin/docgen/templates/student_status')).data.template;
    const body = { template: { ...full, key: 's4_choice', approval: 'none' } };
    assert.equal((await call('POST', '/api/admin/docgen/templates/s4_choice', { body })).status, 403, 'needs the password again');
    const saved = await call('POST', '/api/admin/docgen/templates/s4_choice', { body: { ...body, password: 'scholaryx-admin' } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.template.approval, 'none');
    const back = await call('POST', '/api/admin/docgen/templates/s4_choice', { body: { template: { ...full, key: 's4_choice', approval: 'registrar' }, password: 'scholaryx-admin' } });
    assert.equal(back.data.template.approval, 'registrar');
    await asStaff();
    assert.equal((await call('POST', '/api/admin/docgen/templates/s4_choice', { body: { ...body, password: 'scholaryx-staff' } })).status, 403);
  });

  await check('s4 profile http: without university sign-in, /api/me offers no link button', async () => {
    await asStudent();
    assert.equal((await call('GET', '/api/me')).data.canLinkSso, false);
  });
}

async function s4Checks({ check, root, call, signIn }) {
  const w = await world(root);
  try {
    await rejectUnitChecks({ check, w });
    await templateUnitChecks({ check, w });
    await creditUnitChecks({ check, w });
  } finally {
    await w.db.close();
    fs.rmSync(w.tmp, { recursive: true, force: true });
  }
  await meUnitChecks({ check, root });
  await staticChecks({ check, root });
  if (call) await httpChecks({ check, call, signIn });
}

module.exports = { s4Checks };
