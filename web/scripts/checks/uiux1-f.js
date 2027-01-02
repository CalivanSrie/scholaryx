// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });

function stage(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-f-'));
  fs.cpSync(path.join(root, 'public', 'js'), path.join(dir, 'js'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'js', 'package.json'), '{"type":"module"}');
  fs.copyFileSync(path.join(__dirname, 'uiux1-a1-dom.mjs'), path.join(dir, 'dom.mjs'));
  fs.cpSync(path.join(root, 'views'), path.join(dir, 'views'), { recursive: true });
  for (const lang of ['th', 'en']) fs.copyFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), path.join(dir, `${lang}.json`));
  return dir;
}

const START = `import './dom.mjs';
import { readFileSync } from 'node:fs';
const js = (p) => import(new URL('./js/' + p, import.meta.url).href);
replies.push({ url: /^\\/i18n\\//, data: () => JSON.parse(readFileSync(new URL('./th.json', import.meta.url), 'utf8')) });
document.documentElement.dataset.langs = 'th en';
await (await js('core/i18n.js')).initI18n('th', ['th', 'en']);
calls.length = 0;
const { h } = await js('core/dom.js');
const sent = (method, url) => calls.filter((c) => c.method === method && c.url === url);
const main = h('main', { class: 'app-main' }, h('header', { class: 'topbar' }), h('div', { class: 'container' }));
document.body.append(main);
const room = main.querySelector('.container');
const place = (prefix) => {
  const message = h('p', { id: prefix + '-message', role: 'status', hidden: true });
  const box = h('section', { id: prefix + '-box' });
  room.append(message, box);
  return { message, box };
};
const features = Object.fromEntries(['requests', 'workflow', 'fees', 'scholarships', 'internships', 'academics', 'docgen'].map((k) => [k, true]));
replies.push({ url: '/api/branding', data: { appName: 'Scholaryx', wordmark: { lead: 'Sch', tail: 'olaryx' }, logo: '/assets/logo.svg', locale: 'th', institution: { nameLocal: 'ม', name: 'U' }, auth: {}, features, languages: { default: 'th', enabled: ['th', 'en'] }, timezone: 'Asia/Bangkok' } });
let ready = 0;
document.addEventListener('scx:ready', () => { ready += 1; });
const openPage = async (view, url, me = {}) => {
  visit(url);
  putView(readFileSync(new URL('./views/' + view + '.html', import.meta.url), 'utf8'));
  replies.push({ url: '/api/me', data: { user: { id: 'u1', name: 'สมชาย ใจดี', role: 'student' }, permissions: [], home: '/home', idleMinutes: 0, ...me } });
  await js('pages/' + view + '.js');
  await until(() => ready);
};
const named = (el, name) => el.querySelectorAll('button').find((b) => b.textContent === name);
const dialog = () => document.querySelector('dialog');
const answer = async (yes) => {
  await until(() => Boolean(dialog()));
  const d = dialog();
  const text = d ? d.querySelector('.confirm__text').textContent : '';
  if (d && yes) press(d.querySelector('button[type="submit"]'));
  if (d) d.close();
  await until(() => dialog() !== d);
  return text;
};
`;

function run(dir, body) {
  const file = path.join(dir, `run-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(file, `${START}const out = await (async () => {\n${body}\n})();\nconsole.log(JSON.stringify(out));\nprocess.exit(0);\n`);
  const r = spawnSync(process.execPath, [file], { env: { ...process.env, TZ: 'Asia/Bangkok' }, encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) throw new Error(`page script run failed: ${r.stderr || r.stdout}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

const TERM = '2569-2';
const TUITION = { kind: 'tuition', termId: TERM, minReviews: 1 };

async function moneyWorld(root) {
  const { scholarshipWorld } = require('./scholarships');
  const w = await scholarshipWorld(root);
  const { x, db, ids, units, user, decide, open, submitted, caseOf, score } = w;
  x.log = { warn() {}, log() {}, error() {} };
  require('../../server/lib/fees/hooks').hook();
  const fees = w.flows.fees;
  await fees.seed();
  const item = await db.saveFeeItem({
    code: 'TUIF', name: { en: 'Tuition', th: 'ค่าเล่าเรียน' }, kind: 'tuition', defaultSatang: 2000000, unitId: units.top.id, active: true, createdBy: 'check', updatedBy: 'check',
  }, { expectedVersion: 0 });
  const bill = async (who) => (await fees.issueInvoice({
    studentId: ids[who], unitId: units.dept.id, termId: TERM, kind: 'term', dueOn: fees.addDays(fees.today(), 20), lines: [fees.lineOf(item, 1, 2000000)], sourceKey: `check|${ids[who]}|${Math.random()}`,
  }, 'system')).invoice;
  const award = async (whos, over = {}) => {
    const c = await open({ ...TUITION, committeeIds: [ids.rev1], ...over });
    const apps = [];
    for (const who of whos) {
      const a = await submitted(who, c);
      const k = await caseOf(a.id);
      await score('rev1', a.id, 80);
      await decide('rev1', k.id);
      await decide('fin', k.id);
      apps.push(a);
    }
    return { c, apps };
  };
  const version = async (c) => (await db.getScholarshipCall(c.id)).version;
  const announce = async (c) => x.callAction(await user('mgr'), c.id, 'announce', { version: await version(c) });
  const creditsOf = async (who) => db.listFeeCredits({ studentId: ids[who], limit: 50 });
  const awardOf = async (a) => (await db.listScholarshipAwards({ applicationId: a.id, limit: 1 }))[0];
  return { ...w, fees, bill, award, announce, version, creditsOf, awardOf };
}

async function creditChecks({ check, root }) {
  const w = await moneyWorld(root);
  const { x, db, user, fees, bill, award, announce, version, creditsOf, awardOf } = w;
  try {
    await check('uiux1 f: a tuition award is not deducted from the fees before the announcement, nothing the student can open tells the result, and it is deducted when announced', async () => {
      const inv = await bill('student');
      const { c, apps } = await award(['student']);
      const seen = async () => {
        const s = await user('student');
        const me = await fees.me(s, q());
        const one = await fees.myInvoice(s, inv.id);
        return { credits: me.credits.length, credit: me.totals.creditSatang, owed: me.totals.outstandingSatang, invoice: one.invoice.creditSatang };
      };
      assert.deepEqual(await seen(), { credits: 0, credit: 0, owed: 2000000, invoice: 0 });
      const s = await user('student');
      const mine = (await x.mine(s, q())).items.find((i) => i.id === apps[0].id);
      assert.deepEqual([mine.status, mine.award], ['in_review', null]);
      const since = Date.now() - 3600e3;
      const told = [...await fees.noticesFor(s, since), ...await x.noticesFor(s, since)].map((n) => n.kind);
      assert.deepEqual(told, ['fee_invoice_issued']);
      const office = (await x.officeAwards(await user('fin'), q({ callId: c.id }))).items[0];
      assert.deepEqual([office.payout, office.creditStatus], ['fee_credit', 'due']);
      await x.closeDue();
      assert.equal((await seen()).credits, 0);
      await announce(c);
      assert.deepEqual(await seen(), { credits: 1, credit: 500000, owed: 1500000, invoice: 500000 });
      assert.equal((await awardOf(apps[0])).creditStatus, 'applied');
    });

    await check('uiux1 f: several announcements of the same call at once and the hourly job beside them deduct each award exactly once', async () => {
      await bill('student2');
      await bill('student3');
      const { c, apps } = await award(['student2', 'student3']);
      assert.deepEqual([(await creditsOf('student2')).length, (await creditsOf('student3')).length], [0, 0]);
      const v = await version(c);
      const m = await user('mgr');
      const all = await Promise.allSettled([...Array.from({ length: 5 }, () => x.callAction(m, c.id, 'announce', { version: v })), x.closeDue(), x.closeDue()]);
      assert.equal(all.slice(0, 5).filter((r) => r.status === 'fulfilled').length, 1);
      await x.closeDue();
      for (const [i, who] of ['student2', 'student3'].entries()) {
        const credits = await creditsOf(who);
        assert.deepEqual(credits.map((k) => [k.amountSatang, k.appliedSatang, k.status]), [[500000, 500000, 'applied']]);
        assert.equal((await fees.me(await user(who), q())).totals.outstandingSatang, 1500000);
        assert.equal((await awardOf(apps[i])).payout, 'fee_credit');
      }
    });

    await check('uiux1 f: an award whose deduction failed at the announcement is deducted by the hourly job, once', async () => {
      const { c, apps } = await award(['student2']);
      const real = db.applyFeeCredit;
      db.applyFeeCredit = async () => { throw new Error('fees are down'); };
      try {
        await announce(c);
      } finally {
        db.applyFeeCredit = real;
      }
      assert.equal((await db.getScholarshipCall(c.id)).status, 'announced');
      const before = (await creditsOf('student2')).length;
      const mine = (await x.mine(await user('student2'), q())).items.find((i) => i.id === apps[0].id);
      assert.deepEqual([mine.status, mine.award.creditStatus], ['awarded', 'due']);
      await x.closeDue();
      await x.closeDue();
      assert.equal((await creditsOf('student2')).length, before + 1);
      assert.equal((await awardOf(apps[0])).creditKey, `sch|${(await awardOf(apps[0])).id}`);
    });

    await check('uiux1 f: an award withdrawn before the announcement is never deducted, and an award of older data that waits outside the fees keeps its amount', async () => {
      const before = (await creditsOf('student3')).length;
      const { c, apps } = await award(['student3']);
      const w1 = await awardOf(apps[0]);
      await x.withdrawAward(await user('fin'), w1.id, { version: w1.version, reason: 'left' }, { prove: w.prove });
      await announce(c);
      await x.closeDue();
      assert.equal((await creditsOf('student3')).length, before);
      const old = await award(['student']);
      const w2 = await awardOf(old.apps[0]);
      await db.saveScholarshipAward({ id: w2.id, payout: 'outside', creditKey: null, creditStatus: null }, { expectedVersion: w2.version });
      const had = (await creditsOf('student')).length;
      await announce(old.c);
      await x.closeDue();
      assert.equal((await creditsOf('student')).length, had);
    });
  } finally {
    w.sink.drop();
    w.cleanup();
  }
}

async function endingChecks({ check, root }) {
  const { scholarshipWorld } = require('./scholarships');
  const w = await scholarshipWorld(root);
  const { x, db, ids, user, call, open, draft, submitted, caseOf, score, decide } = w;
  x.log = { warn() {}, log() {}, error() {} };
  const ends = async (c, action, confirm) => call('POST', `/api/scholarships/office/calls/${c.id}/${action}`, {
    user: await user('mgr'), body: { version: (await db.getScholarshipCall(c.id)).version, ...(confirm ? { confirm } : {}) },
  });
  const counts = (r) => JSON.parse((r.err && r.err.detail) || '{}');
  const statusOf = async (c) => (await db.getScholarshipCall(c.id)).status;
  const since = Date.now() - 3600e3;
  try {
    await check('uiux1 f: cancelling a scholarship is refused with the number of applications until that number is confirmed, and a number that is no longer right is refused again', async () => {
      const c = await open({ minReviews: 1, committeeIds: [ids.rev1] });
      await submitted('student', c);
      const first = await ends(c, 'cancel');
      assert.deepEqual([first.status, first.code, counts(first).applications, await statusOf(c)], [409, 'confirm_needed', 1, 'open']);
      await draft('student2', c);
      const late = await ends(c, 'cancel', { applications: 1, awards: 0 });
      assert.deepEqual([late.code, counts(late).applications, counts(late).openUntil, await statusOf(c)], ['confirm_needed', 2, w.isoDay(30), 'open']);
      assert.equal((await ends(c, 'cancel', { applications: 'all' })).code, 'invalid_fields');
      const done = await ends(c, 'cancel', { applications: 2, awards: 0 });
      assert.deepEqual([done.status, await statusOf(c)], [200, 'cancelled']);
    });

    await check('uiux1 f: announcing the results is refused with the number of applicants and awards until they are confirmed; open applications are named first', async () => {
      const c = await open({ minReviews: 1, committeeIds: [ids.rev1] });
      const a = await submitted('student', c);
      const b = await submitted('student2', c);
      assert.equal((await ends(c, 'announce', { applications: 0, awards: 0 })).code, 'still_pending');
      await score('rev1', a.id, 80);
      await decide('rev1', (await caseOf(a.id)).id);
      await decide('fin', (await caseOf(a.id)).id);
      await decide('rev1', (await caseOf(b.id)).id, 'reject', 'no');
      const ask = await ends(c, 'announce');
      assert.deepEqual([ask.code, counts(ask).applications, counts(ask).awards, await statusOf(c)], ['confirm_needed', 2, 1, 'open']);
      assert.equal((await ends(c, 'announce', { applications: 2, awards: 2 })).code, 'confirm_needed');
      assert.equal((await ends(c, 'announce', { applications: 2, awards: 1 })).status, 200);
      assert.equal(await statusOf(c), 'announced');
    });

    await check('uiux1 f: an applicant of a scholarship the university cancelled sees that and gets a notice; one who withdrew before sees the own withdrawal', async () => {
      const c = await open({ minReviews: 1, committeeIds: [ids.rev1] });
      const a = await submitted('student', c);
      const b = await submitted('student2', c);
      await x.withdraw(await user('student2'), b.id, { version: b.version });
      const later = Date.now() + 5000;
      const clock = x.clock;
      x.clock = () => later;
      try {
        await ends(c, 'cancel', { applications: 1, awards: 0 });
        if (await statusOf(c) !== 'cancelled') await ends(c, 'cancel');
      } finally {
        x.clock = clock;
      }
      const seen = async (who, id) => (await x.mine(await user(who), q())).items.find((i) => i.id === id).status;
      assert.deepEqual([await seen('student', a.id), await seen('student2', b.id)], ['cancelled', 'withdrawn']);
      const told = async (who) => (await x.noticesFor(await user(who), since)).filter((n) => n.title.en.includes(c.code)).map((n) => [n.kind, n.href]);
      assert.deepEqual(await told('student'), [['scholarship_cancelled', `/scholarships?id=${encodeURIComponent(a.id)}`]]);
      assert.deepEqual(await told('student2'), []);
      const k = await caseOf(a.id);
      assert.deepEqual([k.status, k.history.find((e) => e.action === 'cancelled').by],['cancelled', ids.mgr]);
    });

    await check('uiux1 f: the report has one row for each scholarship, so its awards and money are counted once, and drafts are not applications', async () => {
      const c = await open({ minReviews: 1, committeeIds: [ids.rev1] });
      const a = await submitted('student', c);
      await submitted('student2', c);
      await draft('student3', c);
      await score('rev1', a.id, 80);
      await decide('rev1', (await caseOf(a.id)).id);
      await decide('fin', (await caseOf(a.id)).id);
      const rows = (await x.report(await user('mgr'), q({ limit: 200 }))).rows.filter((r) => r.callId === c.id);
      assert.deepEqual(rows.map((r) => [r.code, r.count, r.statuses, r.awards, r.awardedSatang]), [[c.code, 2, { awarded: 1, submitted: 1 }, 1, 500000]]);
      const only = await open({ minReviews: 1, committeeIds: [ids.rev1] });
      await draft('student3', only);
      assert.equal((await x.report(await user('mgr'), q({ limit: 200 }))).rows.some((r) => r.callId === only.id), false);
    });
  } finally {
    w.cleanup();
  }
}

const CALL_LIST =`const { callsView } = await js('pages/scholarships-office-calls.js');
const { message, box } = place('scho');
const { tell } = await js('core/page-message.js');
const said = [];
const say = (text, how = {}) => { if (text) said.push([text, Boolean(how.bad)]); tell(message, text, how); };
const one = (extra = {}) => ({ id: 'sc_1', code: 'MERIT', name: { th: 'ทุนเรียนดี', en: 'Merit' }, description: {}, sponsor: '', kind: 'tuition', amountSatang: 500000, currency: 'THB', awards: 5, opensOn: '2026-12-01', closesOn: '2027-01-31',
  termId: '2569-2', status: 'open', version: 3, eligibility: { unitIds: [], admitYears: [], minGpax: null, showGpax: false }, documents: [], committeeIds: [], committee: {}, unitId: 'u1', minReviews: 1, advisorStep: false, ...extra });
const UNITS = [{ id: 'u1', name: { th: 'วิทยาเขตหลัก', en: 'Main campus' } }];
const TERMS = [{ id: '2569-2', name: { th: 'ภาคเรียนที่ 2', en: 'Term 2' } }];
let items = [one()];
replies.push({ url: /^\\/api\\/scholarships\\/office\\/calls\\?/, data: () => ({ items, total: items.length, units: UNITS, terms: TERMS, gpax: false, files: false, currency: 'THB', minReviews: 1 }) });
const view = () => callsView(box, { say, openApps: () => {} });
`;

async function officePageChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('uiux1 f: the office is asked with the numbers before a scholarship is cancelled, "no" changes nothing, and changed numbers are asked again', async () => {
      const out = run(dir, `${CALL_LIST}
        const URL_CANCEL = '/api/scholarships/office/calls/sc_1/cancel';
        let now = 4;
        const right = (c) => Boolean(c.body.confirm) && c.body.confirm.applications === now;
        replies.push({ method: 'POST', url: URL_CANCEL, get status() { return right(sent('POST', URL_CANCEL).at(-1)) ? 200 : 409; }, data: (c) => (right(c) ? { call: one({ status: 'cancelled' }) } : { error: 'confirm_needed', detail: JSON.stringify({ applications: now, awards: 0, openUntil: null }) }) });
        await view();
        press(named(box, 'ยกเลิกทุนนี้'));
        const asked = await answer(false);
        const afterNo = sent('POST', URL_CANCEL).filter((c) => c.body.confirm).length;
        press(named(box, 'ยกเลิกทุนนี้'));
        await until(() => Boolean(dialog()));
        now = 5;
        await answer(true);
        const again = await answer(true);
        await until(() => said.length > 0);
        return { asked, afterNo, again, last: sent('POST', URL_CANCEL).at(-1).body.confirm, said };`);
      assert.match(out.asked, /4 ฉบับ/);
      assert.match(out.again, /5 ฉบับ/);
      assert.deepEqual([out.afterNo, out.last, out.said], [0, { applications: 5, awards: 0 }, [['ยกเลิกทุน MERIT แล้ว', false]]]);
    });

    await check('uiux1 f: announcing results names applicants, awards and the date applications still run to; a refusal is shown as an error', async () => {
      const out = run(dir, `${CALL_LIST}
        let mode = 'ask';
        replies.push({ method: 'POST', url: '/api/scholarships/office/calls/sc_1/announce', status: 409, data: () => (mode === 'ask' ? { error: 'confirm_needed', detail: JSON.stringify({ applications: 8, awards: 3, openUntil: '2027-01-31' }) } : { error: 'still_pending' }) });
        await view();
        press(named(box, 'ประกาศผล'));
        const asked = await answer(false);
        mode = 'pending';
        press(named(box, 'ประกาศผล'));
        await until(() => said.length > 0);
        return { asked, said };`);
      assert.match(out.asked, /8 คน.*3 คน.*หักจากค่าธรรมเนียม.*2570|8 คน.*3 คน.*หักจากค่าธรรมเนียม.*2027/);
      assert.deepEqual(out.said, [['ยังมีใบสมัครที่รอการพิจารณา', true]]);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function demoFeeChecks({ check, root }) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-f-demo-'));
  const d = (p) => path.join(data, p);
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, NODE_PATH: process.env.NODE_PATH || '',
    SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: d('db/db.json'), SCX_PRIVATE_DIR: d('private'), SCX_UPLOAD_DIR: d('uploads'), SCX_SITE_DIR: d('site'), SCX_FORMS_DIR: d('files'),
    SCX_BACKUP_DIR: d('backups'), SCX_SMTP_URL: '', SCX_JOBS: '0', SCX_SEED_FILE: require('../../server/lib/site-mode').SAMPLE_SEED,
  };
  const script = (name, args = []) => {
    const r = spawnSync(process.execPath, [path.join(root, 'scripts', name), ...args], { cwd: root, env, encoding: 'utf8', timeout: 120000 });
    assert.equal(r.status, 0, `${name}: ${r.stderr || r.stdout}`);
    return r.stdout;
  };
  const read = () => JSON.parse(fs.readFileSync(d('db/db.json'), 'utf8'));
  try {
    await check('uiux1 f: every receipt of the sample university has its PDF like a real one, and preparing the samples again adds nothing', async () => {
      script('demo-people.js');
      script('demo-academics.js');
      script('demo-fees.js');
      const db = read();
      assert.ok(db.feeReceipts.length >= 15, `${db.feeReceipts.length} receipts`);
      const papers = new Map((db.issuedDocuments || []).map((x) => [x.id, x]));
      const without = db.feeReceipts.filter((r) => !r.documentId || !papers.has(r.documentId));
      assert.equal(without.length, 0, `${without.length} of ${db.feeReceipts.length} receipts have no PDF`);
      assert.ok(db.feeReceipts.every((r) => papers.get(r.documentId).templateKey === 'fee_receipt' && papers.get(r.documentId).subjectUserId === r.studentId));
      const one = db.feeReceipts[0];
      const reader = d('read-receipt.cjs');
      fs.writeFileSync(reader, `const at = (p) => require(require('node:path').join(${JSON.stringify(root)}, p));
        (async () => {
          const { loadConfig, ROOT } = at('server/lib/config');
          const { loadSecretsEnv, createSettings } = at('server/lib/settings');
          const envState = loadSecretsEnv(ROOT);
          const config = loadConfig();
          const settings = createSettings({ appConfig: config.app, envState });
          at('server/lib/vault').initVault(settings);
          const db = await at('server/db').createDb(config.database, { root: config.root });
          const maker = at('server/lib/docgen').createDocgen({ db, access: null, settings, branding: {} });
          const pdf = await maker.pdfOf(await db.getIssuedDocument(${JSON.stringify(one.documentId)}));
          const { readPdf, extractText } = at('scripts/lib/pdf-read');
          console.log('TEXT ' + extractText(readPdf(pdf)).flat().join(' '));
          process.exit(0);
        })();`);
      const read1 = spawnSync(process.execPath, [reader], { cwd: root, env, encoding: 'utf8', timeout: 60000 });
      const words = (/^TEXT (.*)$/m.exec(read1.stdout) || ['', read1.stderr])[1];
      assert.ok(words.includes(one.number), `the receipt names its number: ${words.slice(0, 500)}`);
      assert.ok(words.includes((one.amountSatang / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })), `the receipt names its amount: ${words.slice(0, 500)}`);
      assert.match(script('demo-fees.js'), /already there/);
      assert.deepEqual([read().feeReceipts.length, read().issuedDocuments.length], [db.feeReceipts.length, db.issuedDocuments.length]);
    });
  } finally {
    fs.rmSync(data, { recursive: true, force: true });
  }
}

async function feeServerChecks({ check, root }) {
  const { feesWorld } = require('./fees');
  const { readPdf, extractText } = require('../lib/pdf-read');
  const { PDF } = require('../lib/test-files');
  const w = await feesWorld(root);
  const { x, db, ids, user, item, invoice, pay, today, key, engine } = w;
  const since = Date.now() - 3600e3;
  const slipFor = async (who, inv, amountSatang) => {
    const file = Buffer.concat([PDF.ok]);
    const up = await x.uploadSlip(await user(who), file);
    const sent = await x.sendSlip(await user(who), { invoiceId: inv.id, amountSatang, paidOn: today, fileId: up.file.id, idemKey: key() });
    return db.getFeePayment(sent.payment.id);
  };
  const bell = async (who) => {
    const u = await user(who);
    return [...await x.noticesFor(u, since), ...await engine.notificationsFor(u, since)];
  };
  const words = async (buffer) => extractText(readPdf(buffer)).flat().join('').replace(/\s+/g, '');
  try {
    await check('uiux1 f: the reason a slip was refused is on the invoice of its owner, one notice tells it and links to that invoice', async () => {
      const it = await item('SLIPF', 45000);
      const inv = await invoice('student3', [{ itemId: it.id }]);
      const p = await slipFor('student3', inv, 45000);
      await w.decide('confirmer', p.caseId, 'reject', 'ยอดในสลิปไม่ตรง');
      const mine = (await x.myInvoice(await user('student3'), inv.id)).payments.find((y) => y.id === p.id);
      assert.deepEqual([mine.status, mine.note], ['rejected', 'ยอดในสลิปไม่ตรง']);
      const told = (await bell('student3')).filter((n) => ['fee_payment_rejected', 'case_decided'].includes(n.kind));
      assert.deepEqual(told.map((n) => [n.kind, n.href]), [['fee_payment_rejected', `/fees?invoice=${encodeURIComponent(inv.id)}`]]);
    });

    await check('uiux1 f: the payment slip speaks of PromptPay only when the code is on it', async () => {
      const it = await item('SLIPG', 5000);
      const inv = await invoice('student2', [{ itemId: it.id }]);
      const s = await user('student2');
      const off = await words((await x.invoicePdf(s, inv.id, 'en')).pdf);
      assert.ok(off.includes('Howtopay') && !off.includes('PromptPay'), off.slice(0, 600));
      const offTh = await words((await x.invoicePdf(s, inv.id, 'th')).pdf);
      assert.ok(!offTh.includes('พร้อมเพย์'), 'Thai slip');
      await x.saveConfig(await user('feeRoot'), { promptPay: { enabled: true, kind: 'phone', id: '+66812345678', name: 'Example University' } });
      const on = await words((await x.invoicePdf(s, inv.id, 'en')).pdf);
      assert.ok(on.includes('scanthePromptPaycodebelow'), on.slice(0, 600));
    });

    await check('uiux1 f: a receipt is in the language its owner uses, else in the one the university set, also for the rows of a bank file', async () => {
      await x.saveConfig(await user('feeRoot'), { receiptLang: 'en' });
      await db.updateUser(ids.student, { lang: 'th' });
      const it = await item('LANGF', 7000);
      const paid = async (who) => {
        const inv = await invoice(who, [{ itemId: it.id }]);
        const { payment } = await pay(inv.id, 7000);
        await w.decide('confirmer', (await db.getFeePayment(payment.id)).caseId, 'approve');
        return (await db.listFeeReceipts({ invoiceId: inv.id, limit: 5 }))[0];
      };
      const own = await paid('student');
      const other = await paid('student2');
      assert.deepEqual([own.lang, other.lang], ['th', 'en']);
      assert.deepEqual([(await db.getIssuedDocument(own.documentId)).lang, (await db.getIssuedDocument(other.documentId)).lang], ['th', 'en']);
      const rows = [];
      for (const [i, who] of ['student', 'student2'].entries()) {
        const inv = await invoice(who, [{ itemId: it.id }]);
        rows.push({ line: i + 2, invoiceId: inv.id, studentId: ids[who], unitId: w.units.dept.id, currency: 'THB', amountSatang: 7000, paidOn: today, reference: `F${i}${key().slice(0, 6)}` });
      }
      const out = await x.importBatch(await user('collector'), rows, 'f'.repeat(64));
      await w.decide('feeRoot', out.batch.caseId, 'approve');
      const made = [];
      for (const r of rows) made.push((await db.listFeeReceipts({ invoiceId: r.invoiceId, limit: 5 }))[0].lang);
      assert.deepEqual(made, ['th', 'en']);
    });

    await check('uiux1 f: a certificate asked without a language is in the language of the student, and an asked language is kept', async () => {
      const issue = async (who, lang) => (await w.ctx.docgen.issue({ templateKey: 'student_status', subjectUserId: ids[who], lang, fields: { purpose: 'x' }, issuedBy: { id: ids.confirmer }, source: 'check', origin: '' })).document.lang;
      await db.updateUser(ids.student, { lang: 'th' });
      assert.deepEqual([await issue('student', ''), await issue('student', 'en'), await issue('student2', '')], ['th', 'en', 'en']);
    });
  } finally {
    w.cleanup();
  }
}

const INVOICE = `const { invoicePanel, invoiceBadge } = await js('pages/fees-invoice.js');
const { box } = place('fee');
const inv = (extra = {}) => ({ id: 'inv_1', number: 'IV-1', termId: '2569-2', kind: 'term', status: 'issued', currency: 'THB', totalSatang: 100000, dueOn: '2027-01-20', lines: [{ code: 'TUI', name: { th: 'ค่าเล่าเรียน' }, quantity: 1, amountSatang: 100000 }],
  issuedAt: '2026-12-01T03:00:00Z', chargedSatang: 100000, paidSatang: 0, creditSatang: 0, pendingSatang: 0, outstandingSatang: 100000, overdue: false, receipts: [], plan: null, version: 1, ...extra });
`;

async function feePageChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('uiux1 f: the invoice shows why a slip was refused, and a fully paid invoice says so in green', async () => {
      const out = run(dir, `${INVOICE}
        let invoice = inv();
        const payments = [{ id: 'pay_1', amountSatang: 100000, paidOn: '2026-12-10', channel: 'slip', status: 'rejected', version: 2, mine: true, note: 'ภาพไม่ชัด' }];
        replies.push({ url: '/api/fees/me/invoices/inv_1', data: () => ({ invoice, payments, receipts: [], plan: null, slips: false, slipAmountSatang: 0, promptPay: null }) });
        const show = async () => { await invoicePanel(box, 'inv_1', { say: () => {}, back: null, me: null }); };
        await show();
        const refused = box.textContent.includes('ภาพไม่ชัด');
        const waiting = box.querySelector('.fee-facts .fee-status').textContent;
        invoice = inv({ paidSatang: 100000, outstandingSatang: 0 });
        await show();
        const badge = box.querySelector('.fee-facts .fee-status');
        return { refused, waiting, paid: badge.textContent, good: badge.classList.contains('fee-status--good') };`);
      assert.deepEqual(out, { refused: true, waiting: 'ออกแล้ว', paid: 'ชำระครบแล้ว', good: true });
    });

    await check('uiux1 f: the totals above the terms say that they are for every term', async () => {
      const out = run(dir, `
        const line = (id, term, owed) => ({ id, number: id, kind: 'term', status: 'issued', issuedAt: '2026-12-01T03:00:00Z', dueOn: '2027-01-20', overdue: false, lines: [{ code: 'T', name: { th: 'ค่าเล่าเรียน' }, quantity: 1, amountSatang: owed }], totalSatang: owed, paidSatang: 0, creditSatang: 0, pendingSatang: 0, outstandingSatang: owed, receipts: [], plan: null });
        replies.push({ url: /^\\/api\\/fees\\/me\\?/, data: { currency: 'THB', totals: { chargedSatang: 3160000, paidSatang: 1500000, creditSatang: 0, outstandingSatang: 1660000, overdueSatang: 0 }, credits: [], terms: [{ termId: '2569-2', year: 2569, term: '2', invoices: [line('inv_1', '2569-2', 1660000)] }] } });
        await openPage('fees', '/fees', { fees: { own: true } });
        await until(() => Boolean(document.querySelector('.fee-panel .fee-sums')));
        const panel = document.querySelector('.fee-panel .fee-sums').parentElement;
        return { title: (panel.querySelector('h2') || { textContent: '' }).textContent };`);
      assert.equal(out.title, 'รวมทุกภาคเรียน');
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function internshipServerChecks({ check, root }) {
  const { internshipWorld } = require('./internships');
  const w = await internshipWorld(root);
  const { x, db, ids, user, placement, ownApply, submit, key = () => require('node:crypto').randomUUID() } = w;
  try {
    await check('uiux1 f: the student is told which terms already have an internship, and a draft does not take the term', async () => {
      const draft = await ownApply('student2');
      const held = async () => (await x.me(await user('student2'), q())).heldTerms;
      assert.deepEqual(await held(), []);
      const { internship } = await submit('student2', draft);
      assert.deepEqual(await held(), [draft.termId]);
      await x.withdrawApplication(await user('student2'), internship.id, { version: internship.version });
      assert.deepEqual(await held(), []);
    });

    await check('uiux1 f: an application without a role takes the title of the placement in the language of the student', async () => {
      const p = await placement();
      await db.updateUser(ids.student3, { lang: 'th' });
      const i = (await x.createApplication(await user('student3'), { idemKey: key(), placementId: p.id, role: '', mentor: {} })).internship;
      assert.equal(i.role, 'นักศึกษาฝึกงานซอฟต์แวร์');
      const kept = (await x.createApplication(await user('student3'), { idemKey: key(), placementId: p.id, role: 'ผู้ทดสอบระบบ', mentor: {} })).internship;
      assert.equal(kept.role, 'ผู้ทดสอบระบบ');
    });
  } finally {
    w.clock.reset();
    w.cleanup();
  }
}

const INTERN = `const company = { id: 'c1', name: { th: 'บริษัทตัวอย่าง' }, country: 'TH', city: 'กรุงเทพ', status: 'active' };
const place = (id, termId) => ({ id, title: { th: 'นักพัฒนาซอฟต์แวร์', en: 'Software developer intern' }, description: {}, company, kind: 'internship', termId, fromDate: '2027-01-10', toDate: '2027-04-10', seats: 3, taken: 0, applyTo: '2027-01-05' });
const draft = { id: 'int_00000000-0000-0000-0000-000000000001', termId: '2569-3', kind: 'internship', placementId: 'p2', company, fromDate: '2027-01-10', toDate: '2027-04-10', role: 'x', status: 'draft', mentor: {}, version: 1, createdAt: '2026-12-01T03:00:00Z' };
const TERMS = [{ id: '2569-2', name: { th: 'ภาค 2' } }, { id: '2569-3', name: { th: 'ภาค 3' } }];
replies.push({ url: /^\\/api\\/internships\\/me\\?/, data: { items: [draft], total: 1, terms: TERMS, heldTerms: ['2569-2'], logs: true } });
replies.push({ url: /^\\/api\\/internships\\/placements/, data: { items: [place('p1', '2569-2'), place('p2', '2569-3')], total: 2 } });
replies.push({ url: /^\\/api\\/internships\\/me\\/int_/, data: { internship: draft, company, supervisor: null, logs: [], weeks: [], evaluations: null } });
const openMine = () => openPage('internships', '/internships', { internships: { student: true } });
const $$ = (s, el = document) => el.querySelectorAll(s);
`;

async function internshipPageChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('uiux1 f: a term that already has an internship cannot be applied for again: the button is off with the reason, and the term cannot be chosen in the form', async () => {
      const out = run(dir, `${INTERN}
        await openMine();
        await until(() => $$('#in-find-list .in-card').length === 2);
        const cards = $$('#in-find-list .in-card').map((c) => [named(c, 'สมัคร').disabled === true, c.textContent.includes('ท่านมีการฝึกงานของภาคเรียนนี้แล้ว')]);
        press(document.querySelector('#in-own'));
        const form = document.querySelector('#in-form');
        const options = $$('option', form).filter((o) => /^2569-/.test(o.value)).map((o) => [o.value, o.disabled === true]);
        return { cards, options, hint: form.textContent.includes('เปิดร่างแล้วกดส่ง') };`);
      assert.deepEqual(out, { cards: [[true, true], [false, false]], options: [['2569-2', true], ['2569-3', false]], hint: false });
    });

    await check('uiux1 f: the application form fills the position in the language on the screen, says that the mentor is optional, and sending asks first', async () => {
      const out = run(dir, `${INTERN}
        const URL_SEND = '/api/internships/' + draft.id + '/submit';
        replies.push({ method: 'POST', url: URL_SEND, status: 409, data: { error: 'seats_full' } });
        await openMine();
        await until(() => $$('#in-find-list .in-card').length === 2);
        press(named($$('#in-find-list .in-card')[1], 'สมัคร'));
        await until(() => !document.querySelector('#in-form').hidden);
        const form = document.querySelector('#in-form');
        const role = form.querySelector('input').value;
        const legend = form.querySelector('legend').textContent;
        press(document.querySelector('#in-mine-list button'));
        const detail = document.querySelector('#in-detail');
        await until(() => Boolean(named(detail, 'ส่งขออนุมัติ')));
        press(named(detail, 'ส่งขออนุมัติ'));
        const asked = await answer(false);
        const afterNo = sent('POST', URL_SEND).length;
        press(named(detail, 'ส่งขออนุมัติ'));
        await answer(true);
        const message = document.querySelector('#in-message');
        await until(() => message.textContent !== '');
        return { role, legend, asked, afterNo, sent: sent('POST', URL_SEND).length, message: message.textContent };`);
      assert.equal(out.role, 'นักพัฒนาซอฟต์แวร์');
      assert.match(out.legend, /ไม่บังคับ/);
      assert.match(out.asked, /บริษัทตัวอย่าง.*ยังไม่มีชื่อพี่เลี้ยง/);
      assert.deepEqual([out.afterNo, out.sent], [0, 1]);
      assert.notEqual(out.message, 'เกิดข้อผิดพลาด กรุณาลองอีกครั้ง');
    });

    await check('uiux1 f: in the weekly log an old message goes when typing starts, and wrong hours are named in the language of the page', async () => {
      const out = run(dir, `const { renderLogs } = await js('pages/internships-logs.js');
        const { box } = place('in');
        const URL_LOG = '/api/internships/i1/logs/1';
        replies.push({ url: '/api/internships/i1/logs', data: { items: [], weeks: [{ week: 1, from: '2026-12-01', to: '2026-12-07' }], today: '2026-12-26', logHoursMax: 60, logEditDays: 7, status: 'approved' } });
        replies.push({ method: 'PUT', url: URL_LOG, status: 400, data: { error: 'invalid_fields', fields: { hours: 'invalid' } } });
        await renderLogs(box, { id: 'i1' }, { own: true });
        const note = box.querySelector('[role="alert"]');
        press(named(box, 'ส่งบันทึกสัปดาห์นี้'));
        await until(() => !note.hidden);
        const first = note.textContent;
        box.querySelector('textarea').typeIn('ทดสอบระบบ');
        const gone = note.hidden;
        const hours = box.querySelector('input[type="number"]');
        hours.typeIn('99');
        submit(box.querySelector('form'));
        await until(() => !note.hidden);
        return { first, gone, second: note.textContent, own: box.querySelector('form').noValidate === true || box.querySelector('form').hasAttribute('novalidate'), wrong: hours.getAttribute('aria-invalid') };`);
      assert.match(out.first, /กรุณาเขียนสิ่งที่ทำ/);
      assert.equal(out.gone, true);
      assert.match(out.second, /60/);
      assert.deepEqual([out.own, out.wrong], [true, 'true']);
    });

    await check('uiux1 f: the office page says when the list of terms could not be loaded and asks for it again next time', async () => {
      const out = run(dir, `replies.push({ url: /^\\/api\\/internships\\/office\\?/, data: { items: [], total: 0, counts: [] } });
        const terms = { url: '/api/academics/terms', status: 403, data: { error: 'forbidden' } };
        replies.push(terms);
        await openPage('internships-office', '/internships-office#office', { internships: { office: true } });
        const view = () => document.querySelector('#ino-view-office');
        await until(() => Boolean(view().querySelector('.in-bar')));
        const failed = view().textContent.includes('โหลดรายชื่อภาคเรียนไม่ได้');
        terms.status = 200;
        terms.data = { terms: [{ id: '2569-2', name: { th: 'ภาค 2' } }] };
        submit(view().querySelector('.in-bar'));
        await until(() => view().querySelectorAll('option').some((o) => o.value === '2569-2'));
        return { failed, options: view().querySelectorAll('option').some((o) => o.value === '2569-2'), still: view().textContent.includes('โหลดรายชื่อภาคเรียนไม่ได้') };`);
      assert.deepEqual(out, { failed: true, options: true, still: false });
    });

    await check('uiux1 f: the details of an intern who is not evaluated yet show no word null', async () => {
      const out = run(dir, `const { staffDetail } = await js('pages/internships-supervise.js');
        const { box } = place('ino');
        const internship = { id: 'i1', status: 'approved', termId: '2569-2', kind: 'internship', fromDate: '2026-11-01', toDate: '2027-02-01', role: 'x', student: { name: 'นภา', studentId: '64000001' }, company: { name: { th: 'บริษัท' } }, mentor: {}, supervisor: null, link: { active: false },
          evaluateFrom: '2027-01-18', evaluationOpen: false, criteria: [], version: 1 };
        replies.push({ url: '/api/x', data: { internship, evaluations: { mentor: null, mentorWaived: null, supervisor: null, suggestion: null, passPercent: 60 } } });
        await staffDetail(box, '/x', { mode: 'supervisor', say: () => {} });
        return { bad: /null/.test(box.textContent), link: Boolean(named(box, 'สร้างลิงก์')), filled: box.textContent.includes('64000001') };`);
      assert.deepEqual(out, { bad: false, link: false, filled: true });
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function applyPageChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('uiux1 f: a scholarship application is sent only after a question that names the empty statement, whose field says it is optional', async () => {
      const out = run(dir, `const { openApplyForm } = await js('pages/scholarships-apply.js');
        const { box } = place('sch');
        const application = { id: 'sa_1', version: 1 };
        replies.push({ method: 'POST', url: '/api/scholarships/applications', data: { application } });
        replies.push({ method: 'POST', url: '/api/scholarships/applications/sa_1/submit', data: { application } });
        const said = [];
        openApplyForm(box, { call: { id: 'sc_1', code: 'MERIT', statement: true, documents: [], eligibility: {} }, say: (x) => said.push(x), onDone: async () => {} });
        const posts = () => calls.filter((c) => c.method === 'POST').length;
        const send = box.querySelectorAll('button').find((b) => b.textContent.includes('ส่งใบสมัคร'));
        press(send);
        const asked = await answer(false);
        const afterNo = posts();
        box.querySelector('textarea').typeIn('ขอทุน');
        press(send);
        const again = await answer(true);
        await until(() => said.length > 0);
        return { label: box.querySelector('label').textContent, asked, afterNo, again, posts: posts() };`);
      assert.match(out.label, /ไม่บังคับ/);
      assert.match(out.asked, /MERIT.*ยังไม่ได้เขียนคำชี้แจง/);
      assert.doesNotMatch(out.again, /ยังไม่ได้เขียน/);
      assert.deepEqual([out.afterNo, out.posts], [0, 2]);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function uiux1FChecks({ check, root }) {
  await internshipServerChecks({ check, root });
  await internshipPageChecks({ check, root });
  await applyPageChecks({ check, root });
  await feeServerChecks({ check, root });
  await feePageChecks({ check, root });
  await demoFeeChecks({ check, root });
  await creditChecks({ check, root });
  await endingChecks({ check, root });
  await officePageChecks({ check, root });
}

module.exports = { uiux1FChecks };
