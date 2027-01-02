// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

function stage(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-h-'));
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
const shown = (el) => Boolean(el) && el.isConnected && !el.hidden && !el.closest('[hidden]');
const main = h('main', { class: 'app-main' }, h('header', { class: 'topbar' }), h('div', { class: 'container' }));
document.body.append(main);
const room = main.querySelector('.container');
const buttonSaying = (text, at = room) => at.querySelectorAll('button').find((b) => b.textContent.trim() === text);
const words = JSON.parse(readFileSync(new URL('./th.json', import.meta.url), 'utf8'));
const handlers = [];
const passOn = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const method = init.method || 'GET';
  const hit = handlers.find((x) => x.method === method && x.url === String(url));
  if (!hit) return passOn(url, init);
  const call = { url: String(url), method, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body };
  calls.push(call);
  const [status, data] = hit.answer(call);
  return { ok: status < 400, status, json: async () => data, headers: { get: () => null } };
};
const serve = (method, url, answer) => handlers.push({ method, url, answer });
`;

function run(dir, body) {
  const file = path.join(dir, `run-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(file, `${START}const out = await (async () => {\n${body}\n})();\nconsole.log(JSON.stringify(out));\nprocess.exit(0);\n`);
  const r = spawnSync(process.execPath, [file], { env: { ...process.env, TZ: 'Asia/Bangkok' }, encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) throw new Error(`page script run failed: ${r.stderr || r.stdout}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

const APP_ID = 'aa_11111111-1111-4111-8111-111111111111';

function formData(root, extra = {}) {
  const applicants = require(path.join(root, 'server', 'lib', 'admissions', 'applicants'));
  return {
    application: { id: APP_ID, number: null, status: 'draft', version: 1, programmeIds: ['p1'] },
    round: { open: true, closesAt: '2099-01-01T00:00:00.000Z', programmes: [{ id: 'p1', name: { th: 'วิศวกรรม', en: 'Engineering' } }], documents: [{ key: 'transcript', name: { th: 'ใบแสดงผล', en: 'Transcript' }, required: true }] },
    details: {}, files: [], detailsLocked: false,
    form: { fields: applicants.fieldsView(), lists: applicants.listsView(), maxChoices: 1 },
    ...extra,
  };
}

const FORM_START = (data) => `const { renderForm } = await js('pages/apply-form.js');
const data = ${JSON.stringify(data)};
const server = { version: 1, files: [], status: 'draft' };
const app = () => ({ ...data.application, version: server.version, status: server.status });
replies.push({ url: /geo\\/th/, data: { items: [] } });
let reloads = 0;
const draw = () => room.replaceChildren(renderForm(JSON.parse(JSON.stringify({ ...data, application: app(), files: server.files })), { reload: async () => { reloads += 1; draw(); } }));
draw();
await tick(30);
const base = '/api/apply/applications/' + data.application.id;
const post = (suffix, answer) => serve('POST', base + suffix, (call) => (!(call.body instanceof Blob) && call.body.version !== server.version ? [409, { error: 'application_changed' }] : answer(call)));
const agree = async (yes = true) => {
  await tick(20);
  const dialog = document.querySelector('dialog');
  if (!dialog) return '';
  const asked = dialog.textContent;
  press(dialog.querySelectorAll('button')[yes ? 1 : 0]);
  dialog.close();
  await tick(60);
  return asked;
};
`;

async function applyFormChecks({ check, root, dir }) {
  await check('public-01 a refused sending leaves the form able to save, send and withdraw again', async () => {
    const out = run(dir, `${FORM_START(formData(root))}
post('', () => { server.version += 1; return [200, { application: app() }]; });
post('/send', () => [400, { error: 'details_missing', fields: { mobile: 'required' } }]);
post('/withdraw', () => [200, { application: app() }]);
const consent = () => room.querySelector('#ap-consent');
consent().checked = true;
press(buttonSaying(words['apply.send']));
await agree();
const afterFirst = { saves: sent('POST', base).length, sends: sent('POST', base + '/send').length };
press(buttonSaying(words['apply.save']));
await tick(60);
const saveAsked = sent('POST', base).at(-1).body.version;
const conflictShown = room.querySelector('#ap-form-error').textContent.includes(words['apply.error.application_changed']) && shown(room.querySelector('#ap-form-error'));
const consentAgain = consent();
consentAgain.checked = true;
press(buttonSaying(words['apply.send']));
await agree();
const lastSend = sent('POST', base + '/send').at(-1).body.version;
const before = server.version;
press(buttonSaying(words['apply.withdraw']));
press(buttonSaying(words['apply.withdrawSure']));
await tick(60);
return { afterFirst, saveAsked, conflictShown, lastSend, before, withdrew: sent('POST', base + '/withdraw').at(-1).body.version };
`);
    assert.deepEqual(out.afterFirst, { saves: 1, sends: 1 });
    assert.equal(out.saveAsked, 2, 'saving after a refused sending names the version the server gave');
    assert.equal(out.conflictShown, false, 'and is not refused as changed elsewhere');
    assert.equal(out.lastSend, out.before, 'sending again names the newest version');
    assert.equal(out.withdrew, out.before, 'withdrawing names the newest version');
    const other = run(dir, `${FORM_START(formData(root))}
post('', () => { server.version += 1; return [200, { application: app() }]; });
server.version = 7;
press(buttonSaying(words['apply.save']));
await tick(60);
return { asked: sent('POST', base).at(-1).body.version, said: room.querySelector('#ap-form-error').textContent };
`);
    assert.equal(other.asked, 1, 'a form changed in another window keeps the version it was drawn from');
    assert.ok(other.said.length > 0, 'and is refused with words');
  });

  await check('public-30 attaching a file keeps what was typed and not yet saved', async () => {
    const out = run(dir, `${FORM_START(formData(root))}
post('/files?doc=transcript', () => { server.files = [{ id: 'af_1', docKey: 'transcript', size: 2048, at: '2026-12-26T01:00:00.000Z' }]; return [200, { file: server.files[0] }]; });
const type = (id, value) => { room.querySelector('#' + id).typeIn(value); };
type('ap-f-name-en', 'Somchai Jaidee');
type('ap-f-mobile', '+66812345678');
type('ap-f-current-number', '99/1');
const pick = room.querySelector('#ap-doc-transcript');
pick.files = [new File([Buffer.from('%PDF-1.4 sample')], 'transcript.pdf')];
pick.dispatchEvent(new Event('change'));
await until(() => sent('POST', base + '/files?doc=transcript').length === 1 && room.querySelector('.ap-ok'));
await tick(60);
return {
  name: room.querySelector('#ap-f-name-en').value,
  mobile: room.querySelector('#ap-f-mobile').value,
  number: room.querySelector('#ap-f-current-number').value,
  shownFile: Boolean(room.querySelector('.ap-ok')),
  replace: room.querySelectorAll('label').some((l) => l.textContent.trim() === words['apply.replaceFile']),
};
`);
    assert.deepEqual(out, { name: 'Somchai Jaidee', mobile: '+66812345678', number: '99/1', shownFile: true, replace: true });
  });

  await check('public-10 public-19 sending asks first with the programmes chosen, and either name is enough', async () => {
    const out = run(dir, `${FORM_START(formData(root))}
post('', () => { server.version += 1; return [200, { application: app() }]; });
post('/send', () => [400, { error: 'details_missing', fields: { 'name.en': 'required' } }]);
room.querySelector('#ap-consent').checked = true;
press(buttonSaying(words['apply.send']));
const asked = await agree(false);
const nothing = sent('POST', base).length + sent('POST', base + '/send').length;
press(buttonSaying(words['apply.send']));
await agree(true);
const marked = ['name-th', 'name-en'].map((k) => room.querySelector('#ap-f-' + k).getAttribute('aria-invalid'));
return { asked, nothing, sentTimes: sent('POST', base + '/send').length, marked, said: room.querySelector('#ap-form-error').textContent, note: room.querySelector('.ap-group').textContent };
`);
    assert.ok(out.asked.includes('วิศวกรรม'), out.asked);
    assert.equal(out.nothing, 0, 'saying no sends nothing');
    assert.equal(out.sentTimes, 1);
    const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));
    assert.ok(out.said.includes(th['apply.nameEither']), out.said);
    assert.ok(!out.said.includes('อังกฤษ'), out.said);
    assert.deepEqual(out.marked, ['true', 'true']);
    assert.ok(out.note.includes(th['apply.nameEither']));
    assert.match(fs.readFileSync(path.join(root, 'views', 'apply.html'), 'utf8'), /href="\/css\/components\/dialog\.css"/, 'the question box has its styles on this page');
  });

  await check('public-02 nationality, country and schooling are offered as names, not codes', async () => {
    const data = formData(root);
    const out = run(dir, `${FORM_START(data)}
const offered = (id) => room.querySelector('#' + id).querySelectorAll('option').slice(1).map((o) => [o.value, o.textContent]);
return { nationality: offered('ap-f-nationality'), country: offered('ap-f-current-country'), schooling: offered('ap-f-previous-qualification') };
`);
    for (const [name, list] of [['nationality', 'nationality'], ['country', 'country'], ['schooling', 'qualification']]) {
      assert.deepEqual(out[name], data.form.lists[list].map((x) => [x.key, x.name.th]), name);
    }
  });
}

const DAY = 864e5;
const iso = (days) => new Date(Date.now() + days * DAY).toISOString();

const APPLY_PAGE = `const BRANDING = { appName: 'Scholaryx', wordmark: { lead: 'Sch', tail: 'olaryx' }, logo: '/assets/logo.svg', locale: 'th', institution: { nameLocal: 'ม', name: 'U' }, auth: {}, features: { admissions: true }, languages: { default: 'th', enabled: ['th', 'en'] }, timezone: 'Asia/Bangkok' };
replies.push({ url: '/api/branding', data: BRANDING });
let ready = 0;
document.addEventListener('scx:ready', () => { ready += 1; });
const openApply = async (url) => {
  visit(url);
  putView(readFileSync(new URL('./views/apply.html', import.meta.url), 'utf8'));
  ready = 0;
  await js('pages/apply.js?at=' + encodeURIComponent(url));
  await until(() => ready && document.querySelector('#ap-body').children.length);
  await tick(30);
  return document.querySelector('#ap-body');
};
`;

async function waitlistChecks({ check, root, dir }) {
  await check('public-31 an applicant moved up from the waiting list gets one letter with the day to confirm by', async () => {
    const { reviewWorld } = require('./admissions-review');
    const w = await reviewWorld(root);
    try {
      const { adb, adm, x, round, programme, application, call, cookieFor } = w;
      require('../../server/api/apply').register(() => {}, { ...w.routeCtx, jobs: null, config: {} });
      const r = await round({ status: 'announced' });
      const p = await programme(r, 1, 2);
      const address = ['first@example.org', 'second@example.org', 'third@example.org'];
      const made = [];
      for (const email of address) {
        const a = await application(r, [p.id]);
        const person = await adb.getApplicant(a.applicantId);
        await adb.saveApplicant({ ...person, emailSealed: adm.seal(email), lang: 'th' }, { expectedVersion: person.version });
        made.push(a);
      }
      await adb.writeResults(r.id, made.map((a, i) => ({ applicationId: a.id, programmeId: p.id, rank: i ? i : 1, outcome: i ? 'waitlist' : 'passed', total: 90 - i })));
      await adb.publishResults(r.id, { at: iso(-0.1), confirmBy: iso(5) });
      const letters = (to) => w.mails.filter((m) => m.kind === 'letter' && m.text.includes(to));
      w.mails.length = 0;
      const declined = await call('POST', `/api/apply/applications/${made[0].id}/decline`, { cookie: await cookieFor(made[0].applicantId), body: {} });
      assert.equal(declined.status, 200, declined.code);
      assert.equal((await adb.getApplication(made[1].id)).status, 'passed');
      assert.equal(letters(address[1]).length, 1, 'the one moved up is written to');
      assert.equal(letters(address[2]).length, 0, 'the one still waiting is not');
      const letter = letters(address[1])[0].text;
      assert.ok(letter.includes(`/apply/result/${made[1].id}`), 'the letter leads to the result page');
      const by = (await adb.getResult(made[1].id)).confirmBy;
      const { formatDate } = require('../../server/lib/languages');
      assert.ok(letter.includes(formatDate(by, { lang: 'th', withTime: true, timeZone: 'Asia/Bangkok' })), 'and names the day to confirm by');
      await x.runWaitlist();
      assert.equal(letters(address[1]).length, 1, 'once for one move');
      const seen = await call('GET', `/api/apply/applications/${made[1].id}/result`, { cookie: await cookieFor(made[1].applicantId) });
      assert.equal(seen.out.result.promoted, true);
    } finally {
      await w.adb.close();
      w.cleanup();
    }
  });

  await check('public-31 the applicant pages say the seat came from the waiting list and until when to confirm', async () => {
    const result = { published: true, status: 'passed', promoted: true, confirmBy: '2027-01-20T09:00:00.000Z', can: { confirm: true, decline: true }, programme: null };
    const out = run(dir, `${APPLY_PAGE}
replies.push({ url: '/api/apply/me', data: { signedIn: true, applicant: { email: 'second@example.org', lang: 'th' }, items: [{ id: '${APP_ID}', number: 'A-1', status: 'passed', round: { name: { th: 'รอบ', en: 'Round' } }, result: ${JSON.stringify(result)} }] } });
replies.push({ url: '/api/apply/applications/${APP_ID}', data: { application: { id: '${APP_ID}', number: 'A-1', status: 'passed' }, round: { name: { th: 'รอบ', en: 'Round' } }, result: ${JSON.stringify(result)} } });
const mine = (await openApply('/apply/me')).textContent;
const one = (await openApply('/apply/result/${APP_ID}')).textContent;
return { mine, one };
`);
    const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));
    assert.ok(th['apply.promoted'], 'there are words for it');
    for (const [where, text] of Object.entries(out)) {
      assert.ok(text.includes(th['apply.promoted']), where);
      assert.ok(text.includes(th['apply.confirmBy'].split('{date}')[0].trim()), where);
    }
  });
}

async function siteBracketChecks({ check, root }) {
  const { startAdmissionsServer } = require('./admissions-fixture');

  await check('robust-21 words typed with < and > are kept, and shown as words on every public page, never as tags', async () => {
    const t = await startAdmissionsServer(root);
    try {
      await t.signIn('admin');
      let n = 0;
      const marks = [];
      const typed = () => {
        n += 1;
        marks.push(n);
        return `<x${n}>"</script>`;
      };
      const twice = (v) => ({ th: v, en: v });
      const both = () => twice(typed());
      const ok = async (url, body) => {
        const r = await t.call('POST', url, { as: 'admin', body });
        assert.equal(r.status, 200, `${url} ${JSON.stringify(r.data)}`);
        return r.data;
      };
      const blocks = () => [
        { type: 'text', title: both(), body: both() },
        { type: 'list', title: both(), text: twice(`${typed()} | ${typed()}\n- ${typed()}`) },
        { type: 'stats', title: both(), stats: [{ label: both(), value: '5' }] },
        { type: 'cards', title: both(), cards: [{ title: both(), text: both(), tag: both() }] },
        { type: 'people', title: both(), people: [{ name: both(), role: both(), note: both() }] },
        { type: 'faq', title: both(), items: [{ question: both(), answer: both() }] },
        { type: 'quote', title: both(), quote: both(), name: both(), role: both() },
        { type: 'table', title: both(), head: twice([typed(), typed()]), rows: twice([[typed(), typed()]]) },
      ];
      const settings = await t.call('GET', '/api/site', { as: 'admin' });
      assert.equal(settings.status, 200);
      await ok('/api/site/settings', {
        menu: [{ name: both(), url: '/news', children: [{ name: both(), url: '/programs' }] }],
        cta: { label: both(), url: '/contact' },
        footer: { address: both(), phone: `02 000 0000 ${typed()}`, email: [], links: [{ name: both(), url: '/news' }] },
        slides: [],
      });
      const home = await ok('/api/site/pages', { slug: 'index', title: both(), summary: both(), blocks: blocks(), published: true });
      const post = await ok('/api/site/pages', { title: both(), summary: both(), categories: [typed()], blocks: blocks(), published: true, pinned: true });
      await ok('/api/site/faculties', { code: 'brkt', kind: 'faculty', faculty: both() });
      await ok('/api/site/faculties/brkt', { published: true, intro: both(), blocks: blocks(), pages: [{ title: both(), published: true, blocks: blocks() }], contact: {} });
      const front = await t.call('GET', '/api/admin/landing', { as: 'admin' });
      assert.equal(front.status, 200);
      await ok('/api/admin/landing', {
        hero: { title: both(), subtitle: both(), alt: twice(''), link: '' },
        buttons: { news: { enabled: true, title: both(), subtitle: both(), url: '/news' }, programs: { enabled: true, title: both(), subtitle: both(), url: '/programs' } },
        social: {}, footer: { copyright: both() }, news: { enabled: true }, programs: { list: [{ name: both(), url: '' }] },
      });
      const slug = post.page.slug;
      const pages = ['/', '/news', '/programs', '/units', '/edu/', `/edu/${slug}`, '/edu/search?q=%3Cx', `/news?cat=${encodeURIComponent(post.page.categories[0])}`,
        '/edu/brkt/', '/edu/brkt/1', '/contact', '/qa', '/feedback', '/sitemap', '/edu/no-such-page'];
      let everything = '';
      for (const url of pages) {
        for (const lang of ['th', 'en']) {
          const r = await t.call('GET', `${url}${url.includes('?') ? '&' : '?'}lang=${lang}`, { headers: { Accept: 'text/html' } });
          assert.equal(typeof r.data, 'string', url);
          assert.ok(r.status === 200 || (url === '/edu/no-such-page' && r.status === 404), `${url} ${r.status}`);
          const raw = /<x\d+>/.exec(r.data);
          assert.equal(raw && `${url} ${r.data.slice(Math.max(0, raw.index - 120), raw.index + 40)}`, null, 'a typed tag reached a page as a tag');
          assert.equal(r.data.split('<script').length, r.data.split('</script>').length, `${url}: a typed closing tag reached the page`);
          everything += r.data;
        }
      }
      const lost = marks.filter((m) => !everything.includes(`&lt;x${m}&gt;`));
      assert.deepEqual(lost, [], 'every typed value is shown somewhere, with its brackets');
      assert.equal(home.page.title.th, '<x' + home.page.title.th.match(/\d+/)[0] + '>"</script>');
    } finally {
      await t.stop();
    }
  });
}

async function roundYearChecks({ check, root }) {
  await check('public-39 the student ID and the year of entry follow the academic year of the round; a round without one keeps the day of enrolment', async () => {
    const { enrolWorld } = require('./admissions-enrol');
    const w = await enrolWorld(root);
    try {
      const { adb, db, svc, round, application, user, units } = w;
      const rounds = require('../../server/lib/admissions/rounds').forCtx(w.ctx);
      const officer = await user('enrolA');
      const AR = require('../../server/lib/academics/rules');
      const now = Number(AR.today('Asia/Bangkok').slice(0, 4));
      const made = await rounds.create(officer, { code: 'YEAR1', unitId: units.fac.id, name: { en: 'Next year', th: 'ปีหน้า' }, academicYear: now + 1, idemKey: 'round-year-check-0001' });
      assert.equal(made.round.academicYear, now + 1);
      const kept = await rounds.update(officer, made.round.id, { version: made.round.version, name: { en: 'Next year', th: 'ปีถัดไป' } });
      assert.equal(kept.round.academicYear, now + 1, 'a save without the field keeps it');
      await assert.rejects(rounds.update(officer, made.round.id, { version: kept.round.version, academicYear: 2570.5 }), (e) => e.status === 400);
      const cleared = await rounds.update(officer, made.round.id, { version: kept.round.version, academicYear: null });
      assert.equal(cleared.round.academicYear, null);

      const later = await round();
      const stored = await adb.getRound(later.round.id);
      await adb.saveRound({ ...stored, academicYear: now + 1 }, { expectedVersion: stored.version });
      const one = await application({ round: await adb.getRound(later.round.id), programme: later.programme });
      const out = await svc.enrolOne(one.app.id, officer, 'wf_year1');
      const digits = String(now + 1 + 543).slice(-2);
      assert.equal(out.studentId.slice(0, 2), digits, `${out.studentId} starts with the year of entry`);
      const { createStore } = require('../../server/lib/records/store');
      const record = await createStore({ db, log: { warn() {}, log() {} } }).readRecord(await db.findUserById(out.userId));
      assert.equal((record.values || record)['admission.year'], now + 1, 'and the record names it');

      const old = await round();
      const two = await application(old);
      const before = await svc.enrolOne(two.app.id, officer, 'wf_year2');
      assert.equal(before.studentId.slice(0, 2), String(now + 543).slice(-2), 'a round without a year keeps the day of enrolment');
    } finally {
      await w.adb.close();
      w.cleanup();
    }
  });
}

const ROUND_PAGE = `const module = await js('pages/admissions-office-rounds.js');
const box = h('section');
room.append(box);
const said = [];
const round = (over = {}) => ({ id: 'ar_1', code: 'R1', name: { th: 'รอบ', en: 'Round' }, kind: 'quota', unitId: 'u1', status: 'draft', version: 1, committeeIds: [], scoreItems: [], passScore: null, privacyNotice: {}, ...over });
const view = (over = {}, extra = {}) => ({ round: round(over), programmes: [{ id: 'p1', curriculumId: 'c1', seats: 5, waitlist: 0 }], documents: [], committee: [], sent: 0, locked: false, ...extra });
const options = { curricula: [{ id: 'c1', code: 'CPE', name: { th: 'คอม', en: 'CPE' }, active: true }], lists: { level: [], programType: [], qualification: [] } };
const listed = () => ({ items: [round()], total: 1, limit: 50, offset: 0, units: [{ id: 'u1', name: { th: 'คณะ', en: 'Faculty' } }], statuses: ['draft', 'open', 'closed'], yearEra: 'BE' });
const open = async (first) => {
  serve('GET', '/api/admissions/rounds?limit=50&offset=0', () => [200, listed()]);
  serve('GET', '/api/admissions/rounds/ar_1', () => [200, { ...first, options }]);
  await module.render(box, {}, { say: (text) => said.push(text) });
  press(buttonSaying(words['admissions.rounds.open'], box));
  await tick(40);
};
const seatFields = () => box.querySelectorAll('label').filter((l) => l.textContent === words['admissions.rounds.seats']).length;
const dialogSays = () => document.querySelector('dialog');
const answer = async (yes) => {
  const dialog = dialogSays();
  const button = dialog.querySelectorAll('button')[yes ? 1 : 0];
  press(button);
  dialog.close();
  await tick(40);
};
`;

async function roundOfficeChecks({ check, root, dir }) {
  await check('public-36 the programmes and seats stay on the page after a round is published', async () => {
    const out = run(dir, `${ROUND_PAGE}
await open(view());
const before = seatFields();
serve('POST', '/api/admissions/rounds/ar_1/publish', () => [200, view({ status: 'open', version: 2 })]);
press(buttonSaying(words['admissions.rounds.publish'], box));
await tick(60);
return { before, after: seatFields(), status: box.textContent.includes(words['admissions.rounds.status.open']) };
`);
    assert.deepEqual(out, { before: 1, after: 1, status: true });
  });

  await check('public-37 a draft round is deleted and an open one is closed only after a question that gives the numbers', async () => {
    const out = run(dir, `${ROUND_PAGE}
await open(view({ status: 'open', version: 3 }, { sent: 2, closing: { sent: 2, drafts: 4 } }));
const deleteShownOpen = shown(buttonSaying(words['admissions.rounds.delete'], box));
serve('POST', '/api/admissions/rounds/ar_1/close', () => [200, view({ status: 'closed', version: 4 }, { sent: 2 })]);
press(buttonSaying(words['admissions.rounds.closeNow'], box));
await tick(30);
const asked = dialogSays().textContent;
await answer(false);
const refused = sent('POST', '/api/admissions/rounds/ar_1/close').length;
press(buttonSaying(words['admissions.rounds.closeNow'], box));
await tick(30);
await answer(true);
const body = sent('POST', '/api/admissions/rounds/ar_1/close')[0].body;
return { deleteShownOpen, asked, refused, body, closeGone: !shown(buttonSaying(words['admissions.rounds.closeNow'], box)) };
`);
    assert.equal(out.deleteShownOpen, false, 'a published round has no delete button');
    assert.ok(/(^|\D)2(\D|$)/.test(out.asked) && out.asked.includes('4'), out.asked);
    assert.equal(out.refused, 0, 'nothing is sent when the answer is no');
    assert.deepEqual(out.body, { version: 3, sent: 2, drafts: 4 });
    assert.equal(out.closeGone, true);

    const removed = run(dir, `${ROUND_PAGE}
await open(view());
serve('POST', '/api/admissions/rounds/ar_1/delete', () => [200, { deleted: true }]);
press(buttonSaying(words['admissions.rounds.delete'], box));
await tick(30);
await answer(true);
return { body: sent('POST', '/api/admissions/rounds/ar_1/delete')[0].body, backToList: Boolean(buttonSaying(words['admissions.rounds.new'], box)), said };
`);
    assert.deepEqual(removed.body, { version: 1 });
    assert.equal(removed.backToList, true);
  });

  await check('public-07 public-09 a refused round says which box in words, marks the boxes and the required ones, and says when a unit has no curriculum', async () => {
    const out = run(dir, `${ROUND_PAGE}
await open(view({}, { documents: [{ key: '', name: {}, required: true }] }));
serve('POST', '/api/admissions/rounds/ar_1', () => [400, { error: 'invalid_fields', fields: { code: 'required', name: 'required', 'programmes.0.curriculumId': 'required', 'documents.0.key': 'invalid' } }]);
submit(box.querySelector('form'));
await tick(60);
const alert = box.querySelector('form > p[role="alert"]');
const labelled = (text) => box.querySelectorAll('label').filter((l) => l.textContent.startsWith(text)).map((l) => [l.textContent, box.querySelector('#' + l.htmlFor).getAttribute('aria-invalid')]);
const before = { said: alert.textContent, code: labelled(words['admissions.rounds.code']), curriculum: labelled(words['admissions.rounds.curriculum']) };
serve('GET', '/api/admissions/options?unitId=u2', () => [200, { ...options, curricula: [] }]);
serve('GET', '/api/admissions/rounds?limit=50&offset=0', () => [200, listed()]);
press(buttonSaying(words['admissions.rounds.back'], box));
await tick(40);
press(buttonSaying(words['admissions.rounds.new'], box));
await tick(40);
const unit = box.querySelectorAll('select')[0];
unit.value = 'u2';
unit.dispatchEvent(new Event('change'));
await tick(60);
return { ...before, none: box.textContent.includes(words['admissions.rounds.noCurricula'] || 'no words') };
`);
    assert.ok(!/code: required|programmes\.0|documents\.0/.test(out.said), out.said);
    const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));
    for (const key of ['admissions.rounds.code', 'admissions.rounds.curriculum']) assert.ok(out.said.includes(th[key]), out.said);
    for (const [label, invalid] of [...out.code, ...out.curriculum]) {
      assert.ok(label.trim().endsWith('*'), label);
      assert.equal(invalid, 'true', label);
    }
    assert.equal(out.none, true);
  });

  await check('public-37 the server deletes only an empty draft, and closes early only with the numbers that are still true', async () => {
    const { enrolWorld } = require('./admissions-enrol');
    const w = await enrolWorld(root);
    try {
      const { adb, units, user } = w;
      const rounds = require('../../server/lib/admissions/rounds').forCtx(w.ctx);
      const officer = await user('enrolA');
      const far = await user('enrolFar');
      let n = 0;
      const draft = async () => (await rounds.create(officer, { code: `GONE${n += 1}`, unitId: units.fac.id, name: { en: 'Draft', th: 'ร่าง' }, idemKey: `round-delete-check-000${n}` })).round;
      const first = await draft();
      await assert.rejects(rounds.remove(far, first.id, { version: first.version }), (e) => e.status === 404);
      await assert.rejects(rounds.remove(officer, first.id, { version: first.version + 1 }), (e) => e.code === 'round_changed');
      assert.deepEqual(await rounds.remove(officer, first.id, { version: first.version }), { deleted: true });
      assert.equal(await adb.getRound(first.id), null);

      const second = await draft();
      const person = await adb.saveApplicant({ emailHash: 'delete-check-hash' });
      await adb.saveApplication({ roundId: second.id, applicantId: person.id, programmeIds: [], status: 'draft' });
      await assert.rejects(rounds.remove(officer, second.id, { version: second.version }), (e) => e.code === 'has_applications');
      assert.ok(await adb.getRound(second.id));

      const stored = await adb.getRound(second.id);
      const open = await adb.saveRound({ ...stored, status: 'open', opensAt: iso(-2), closesAt: iso(20) }, { expectedVersion: stored.version });
      await assert.rejects(rounds.remove(officer, open.id, { version: open.version }), (e) => e.code === 'not_draft');
      const seen = await rounds.round(officer, open.id);
      assert.deepEqual(seen.closing, { sent: 0, drafts: 1 });
      await assert.rejects(rounds.closeNow(officer, open.id, { version: open.version, sent: 0, drafts: 0 }), (e) => e.code === 'counts_changed' && e.extra.drafts === 1);
      await assert.rejects(rounds.closeNow(far, open.id, { version: open.version, sent: 0, drafts: 1 }), (e) => e.status === 404);
      const before = Date.now();
      const shut = await rounds.closeNow(officer, open.id, { version: open.version, sent: 0, drafts: 1 });
      assert.equal(shut.round.status, 'closed');
      assert.ok(Date.parse(shut.round.closesAt) >= before - 1000 && Date.parse(shut.round.closesAt) <= Date.now(), 'and it closed now');
      assert.equal(require('../../server/lib/admissions/apply').isOpen(await adb.getRound(open.id)), false);
      assert.equal(await adb.countApplications({ roundId: open.id }), 1, 'no application is removed');
    } finally {
      await w.adb.close();
      w.cleanup();
    }
  });
}

async function reviewTabChecks({ check, root, dir }) {
  const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));

  await check('public-32 34 the page text of the admissions office brings the words of every status, outcome and ranking state', async () => {
    const { createPageText } = require('../../server/lib/page-text');
    const pages = createPageText({ publicDir: path.join(root, 'public'), viewsDir: path.join(root, 'views'), dictionaries: () => th });
    const keys = new Set(pages.forView('admissions-office', 'th').keys);
    const lost = Object.keys(th).filter((k) => /^admissions\.review\.(status|outcome|ranking)\./.test(k) && !keys.has(k));
    assert.deepEqual(lost, []);
  });

  await check('public-33 34 an opened application names the person, the programme and the documents; the summary shows words, not codes', async () => {
    const out = run(dir, `const review = await js('pages/admissions-office-review.js');
const enrol = await js('pages/admissions-office-enrol.js');
const rid = 'ar_11111111-1111-4111-8111-111111111111';
serve('GET', '/api/admissions/rounds?limit=200', () => [200, { items: [{ id: rid, code: 'R1', status: 'closed', name: { th: 'รอบ', en: 'Round' } }] }]);
serve('GET', '/api/admissions/rounds/' + rid + '/applications?limit=50&offset=0', () => [200, { round: { committee: 1 }, total: 1, limit: 50, offset: 0, can: {},
  programmes: [{ id: 'p1', name: { th: 'สาขาคอมพิวเตอร์', en: 'Computing' } }], items: [{ id: 'a1', number: 'R1-1', status: 'reviewing', name: { th: 'ก ข', en: 'A B' }, reviews: { done: 0, needed: 1 } }] }]);
serve('GET', '/api/admissions/applications/a1', () => [200, { application: { id: 'a1', number: 'R1-1', status: 'reviewing', programmeIds: ['p1'], applicant: { details: { 'name.th': 'สมหญิง ใจดี', 'name.en': 'Somying' } }, round: { scoreItems: [] } },
  files: [{ id: 'f1', docKey: 'transcript', name: { th: 'ใบแสดงผลการเรียน', en: 'Transcript' }, size: 2048 }], reviews: { done: 0, needed: 1, allIn: false, others: [] }, can: {} }]);
const box = h('section');
room.append(box);
await review.render(box, { admissionsReview: { view: true } });
press(buttonSaying(words['admissions.review.open'], box));
await tick(60);
const detail = box.querySelector('.ar-detail').textContent;
serve('GET', '/api/admissions/enrol/rounds?limit=200', () => [200, { items: [{ id: rid, code: 'R1', name: { th: 'รอบ', en: 'Round' }, status: 'closed', manage: true }] }]);
serve('GET', '/api/admissions/rounds/' + rid + '/summary', () => [200, { programmes: [], counts: { applications: 4, byStatus: { draft: 1, declined: 1, enrolled: 1 }, byOutcome: [{ programmeId: null, outcome: 'failed', n: 1 }], files: 0 } }]);
const other = h('section');
room.append(other);
await enrol.render(other, { admissionsEnrol: { manage: true } });
await tick(60);
return { detail, summary: other.querySelectorAll('tbody td').map((td) => td.textContent) };
`);
    for (const word of ['สมหญิง ใจดี', 'สาขาคอมพิวเตอร์', 'ใบแสดงผลการเรียน']) assert.ok(out.detail.includes(word), `${word}\n${out.detail}`);
    assert.ok(!out.detail.includes('transcript'), 'not the document code');
    for (const key of ['status.draft', 'status.declined', 'status.enrolled', 'outcome.failed']) assert.ok(out.summary.includes(th[`admissions.review.${key}`]), `${key}: ${out.summary}`);
    for (const code of ['draft', 'declined', 'enrolled', 'failed']) assert.ok(!out.summary.includes(code), code);
  });

  await check('public-35 38 the list cannot be sent before applications close or with nobody to approve it, and the page says which', async () => {
    const view = (extra) => ({ ranking: null, rows: [], total: 0, limit: 50, offset: 0, counts: { passed: 1 }, written: false, ...extra });
    const out = [];
    for (const extra of [{ blocked: 'round_not_closed', closesAt: '2027-03-01T09:00:00.000Z' }, { blocked: 'no_decider' }, {}]) {
      out.push(run(dir, `const review = await js('pages/admissions-office-review.js');
const rid = 'ar_11111111-1111-4111-8111-111111111111';
serve('GET', '/api/admissions/rounds?limit=200', () => [200, { items: [{ id: rid, code: 'R1', status: 'closed', name: { th: 'รอบ', en: 'Round' } }] }]);
serve('GET', '/api/admissions/rounds/' + rid + '/applications?limit=50&offset=0', () => [200, { round: { committee: 1 }, total: 0, limit: 50, offset: 0, can: {}, programmes: [], items: [] }]);
serve('GET', '/api/admissions/rounds/' + rid + '/rank?limit=50&offset=0', () => [200, ${JSON.stringify(view(extra))}]);
const box = h('section');
room.append(box);
await review.render(box, { admissionsReview: { office: true } });
await tick(60);
const send = buttonSaying(words['admissions.review.rankSend'], box);
return { disabled: send.disabled, text: box.textContent };
`));
    }
    assert.equal(out[0].disabled, true);
    assert.ok(out[0].text.includes(th['admissions.review.rankAfter'].split('{when}')[0].trim()) && /2570/.test(out[0].text), out[0].text);
    assert.equal(out[1].disabled, true);
    assert.ok(out[1].text.includes(th['admissions.review.error.no_decider']));
    assert.equal(out[2].disabled, false);
  });

  await check('public-33 35 38 the server names programmes and documents, keeps the list until applications close, and refuses it when nobody can approve', async () => {
    const { reviewWorld } = require('./admissions-review');
    const w = await reviewWorld(root);
    try {
      const { adb, db, ids, x, access, round, programme, application, call, score } = w;
      await db.saveCurriculum({ id: 'cur-h-1', code: 'H-CUR-1', unitId: w.units.fac.id, name: { en: 'Computing', th: 'คอมพิวเตอร์' } });
      const r = await round({ status: 'open', closesAt: iso(5), announceAt: iso(6), confirmBy: iso(9) });
      const p = await adb.saveProgramme({ roundId: r.id, seats: 1, waitlist: 0, level: 'bachelor', curriculumId: 'cur-h-1' });
      await adb.saveRoundDocuments(r.id, [{ key: 'transcript', name: { en: 'Transcript', th: 'ใบแสดงผลการเรียน' }, required: true }]);
      const a = await application(r, [p.id]);
      await adb.addApplicationFile({ id: `ad_${'a'.repeat(32)}`, applicationId: a.id, docKey: 'transcript', size: 10, sha256: 'x' });
      for (const who of ['rev1', 'rev2']) assert.equal((await score(who, a.id, 30, 30)).status, 200);
      const listed = await call('GET', `/api/admissions/rounds/${r.id}/applications`, { user: 'mgr' });
      assert.deepEqual(listed.out.programmes[0].name, { en: 'Computing', th: 'คอมพิวเตอร์' });
      const opened = await call('GET', `/api/admissions/applications/${a.id}`, { user: 'viewer' });
      assert.deepEqual(opened.out.files[0].name, { en: 'Transcript', th: 'ใบแสดงผลการเรียน' });

      const early = await call('GET', `/api/admissions/rounds/${r.id}/rank`, { user: 'mgr' });
      assert.equal(early.out.blocked, 'round_not_closed');
      assert.equal(early.out.closesAt, (await adb.getRound(r.id)).closesAt);
      assert.equal((await call('POST', `/api/admissions/rounds/${r.id}/rank`, { user: 'mgr', body: {} })).code, 'round_not_closed');

      const cur = await adb.getRound(r.id);
      await adb.saveRound({ ...cur, closesAt: iso(-0.001) }, { expectedVersion: cur.version });
      await db.updateUser(ids.dec, { active: false });
      await access.reload(db);
      const alone = await call('GET', `/api/admissions/rounds/${r.id}/rank`, { user: 'mgr' });
      assert.equal(alone.out.blocked, 'no_decider');
      assert.equal((await call('POST', `/api/admissions/rounds/${r.id}/rank`, { user: 'mgr', body: {} })).code, 'no_decider');
      assert.equal(await adb.getRanking(r.id), null, 'no approval case is left waiting for nobody');

      await db.updateUser(ids.dec, { active: true });
      await access.reload(db);
      const ready = await call('GET', `/api/admissions/rounds/${r.id}/rank`, { user: 'mgr' });
      assert.equal(ready.out.blocked, undefined);
      const sent = await call('POST', `/api/admissions/rounds/${r.id}/rank`, { user: 'mgr', body: {} });
      assert.equal(sent.status, 200, sent.code);
      assert.equal((await adb.getRound(r.id)).status, 'reviewing', 'once the closing time has passed it need not wait for the closing job');
      assert.ok(x.on());
    } finally {
      await w.adb.close();
      w.cleanup();
    }
  });
}

async function signInChecks({ check, root, dir }) {
  await check('public-03 a code typed on a sample sign-in is wrong up to the real number of tries, never signs in, and the page points at the pass button', async () => {
    const { createSecondStep } = require('../../server/lib/second-step');
    const { register } = require('../../server/api/twofactor');
    const person = { id: 'u-staff', studentId: 'staff-001', role: 'staff', roles: ['staff'] };
    const sessions = [];
    const took = [];
    const secondStep = createSecondStep({ secure: false });
    const routes = {};
    register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
      db: { findUserById: async () => ({ ...person }), updateUser: async () => person },
      config: { app: { server: {} }, branding: {} }, settings: { audit() {} }, features: { on: () => true },
      access: { twoFactorRequired: () => false, roleIdsOf: (u) => u.roles, roleTwoFactor: () => true, homePath: () => '/staff' },
      auth: { startSession: (res, u) => sessions.push(u.id), endAllSessions() {} }, siteMode: 'demo', demoGuard: { isProtected: () => true }, secondStep,
    });
    const res = () => {
      const headers = new Map();
      return { getHeader: (k) => headers.get(k.toLowerCase()), setHeader: (k, v) => headers.set(k.toLowerCase(), v), cookie: () => [].concat(headers.get('set-cookie') || []).map((c) => c.split(';')[0]).join('; ') };
    };
    const waiting = () => {
      const made = res();
      secondStep.begin(made, person, { demo: true });
      return { headers: { cookie: made.cookie() }, socket: { remoteAddress: '127.0.0.1' } };
    };
    const typed = (req) => Promise.resolve().then(() => routes['POST /api/auth/2fa']({ req, res: res(), body: { code: '000000' } })).then(() => 'signed in', (e) => `${e.status} ${e.code}`);
    const req = waiting();
    const lock = process.env.SCX_SITE_MODE_LOCK;
    process.env.SCX_SITE_MODE_LOCK = 'demo';
    try {
      for (let i = 0; i < 6; i += 1) took.push(await typed(req));
    } finally {
      if (lock === undefined) delete process.env.SCX_SITE_MODE_LOCK;
      else process.env.SCX_SITE_MODE_LOCK = lock;
    }
    assert.deepEqual(took, ['401 wrong_code', '401 wrong_code', '401 wrong_code', '401 wrong_code', '401 two_factor_expired', '401 two_factor_expired']);
    assert.deepEqual(sessions, []);

    const out = run(dir, `El.prototype.select = () => {};
const step = await js('components/two-factor-step.js');
serve('POST', '/api/auth/2fa', () => [401, { error: 'wrong_code' }]);
const form = h('form');
room.append(form);
step.showCodeStep(form, { onDone() {}, demoPass: true });
room.querySelector('#tf-code').value = '000000';
submit(room.querySelector('#tf-form'));
await tick(60);
return { said: room.querySelector('[role="alert"]').textContent, ready: !room.querySelector('button[type="submit"]').disabled };
`);
    const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));
    assert.ok(out.said === th['twofactor.error.wrongDemo'] && out.said.includes(th['twofactor.demoPass']), out.said);
    assert.equal(out.ready, true);
  });
}

async function withServer(root, env, fn) {
  const { testPort, waitForServer } = require('../lib/ports');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-h-server-'));
  const port = await testPort();
  const base = `http://127.0.0.1:${port}`;
  let log = '';
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json', SCX_NO_DOTENV: '1',
      SCX_JSON_FILE: path.join(tmp, 'db.json'), SCX_PRIVATE_DIR: path.join(tmp, 'private'), SCX_UPLOAD_DIR: path.join(tmp, 'uploads'),
      SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'), SCX_SITE_DIR: path.join(tmp, 'site'), SCX_TWO_FACTOR_ROLES: '', SCX_PUBLIC_URL: base, ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (x) => { log += x; });
  server.stderr.on('data', (x) => { log += x; });
  const closed = new Promise((done) => server.once('exit', done));
  try {
    await waitForServer(server, port, () => log);
    await fn({ base, get: (p, headers = {}) => fetch(`${base}${p}`, { redirect: 'manual', headers: { Accept: 'text/html', ...headers } }) });
  } finally {
    server.kill();
    await closed;
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

const LOGIN_PAGE = (query, reply) => `const BRANDING = { appName: 'Scholaryx', wordmark: { lead: 'Sch', tail: 'olaryx' }, logo: '/assets/logo.svg', locale: 'th', institution: { nameLocal: 'ม', name: 'U' }, auth: {}, features: {}, languages: { default: 'th', enabled: ['th', 'en'] }, timezone: 'Asia/Bangkok', siteMode: 'demo', demoTry: ['student', 'teacher'] };
replies.unshift({ url: '/api/branding', data: BRANDING }, ${reply});
let ready = 0;
document.addEventListener('scx:ready', () => { ready += 1; });
visit('/login${query}');
putView(readFileSync(new URL('./views/login.html', import.meta.url), 'utf8'));
await js('pages/login.js');
for (let i = 0; !ready && i < 400; i += 1) await tick(5);
await tick(20);
`;

async function returnChecks({ check, root, dir }) {
  await check('public-05 a signed-out visitor who is sent to sign in is told which page to come back to', async () => {
    await withServer(root, {}, async ({ get }) => {
      const to = async (p) => {
        const r = await get(p);
        return `${r.status} ${r.headers.get('location')}`;
      };
      assert.equal(await to('/request'), '302 /login?next=%2Frequest');
      assert.equal(await to('/status?id=a%20b'), '302 /login?next=%2Fstatus%3Fid%3Da%2520b');
      assert.equal(await to('/home'), '302 /login');
    });
  });

  await check('public-05 the try buttons of the demo come back to the page that was pressed, but not after a session of someone else ended', async () => {
    const pressed = (query) => run(dir, `${LOGIN_PAGE(query, "{ method: 'POST', url: '/api/auth/demo/teacher', data: { home: '/teacher' } }")}
submit(document.getElementById('login-form'));
await tick(20);
[...document.querySelectorAll('#demo-try-buttons button')][1].click();
await tick(40);
return went;`);
    assert.deepEqual(pressed('?next=%2Frequest'), [['replace', '/request']]);
    assert.deepEqual(pressed('?reason=idle&next=%2Frequest'), [['replace', '/teacher']]);
  });
}

async function frontPageChecks({ check, root }) {
  await check('public-04 the front page leads to sign-in in every kind of top picture', async () => {
    await withServer(root, {}, async ({ get }) => {
      const page = await (await get('/?lang=th')).text();
      const main = /<main>([\s\S]*)<\/main>/.exec(page)[1];
      assert.match(main, /<a class="btn [^"]*" href="\/login">เข้าสู่ระบบ<\/a>/);
    });
    const landing = require(path.join(root, 'server', 'lib', 'landing-page'));
    const { publicView } = require(path.join(root, 'server', 'lib', 'landing'));
    const out = landing.renderLanding({
      view: publicView({}), branding: { appName: 'Scholaryx' }, lang: 'en', langs: ['en'], dict: { 'login.submit': 'Sign in' }, origin: '', defaultLang: 'en', year: 2026,
      query: new URLSearchParams(), banners: { en: { url: '/media/a.webp', width: 1600, height: 600 } },
    });
    assert.match(out, /<footer class="lp-foot">[\s\S]*<a href="\/login">Sign in<\/a>[\s\S]*<\/footer>/);
  });
}

async function menuChecks({ check, root }) {
  await check('public-06 units-09 the menu sheet of the public pages closes on Escape and when the page is shown again after going back', async () => {
    for (const name of ['site-public', 'site-contact']) {
      const code = fs.readFileSync(path.join(root, 'public', 'js', 'pages', `${name}.js`), 'utf8').replace(/^import .*$/gm, '');
      const heard = {};
      let focused = 0;
      const sheet = { checked: true, focus: () => { focused += 1; } };
      const document = { hidden: false, querySelectorAll: () => [], querySelector: (s) => (s === '#st-menu-toggle' ? sheet : null), addEventListener() {}, dispatchEvent() {} };
      vm.runInNewContext(code, { document, location: {}, navigator: {}, window: {}, Event: class {}, setInterval() {}, matchMedia: () => ({ matches: true }), addEventListener: (type, act) => { heard[type] = act; } });
      assert.ok(heard.pageshow && heard.keydown, name);
      heard.pageshow({ persisted: false });
      assert.equal(sheet.checked, true, `${name}: a first showing leaves a sheet the visitor just opened`);
      heard.pageshow({ persisted: true });
      assert.equal(sheet.checked, false, `${name}: back again`);
      sheet.checked = true;
      heard.keydown({ key: 'a' });
      assert.equal(sheet.checked, true, name);
      heard.keydown({ key: 'Escape' });
      assert.deepEqual([sheet.checked, focused], [false, 1], `${name}: Escape`);
    }
  });

  await check('public-06 the menu box is never filled in again by the browser', async () => {
    await withServer(root, {}, async ({ get }) => {
      const page = await (await get('/contact')).text();
      assert.match(page, /<input [^>]*id="st-menu-toggle"[^>]*autocomplete="off"/);
    });
  });
}

async function homeLinkChecks({ check, root, dir }) {
  await check('public-11 17 18 robust-14 the check, notice and application pages lead back to the university website, by a link with a name', async () => {
    await withServer(root, {}, async ({ get }) => {
      for (const p of ['/verify', '/privacy-notice']) {
        const link = /<a class="(?:auth__home|pn-brand)"[^>]*>/.exec(await (await get(`${p}?lang=th`)).text());
        assert.ok(link && link[0].includes('href="/edu/"') && link[0].includes('aria-label="กลับหน้าแรก"'), `${p}: ${link && link[0]}`);
      }
    });
    const { startAdmissionsServer } = require(path.join(root, 'scripts', 'checks', 'admissions-fixture'));
    const s = await startAdmissionsServer(root);
    try {
      assert.match((await s.call('GET', '/apply?lang=th', { headers: { Accept: 'text/html' } })).data, /<a class="ap-back" href="\/edu\/"[^>]*>กลับหน้าแรก<\/a>/);
    } finally {
      await s.stop();
    }
  });

  await check('public-11 an empty code on the check page asks for the code', async () => {
    const out = run(dir, `replies.unshift({ url: '/api/branding', data: { appName: 'Scholaryx', wordmark: { lead: 'Sch', tail: 'olaryx' }, logo: '/assets/logo.svg', locale: 'th', institution: { nameLocal: 'ม', name: 'U' }, auth: {}, features: {}, languages: { default: 'th', enabled: ['th', 'en'] }, timezone: 'Asia/Bangkok' } });
let ready = 0;
document.addEventListener('scx:ready', () => { ready += 1; });
visit('/verify');
putView(readFileSync(new URL('./views/verify.html', import.meta.url), 'utf8'));
await js('pages/verify.js');
for (let i = 0; !ready && i < 400; i += 1) await tick(5);
await tick(20);
submit(document.getElementById('verify-form'));
await tick(20);
return document.getElementById('verify-error').textContent;
`);
    const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));
    assert.equal(out, th['verify.noCode']);
  });
}

async function withDemo(root, fn) {
  const env = { SCX_SITE_MODE_LOCK: 'demo', SCX_DEMO_DB_URL: '', SCX_SEED_FILE: path.join(root, 'scripts', 'fixtures', 'seed.json'), SCX_JOBS: '0', SCX_SMTP_URL: '' };
  await withServer(root, env, async (s) => {
    for (let i = 0; (await (await s.get('/api/branding')).json().catch(() => ({}))).siteMode !== 'demo'; i += 1) {
      assert.ok(i < 600, 'the demo did not open');
      await new Promise((r) => setTimeout(r, 200));
    }
    await fn(s);
  });
}

async function demoChecks({ check, root }) {
  let failed = null;
  await withDemo(root, async (s) => {
    await demoMessageChecks({ check, root, ...s });
    await demoMissingPageChecks({ check, ...s });
  }).catch((err) => { failed = err; });
  await check('public-12 public-28 the demo server opens for its checks', () => {
    if (failed) throw failed;
  });
}

async function demoMissingPageChecks({ check, get }) {
  await check('public-28 the page for a missing address has the same legal links as the university website', async () => {
    const legal = (html) => (/<nav class="lp-legal[^"]*"[^>]*>(.*?)<\/nav>/.exec(html) || ['', ''])[1];
    const home = legal(await (await get('/edu/?lang=th')).text());
    assert.match(home, /href="\/privacy-notice"/, 'the demo publishes its notices');
    assert.equal(legal(await (await get('/no-such-page?lang=th')).text()), home);
  });
}

async function demoMessageChecks({ check, base, get }) {
  await check('public-12 the demo refuses a wrong email or phone before putting its sample text in, and says nobody will reply', async () => {
    const page = await (await get('/contact?lang=th')).text();
    const token = /name="_t" value="([^"]+)"/.exec(page)[1];
    await new Promise((r) => setTimeout(r, 4000));
    const message = { _t: token, name: 'สมชาย ใจดี', email: 'somchai@example.org', phone: '0812345678', subject: 'สอบถาม', body: 'ขอรายละเอียด', website: '' };
    const send = async (over) => {
      const r = await fetch(`${base}/api/messages/contact`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ ...message, ...over }) });
      return [r.status, Object.keys((await r.json()).fields || {}).join()];
    };
    assert.deepEqual(await send({ email: 'a@b' }), [400, 'email']);
    assert.deepEqual(await send({ phone: 'โทรหาที' }), [400, 'phone']);
    assert.deepEqual(await send({}), [200, '']);
    const plain = await fetch(`${base}/contact`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base }, body: String(new URLSearchParams({ ...message, email: 'a@b' })) });
    assert.equal(plain.status, 400);
    assert.match(await (await get('/contact?sent=1&lang=th')).text(), /นี่คือเว็บทดลอง จะไม่มีการติดต่อกลับ/);
  });
}

const BRANDING_JS = "{ appName: 'Scholaryx', wordmark: { lead: 'Sch', tail: 'olaryx' }, logo: '/assets/logo.svg', locale: 'th', institution: { nameLocal: 'ม', name: 'U' }, auth: { passwordReset: true }, features: {}, languages: { default: 'th', enabled: ['th', 'en'] }, timezone: 'Asia/Bangkok' }";

const openView = (view, url) => `replies.unshift({ url: '/api/branding', data: ${BRANDING_JS} });
let ready = 0;
document.addEventListener('scx:ready', () => { ready += 1; });
visit('${url}');
putView(readFileSync(new URL('./views/${view}.html', import.meta.url), 'utf8'));
await js('pages/${view}.js');
for (let i = 0; !ready && i < 400; i += 1) await tick(5);
await tick(30);
`;

async function accountWordChecks({ check, root, dir }) {
  const th = () => JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));

  await check('public-20 the forgot page with nothing typed asks for the student ID or email, not for a password', async () => {
    const out = run(dir, `${openView('forgot', '/forgot')}
submit(document.getElementById('forgot-form'));
await tick(30);
return document.getElementById('forgot-error').textContent;`);
    assert.equal(out, th()['forgot.missing']);
    assert.ok(!out.includes('รหัสผ่าน'));
  });

  await check('public-41 the first password set from an invitation is not called a new one', async () => {
    for (const link of ['/invite#token=t1', '/invite?token=t1']) {
      const out = run(dir, `replies.push({ method: 'POST', url: '/api/auth/reset', data: { ok: true } });
${openView('forgot', link)}
document.getElementById('pw-new').value = 'a-long-password-1';
document.getElementById('pw-again').value = 'a-long-password-1';
submit(document.getElementById('reset-form'));
await tick(40);
return went;`);
      assert.deepEqual(out, [['replace', '/login?reason=invited']], `${link}: links sent before the secret moved behind # open too`);
    }
    const said = run(dir, `${openView('login', '/login?reason=invited')}
return document.body.textContent;`);
    assert.ok(said.includes(th()['invite.done']) && !said.includes(th()['forgot.done']), 'the invitation words');
  });

  await check('public-21 the site mode page with nothing to do does not tell the visitor to prove who they are', async () => {
    const out = run(dir, `replies.push({ url: '/api/site-mode', data: { mode: 'real', demoPrepared: false } });
${openView('site-mode', '/site-mode')}
return shown(document.querySelector('[data-i18n="sitemode.page.intro"]'));`);
    assert.equal(out, false);
  });

  await check('public-40 the day an enrolment was asked for is written in words in the zone of the university', () => {
    const enrol = require(path.join(root, 'server', 'lib', 'admissions', 'enrol'));
    let type;
    enrol.registerTypes({ registerType: (name, def) => { type = def; } }, () => ({}));
    const day = (c, lang) => type.describe(c, lang)[2].value;
    assert.equal(day({ payload: {}, createdAt: '2026-12-25T21:00:00.000Z' }, 'th'), '26 ธันวาคม 2569');
    assert.equal(day({ payload: { askedOn: '2026-12-26' }, createdAt: '2026-12-26T09:00:00.000Z' }, 'en'), '26 December 2026');
  });

  await check('public-40 a downloaded template is named with the day of the university, not of the server clock', async () => {
    const { sendExport } = require(path.join(root, 'server', 'lib', 'imports'));
    const named = async (timezone) => {
      let name = '';
      await sendExport(
        { writeHead: (status, headers) => { name = String(headers['Content-Disposition'] || headers['content-disposition']); }, end() {} },
        { key: 'probe', name: { en: 'Probe', th: 'Probe' }, columns: [{ key: 'a', type: 'text', name: { en: 'a', th: 'a' } }], exportRows: async () => [] },
        { settings: { get: () => ({ academics: { timezone } }) } },
        { format: 'csv', query: new URLSearchParams() },
      );
      return /probe-(\d{4}-\d{2}-\d{2})/.exec(name)[1];
    };
    assert.notEqual(await named('Pacific/Kiritimati'), await named('Pacific/Pago_Pago'));
  });
}

async function newsChecks({ check, root }) {
  await check('public-15 the news page offers every category of the posts, with the one shown marked', () => {
    const { renderSitePosts } = require(path.join(root, 'server', 'lib', 'landing-page'));
    const { normalizeSettings } = require(path.join(root, 'server', 'lib', 'site-pages'));
    const { publicView } = require(path.join(root, 'server', 'lib', 'landing'));
    const post = (slug, categories) => ({ slug, title: { th: slug, en: slug }, summary: { th: '', en: '' }, categories, blocks: [], createdAt: '2026-12-01T00:00:00.000Z' });
    const bar = (category) => {
      const out = renderSitePosts({
        site: normalizeSettings({}), posts: [post('a', ['กิจกรรม']), post('b', ['ทุนการศึกษา', 'กิจกรรม'])], category,
        view: publicView({}), branding: { appName: 'Scholaryx' }, lang: 'th', langs: ['th'], dict: { 'site.allPosts': 'ทั้งหมด' }, origin: '', defaultLang: 'th', year: 2026, query: new URLSearchParams(),
      });
      const nav = /<nav class="st-cats"[\s\S]*?<\/nav>/.exec(out);
      return nav ? [...nav[0].matchAll(/<a [^>]*?(aria-current="page")?>([^<]*)<\/a>/g)].map((m) => `${m[1] ? '*' : ''}${m[2]}`) : [];
    };
    assert.deepEqual(bar(''), ['*ทั้งหมด', 'กิจกรรม', 'ทุนการศึกษา']);
    assert.deepEqual(bar('ทุนการศึกษา'), ['ทั้งหมด', 'กิจกรรม', '*ทุนการศึกษา']);
  });
}

async function publicFindChecks({ check, root }) {
  await check('public-22 units-08 on a touch screen the rows of footer links do not overlap', () => {
    const css = fs.readFileSync(path.join(root, 'public', 'css', 'pages', 'landing.css'), 'utf8');
    const rules = /@media \(pointer: coarse\) and \(min-height: 34em\) \{\n([\s\S]*?)\n\}/.exec(css)[1];
    const rem = (re) => Number((re.exec(rules) || [0, 0])[1]);
    const height = rem(/\.lp-legal a \{[^}]*min-height: ([\d.]+)rem/);
    const inner = /\.lp-legal a \{[^}]*margin-block: calc\(\(([\d.]+)rem - ([\d.]+)rem\) \/ 2\)/.exec(rules);
    const gap = /\.lp-legal \{ row-gap: calc\(([\d.]+)rem - ([\d.]+)rem\); \}/.exec(rules);
    const pitch = height + (Number(inner[1]) - Number(inner[2])) + (gap ? Number(gap[1]) - Number(gap[2]) : 0);
    assert.ok(pitch >= height, `rows ${pitch}rem apart for a ${height}rem target`);
  });

  await check('public-23 a search that finds nothing says so, and the search page has a box to search again', async () => {
    await withServer(root, {}, async ({ get }) => {
      const found = await (await get('/edu/search?lang=th&q=zzzzqq')).text();
      const main = /<main>([\s\S]*?)<\/main>/.exec(found)[1];
      assert.match(main, /ไม่พบผลการค้นหา ลองใช้คำอื่น/);
      assert.match(main, /<input class="st-search__input" type="search" name="q" value="zzzzqq"/);
      const empty = /<main>([\s\S]*?)<\/main>/.exec(await (await get('/edu/search?lang=th&q=')).text())[1];
      assert.match(empty, /<form class="st-search st-search--light"/);
      assert.doesNotMatch(empty, /ยังไม่มีโพสต์|ไม่พบผล/);
      const typed = await (await get('/edu/search?q=%22%3E%3Cimg%20src%3Dx%3E')).text();
      assert.doesNotMatch(typed, /"><img src=x>/);
    });
  });

  await check('public-24 the site map does not call the university website by the name of the program', async () => {
    await withServer(root, {}, async ({ get }) => {
      const page = await (await get('/sitemap?lang=th')).text();
      const home = /href="\/edu\/">[\s\S]*?<span>([^<]*)<\/span>/.exec(/<main>([\s\S]*?)<\/main>/.exec(page)[1])[1];
      assert.notEqual(home, 'Scholaryx');
    });
  });
}

async function finishChecks({ check, root, dir }) {
  const lib = (name) => require(path.join(root, 'server', 'lib', name));
  const th = () => JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));

  await check('public icon: the LINE icon stands out enough from its white circle', () => {
    const css = fs.readFileSync(path.join(root, 'public', 'css', 'pages', 'landing.css'), 'utf8');
    const [r, g, b] = /\.lp-social--line \{ color: #(\w\w)(\w\w)(\w\w);/.exec(css).slice(1).map((x) => parseInt(x, 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    const ratio = 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
    assert.ok(ratio >= 3, `contrast ${ratio.toFixed(2)}`);
  });

  await check('units-13 units-17 a unit website marks the name in the other language, and prints one copyright line when the university has no name of its own', () => {
    const { renderFacultySite } = lib('landing-page');
    const { publicView } = lib('landing');
    const render = (institution) => renderFacultySite({
      site: { folder: 'edu', menu: [], footer: { links: [], address: {}, email: [], phone: '' } },
      faculty: { code: 'eng', faculty: { th: 'คณะวิศวกรรมศาสตร์', en: 'Faculty of Engineering' }, pages: [], blocks: [], intro: {} },
      view: publicView({}), branding: { appName: 'Scholaryx', institution }, lang: 'th', langs: ['th', 'en'], dict: {}, origin: '', defaultLang: 'th', year: 2026, query: new URLSearchParams(),
    });
    const bare = render({});
    assert.match(bare, /<span lang="en">Faculty of Engineering<\/span>/);
    assert.match(bare, /class="f[cl]-hero__other" lang="en">Faculty of Engineering</);
    assert.equal((bare.match(/© \d{4}/g) || []).length, 1, 'one copyright line');
    const named = render({ name: 'Example University', nameLocal: 'มหาวิทยาลัยตัวอย่าง' });
    assert.equal((named.match(/© \d{4}/g) || []).length, 2, 'the line of the university is kept when it names one');
  });

  await check('public-28 the page for a missing address shows no technical word', async () => {
    const { renderErrorPage } = lib('error-page');
    const out = renderErrorPage({ status: 404, code: 'not_found', lang: 'th', langs: ['th'], dict: th(), branding: { appName: 'Scholaryx' }, path: '/x' });
    assert.match(out, /404/);
    assert.doesNotMatch(out, /not_found/);
  });

  await check('public-29 the demo sign-in page has a button that opens the sample accounts', async () => {
    const out = run(dir, `${LOGIN_PAGE('', "{ method: 'GET', url: '/api/none', data: {} }")}
const button = document.getElementById('demo-try-open');
if (!button) return { offered: 0 };
button.disabled = false;
press(button);
await tick(20);
return { offered: document.querySelectorAll('#demo-try-buttons button').length };`);
    assert.equal(out.offered, 3);
  });
}

async function uiux1HChecks({ check, root }) {
  const dir = stage(root);
  try {
    await applyFormChecks({ check, root, dir });
    await waitlistChecks({ check, root, dir });
    await siteBracketChecks({ check, root });
    await roundYearChecks({ check, root });
    await roundOfficeChecks({ check, root, dir });
    await reviewTabChecks({ check, root, dir });
    await signInChecks({ check, root, dir });
    await returnChecks({ check, root, dir });
    await frontPageChecks({ check, root });
    await menuChecks({ check, root });
    await homeLinkChecks({ check, root, dir });
    await demoChecks({ check, root });
    await accountWordChecks({ check, root, dir });
    await newsChecks({ check, root });
    await publicFindChecks({ check, root });
    await finishChecks({ check, root, dir });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { uiux1HChecks };
