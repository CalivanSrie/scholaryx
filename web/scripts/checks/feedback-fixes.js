'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { feedbackWorld, PASSWORD } = require('./feedback');
const { assertLinear } = require('../lib/growth');

const DAY = 864e5;
const HOUR = 36e5;

async function feedbackFixChecks({ check, root }) {
  const w = await feedbackWorld(root);
  const { x, db, ids, user, refused, call, q, send, units, clock } = w;
  const STANDARD = require('../../server/lib/feedback/settings').STANDARD_TOPICS;
  const reset = () => { x.saveSettings('feedback', { allowAnonymous: true, dailyLimit: 5, topics: STANDARD }); clock.reset(); };
  const settingsOf = async (body) => call('POST', '/api/feedback/settings', { user: await user('fbRoot'), body: { ...body, password: PASSWORD } });
  try {
    await check('feedback fixes: a partial settings save keeps every setting and topic it does not name, and a body that is not an object is refused', async () => {
      reset();
      const custom = [{ key: 'library', name: { en: 'Library', th: 'ห้องสมุด' }, active: true }];
      const first = await settingsOf({ allowAnonymous: false, dailyLimit: 3, topics: custom });
      assert.equal(first.status, 200, JSON.stringify(first.err && first.err.fields));
      const second = await settingsOf({ dailyLimit: 10 });
      assert.equal(second.status, 200);
      assert.deepEqual([second.out.settings.allowAnonymous, second.out.settings.dailyLimit, second.out.settings.topics.map((t) => t.key)], [false, 10, ['library']]);
      assert.deepEqual([x.config().allowAnonymous, x.config().dailyLimit, x.config().topics.map((t) => t.key)], [false, 10, ['library']]);
      const third = await settingsOf({ allowAnonymous: true });
      assert.deepEqual([x.config().allowAnonymous, x.config().dailyLimit, x.config().topics.length], [true, 10, 1]);
      assert.equal(third.status, 200);
      for (const body of [[], 'text', 7, null]) {
        const r = await call('POST', '/api/feedback/settings', { user: await user('fbRoot'), body });
        assert.deepEqual([r.status, r.err && r.err.code], [400, 'invalid_fields'], JSON.stringify(body));
      }
      assert.equal(x.config().topics.length, 1);
      const fresh = await settingsOf({ topics: x.config().topics.concat([{ key: 'other_one', name: { en: 'Other one' }, active: true }]) });
      assert.equal(fresh.status, 200);
      assert.equal(x.config().topics.length, 2);
    });

    await check('feedback fixes: topic names lose control characters and a name made only of them is refused', async () => {
      reset();
      const bad = await settingsOf({ topics: [{ key: 'ghost', name: { en: '\u0000\u0007', th: '\u001b' }, active: true }] });
      assert.equal(bad.status, 400);
      assert.equal(bad.err.fields['topics.0.name'], 'text_required');
      const ok = await settingsOf({ topics: [{ key: 'clean', name: { en: 'Lib\u0000ra\u0007ry\u009f', th: 'ห้อง\u001bสมุด' }, active: true }] });
      assert.equal(ok.status, 200);
      assert.deepEqual(ok.out.settings.topics[0].name, { en: 'Library', th: 'ห้องสมุด' });
      assert.ok(!/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/.test(JSON.stringify(x.config().topics)));
    });

    await check('feedback fixes: the time to read a text grows only with its length, also for long runs of spaces, and ordinary text stays as it was typed', async () => {
      const R = require('../../server/lib/feedback/rules');
      const several = (v) => R.clean(v, { multiline: true });
      await assertLinear('spaces', (n) => `x${' '.repeat(n)}x`, several);
      await assertLinear('tabs and spaces', (n) => `x${'\t '.repeat(n / 2)}x`, several);
      await assertLinear('one line', (n) => `x${' '.repeat(n)}x`, (v) => R.clean(v));
      assert.equal(several('  หนึ่ง \t\nสอง  สาม\t\n \n\n\n  สี่\u00a0\nห้า  '), 'หนึ่ง\nสอง  สาม\n\n  สี่\u00a0\nห้า');
      assert.equal(R.clean('  หนึ่ง \t\nสอง  สาม '), 'หนึ่ง สอง สาม');
    });

    await check('feedback fixes: the new-feedback notice keeps the same time on every poll, so a notice already seen does not come back unread', async () => {
      reset();
      const zone = x.timezone();
      const R = require('../../server/lib/feedback/rules');
      const midnight = Date.parse(R.midnightIn(R.dayOf(Date.now() + 2 * DAY, zone), zone));
      clock.set(midnight + 9 * HOUR);
      await send('student', { unitId: units.fac.id });
      const since = clock.now() - DAY;
      const at = async () => (await x.noticesFor(await user('fbFac'), since)).find((n) => n.kind === 'feedback_new').at;
      const early = await at();
      clock.add(2 * 60 * 1000);
      assert.equal(await at(), early, 'before noon the time does not follow the clock');
      assert.ok(Date.parse(early) <= clock.now());
      clock.set(midnight + 13 * HOUR);
      const late = await at();
      assert.equal(late, new Date(midnight + 12 * HOUR).toISOString());
      clock.add(5 * 60 * 1000);
      assert.equal(await at(), late);
      assert.ok(Date.parse(late) > Date.parse(early));
      clock.reset();
    });

    await check('feedback fixes: moving an answered item does not make a new "has an answer" notice for the sender; a real answer or closing still does', async () => {
      reset();
      const R = require('../../server/lib/feedback/rules');
      const zone = x.timezone();
      const day0 = Date.parse(R.midnightIn(R.dayOf(Date.now() + 20 * DAY, zone), zone)) + 10 * HOUR;
      clock.set(day0);
      const sent = await send('student3', { unitId: units.dept.id, subject: 'Move me', text: 'Please answer' });
      const officer = await user('fbFac');
      const view = async () => (await x.officeItem(officer, sent.id)).item;
      await x.reply(officer, sent.id, { version: (await view()).version, text: 'Answered on day zero' });
      const kinds = async (since) => (await x.noticesFor(await user('student3'), since)).map((n) => `${n.kind}:${n.at}`);
      const heard = await kinds(day0 - HOUR);
      assert.deepEqual(heard.map((k) => k.split(':')[0]), ['feedback_answered']);
      assert.ok(Math.abs(Date.parse(heard[0].slice(heard[0].indexOf(':') + 1)) - day0) < 60000);
      clock.set(day0 + 5 * DAY);
      await x.move(officer, sent.id, { version: (await view()).version, unitId: units.fac.id });
      assert.deepEqual(await kinds(day0 + 3 * DAY), [], 'a move is not an answer');
      clock.set(day0 + 40 * DAY);
      assert.deepEqual(await kinds(clock.now() - 30 * DAY), [], 'an old answer stays out of the window');
      clock.set(day0 + 41 * DAY);
      const closed = await x.setStatus(officer, sent.id, { version: (await view()).version, status: 'closed', closedReason: 'done' });
      assert.equal(closed.item.status, 'closed');
      assert.deepEqual((await kinds(day0 + 40 * DAY)).map((k) => k.split(':')[0]), ['feedback_closed']);
      clock.reset();
    });

    await check('feedback fixes: an item cannot be moved into an inactive unit, and a unit the officer does not manage still answers 404', async () => {
      reset();
      const { newUnitId } = require('../../server/lib/org');
      const old = await db.createOrgUnit({ id: newUnitId(), kind: 'department', parentId: units.fac.id, code: 'fb-old', name: { en: 'Old dept', th: 'ภาควิชาเก่า' }, subtype: '', siteCode: '', active: false, sort: 9 });
      const far = await db.createOrgUnit({ id: newUnitId(), kind: 'department', parentId: units.fac2.id, code: 'fb-far-old', name: { en: 'Far old', th: 'เก่า' }, subtype: '', siteCode: '', active: false, sort: 9 });
      await w.access.reload(db);
      const sent = await send('student3', { unitId: units.fac.id, subject: 'Stay here', text: 'x' });
      const officer = await user('fbFac');
      const version = (await x.officeItem(officer, sent.id)).item.version;
      const bad = await refused(x.move(officer, sent.id, { version, unitId: old.id }), 'invalid_fields', 400);
      assert.equal(bad.fields.unitId, 'invalid');
      await refused(x.move(officer, sent.id, { version, unitId: far.id }), 'not_found', 404);
      assert.equal((await db.getFeedback(sent.id)).unitId, units.fac.id);
      assert.equal((await db.getFeedback(sent.id)).version, version);
    });

    await check('feedback fixes: the office list and the sender list carry every configured topic, active or not, so labels and filters keep working', async () => {
      reset();
      const cfg = x.config();
      const sent = await send('student3', { topic: 'website', unitId: units.fac.id, subject: 'About the site', text: 'x' });
      x.saveSettings('feedback', { ...cfg, topics: cfg.topics.map((t) => (t.key === 'website' ? { ...t, active: false } : t)) });
      assert.ok(!(await x.options(await user('student'))).topics.some((t) => t.key === 'website'));
      const office = await x.officeList(await user('fbRoot'), q({ topic: 'website' }));
      assert.ok(office.items.some((i) => i.id === sent.id));
      const site = office.topics.find((t) => t.key === 'website');
      assert.deepEqual([site.active, site.name.th], [false, 'เว็บไซต์']);
      assert.equal(office.topics.length, cfg.topics.length);
      assert.ok(office.topics.every((t) => ['key', 'name', 'active'].every((k) => k in t) && Object.keys(t).length === 3));
      const mine = await x.me(await user('student3'), q());
      assert.deepEqual(mine.topics.map((t) => t.key), cfg.topics.map((t) => t.key));
      assert.equal(mine.topics.find((t) => t.key === 'website').name.en, 'Website');
      assert.ok(mine.items.every((i) => Object.keys(i).length === 6));
      x.saveSettings('feedback', cfg);
    });

    await check('feedback fixes: a sender hears of an answer to an item sent long before 200 newer ones, because the notice scan filters by update time', async () => {
      reset();
      const student = await user('student2');
      const base = {
        unitId: units.fac.id, topic: 'teaching', text: 'x', anonymous: false, senderId: ids.student2, followHash: null, closedReason: null, updatedAt: null, closedOn: null, replies: [],
      };
      const row = (extra) => ({ id: `fb_${crypto.randomUUID()}`, ...base, ...extra });
      const longAgo = new Date(Date.now() - 100 * DAY).toISOString();
      const first = row({ subject: 'Oldest', createdOn: '2020-01-01', status: 'in_review' });
      await db.addFeedback(first);
      for (let i = 0; i < 205; i += 1) await db.addFeedback(row({ subject: `Newer ${i}`, createdOn: '2021-02-03', status: 'closed', closedOn: '2021-03-01', updatedAt: longAgo }));
      const row1 = await db.getFeedback(first.id);
      const at = new Date().toISOString();
      await db.saveFeedback({ ...row1, status: 'answered', replies: [{ id: 'fbr_x', text: 'done', byId: ids.fbFac, on: x.today(), at }], updatedAt: at }, { expectedVersion: row1.version });
      const heard = await x.noticesFor(student, Date.now() - 30 * DAY);
      assert.deepEqual(heard.map((n) => n.href), [`/feedback-send?id=${first.id}`]);
      assert.equal((await db.listFeedback({ senderId: ids.student2, updatedSince: new Date(Date.now() - DAY).toISOString(), limit: 500 })).length, 1);
      assert.equal((await db.listFeedback({ senderId: ids.student2, limit: 500 })).length >= 206, true);
    });

    await check('feedback fixes: the feedback pages copy the code only when the copy worked, say so when it did not, ignore a cancelled password dialog, and read topics from the office and sender answers', async () => {
      reset();
      const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
      const page = read('public', 'js', 'pages', 'feedback.js');
      const copy = page.slice(page.indexOf("copy.addEventListener('click'"), page.indexOf('const done = '));
      const tryBlock = copy.slice(copy.indexOf('try {'), copy.indexOf('} catch'));
      assert.ok(tryBlock.includes("t('feedback.code.copied')"), 'copied is said inside the try');
      assert.ok(copy.slice(copy.indexOf('} catch')).includes("t('feedback.code.copyFailed')"), 'failure is said in the catch');
      assert.ok(!copy.slice(copy.indexOf('} catch')).includes("t('feedback.code.copied')"));
      const settings = read('public', 'js', 'pages', 'feedback-office-settings.js');
      assert.ok(/catch \(err\) \{\s*if \(err && err\.code === 'cancelled'\) return;/.test(settings));
      const office = read('public', 'js', 'pages', 'feedback-office.js');
      assert.ok(!office.includes("api('/feedback/options')"), 'office topics come from the office answer');
      assert.ok(/data\.topics/.test(office) && /list\.topics/.test(office));
      assert.ok(/data\.topics/.test(page));
      for (const lang of ['en', 'th']) assert.ok(JSON.parse(read('public', 'i18n', `${lang}.json`))['feedback.code.copyFailed'], `${lang} copyFailed`);
    });
  } finally {
    w.cleanup();
  }
}

async function feedbackFixPostgresChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const db = await createDb({ ...loadConfig().database, adapter: 'postgres' }, { root });
  const tag = crypto.randomBytes(4).toString('hex');
  await check('feedback fixes (postgres): listFeedback filters by updatedSince on the sender, exactly like the json adapter', async () => {
    const sender = `fxu_${tag}`;
    const row = (extra) => ({
      id: `fb_${crypto.randomUUID()}`, unitId: `ou_${tag}`, topic: 'teaching', subject: 's', text: 't', anonymous: false, senderId: sender, followHash: null, createdOn: '2031-01-01', status: 'closed', closedReason: 'done', replies: [], updatedAt: null, closedOn: '2031-01-02', ...extra,
    });
    const old = row({ updatedAt: '2031-01-02T00:00:00.000Z' });
    const fresh = row({ updatedAt: '2031-06-02T00:00:00.000Z', createdOn: '2030-01-01' });
    const never = row({ status: 'new', closedReason: null, closedOn: null });
    for (const r of [old, fresh, never]) await db.addFeedback(r);
    const ids = async (extra) => (await db.listFeedback({ senderId: sender, limit: 50, ...extra })).map((i) => i.id).sort();
    assert.deepEqual(await ids({}), [old.id, fresh.id, never.id].sort());
    assert.deepEqual(await ids({ updatedSince: '2031-03-01T00:00:00.000Z' }), [fresh.id]);
    assert.deepEqual(await ids({ updatedSince: '2031-01-02T00:00:00.000Z' }), [old.id, fresh.id].sort());
  });
}

module.exports = { feedbackFixChecks, feedbackFixPostgresChecks };
