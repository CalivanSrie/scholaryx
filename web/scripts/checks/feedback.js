'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { examWorld } = require('./exams');

const PASSWORD = 'Feedback-root-1234';
const DAY = 864e5;

async function feedbackWorld(root, opts = {}) {
  const w = await examWorld(root, opts);
  const { db, access, units } = w;
  await db.createRole({ id: 'feedback_office', name: { en: 'Feedback office', th: 'งานรับข้อเสนอแนะ' }, permissions: ['feedback.manage'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  const { hashPassword } = require('../../server/lib/password');
  const person = async (key, label, roleId, unitId, extra = {}) => {
    const id = `fb${crypto.randomBytes(3).toString('hex')}`;
    w.ids[key] = (await db.createUser({ studentId: id, email: `${id}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'student', orgUnitId: unitId, roles: [{ roleId, scopeUnitId: unitId }], ...extra })).id;
  };
  await person('fbRoot', 'Feedback Root Officer', 'feedback_office', units.top.id, { passwordHash: await hashPassword(PASSWORD) });
  await person('fbFac', 'Feedback Faculty Officer', 'feedback_office', units.fac.id);
  await person('fbFac2', 'Feedback Faculty Two Officer', 'feedback_office', units.fac2.id);
  await person('fbDept', 'Feedback Department Officer', 'feedback_office', units.dept.id);
  for (const k of ['student4', 'student5', 'student6']) await person(k, `Feedback ${k}`, 'student', units.dept.id);
  await access.reload(db);
  await require('../lib/grant-keeper').confirmHolders(db);
  await access.reload(db);
  let offset = 0;
  const clock = { add: (ms) => { offset += ms; }, set: (ms) => { offset = ms - Date.now(); }, reset: () => { offset = 0; }, now: () => Date.now() + offset };
  const routes = [];
  const ctx = { ...w.ctx, auth: { listSessions: () => [] }, jobs: null };
  const x = require('../../server/lib/feedback').forCtx(ctx);
  x.clock = clock.now;
  require('../../server/api/feedback').register((method, pattern, handler) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, re, keys, handler });
  }, ctx);
  const call = async (method, url, { user = null, body = undefined, query = {} } = {}) => {
    const r = routes.find((r2) => r2.method === method && r2.re.test(url));
    if (!r) throw new Error(`no route ${method} ${url}`);
    const m = url.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const res = { statusCode: 200, setHeader() {}, getHeader() {} };
    try {
      const out = await r.handler({ req: { headers: {} }, res, user, body, params, query: { get: (k) => (query[k] === undefined ? null : String(query[k])) } });
      return { out, status: res.statusCode };
    } catch (err) {
      return { err, status: err.status };
    }
  };
  const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
  const send = async (who, extra = {}) => x.send(await w.user(who), { topic: 'teaching', unitId: units.fac.id, subject: 'A suggestion', text: 'Please add more seats in the library.', anonymous: false, ...extra });
  return { ...w, x, clock, call, q, send, routeCtx: ctx, PASSWORD };
}

async function feedbackChecks({ check, root }) {
  const w = await feedbackWorld(root);
  const { x, db, ids, user, refused, audits, call, q, send, units, settings, off } = w;
  try {
    await check('feedback settings: defaults and the six standard topics are seeded once; limits and unknown keys refused; only feedback.manage at the root unit with proof; the admin and a faculty officer get 403', async () => {
      assert.equal(settings.getOverrides().feedbackSetup, true);
      const cfg = x.config();
      assert.deepEqual([cfg.allowAnonymous, cfg.dailyLimit], [true, 5]);
      assert.deepEqual(cfg.topics.map((t) => t.key), ['teaching', 'services', 'facilities', 'it', 'website', 'other']);
      assert.equal(cfg.topics[0].name.th, 'การเรียนการสอนและรายวิชา');
      const root2 = await user('fbRoot');
      assert.equal((await call('GET', '/api/feedback/settings', { user: await user('fbFac') })).status, 403);
      assert.equal((await call('GET', '/api/feedback/settings', { user: await user('admin') })).status, 403);
      assert.equal((await call('POST', '/api/feedback/settings', { user: await user('admin'), body: { dailyLimit: 3 } })).status, 403);
      const bad = await call('POST', '/api/feedback/settings', { user: root2, body: { dailyLimit: 21, allowAnonymous: 'yes', extra: 1, topics: [], password: PASSWORD } });
      assert.equal(bad.status, 400);
      assert.deepEqual(bad.err.fields, { dailyLimit: 'invalid', allowAnonymous: 'invalid', extra: 'unknown_setting', topics: 'invalid' });
      const topics = (list) => ({ topics: list });
      const fields = async (list) => (await call('POST', '/api/feedback/settings', { user: root2, body: { ...topics(list), password: PASSWORD } })).err.fields;
      assert.equal((await fields([{ key: 'Bad', name: { en: 'x' } }]))['topics.0.key'], 'invalid');
      assert.equal((await fields([{ key: 'one', name: { en: 'x' } }, { key: 'one', name: { en: 'y' } }]))['topics.1.key'], 'invalid');
      assert.equal((await fields([{ key: 'one', name: { en: '' } }]))['topics.0.name'], 'text_required');
      assert.equal((await fields([{ key: 'one', name: { en: 'x'.repeat(61) } }]))['topics.0.name'], 'too_long');
      assert.equal((await fields([{ key: 'one', name: { en: 'x' }, active: false }])).topics, 'active_required');
      assert.equal((await fields(Array.from({ length: 21 }, (_, i) => ({ key: `k${i}x`, name: { en: 'x' } })))).topics, 'invalid');
      assert.equal((await call('POST', '/api/feedback/settings', { user: root2, body: { dailyLimit: 3 } })).err.code, 'proof_needed');
      const ok = await call('POST', '/api/feedback/settings', { user: root2, body: { allowAnonymous: true, dailyLimit: 5, password: PASSWORD } });
      assert.equal(ok.status, 200, JSON.stringify(ok.err && ok.err.code));
      assert.equal(ok.out.settings.topics.length, 6, 'topics not given stay as they are');
      assert.ok(audits.some((a) => a.action === 'feedback_settings_changed' && a.name === 'allowAnonymous=true dailyLimit=5 topics=6'));
      const demo = fs.readFileSync(path.join(root, 'server', 'lib', 'demo-guard.js'), 'utf8');
      assert.ok(demo.includes('[ANY, /^\\/api\\/feedback\\/settings$/]'));
    });

    await check('feedback sending: a named item answers {id}; the item has the fixed shape, a date and no instant; topics, units, lengths and unknown keys are checked; anonymous off refuses; held and inactive accounts get 404', async () => {
      const out = await send('student');
      assert.match(out.id, /^fb_[0-9a-f-]{36}$/);
      const item = await db.getFeedback(out.id);
      assert.deepEqual(Object.keys(item).sort(), ['anonymous', 'closedOn', 'closedReason', 'createdOn', 'followHash', 'id', 'replies', 'senderId', 'status', 'subject', 'text', 'topic', 'unitId', 'updatedAt', 'version']);
      assert.deepEqual([item.senderId, item.followHash, item.status, item.anonymous, item.updatedAt, item.version], [ids.student, null, 'new', false, null, 1]);
      assert.match(item.createdOn, /^\d{4}-\d{2}-\d{2}$/);
      const bad = async (extra) => (await refused(send('student', extra), 'invalid_fields', 400)).fields;
      assert.equal((await bad({ topic: 'nope' })).topic, 'invalid');
      assert.equal((await bad({ unitId: 'ou_missing' })).unitId, 'invalid');
      assert.equal((await bad({ subject: '   ' })).subject, 'required');
      assert.equal((await bad({ subject: 'x'.repeat(121) })).subject, 'too_long');
      assert.equal((await bad({ text: '' })).text, 'required');
      assert.equal((await bad({ text: 'x'.repeat(3001) })).text, 'too_long');
      assert.equal((await bad({ anonymous: 'yes' })).anonymous, 'invalid');
      assert.equal((await bad({ senderId: ids.student2 })).senderId, 'unknown_field');
      await refused(x.send(await user('student'), []), 'invalid_fields', 400);
      const rootDefault = await x.send(await user('student'), { topic: 'it', subject: 'Wi-Fi', text: 'Slow in building A' });
      assert.equal((await db.getFeedback(rootDefault.id)).unitId, units.top.id, 'no unit means the root unit');
      const tidy = await x.send(await user('student'), { topic: 'it', unitId: units.fac.id, subject: ' A \u0000 subject\n here ', text: 'line one\r\n\r\n\r\n\r\nline two\u0007' });
      const stored = await db.getFeedback(tidy.id);
      assert.deepEqual([stored.subject, stored.text], ['A subject here', 'line one\n\nline two']);
      const cfg = x.config();
      x.saveSettings('feedback', { ...cfg, allowAnonymous: false, topics: cfg.topics.map((t) => (t.key === 'website' ? { ...t, active: false } : t)) });
      await refused(send('student', { anonymous: true }), 'anonymous_off', 400);
      await refused(send('student', { topic: 'website' }), 'invalid_fields', 400);
      assert.ok(!(await x.options(await user('student'))).topics.some((t) => t.key === 'website'));
      assert.equal((await x.options(await user('student'))).allowAnonymous, false);
      x.saveSettings('feedback', cfg);
      await db.updateUser(ids.student3, { active: false });
      await refused(send('student3'), 'not_found', 404);
      await db.updateUser(ids.student3, { active: true });
      const heldUser = { ...(await user('student2')), active: false };
      await refused(x.send(heldUser, { topic: 'it', subject: 's', text: 't' }), 'not_found', 404);
      const opts = await x.options(await user('student'));
      assert.equal(opts.units[0].id, units.top.id);
      assert.ok(opts.units.every((u) => ['university', 'campus', 'faculty'].includes(u.kind)));
      assert.ok(opts.units.some((u) => u.id === units.fac.id) && !opts.units.some((u) => u.id === units.dept.id));
    });

    await check('feedback sender view: a named sender sees own items with replies and nobody else does; text is never editable', async () => {
      const mine = await x.me(await user('student'), q());
      assert.ok(mine.total >= 3);
      assert.ok(mine.items.every((i) => ['id', 'topic', 'subject', 'createdOn', 'status', 'replies'].every((k) => k in i) && Object.keys(i).length === 6));
      assert.equal((await x.me(await user('student2'), q())).total, 0);
    });

    let item;
    await check('feedback office: a holder sees items of own units only, out of scope is 404, the admin 403; list, filters, counts and paging work', async () => {
      const facItem = await send('student2', { unitId: units.fac.id, subject: 'Faculty item', text: 'for the faculty' });
      const deptItem = await send('student2', { unitId: units.dept.id, subject: 'Department item', text: 'for the department' });
      const farItem = await send('student2', { unitId: units.fac2.id, subject: 'Far item', text: 'for the far faculty', topic: 'it' });
      item = { fac: facItem.id, dept: deptItem.id, far: farItem.id };
      const subjects = async (who, query = {}) => (await x.officeList(await user(who), q(query))).items.map((i) => i.subject);
      const fac = await subjects('fbFac');
      assert.ok(fac.includes('Faculty item') && fac.includes('Department item') && !fac.includes('Far item'));
      const dept = await subjects('fbDept');
      assert.ok(dept.includes('Department item') && !dept.includes('Faculty item'));
      assert.ok((await subjects('fbRoot')).includes('Far item'));
      await refused(x.officeList(await user('fbFac'), q({ unitId: units.fac2.id })), 'not_found', 404);
      await refused(x.officeList(await user('admin'), q()), 'forbidden', 403);
      await refused(x.officeList(await user('student'), q()), 'forbidden', 403);
      await refused(x.officeItem(await user('fbFac'), item.far), 'not_found', 404);
      await refused(x.officeItem(await user('admin'), item.fac), 'not_found', 404);
      await refused(x.officeItem(await user('fbRoot'), 'fb_missing'), 'not_found', 404);
      assert.deepEqual(await subjects('fbFac', { q: 'depart' }), ['Department item']);
      assert.deepEqual(await subjects('fbRoot', { topic: 'it', q: 'far' }), ['Far item']);
      assert.deepEqual(await subjects('fbFac', { anonymous: 'true' }), []);
      const list = await x.officeList(await user('fbRoot'), q({ limit: 2 }));
      assert.equal(list.items.length, 2);
      assert.ok(list.total >= 6);
      assert.equal((await x.officeList(await user('fbRoot'), q({ limit: 9999 }))).items.length <= 200, true);
      assert.equal(Object.values(list.counts).reduce((a, b) => a + b, 0), list.total);
      await refused(x.officeList(await user('fbRoot'), q({ status: 'weird' })), 'invalid_fields', 400);
      await refused(x.officeList(await user('fbRoot'), q({ from: '2026-13-40' })), 'invalid_fields', 400);
      const one = (await x.officeItem(await user('fbFac'), item.fac)).item;
      assert.deepEqual([one.sender.name, one.anonymous, one.text, one.version], ['Exam Student Two', false, 'for the faculty', 1]);
      assert.equal(one.topicName.en, 'Teaching and courses');
    });

    await check('feedback office actions: reply answers, status and close need a reason, reopen only within 30 days, move only between managed units; every write checks the version; audit has ids only', async () => {
      const fac = await user('fbFac');
      const view = async (id, who = 'fbFac') => (await x.officeItem(await user(who), id)).item;
      let v = await view(item.fac);
      await refused(x.reply(fac, item.fac, { version: v.version, text: '  ' }), 'invalid_fields', 400);
      await refused(x.reply(fac, item.fac, { text: 'no version' }), 'invalid_fields', 400);
      await refused(x.reply(await user('admin'), item.fac, { version: 1, text: 'hi' }), 'not_found', 404);
      await refused(x.reply(await user('fbFac2'), item.fac, { version: 1, text: 'hi' }), 'not_found', 404);
      v = (await x.reply(fac, item.fac, { version: v.version, text: 'We will add seats.' })).item;
      assert.deepEqual([v.status, v.replies.length, v.replies[0].by.name, v.version], ['answered', 1, 'Feedback Faculty Officer', 2]);
      await refused(x.reply(fac, item.fac, { version: 1, text: 'stale' }), 'feedback_changed', 409);
      const seen = await x.me(await user('student2'), q());
      const mine = seen.items.find((i) => i.id === item.fac);
      assert.deepEqual([mine.status, mine.replies.length, mine.replies[0].text, Object.keys(mine.replies[0]).sort()], ['answered', 1, 'We will add seats.', ['on', 'text']]);
      const bad = async (b) => (await refused(x.setStatus(fac, item.fac, { version: v.version, ...b }), 'invalid_fields', 400)).fields;
      assert.equal((await bad({ status: 'closed' })).closedReason, 'invalid');
      assert.equal((await bad({ status: 'closed', closedReason: 'weird' })).closedReason, 'invalid');
      assert.equal((await bad({ status: 'answered' })).status, 'invalid');
      assert.equal((await bad({ status: 'in_review', closedReason: 'done' })).closedReason, 'invalid');
      v = (await x.setStatus(fac, item.fac, { version: v.version, status: 'in_review' })).item;
      assert.equal(v.status, 'in_review');
      v = (await x.setStatus(fac, item.fac, { version: v.version, status: 'closed', closedReason: 'done' })).item;
      assert.deepEqual([v.status, v.closedReason, v.closedOn], ['closed', 'done', x.today()]);
      await refused(x.reply(fac, item.fac, { version: v.version, text: 'late' }), 'closed', 409);
      await refused(x.setStatus(fac, item.fac, { version: v.version, status: 'closed', closedReason: 'spam' }), 'closed', 409);
      await refused(x.move(fac, item.fac, { version: v.version, unitId: units.dept.id }), 'closed', 409);
      const row = await db.getFeedback(item.fac);
      await db.saveFeedback({ ...row, closedOn: new Date(Date.now() - 31 * DAY).toISOString().slice(0, 10) }, { expectedVersion: row.version });
      const old = await view(item.fac);
      await refused(x.setStatus(fac, item.fac, { version: old.version, status: 'in_review' }), 'reopen_closed', 409);
      await db.saveFeedback({ ...(await db.getFeedback(item.fac)), closedOn: x.today() }, { expectedVersion: old.version });
      v = (await x.setStatus(fac, item.fac, { version: old.version + 1, status: 'in_review' })).item;
      assert.deepEqual([v.status, v.closedReason, v.closedOn], ['in_review', null, null]);
      const dept = await view(item.dept);
      await refused(x.move(fac, item.dept, { version: dept.version, unitId: units.fac2.id }), 'not_found', 404);
      await refused(x.move(fac, item.dept, { version: dept.version, unitId: 'ou_missing' }), 'not_found', 404);
      await refused(x.move(fac, item.dept, { version: dept.version, unitId: units.dept.id }), 'invalid_fields', 400);
      const moved = (await x.move(fac, item.dept, { version: dept.version, unitId: units.fac.id })).item;
      assert.deepEqual([moved.unitId, moved.version], [units.fac.id, dept.version + 1]);
      await refused(x.officeItem(await user('fbDept'), item.dept), 'not_found', 404);
      const rootMoved = (await x.move(await user('fbRoot'), item.far, { version: 1, unitId: units.dept.id })).item;
      assert.equal(rootMoved.unitId, units.dept.id);
      await refused(x.move(fac, item.fac, { version: 99, unitId: units.dept.id }), 'feedback_changed', 409);
      const names = audits.filter((a) => /^feedback_/.test(a.action)).map((a) => `${a.action}: ${a.name}`);
      for (const a of ['feedback_answered', 'feedback_closed', 'feedback_reopened', 'feedback_moved']) assert.ok(names.some((n) => n.startsWith(a)), a);
      assert.ok(!names.join('\n').match(/seats|Faculty item|suggestion/i), 'no text in the audit');
      assert.ok(names.some((n) => n === `feedback_closed: ${item.fac} ${units.fac.id} done`));
    });

    await check('feedback report and notices: the report counts per unit, topic and status in scope; the office is told of new items once per unit; a named sender hears of an answer; nothing carries text', async () => {
      const report = async (who, query = {}) => (await x.report(await user(who), q(query))).rows;
      const rows = await report('fbRoot');
      assert.ok(rows.every((r) => ['unitId', 'topic', 'status', 'count'].every((k) => k in r)));
      assert.ok(rows.some((r) => r.unitId === units.top.id));
      assert.ok(!(await report('fbFac')).some((r) => r.unitId === units.top.id));
      await refused(x.report(await user('fbFac'), q({ unitId: units.fac2.id })), 'not_found', 404);
      await refused(x.report(await user('admin'), q()), 'forbidden', 403);
      const since = Date.now() - 30 * DAY;
      const notices = await x.noticesFor(await user('fbFac'), since);
      const fresh = notices.filter((n) => n.kind === 'feedback_new');
      assert.ok(fresh.length >= 1);
      assert.ok(fresh.every((n) => n.href.startsWith('/feedback-office?unit=') && /\d/.test(n.title.en)));
      assert.ok(Date.parse(fresh[0].at) <= Date.now());
      const farItem = (await x.officeItem(await user('fbRoot'), item.far)).item;
      await x.reply(await user('fbRoot'), item.far, { version: farItem.version, text: 'Answered by the root office' });
      const heard = await x.noticesFor(await user('student2'), since);
      assert.ok(heard.some((n) => n.kind === 'feedback_answered' && n.href === `/feedback-send?id=${item.far}`));
      assert.deepEqual(await x.noticesFor(await user('student3'), since), []);
      assert.deepEqual(await x.noticesFor(await user('admin'), since), []);
      assert.ok(!JSON.stringify([notices, heard]).match(/seats|Faculty item|suggestion|library/i));
      assert.deepEqual(await x.noticesFor(await user('fbFac'), Date.now() + DAY), []);
    });

    await check('feedback routes: the sender limits (10 a minute, the daily limit) and the follow limit answer 429; personal answers need an active account; the routes only exist with the feature on', async () => {
      const u = await user('student4');
      x.saveSettings('feedback', { ...x.config(), dailyLimit: 20 });
      for (let i = 0; i < 10; i += 1) assert.equal((await call('POST', '/api/feedback', { user: u, body: { topic: 'it', subject: `s${i}`, text: 't' } })).status, 201);
      const last = await call('POST', '/api/feedback', { user: u, body: { topic: 'it', subject: 'more', text: 't' } });
      assert.equal(last.status, 429);
      assert.equal(last.err.code, 'too_many_changes');
      const bad = await call('POST', '/api/feedback', { user: await user('student5'), body: { topic: 'nope', subject: 's', text: 't' } });
      assert.equal(bad.status, 400);
      assert.equal(bad.err.fields.topic, 'invalid');
      const cfg = { ...x.config(), dailyLimit: 5 };
      x.saveSettings('feedback', { ...cfg, dailyLimit: 2 });
      const v = await user('student6');
      const a = await call('POST', '/api/feedback', { user: v, body: { topic: 'it', subject: 'a', text: 't', anonymous: true } });
      assert.equal(a.status, 201);
      assert.match(a.out.followCode, /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
      assert.ok(!('id' in a.out));
      assert.equal((await call('POST', '/api/feedback', { user: v, body: { topic: 'it', subject: 'b', text: 't' } })).status, 201);
      assert.equal((await call('POST', '/api/feedback', { user: v, body: { topic: 'it', subject: 'c', text: 't' } })).status, 429);
      x.saveSettings('feedback', cfg);
      const f = await user('student5');
      for (let i = 0; i < 10; i += 1) assert.equal((await call('POST', '/api/feedback/follow', { user: f, body: { code: 'AAAA-AAAA-AAAA-AAAA' } })).status, 404);
      assert.equal((await call('POST', '/api/feedback/follow', { user: f, body: { code: a.out.followCode } })).status, 429);
      assert.equal((await call('GET', '/api/feedback/office/report', { user: await user('fbRoot') })).status, 200);
      assert.equal((await call('GET', '/api/feedback/office/fb_none', { user: await user('fbRoot') })).status, 404);
      off.add('feedback');
      for (const [m, p] of [['GET', '/api/feedback/options'], ['POST', '/api/feedback'], ['GET', '/api/feedback/me'], ['GET', '/api/feedback/office'], ['GET', '/api/feedback/settings']]) {
        const r = await call(m, p, { user: await user('fbRoot'), body: {} });
        assert.deepEqual([r.status, r.err && r.err.code], [404, 'not_found'], `${m} ${p}`);
      }
      assert.equal(x.on(), false);
      assert.deepEqual(await x.noticesFor(await user('fbRoot'), 0), []);
      off.delete('feedback');
      assert.equal(x.on(), true);
      assert.ok((await x.me(await user('student4'), q())).total >= 10, 'data stays');
    });

    await check('feedback pages: the page files, menu rows, page registry and session key are in place; no comments or innerHTML with text', async () => {
      const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
      const files = ['views/feedback.html', 'views/feedback-office.html', 'public/js/pages/feedback.js', 'public/js/pages/feedback-office.js', 'public/js/pages/feedback-office-settings.js', 'public/css/pages/feedback.css'];
      for (const f of files) assert.ok(fs.existsSync(path.join(root, f)), f);
      const index = read('server', 'index.js');
      assert.ok(index.includes("'/feedback-send': { view: 'feedback'") && index.includes("'/feedback-office': { view: 'feedback-office'"));
      assert.ok(read('public', 'js', 'core', 'app-shell.js').includes("'/feedback-send', '/feedback-office'"));
      const menus = read('public', 'js', 'core', 'menus.js');
      assert.ok(menus.includes("id: 'feedback', href: '/feedback-send'") && menus.includes("id: 'feedback-office', href: '/feedback-office'"));
      assert.ok(menus.indexOf("id: 'assistance'") < menus.indexOf("id: 'feedback'"));
      for (const f of files.filter((n) => n.endsWith('.js'))) {
        const src = read(...f.split('/'));
        assert.ok(!/innerHTML|insertAdjacentHTML/.test(src), `${f} has no innerHTML`);
        assert.ok(!/^\s*\/\/|\/\*/m.test(src), `${f} has no comments`);
      }
      const session = await x.session(await user('fbRoot'));
      assert.deepEqual(session, { send: true, office: true, root: true });
      assert.deepEqual(await x.session(await user('student')), { send: true, office: false, root: false });
      assert.deepEqual(await x.session(await user('admin')), { send: true, office: false, root: false });
    });
  } finally {
    w.cleanup();
  }
}

async function feedbackScaleChecks({ check, root }) {
  const w = await feedbackWorld(root);
  try {
    await check('feedback scale (json): 3,000 items — the office list, the counts and the report answer from the store and page by 200', async () => {
      const { db, x, user, q, units } = w;
      const tag = crypto.randomBytes(3).toString('hex');
      for (let i = 0; i < 3000; i += 1) {
        await db.addFeedback({
          id: `fb_${crypto.randomUUID()}`, unitId: i % 2 ? units.fac.id : units.fac2.id, topic: ['teaching', 'it', 'other'][i % 3], subject: `Scale ${tag} ${i}`, text: 'x', anonymous: i % 5 === 0, senderId: i % 5 === 0 ? null : w.ids.student,
          followHash: i % 5 === 0 ? crypto.randomBytes(32).toString('hex') : null, createdOn: `2026-0${1 + (i % 9)}-1${i % 9}`, status: ['new', 'in_review', 'answered', 'closed'][i % 4], closedReason: null, replies: [], updatedAt: null, closedOn: null,
        });
      }
      const list = await x.officeList(await user('fbRoot'), q({ limit: 200, offset: 200 }));
      assert.equal(list.items.length, 200);
      assert.ok(list.total >= 3000);
      const facOnly = await x.officeList(await user('fbFac'), q({ limit: 200, anonymous: 'true' }));
      assert.ok(facOnly.items.every((i) => i.anonymous && i.sender === null && i.unitId === units.fac.id));
      const rows = (await x.report(await user('fbRoot'), q())).rows;
      assert.equal(rows.reduce((a, r) => a + r.count, 0), list.total);
      assert.ok(rows.length <= 2 * 3 * 4 + 20);
    });
  } finally {
    w.cleanup();
  }
}

module.exports = { feedbackWorld, feedbackChecks, feedbackScaleChecks, PASSWORD };
