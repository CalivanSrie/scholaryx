'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { examWorld } = require('./exams');

const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const PASSWORD = 'Privacy-check-pass-1';

async function privacyWorld(root, opts = {}) {
  const w = await examWorld(root, opts);
  const { db, access, ids, units } = w;
  const { hashPassword } = require('../../server/lib/password');
  const hash = await hashPassword(PASSWORD);
  await db.createRole({ id: 'privacy_office', name: { en: 'Privacy office', th: 'งานคุ้มครองข้อมูล' }, permissions: ['privacy.manage'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  const person = async (label, roles, home) => (await db.createUser({
    studentId: `pv${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: label, faculty: '', passwordHash: hash, role: 'staff', orgUnitId: home, roles,
  })).id;
  ids.dpo = await person('Privacy Root', [{ roleId: 'privacy_office', scopeUnitId: units.top.id }], units.top.id);
  ids.dpo2 = await person('Privacy Root Two', [{ roleId: 'privacy_office', scopeUnitId: units.top.id }], units.top.id);
  ids.dpoFac = await person('Privacy Faculty', [{ roleId: 'privacy_office', scopeUnitId: units.fac.id }], units.fac.id);
  for (const k of ['student', 'student2', 'teacher', 'admin']) await db.updateUser(ids[k], { passwordHash: hash });
  await access.reload(db);
  await require('../lib/grant-keeper').confirmHolders(db, [ids.dpo, ids.dpo2, ids.dpoFac]);
  await access.reload(db);
  const attention = require('../../server/lib/attention');
  const ctx = { ...w.ctx, auth: { listSessions: () => [] }, jobs: null, noticeSources: [], attentionSources: [] };
  const PV = require('../../server/lib/privacy');
  const x = PV.forCtx(ctx);
  const routes = [];
  const fakeRoute = (method, pattern, handler, options = {}) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/[.]/g, '\\.').replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, pattern, re, keys, handler, options });
  };
  require('../../server/api/privacy').register(fakeRoute, ctx);
  const call = async (method, url, { user = null, body = undefined, query = {} } = {}) => {
    const r = routes.find((y) => y.method === method && y.re.test(url));
    if (!r) throw new Error(`no route ${method} ${url}`);
    if (r.options.feature && !w.features.on(r.options.feature)) return { status: 404, code: 'not_found' };
    if (!r.options.public && !user) return { status: 401, code: 'unauthorized' };
    const m = url.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const sent = { headers: null, body: null };
    const res = { statusCode: 200, writeHead: (s, h) => { res.statusCode = s; sent.headers = h; }, end: (b) => { sent.body = b ? b.toString('utf8') : ''; }, setHeader() {} };
    try {
      const out = await r.handler({ req: { headers: {} }, res, user, body, params, query: q(query) });
      return { out, status: res.statusCode, sent };
    } catch (err) {
      return { err, status: err.status, code: err.code };
    }
  };
  const attentionOf = async (u) => {
    attention.forCtx(ctx).forget(u.id);
    return attention.forCtx(ctx).list(u);
  };
  const noticesOf = async (u) => {
    const out = [];
    for (const fn of ctx.noticeSources) out.push(...await fn(u, Date.now() - 30 * 864e5));
    return out;
  };
  const notice = (over = {}) => ({
    audience: 'everyone', title: { en: 'Privacy notice', th: 'ประกาศความเป็นส่วนตัว' },
    blocks: [{ kind: 'heading', text: { en: 'Who we are', th: 'เราคือใคร' } }, { kind: 'paragraph', text: { en: 'We keep your data safe.', th: 'เราดูแลข้อมูลของท่าน' } }], ...over,
  });
  return { ...w, ctx, x, PV, routes, call, attentionOf, noticesOf, notice, PASSWORD, q };
}

async function publishNotice(w, over = {}) {
  const { call, user, notice, PASSWORD } = w;
  const dpo = await user('dpo');
  const made = await call('POST', '/api/privacy/office/notices', { user: dpo, body: notice(over) });
  assert.equal(made.status, 201, JSON.stringify(made.code));
  const pub = await call('POST', `/api/privacy/office/notices/${made.out.notice.id}/publish`, { user: dpo, body: { version: made.out.notice.version, password: PASSWORD } });
  assert.equal(pub.status, 200, String(pub.code));
  return pub.out.notice;
}

async function privacyChecks({ check, root }) {
  const w = await privacyWorld(root);
  const { db, x, ids, user, call, audits, attentionOf, noticesOf, notice, PASSWORD } = w;
  const MARK = 'PLANTED-REQUEST-TEXT-7731';
  try {
    await check('privacy: adapter — notices numbered per audience on publish, one published per audience, acknowledgements once, requests one open per kind', async () => {
      const now = new Date().toISOString();
      const base = { title: { en: 'T', th: '' }, blocks: [{ kind: 'paragraph', text: { en: 'x', th: '' } }], number: null, publishedAt: null, publishedBy: null, createdBy: 'u', createdAt: now, updatedAt: now };
      const a = await db.savePrivacyNotice({ id: `pn_${crypto.randomUUID()}`, audience: 'staff', status: 'draft', ...base }, { expectedVersion: 0 });
      const b = await db.savePrivacyNotice({ id: `pn_${crypto.randomUUID()}`, audience: 'staff', status: 'draft', ...base }, { expectedVersion: 0 });
      await assert.rejects(db.savePrivacyNotice({ ...a, title: { en: 'X', th: '' } }, { expectedVersion: 9 }), (e) => e.code === 'SCX_CONFLICT');
      const pa = await db.publishPrivacyNotice({ id: a.id, expectedVersion: a.version, by: 'u', at: now });
      assert.deepEqual([pa.status, pa.number], ['published', 1]);
      await assert.rejects(db.publishPrivacyNotice({ id: a.id, expectedVersion: pa.version, by: 'u' }), (e) => e.code === 'SCX_CONFLICT', 'only a draft is published');
      const pb = await db.publishPrivacyNotice({ id: b.id, expectedVersion: b.version, by: 'u', at: now });
      assert.equal(pb.number, 2);
      assert.equal((await db.getPrivacyNotice(a.id)).status, 'retired');
      assert.equal(await db.countPrivacyNotices({ audience: 'staff', status: 'published' }), 1);
      const ack1 = await db.savePrivacyAck({ noticeId: b.id, userId: 'u1', at: '2031-01-01T00:00:00.000Z' });
      const ack2 = await db.savePrivacyAck({ noticeId: b.id, userId: 'u1', at: '2031-02-01T00:00:00.000Z' });
      assert.equal(ack2.at, ack1.at, 'the first acknowledgement wins');
      assert.deepEqual(await db.noticeAckCounts({ noticeId: b.id }), { acked: 1 });
      assert.equal(await db.unackedNotice({ userId: 'u1', audiences: ['everyone', 'staff'] }), null);
      assert.equal((await db.unackedNotice({ userId: 'u2', audiences: ['everyone', 'staff'] })).id, b.id);
      const r = { ref: 'PR-TESTREF1', userId: 'u9', kind: 'access', sealed: '', status: 'open', dueOn: '2031-01-31', answerSealed: '', refusedReason: null, handledBy: null, idemKey: null, idemHash: null, createdAt: now, updatedAt: now, closedAt: null };
      const r1 = await db.savePrivacyRequest({ id: `pr_${crypto.randomUUID()}`, ...r }, { expectedVersion: 0 });
      await assert.rejects(db.savePrivacyRequest({ id: `pr_${crypto.randomUUID()}`, ...r, ref: 'PR-TESTREF2' }, { expectedVersion: 0 }), (e) => e.field === 'open');
      await assert.rejects(db.savePrivacyRequest({ id: `pr_${crypto.randomUUID()}`, ...r, kind: 'other' }, { expectedVersion: 0 }), (e) => e.field === 'ref');
      await db.savePrivacyRequest({ ...r1, status: 'withdrawn', closedAt: now }, { expectedVersion: 1 });
      await db.savePrivacyRequest({ id: `pr_${crypto.randomUUID()}`, ...r, ref: 'PR-TESTREF3' }, { expectedVersion: 0 });
      assert.equal(await db.countPrivacyRequests({ userId: 'u9', open: true }), 1);
      assert.equal(await db.countPrivacyRequests({ userId: 'u9' }), 2);
    });

    await check('privacy: notices — the privacy office drafts with English required, publishes with proof, one published per audience, a new notice needs a new acknowledgement', async () => {
      const dpo = await user('dpo');
      assert.equal((await call('GET', '/api/privacy/office/notices', { user: await user('admin') })).status, 403, 'admin without the right');
      assert.equal((await call('GET', '/api/privacy/office/notices', { user: await user('dpoFac') })).status, 403, 'root only');
      const noEn = await call('POST', '/api/privacy/office/notices', { user: dpo, body: notice({ title: { en: '', th: 'ไทย' } }) });
      assert.deepEqual([noEn.status, noEn.code], [400, 'english_required']);
      const bad = await call('POST', '/api/privacy/office/notices', { user: dpo, body: { ...notice(), colour: 'red' } });
      assert.deepEqual([bad.status, bad.code], [400, 'invalid_fields']);
      const made = await call('POST', '/api/privacy/office/notices', { user: dpo, body: notice() });
      const id = made.out.notice.id;
      const noProof = await call('POST', `/api/privacy/office/notices/${id}/publish`, { user: dpo, body: { version: 1 } });
      assert.ok(noProof.status >= 400 && noProof.status < 500);
      const stale = await call('POST', `/api/privacy/office/notices/${id}/publish`, { user: dpo, body: { version: 7, password: PASSWORD } });
      assert.deepEqual([stale.status, stale.code], [409, 'notice_changed']);
      const pub = await call('POST', `/api/privacy/office/notices/${id}/publish`, { user: dpo, body: { version: 1, password: PASSWORD } });
      assert.deepEqual([pub.out.notice.status, pub.out.notice.number], ['published', 1]);
      assert.ok(audits.some((a) => a.action === 'privacy_notice_published' && a.name.includes(id)));
      const edit = await call('PUT', `/api/privacy/office/notices/${id}`, { user: dpo, body: { version: pub.out.notice.version, ...notice() } });
      assert.deepEqual([edit.status, edit.code], [409, 'notice_changed'], 'a published notice is not edited');
      const student = await user('student');
      let att = await attentionOf(student);
      assert.deepEqual(att.map((a) => [a.kind, a.id, a.href]), [['privacy_notice', id, '/privacy#notice']]);
      assert.equal((await x.session(student)).notice, true);
      const me = await call('GET', '/api/privacy/me', { user: student });
      assert.equal(me.out.notice.id, id);
      assert.equal(me.out.notice.ackAt, null);
      const ack = await call('POST', `/api/privacy/notices/${id}/ack`, { user: student });
      assert.equal(ack.status, 200);
      const again = await call('POST', `/api/privacy/notices/${id}/ack`, { user: student });
      assert.equal(again.out.ackAt, ack.out.ackAt, 'once per notice');
      att = await attentionOf(student);
      assert.deepEqual(att, []);
      assert.equal((await x.session(student)).notice, false);
      const second = await publishNotice(w, { title: { en: 'Privacy notice, second edition', th: '' } });
      assert.equal(second.number, 2);
      assert.equal((await db.getPrivacyNotice(id)).status, 'retired');
      assert.deepEqual((await attentionOf(student)).map((a) => a.id), [second.id], 'a new notice needs a new acknowledgement');
      assert.equal((await call('POST', `/api/privacy/notices/${id}/ack`, { user: student })).status, 404, 'a retired notice takes no acknowledgement');
      const staffOnly = await publishNotice(w, { audience: 'staff' });
      assert.equal((await call('POST', `/api/privacy/notices/${staffOnly.id}/ack`, { user: student })).status, 404, 'outside the notice audience');
      assert.equal((await call('POST', `/api/privacy/notices/${staffOnly.id}/ack`, { user: await user('teacher') })).status, 200);
      assert.equal((await call('POST', '/api/privacy/notices/pn_bad/ack', { user: student })).status, 404);
    });

    await check('privacy: the public notice holds only the notice, the controller and the data protection officer — no personal data', async () => {
      const pub = await call('GET', '/api/privacy/notice', { query: { audience: 'everyone' } });
      assert.equal(pub.status, 200);
      assert.deepEqual(Object.keys(pub.out).sort(), ['controller', 'dpo', 'notice', 'requestDays']);
      assert.deepEqual(Object.keys(pub.out.notice).sort(), ['audience', 'blocks', 'id', 'number', 'publishedAt', 'title']);
      const text = JSON.stringify(pub.out);
      for (const k of ['student', 'dpo', 'teacher']) {
        const u = await user(k);
        assert.ok(!text.includes(u.id) && !text.includes(u.email) && !text.includes(u.studentId), k);
      }
      assert.equal((await call('GET', '/api/privacy/notice', { query: { audience: 'students' } })).status, 404, 'no published notice for that audience');
    });

    await check('privacy: settings — root holder only, proof, unknown keys and bad values refused, phones in E.164 and countries in ISO 3166', async () => {
      const dpo = await user('dpo');
      assert.equal((await call('GET', '/api/privacy/settings', { user: await user('admin') })).status, 403);
      assert.equal((await call('GET', '/api/privacy/settings', { user: await user('dpoFac') })).status, 403);
      assert.equal((await call('GET', '/api/privacy/settings', { user: dpo })).out.settings.requestDays, 30);
      const good = { controller: { name: { en: 'Example University', th: 'มหาวิทยาลัยตัวอย่าง' }, email: 'dpo@example.org', phone: '+6621234567', address: { country: 'TH', lines: ['1 Example Road', 'Bangkok 10100'] } }, dpo: { name: 'Data Protection Office', email: 'privacy@example.org' }, requestDays: 30 };
      for (const body of [{ ...good, colour: 1 }, { ...good, requestDays: 14 }, { ...good, requestDays: 91 }, { ...good, controller: { ...good.controller, phone: '021234567' } },
        { ...good, controller: { ...good.controller, address: { country: 'Thailand', lines: [] } } }, { ...good, controller: { ...good.controller, address: { lines: ['x'] } } }, { ...good, dpo: { email: 'nope' } }]) {
        const r = await call('POST', '/api/privacy/settings', { user: dpo, body: { ...body, password: PASSWORD } });
        assert.deepEqual([r.status, r.code], [400, 'invalid_fields'], JSON.stringify(body));
      }
      const noProof = await call('POST', '/api/privacy/settings', { user: dpo, body: good });
      assert.ok(noProof.status >= 400 && noProof.status < 500);
      const saved = await call('POST', '/api/privacy/settings', { user: dpo, body: { ...good, requestDays: 20, password: PASSWORD } });
      assert.equal(saved.status, 200);
      assert.equal(x.config().requestDays, 20);
      assert.ok(audits.some((a) => a.action === 'privacy_settings_changed'));
      const pub = await call('GET', '/api/privacy/notice', {});
      assert.equal(pub.out.controller.phone, '+6621234567');
      w.settings.saveOverrides({ ...w.settings.getOverrides(), privacy: { requestDays: 5000 } });
      assert.equal(x.config().requestDays, 30, 'a stored value out of range reads as the default');
      w.settings.saveOverrides({ ...w.settings.getOverrides(), privacy: { ...good, requestDays: 30 } });
    });

    await check('privacy: requests — sealed at rest, one open per kind, idempotent, due dates, taken and answered with proof, notices carry codes only', async () => {
      const student = await user('student');
      const dpo = await user('dpo');
      const before = JSON.stringify([await db.findUserById(ids.student), await db.getStudentRecord(ids.student)]);
      const idemKey = crypto.randomBytes(12).toString('hex');
      const made = await call('POST', '/api/privacy/requests', { user: student, body: { kind: 'correction', text: `Please fix my address. ${MARK}`, idemKey } });
      assert.equal(made.status, 201, String(made.code));
      const r = made.out.request;
      assert.match(r.ref, /^PR-[0-9A-HJKMNP-TV-Z]{8}$/);
      assert.equal(r.dueOn, require('../../server/lib/exams/common').addDays(x.today(), 30));
      const stored = await db.getPrivacyRequest(r.id);
      assert.ok(stored.sealed && !stored.sealed.includes(MARK), 'sealed at rest');
      const same = await call('POST', '/api/privacy/requests', { user: student, body: { kind: 'correction', text: `Please fix my address. ${MARK}`, idemKey } });
      assert.deepEqual([same.status, same.out.request.id], [200, r.id]);
      const other = await call('POST', '/api/privacy/requests', { user: student, body: { kind: 'correction', text: 'different', idemKey } });
      assert.deepEqual([other.status, other.code], [409, 'idempotency_mismatch']);
      const open = await call('POST', '/api/privacy/requests', { user: student, body: { kind: 'correction', text: 'again' } });
      assert.deepEqual([open.status, open.code], [409, 'request_open']);
      assert.equal(await db.countPrivacyRequests({ userId: ids.student }), 1);
      const tooLong = await call('POST', '/api/privacy/requests', { user: await user('student2'), body: { kind: 'other', text: 'x'.repeat(3001) } });
      assert.deepEqual([tooLong.status, tooLong.code], [400, 'invalid_fields']);
      const bell = await noticesOf(dpo);
      assert.ok(bell.some((n) => n.kind === 'privacy_request_new'));
      assert.ok(!(await noticesOf(student)).some((n) => n.kind === 'privacy_request_new'));
      const list = await call('GET', '/api/privacy/office/requests', { user: dpo, query: { status: 'active', limit: 500 } });
      assert.ok(list.out.items.some((i) => i.id === r.id));
      assert.ok(!JSON.stringify(list.out).includes(MARK), 'the queue holds no request text');
      assert.equal((await call('GET', '/api/privacy/office/requests', { user: await user('admin') })).status, 403);
      const rowsBefore = await db.countDataAccess({ subjectId: ids.student, what: 'privacy.request' });
      const one = await call('GET', `/api/privacy/office/requests/${r.id}`, { user: dpo });
      assert.ok(one.out.request.text.includes(MARK));
      assert.equal(await db.countDataAccess({ subjectId: ids.student, what: 'privacy.request' }), rowsBefore + 1, 'opening a request is logged');
      assert.equal((await call('GET', '/api/privacy/office/requests/pr_nope', { user: dpo })).status, 404);
      const takeNoProof = await call('POST', `/api/privacy/office/requests/${r.id}/status`, { user: dpo, body: { version: one.out.request.version, status: 'in_progress' } });
      assert.deepEqual([takeNoProof.status, takeNoProof.code], [403, 'proof_needed'], 'taking a request needs the password or a code');
      const takeWrong = await call('POST', `/api/privacy/office/requests/${r.id}/status`, { user: dpo, body: { version: one.out.request.version, status: 'in_progress', password: 'not-the-password' } });
      assert.deepEqual([takeWrong.status, takeWrong.code], [400, 'wrong_password']);
      assert.equal((await db.getPrivacyRequest(r.id)).status, 'open', 'no change without proof');
      const take = await call('POST', `/api/privacy/office/requests/${r.id}/status`, { user: dpo, body: { version: one.out.request.version, status: 'in_progress', password: PASSWORD } });
      assert.equal(take.status, 200);
      assert.equal(take.out.request.status, 'in_progress');
      const noReason = await call('POST', `/api/privacy/office/requests/${r.id}/answer`, { user: dpo, body: { version: take.out.request.version, password: PASSWORD } });
      assert.deepEqual([noReason.status, noReason.code], [400, 'invalid_fields'], 'an answer needs text unless refused');
      const ans = await call('POST', `/api/privacy/office/requests/${r.id}/answer`, { user: dpo, body: { version: take.out.request.version, answer: `The records office corrected it. ${MARK}`, password: PASSWORD } });
      assert.equal(ans.out.request.status, 'answered');
      const late = await call('POST', `/api/privacy/office/requests/${r.id}/answer`, { user: dpo, body: { version: ans.out.request.version, answer: 'x', password: PASSWORD } });
      assert.deepEqual([late.status, late.code], [409, 'request_changed']);
      assert.ok((await noticesOf(student)).some((n) => n.kind === 'privacy_request_answered' && n.href === '/privacy#requests'));
      const mine = await call('GET', '/api/privacy/me', { user: student });
      assert.ok(mine.out.requests[0].answer.includes('corrected'));
      assert.equal(JSON.stringify([await db.findUserById(ids.student), await db.getStudentRecord(ids.student)]), before, 'no data changes because of a request');
      const s2 = await user('student2');
      const ref = await call('POST', '/api/privacy/requests', { user: s2, body: { kind: 'erasure', text: 'remove me' } });
      const refused = await call('POST', `/api/privacy/office/requests/${ref.out.request.id}/answer`, { user: dpo, body: { version: 1, refusedReason: 'legal_duty', password: PASSWORD } });
      assert.deepEqual([refused.out.request.status, refused.out.request.refusedReason], ['refused', 'legal_duty']);
      assert.ok(audits.some((a) => a.action === 'privacy_request_refused'));
      const w2 = await call('POST', '/api/privacy/requests', { user: s2, body: { kind: 'objection' } });
      assert.equal((await call('POST', `/api/privacy/requests/${w2.out.request.id}/withdraw`, { user: await user('student'), body: { version: 1 } })).status, 404, 'only the requester withdraws');
      assert.equal((await call('POST', `/api/privacy/requests/${w2.out.request.id}/withdraw`, { user: s2, body: { version: 1 } })).out.request.status, 'withdrawn');
      const dpo2 = await user('dpo2');
      const own = await call('POST', '/api/privacy/requests', { user: dpo2, body: { kind: 'access' } });
      const self = await call('POST', `/api/privacy/office/requests/${own.out.request.id}/answer`, { user: dpo2, body: { version: 1, answer: 'done', password: PASSWORD } });
      assert.deepEqual([self.status, self.code], [403, 'own_request'], 'nobody answers their own request');
      const due = await db.getPrivacyRequest(own.out.request.id);
      await db.savePrivacyRequest({ ...due, dueOn: x.today() }, { expectedVersion: due.version });
      assert.ok((await noticesOf(dpo)).some((n) => n.kind === 'privacy_request_due'));
      const text = JSON.stringify([audits, await noticesOf(dpo), await noticesOf(student), await attentionOf(student)]);
      assert.ok(!text.includes(MARK), 'the request text never reaches audit or notices');
      assert.equal((await call('POST', `/api/privacy/office/requests/${r.id}/prepare-export`, { user: dpo, body: { version: 1, password: PASSWORD } })).status, x.exportReady() ? 409 : 404);
    });

    await check('privacy: a request to see the data held about a person is due within 30 days however long the setting is, as the law asks; other requests follow the setting, and the page names both', async () => {
      const { addDays } = require('../../server/lib/exams/common');
      const kept = w.settings.getOverrides().privacy;
      const setDays = (requestDays) => w.settings.saveOverrides({ ...w.settings.getOverrides(), privacy: { ...kept, requestDays } });
      const dueOn = async (who, kind) => (await call('POST', '/api/privacy/requests', { user: await user(who), body: { kind } })).out.request.dueOn;
      const seen = [];
      try {
        setDays(60);
        assert.equal(await dueOn('teacher', 'access'), addDays(x.today(), 30));
        assert.equal(await dueOn('teacher', 'erasure'), addDays(x.today(), 60));
        seen.push((await call('GET', '/api/privacy/me', { user: await user('teacher') })).out);
        setDays(20);
        assert.equal(await dueOn('admin', 'access'), addDays(x.today(), 20), 'a shorter setting counts for every request');
        seen.push((await call('GET', '/api/privacy/me', { user: await user('admin') })).out);
      } finally {
        w.settings.saveOverrides({ ...w.settings.getOverrides(), privacy: kept });
      }
      assert.deepEqual(seen.map((me) => [me.requestDays, me.accessDays]), [[60, 30], [20, 20]]);

      const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'scx-privacy-page-'));
      try {
        for (const sub of ['core', 'pages']) fs.mkdirSync(path.join(dir, sub));
        fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}\n');
        fs.writeFileSync(path.join(dir, 'core', 'api.js'), 'export const api = async () => ({});\n');
        fs.writeFileSync(path.join(dir, 'core', 'errors.js'), 'export const errorText = String;\n');
        fs.writeFileSync(path.join(dir, 'core', 'dom.js'), 'export const h = (tag, props, ...children) => ({ tag, props, children, classList: { add() {} }, addEventListener() {}, setAttribute() {} });\n');
        fs.writeFileSync(path.join(dir, 'core', 'i18n.js'), 'export const t = (key, vars) => (vars ? `${key} ${Object.values(vars).join("/")}` : key);\nexport const formatDate = String;\n');
        fs.writeFileSync(path.join(dir, 'pages', 'privacy-notice-part.js'), 'let me = {};\nexport const answer = (value) => { me = value; };\nexport const privacyMe = async () => me;\n');
        fs.copyFileSync(path.join(root, 'public', 'js', 'pages', 'privacy-requests.js'), path.join(dir, 'pages', 'privacy-requests.js'));
        const load = (name) => import(require('node:url').pathToFileURL(path.join(dir, 'pages', name)).href);
        const page = await load('privacy-requests.js');
        const server = await load('privacy-notice-part.js');
        const introOf = async (me) => {
          let shown = [];
          server.answer(me);
          await page.render({ replaceChildren: (...parts) => { shown = parts; } });
          return shown[0].children.flatMap((p) => p.children || []).filter((c) => typeof c === 'string' && c.startsWith('privacy.requests.intro'));
        };
        assert.deepEqual(await introOf(seen[0]), ['privacy.requests.introAccess 60/30']);
        assert.deepEqual(await introOf(seen[1]), ['privacy.requests.intro 20']);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    await check('privacy: requests are absent without the records key; held or inactive accounts get 404 on person-level writes; limits answer 429', async () => {
      const vault = require('../../server/lib/vault');
      const real = vault.hasKey;
      vault.hasKey = (kind) => (kind === 'records' ? false : real(kind));
      try {
        assert.equal((await call('POST', '/api/privacy/requests', { user: await user('student3'), body: { kind: 'access' } })).status, 404);
        assert.equal((await call('GET', '/api/privacy/office/requests', { user: await user('dpo') })).status, 404);
        assert.equal((await x.session(await user('student3'))).requests, false);
        assert.deepEqual((await call('GET', '/api/privacy/me', { user: await user('student3') })).out.requests, []);
      } finally {
        vault.hasKey = real;
      }
      const gone = { ...(await user('student3')), active: false };
      assert.equal((await call('POST', '/api/privacy/requests', { user: gone, body: { kind: 'access' } })).status, 404);
      assert.equal((await call('POST', '/api/privacy/consents', { user: gone, body: { purposeKey: 'abc.def', given: true } })).status, 404);
      const s3 = await user('student3');
      const kinds = ['access', 'correction', 'erasure', 'restriction', 'objection', 'portability'];
      const codes = [];
      for (const kind of kinds) codes.push((await call('POST', '/api/privacy/requests', { user: s3, body: { kind } })).status);
      assert.deepEqual(codes, [201, 201, 201, 201, 201, 429], 'five a day');
      const page = await call('GET', '/api/privacy/office/requests', { user: await user('dpo'), query: { limit: 5000 } });
      assert.ok(page.out.items.length <= 200);
    });

    await check('privacy: poisoned bodies (objects with toString, nested arrays) on every write route answer 4xx, never a server error', async () => {
      const dpo = await user('dpo2');
      const s2 = await user('student2');
      const draft = (await call('POST', '/api/privacy/office/notices', { user: dpo, body: notice() })).out.notice;
      const open = (await db.listPrivacyRequests({ userId: ids.student3, open: true, limit: 1 }))[0];
      const poisons = [{ toString: 1, valueOf: 1 }, [{ toString: 1 }], { en: { toString: 1 }, th: [] }];
      const cases = [
        [s2, 'POST', `/api/privacy/notices/${draft.id}/ack`, {}],
        [s2, 'POST', '/api/privacy/consents', { purposeKey: 'research.x', given: true }],
        [s2, 'POST', `/api/privacy/requests/${open.id}/withdraw`, { version: 1 }],
        [dpo, 'POST', '/api/privacy/office/notices', { ...notice() }],
        [dpo, 'PUT', `/api/privacy/office/notices/${draft.id}`, { version: draft.version, ...notice() }],
        [dpo, 'POST', `/api/privacy/office/notices/${draft.id}/publish`, { version: draft.version, password: PASSWORD }],
        [dpo, 'POST', '/api/privacy/office/purposes', { key: 'poison.check', name: { en: 'P', th: '' }, description: { en: 'P', th: '' }, audience: 'everyone', password: PASSWORD }],
        [dpo, 'PUT', '/api/privacy/office/purposes/research.survey', { version: 1, name: { en: 'P', th: '' }, description: { en: 'P', th: '' }, audience: 'everyone', status: 'active', password: PASSWORD }],
        [dpo, 'POST', `/api/privacy/office/requests/${open.id}/status`, { version: open.version, status: 'in_progress', password: PASSWORD }],
        [dpo, 'POST', `/api/privacy/office/requests/${open.id}/answer`, { version: open.version, answer: 'x', refusedReason: 'other', password: PASSWORD }],
        [dpo, 'POST', `/api/privacy/office/requests/${open.id}/prepare-export`, { version: open.version, password: PASSWORD }],
        [dpo, 'POST', '/api/privacy/settings', { requestDays: 30, controller: { name: { en: 'U', th: '' } }, dpo: { name: 'D', email: 'd@example.org' }, password: PASSWORD }],
      ];
      const bad = [];
      for (const [who, method, url, body] of cases) {
        for (const k of Object.keys(body)) {
          for (const p of poisons) {
            const r = await call(method, url, { user: who, body: { ...body, [k]: p } });
            if (!(r.status >= 400 && r.status < 500) && !(r.status >= 200 && r.status < 300)) bad.push(`${method} ${url} ${k}: ${r.status} ${r.err ? r.err.message : ''}`);
          }
        }
        for (const p of poisons) {
          const r = await call(method, url, { user: who, body: p });
          if (!(r.status >= 400 && r.status < 500) && !(r.status >= 200 && r.status < 300)) bad.push(`${method} ${url} whole body: ${r.status} ${r.err ? r.err.message : ''}`);
        }
      }
      assert.deepEqual(bad, []);
      for (const [m, u] of [['GET', '/api/privacy/office/requests'], ['GET', '/api/privacy/office/purposes'], ['GET', '/api/privacy/office/purposes/research.survey/holders']]) {
        const r = await call(m, u, { user: dpo, query: { limit: '[object Object]', offset: '-5', status: 'nope', kind: 'x'.repeat(500) } });
        assert.ok(r.status >= 200 && r.status < 500, `${u} ${r.status}`);
      }
    });

    await check('privacy: off = gone — routes 404 before rights, no session key, no attention item or notice; data intact when on again', async () => {
      const P = require('../../server/lib/permissions');
      assert.ok(P.PROTECTED.has('privacy.manage'));
      for (const r of P.BUILT_IN_ROLES) assert.ok(!r.permissions.includes('privacy.manage'), r.id);
      const count = await db.countPrivacyNotices({});
      w.off.add('privacy');
      try {
        for (const [m, u] of [['GET', '/api/privacy/me'], ['GET', '/api/privacy/office/notices'], ['GET', '/api/privacy/settings'], ['GET', '/api/privacy/notice'], ['POST', '/api/privacy/requests']]) {
          assert.equal((await call(m, u, { user: await user('admin'), body: {} })).status, 404, u);
        }
        assert.equal(x.on(), false);
        assert.deepEqual(await attentionOf(await user('teacher')), []);
        assert.deepEqual(await noticesOf(await user('dpo')), []);
        const src = fs.readFileSync(path.join(root, 'server', 'api', 'auth.js'), 'utf8');
        assert.match(src, /features\.on\('privacy'\) && require\('\.\.\/lib\/privacy'\)\.forCtx\(ctx\)\.on\(\) \? \{ privacy:/);
      } finally {
        w.off.delete('privacy');
      }
      assert.equal(await db.countPrivacyNotices({}), count);
      assert.equal(x.on(), true);
    });

    await check('privacy: the current notice put first is one not yet acknowledged, so the person sees the one that needs reading', async () => {
      const s2 = await user('student2');
      const everyone = await publishNotice(w, { title: { en: 'Notice for everyone, order check', th: '' } });
      const students = await publishNotice(w, { audience: 'students', title: { en: 'Notice for students, order check', th: '' } });
      assert.equal((await call('POST', `/api/privacy/notices/${everyone.id}/ack`, { user: s2 })).status, 200);
      let me = await call('GET', '/api/privacy/me', { user: s2 });
      assert.deepEqual(me.out.notices.map((n) => [n.id, n.ackAt === null]), [[students.id, true], [everyone.id, false]]);
      assert.equal(me.out.notice.id, students.id);
      assert.equal((await call('POST', `/api/privacy/notices/${students.id}/ack`, { user: s2 })).status, 200);
      const next = await publishNotice(w, { title: { en: 'Notice for everyone, order check two', th: '' } });
      me = await call('GET', '/api/privacy/me', { user: s2 });
      assert.deepEqual(me.out.notices.map((n) => [n.id, n.ackAt === null]), [[next.id, true], [students.id, false]]);
      assert.equal(me.out.notice.id, next.id);
    });

    await check('privacy: in demo mode the session hides the settings tab of the privacy office; the page shows it only when the session says so', async () => {
      const dpo = await user('dpo');
      assert.equal((await x.session(dpo)).settings, true);
      assert.equal((await x.session(await user('student'))).settings, false);
      const was = w.ctx.siteMode;
      w.ctx.siteMode = 'demo';
      try {
        const s = await x.session(dpo);
        assert.deepEqual([s.office, s.settings], [true, false]);
      } finally {
        w.ctx.siteMode = was;
      }
      assert.equal((await x.session(dpo)).settings, true);
      const page = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'privacy-office.js'), 'utf8');
      assert.match(page, /if \(p\.settings\) views\.settings = settingsView;/);
      assert.ok(!/^\s*views\.settings = settingsView;/m.test(page), 'the settings tab is not added unconditionally');
      assert.match(page, /withProof\(\(proof\) => api\(`\/privacy\/office\/requests\/\$\{encodeURIComponent\(r\.id\)\}\/status`, \{ method: 'POST', body: \{ version: r\.version, status: 'in_progress', \.\.\.proof \} \}\)\)/, 'taking a request asks for the password');
    });

    await check('privacy: prepare export through the office route — needs proof, makes a copy for the requester prepared by the office, a second ask while it is open is 409, and it is absent while the export system is off or not ready', async () => {
      assert.equal(x.exportReady(), require('../../server/lib/data-export').forCtx(w.ctx).on(), 'follows the export system state');
      assert.equal(x.exportReady(), true, 'the export system is ready in this world');
      const dpo = await user('dpo');
      const teacher = await user('teacher');
      const made = await call('POST', '/api/privacy/requests', { user: teacher, body: { kind: 'portability', text: 'A copy of my data, please.' } });
      assert.equal(made.status, 201, String(made.code));
      const rq = made.out.request;
      const url = `/api/privacy/office/requests/${rq.id}/prepare-export`;
      const noProof = await call('POST', url, { user: dpo, body: { version: rq.version } });
      assert.deepEqual([noProof.status, noProof.code], [403, 'proof_needed']);
      assert.equal(await db.countDataExports({ userId: ids.teacher }), 0, 'nothing prepared without proof');
      const done = await call('POST', url, { user: dpo, body: { version: rq.version, password: PASSWORD } });
      assert.equal(done.status, 200, String(done.code));
      assert.equal(done.out.request.id, rq.id);
      const row = await db.latestDataExport({ userId: ids.teacher });
      assert.deepEqual([row.userId, row.preparedBy, row.status], [ids.teacher, ids.dpo, 'queued']);
      assert.ok(audits.some((a) => a.action === 'data_export_prepared' && a.name === `${row.id} for=${ids.teacher}`));
      const again = await call('POST', url, { user: dpo, body: { version: rq.version, password: PASSWORD } });
      assert.deepEqual([again.status, again.code], [409, 'export_active']);
      w.off.add('dataExport');
      try {
        assert.equal(x.exportReady(), false);
        assert.equal((await call('POST', url, { user: dpo, body: { version: rq.version, password: PASSWORD } })).status, 404);
        assert.equal((await call('GET', `/api/privacy/office/requests/${rq.id}`, { user: dpo })).out.exportReady, false);
      } finally {
        w.off.delete('dataExport');
      }
      const vault = require('../../server/lib/vault');
      const real = vault.hasKey;
      vault.hasKey = (kind) => (kind === 'files' ? false : real(kind));
      try {
        assert.equal(x.exportReady(), false, 'without the files key the export system is not ready, so the office cannot prepare a copy');
        assert.equal((await call('POST', url, { user: dpo, body: { version: rq.version, password: PASSWORD } })).status, 404);
      } finally {
        vault.hasKey = real;
      }
      assert.equal(x.exportReady(), true);
    });

    await check('privacy: pages — no innerHTML, parts and menu rows follow the session, pages listed, i18n keys in both languages, no comments, rem sizes, one theme', async () => {
      const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
      for (const f of ['privacy-notice-part.js', 'privacy-consent.js', 'privacy-requests.js', 'privacy-office.js', 'privacy-office-notices.js', 'privacy-notice.js']) {
        const src = read('public', 'js', 'pages', f);
        assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML/.test(src), f);
        assert.ok(!/^\s*\/\/|\/\*/m.test(src.replace(/https?:\/\//g, '')), `${f} has no comments`);
      }
      for (const f of ['privacy-office.css', 'privacy-notice.css']) {
        const css = read('public', 'css', 'pages', f);
        assert.ok(!/\/\*/.test(css), `${f} has no comments`);
        assert.ok(!/prefers-color-scheme/.test(css), `${f} has one theme`);
        assert.ok(!/\b\d+px\b/.test(css.replace(/1px solid|2px solid|outline-offset: 2px/g, '')), `${f} sizes in rem`);
      }
      for (const v of ['privacy-office.html', 'privacy-notice.html']) assert.ok(!/<!--/.test(read('views', v)), v);
      assert.match(read('views', 'login.html'), /href="\/privacy-notice"/);
      const menus = read('public', 'js', 'core', 'menus.js');
      assert.match(menus, /id: 'privacy-office', href: '\/privacy-office', icon: 'shield', label: 'privacy\.navOffice', group: 'manage'/);
      const shell = read('public', 'js', 'core', 'app-shell.js');
      assert.ok(shell.includes("'/privacy-office'") && !shell.includes("'/privacy-notice'"));
      const index = read('server', 'index.js');
      assert.match(index, /'\/privacy': \{[^}]*feature: \['accessLog', 'privacy', 'retention', 'dataExport'\]/);
      assert.match(index, /'\/privacy-notice': \{[^}]*open: true[^}]*feature: 'privacy'/);
      const en = JSON.parse(read('public', 'i18n', 'en.json'));
      const th = JSON.parse(read('public', 'i18n', 'th.json'));
      const used = new Set();
      for (const f of ['privacy-notice-part.js', 'privacy-consent.js', 'privacy-requests.js', 'privacy-office.js', 'privacy-office-notices.js', 'privacy-notice.js']) {
        for (const m of read('public', 'js', 'pages', f).matchAll(/t\('((?:privacy|admin\.audit)\.[A-Za-z0-9_.]+)'/g)) used.add(m[1]);
      }
      for (const v of ['privacy-office.html', 'privacy-notice.html']) for (const m of read('views', v).matchAll(/data-i18n(?:-label)?="(privacy\.[A-Za-z0-9_.]+)"/g)) used.add(m[1]);
      for (const k of ['privacy.part.notice', 'privacy.part.consent', 'privacy.part.requests', 'privacy.navOffice', 'privacy.public.title', 'privacy.public.link',
        'admin.audit.privacy_settings_changed', 'admin.audit.privacy_notice_published', 'admin.audit.consent_purpose_saved', 'admin.audit.consent_holders_exported',
        'admin.audit.privacy_request_answered', 'admin.audit.privacy_request_refused']) used.add(k);
      for (const k of used) {
        assert.ok(typeof en[k] === 'string' && en[k], `en ${k}`);
        assert.ok(typeof th[k] === 'string' && th[k], `th ${k}`);
      }
    });
  } finally {
    w.cleanup();
  }
}

async function privacyHttpChecks({ check, call, signIn, signOut }) {
  await check('privacy (server): the public notice page opens signed out, the session key and own privacy answer are served with no-store, the office stays closed without the right', async () => {
    signOut();
    const page = await call('GET', '/privacy-notice');
    assert.equal(page.status, 200);
    const pub = await call('GET', '/api/privacy/notice');
    assert.ok([200, 404].includes(pub.status), String(pub.status));
    if (pub.status === 200) assert.deepEqual(Object.keys(pub.data).sort(), ['controller', 'dpo', 'notice', 'requestDays']);
    assert.equal((await call('GET', '/api/privacy/me')).status, 401);
    await signIn('teacher-002', 'scholaryx-teacher2');
    const me = (await call('GET', '/api/me')).data;
    assert.deepEqual(Object.keys(me.privacy).sort(), ['notice', 'office', 'requests', 'settings']);
    assert.equal(me.privacy.office, false);
    assert.equal(me.privacy.settings, false, 'no settings tab without the office right');
    const mine = await call('GET', '/api/privacy/me');
    assert.ok([200, 404].includes(mine.status), `${mine.status}: own page, or not found while the account is paused`);
    assert.equal(mine.headers.get('cache-control'), 'no-store');
    if (mine.status === 200) assert.ok(Array.isArray(mine.data.purposes) && Array.isArray(mine.data.requests) && Array.isArray(mine.data.history));
    assert.equal((await call('POST', '/api/privacy/consents', { body: { purposeKey: 'no.such.purpose', given: true } })).status, 404);
    for (const u of ['/api/privacy/office/notices', '/api/privacy/office/purposes', '/api/privacy/settings']) assert.equal((await call('GET', u)).status, 403, u);
    signOut();
  });
}

async function privacyPostgresChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const students = Math.max(1000, Number(process.env.SCX_FIXTURE_STUDENTS) || 10000);
  const pg = require('pg');
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const config = { ...loadConfig().database, adapter: 'postgres' };
  const opts = config.postgres || {};
  const db = await createDb(config, { root });
  const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
  const tag = `fx${crypto.randomBytes(4).toString('hex')}`;
  const key = `${tag}.scale`;
  const counted = async (fn) => {
    const orig = pg.Pool.prototype.query;
    let n = 0;
    pg.Pool.prototype.query = function counting(...a) {
      n += 1;
      return orig.apply(this, a);
    };
    try {
      return { out: await fn(), n };
    } finally {
      pg.Pool.prototype.query = orig;
    }
  };
  const now = Date.parse('2032-05-01T00:00:00Z');
  const at = (m) => new Date(now + m * 60000).toISOString();
  try {
    await check('privacy (postgres): same answers as json — notices numbered on publish with one published per audience, acknowledgements once, consents latest row wins, requests one open per kind', async () => {
      const base = { title: { en: 'T', th: '' }, blocks: [{ kind: 'paragraph', text: { en: 'x', th: '' } }], number: null, publishedAt: null, publishedBy: null, createdBy: tag, createdAt: at(0), updatedAt: at(0) };
      const a = await db.savePrivacyNotice({ id: `pn_${tag}_a`, audience: 'students', status: 'draft', ...base }, { expectedVersion: 0 });
      const b = await db.savePrivacyNotice({ id: `pn_${tag}_b`, audience: 'students', status: 'draft', ...base }, { expectedVersion: 0 });
      await assert.rejects(db.savePrivacyNotice({ ...a, title: { en: 'X', th: '' } }, { expectedVersion: 9 }), (e) => e.code === 'SCX_CONFLICT');
      const pa = await db.publishPrivacyNotice({ id: a.id, expectedVersion: a.version, by: tag, at: at(1) });
      assert.equal(pa.status, 'published');
      await assert.rejects(db.publishPrivacyNotice({ id: a.id, expectedVersion: pa.version, by: tag }), (e) => e.code === 'SCX_CONFLICT');
      const pb = await db.publishPrivacyNotice({ id: b.id, expectedVersion: b.version, by: tag, at: at(2) });
      assert.equal(pb.number, pa.number + 1);
      assert.equal((await db.getPrivacyNotice(a.id)).status, 'retired');
      assert.equal(await db.countPrivacyNotices({ audience: 'students', status: 'published' }), 1);
      const u1 = `${tag}u1`;
      const ack1 = await db.savePrivacyAck({ noticeId: b.id, userId: u1, at: at(3) });
      const ack2 = await db.savePrivacyAck({ noticeId: b.id, userId: u1, at: at(4) });
      assert.equal(ack2.at, ack1.at);
      assert.deepEqual(await db.noticeAckCounts({ noticeId: b.id }), { acked: 1 });
      assert.equal(await db.unackedNotice({ userId: u1, audiences: ['students'] }), null);
      assert.equal((await db.unackedNotice({ userId: `${tag}u2`, audiences: ['students'] })).id, b.id);
      await db.saveConsentPurpose({ key, source: 'custom', feature: null, name: { en: 'A', th: '' }, description: { en: 'B', th: '' }, audience: 'everyone', textVersion: 1, status: 'active', createdBy: tag, updatedAt: at(0) }, { expectedVersion: 0 });
      await assert.rejects(db.saveConsentPurpose({ key, name: {}, description: {}, audience: 'everyone' }, { expectedVersion: 0 }), (e) => e.code === 'SCX_CONFLICT');
      const add = (userId, given, m, textVersion = 1) => db.addConsent({ id: `cn_${tag}_${crypto.randomUUID()}`, userId, purposeKey: key, textVersion, given, at: at(m) });
      await add(`${tag}a1`, true, 1);
      await add(`${tag}a1`, false, 2);
      await add(`${tag}a2`, true, 3);
      assert.deepEqual((await db.currentConsents({ userId: `${tag}a1` })).map((c) => [c.purposeKey, c.given]), [[key, false]]);
      assert.deepEqual(await db.consentCounts({ purposeKeys: [key, `${tag}.none`] }), [{ purposeKey: key, given: 1, notGiven: 1 }, { purposeKey: `${tag}.none`, given: 0, notGiven: 0 }]);
      assert.deepEqual((await db.listConsentHolders({ purposeKey: key })).map((h) => h.userId), [`${tag}a2`]);
      const p = await db.getConsentPurpose(key);
      await db.saveConsentPurpose({ ...p, textVersion: 2 }, { expectedVersion: p.version });
      assert.equal(await db.countConsentHolders({ purposeKey: key }), 0, 'a new text needs a new consent');
      const r = { ref: `PR-${tag.slice(2, 10).toUpperCase()}`, userId: `${tag}u9`, kind: 'access', sealed: '', status: 'open', dueOn: '2032-05-31', answerSealed: '', refusedReason: null, handledBy: null, idemKey: null, idemHash: null, createdAt: at(0), updatedAt: at(0), closedAt: null };
      const r1 = await db.savePrivacyRequest({ id: `pr_${tag}_1`, ...r }, { expectedVersion: 0 });
      await assert.rejects(db.savePrivacyRequest({ id: `pr_${tag}_2`, ...r, ref: `${r.ref}X` }, { expectedVersion: 0 }), (e) => e.field === 'open');
      await assert.rejects(db.savePrivacyRequest({ id: `pr_${tag}_3`, ...r, kind: 'other' }, { expectedVersion: 0 }), (e) => e.field === 'ref');
      await db.savePrivacyRequest({ ...r1, status: 'withdrawn', closedAt: at(5) }, { expectedVersion: 1 });
      assert.equal(await db.countPrivacyRequests({ userId: r.userId, open: true }), 0);
      assert.equal((await db.getPrivacyRequest(r1.id)).dueOn, '2032-05-31');
    });

    await check(`privacy scale (postgres): ${students} people with two consent rows each — counts, holders, the office queue and the notice banner are one query each`, async () => {
      await client.query(`INSERT INTO scx_consents (id, user_id, purpose_key, text_version, given, at)
        SELECT 'cn_' || $1 || '_' || n || '_' || r, $1 || 'p' || n, $2, 2, CASE WHEN r = 1 THEN true ELSE n % 3 = 0 END, $3::timestamptz + (r || ' minutes')::interval
        FROM generate_series(1, $4::int) AS n, generate_series(1, 2) AS r`, [tag, key, at(10), students]);
      await client.query(`INSERT INTO scx_privacy_requests (id, ref, user_id, kind, sealed, status, due_on, created_at, updated_at, version)
        SELECT 'pr_' || $1 || '_s' || n, 'PR-' || $1 || n, $1 || 'p' || n, 'other', '', 'open', '2032-06-01', $2::timestamptz, $2::timestamptz, 1 FROM generate_series(1, $3::int) AS n`, [tag, at(10), students]);
      const expected = Math.floor(students / 3);
      const counts = await counted(() => db.consentCounts({ purposeKeys: [key] }));
      assert.deepEqual([counts.n, counts.out[0].given, counts.out[0].notGiven], [1, expected, students - expected + 2]);
      const holders = await counted(() => db.listConsentHolders({ purposeKey: key, limit: 50, offset: 100 }));
      assert.deepEqual([holders.n, holders.out.length], [1, 50]);
      const total = await counted(() => db.countConsentHolders({ purposeKey: key }));
      assert.deepEqual([total.n, total.out], [1, expected]);
      const queue = await counted(() => db.listPrivacyRequests({ open: true, sort: 'due', limit: 50 }));
      assert.deepEqual([queue.n, queue.out.length], [1, 50]);
      const banner = await counted(() => db.unackedNotice({ userId: `${tag}p1`, audiences: ['everyone', 'students'] }));
      assert.equal(banner.n, 1);
      const mine = await counted(() => db.currentConsents({ userId: `${tag}p3` }));
      assert.deepEqual([mine.n, mine.out.length], [1, 1]);
    });
  } finally {
    await client.query('DELETE FROM scx_consents WHERE id LIKE $1', [`cn_${tag}_%`]).catch(() => {});
    await client.query('DELETE FROM scx_privacy_requests WHERE id LIKE $1', [`pr_${tag}_%`]).catch(() => {});
    await client.query('DELETE FROM scx_privacy_acks WHERE notice_id LIKE $1', [`pn_${tag}_%`]).catch(() => {});
    await client.query('DELETE FROM scx_privacy_notices WHERE id LIKE $1', [`pn_${tag}_%`]).catch(() => {});
    await client.query('DELETE FROM scx_consent_purposes WHERE key = $1', [key]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { privacyChecks, privacyHttpChecks, privacyPostgresChecks, privacyWorld, publishNotice };
