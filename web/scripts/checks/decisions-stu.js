'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const FAKE_DOM = `
globalThis.Node = class Node {};
class El extends Node {
  constructor(tag) { super(); this.tag = tag; this.attrs = {}; this.children = []; this.listeners = {}; this.dataset = {}; this.style = {}; this.value = ''; this.hidden = false; this.textContent = ''; this.className = ''; this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false }; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  hasAttribute(k) { return k in this.attrs; }
  append(...c) { this.children.push(...c); }
  prepend(...c) { this.children.unshift(...c); }
  replaceChildren(...c) { this.children = c; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener() {}
  remove() {}
  focus() { globalThis.focused = this; }
  dispatchEvent() { return true; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  closest() { return null; }
  matches() { return false; }
}
globalThis.El = El;
globalThis.document = {
  hidden: false, cookie: '', documentElement: new El('html'), body: new El('body'),
  createElement: (tag) => new El(tag), createElementNS: (ns, tag) => new El(tag), createTextNode: (text) => String(text),
  addEventListener() {}, removeEventListener() {}, querySelector: () => null, querySelectorAll: () => [],
};
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node' }, configurable: true, writable: true });
globalThis.location = { pathname: '/home', origin: 'http://127.0.0.1', href: 'http://127.0.0.1/home', search: '', hash: '' };
globalThis.window = globalThis;
globalThis.fetch = () => new Promise(() => {});
globalThis.MutationObserver = class { observe() {} };
globalThis.walk = (el, out = []) => { if (el && typeof el === 'object') { out.push(el); (el.children || []).forEach((c) => walk(c, out)); } return out; };
globalThis.textOf = (el) => (typeof el === 'string' ? el : el.textContent || (el.children || []).map(textOf).join(''));
globalThis.serve = (routes) => { globalThis.fetch = async (url) => { const u = String(url); const hit = routes.find(([re]) => re.test(u)); return { ok: Boolean(hit), status: hit ? 200 : 404, json: async () => (hit ? (typeof hit[1] === 'function' ? hit[1](u) : hit[1]) : { error: 'not_found' }), headers: { get: () => null } }; }; };
`;

function stage(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-decisions-stu-'));
  fs.cpSync(path.join(root, 'public', 'js'), path.join(dir, 'js'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'js', 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(dir, 'fake-dom.mjs'), FAKE_DOM);
  return dir;
}

function run(dir, body, tz = 'UTC') {
  const file = path.join(dir, `run-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(file, `import './fake-dom.mjs';\nconst js = (p) => import(new URL('./js/' + p, import.meta.url).href);\nconst out = await (async () => {\n${body}\n})();\nconsole.log(JSON.stringify(out));\nprocess.exit(0);\n`);
  const r = spawnSync(process.execPath, [file], { env: { ...process.env, TZ: tz }, encoding: 'utf8', timeout: 30000 });
  if (r.status !== 0) throw new Error(`page script run failed: ${r.stderr || r.stdout}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

const read = (root, ...p) => fs.readFileSync(path.join(root, ...p), 'utf8');

async function decisionsStuChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('decisions STU 24: /api/branding tells pages the site time zone (academics.timezone)', async () => {
      const home = require(path.join(root, 'server', 'api', 'home.js'));
      const routes = {};
      home.register((m, p, fn) => { routes[`${m} ${p}`] = fn; }, {
        db: {}, config: { branding: {} }, settings: { get: () => ({ academics: { timezone: 'Asia/Tokyo' } }) }, access: {}, mail: null, features: { list: () => [], on: () => false },
      });
      assert.equal((await routes['GET /api/branding']({})).timezone, 'Asia/Tokyo');
      assert.match(read(root, 'public', 'js', 'core', 'boot.js'), /useTimeZone\(branding\.timezone\)/);
    });

    await check('decisions STU 24: a date and time (a 23:59 Thai deadline) shows in the site time zone wherever the browser is, with the zone named when the viewer\'s clock differs', async () => {
      const body = `const { formatDate, useTimeZone } = await js('core/i18n.js');
        useTimeZone('Asia/Bangkok');
        return [formatDate('2026-12-11T16:59:00Z', { lang: 'en', withTime: true, month: 'short', year: false }), formatDate('2026-12-11T16:59:00Z', { lang: 'en', month: 'short' }), formatDate('2026-12-11', { lang: 'en', month: 'short' })];`;
      const home = run(dir, body, 'Asia/Bangkok');
      assert.equal(home[0], '11 Dec, 23:59');
      assert.equal(home[1], '11 Dec 2026');
      assert.equal(home[2], '11 Dec 2026');
      for (const tz of ['Asia/Tokyo', 'America/New_York']) {
        const away = run(dir, body, tz);
        assert.match(away[0], /^11 Dec, 23:59 GMT\+7$/, tz);
        assert.equal(away[1], '11 Dec 2026', tz);
        assert.equal(away[2], '11 Dec 2026', tz);
      }
      const unset = run(dir, `const { formatDate, useTimeZone } = await js('core/i18n.js');
        useTimeZone('Not/AZone');
        return formatDate('2026-12-11T16:59:00Z', { lang: 'en', withTime: true, month: 'short', year: false });`, 'Asia/Tokyo');
      assert.equal(unset, '12 Dec, 01:59');
    });
    await check('decisions STU 25: someone who is not a student and has no internship work is sent to their home page from /internships instead of an empty page', () => {
      const page = read(root, 'public', 'js', 'pages', 'internships.js');
      const gate = page.indexOf('if (!s.student)', page.indexOf('start(async'));
      assert.ok(gate > 0);
      const branch = page.slice(gate, page.indexOf('await loadMine(0)', gate));
      assert.match(branch, /if \(s\.office \|\| s\.supervising\) \{\s*location\.replace\(`\/internships-office/);
      assert.match(branch, /\}\s*location\.replace\('\/home'\);\s*return;\s*\}/);
      assert.doesNotMatch(branch, /\.hidden = true/);
    });
    await check('decisions STU 31: opening the record page leaves focus where the browser puts it (no ring on the name); switching view (edit, review, photo) moves focus to the new heading', () => {
      const page = read(root, 'public', 'js', 'pages', 'record.js');
      const start = page.indexOf('function paint(');
      const body = page.slice(start, page.indexOf('\n}\n', start) + 2);
      const focused = [];
      const heading = (name) => ({ focus: () => focused.push(name) });
      let current = null;
      const vm = require('node:vm');
      const box = { S: { painted: false }, root: () => ({ replaceChildren() {}, querySelector: () => current }), window: { scrollTo() {} }, announce() {} };
      vm.runInNewContext(`${body}\nthis.paint = paint;`, box);
      current = heading('name');
      box.paint([[]]);
      assert.deepEqual(focused, []);
      current = heading('edit');
      box.paint([[]], 'Edit');
      current = heading('view');
      box.paint([[]]);
      assert.deepEqual(focused, ['edit', 'view']);
    });
    await check('decisions STU 32: the steps in the send-a-request window include attaching the filled-in form (file forms) or filling it in (online forms) before "Send the request"', async () => {
      const out = run(dir, `const { contactFields } = await js('components/request-contact.js');
        const texts = (el) => el.children.flatMap((c) => (typeof c === 'string' ? [c] : texts(c)));
        const list = (part) => { const find = (el) => (el.tag === 'ol' ? el : el.children.filter((c) => typeof c !== 'string').map(find).find(Boolean)); return find(part.el).children.map((li) => texts(li).join('')); };
        return [list(contactFields({ title: 'A' }, { steps: ['files.submitIntro'] })), list(contactFields({ title: 'A' }))];`);
      assert.deepEqual(out[0].map((x) => x.replace(/^\d+/, '')), ['reqcontact.step1', 'reqcontact.step2', 'reqcontact.step3', 'files.submitIntro', 'reqcontact.step4']);
      assert.equal(out[1].length, 4);
      const action = read(root, 'public', 'js', 'components', 'request-action.js');
      const submit = action.slice(action.indexOf('export async function submitForm'));
      assert.match(submit, /contactFields\(item, \{ steps: \[t\(online \? 'form\.fillButton' : 'files\.submitIntro'\)\] \}\)/);
    });
    await check('decisions STU 33: the stand-alone links "All forms" (hub), "My sign-in history" (profile) and the "What the system records" summary (privacy) get padding so their target is at least 24 px tall (WCAG 2.2 2.5.8)', () => {
      const rule = (file, selector) => {
        const css = read(root, 'public', 'css', 'pages', file);
        const at = css.indexOf(`${selector} {`);
        assert.ok(at >= 0, `${file} ${selector}`);
        return css.slice(at, css.indexOf('}', at));
      };
      for (const [file, selector] of [['hub.css', '.hub .section-head > .link'], ['profile.css', '.devices__more'], ['privacy.css', '.pv-more summary']]) {
        const body = rule(file, selector);
        assert.match(body, /padding-block: 0\.25rem/, `${file} ${selector}`);
      }
      assert.match(rule('hub.css', '.hub .section-head > .link'), /display: inline-block/);
      assert.match(read(root, 'views', 'hub.html'), /<div class="section-head">\s*<h2[^>]*><\/h2>\s*<a class="link" href="\/request" data-i18n="hub\.toForms">/);
    });
    await check('decisions STU 34: the inbox opens "My requests" when nothing waits for the person\'s approval (a student), and still opens the approval tab when something waits or the link asks for it', () => {
      const page = read(root, 'public', 'js', 'pages', 'inbox.js');
      const line = /^const firstView = .*$/m.exec(page);
      assert.ok(line, 'inbox.js decides the first tab');
      const firstView = require('node:vm').runInNewContext(`${line[0]}\nfirstView`);
      assert.equal(firstView(null, { waiting: 0, mine: 3 }, true), 'mine');
      assert.equal(firstView(null, { waiting: 2, mine: 3 }, true), 'waiting');
      assert.equal(firstView(null, { waiting: 0, mine: 0 }, false), 'waiting');
      assert.equal(firstView('waiting', { waiting: 0, mine: 3 }, true), 'waiting');
      assert.equal(firstView('mine', { waiting: 5, mine: 0 }, true), 'mine');
      const startAt = page.indexOf('start(async');
      const after = page.slice(page.indexOf('await summary();', startAt), page.indexOf('await load();', startAt));
      assert.match(after, /state\.view = firstView\(params\.get\('view'\), state\.counts, state\.counted\);\s*paintTabs\(\);/);
    });
    await check('decisions STU 35: a graduation check whose record has no curriculum shows the reason in a notice box, like credit transfer, instead of a bare line', () => {
      const page = read(root, 'public', 'js', 'pages', 'graduation.js');
      const own = page.slice(page.indexOf('async function loadOwn'));
      const fail = own.slice(own.indexOf('} catch (err) {'), own.indexOf('return;'));
      assert.match(fail, /err\.code === 'no_curriculum'/);
      assert.match(fail, /class: known \? 'gd-notice' : 'gd-notice gd-notice--bad', role: known \? 'status' : 'alert'/);
      assert.doesNotMatch(fail, /gd-note/);
      const css = read(root, 'public', 'css', 'pages', 'graduation.css');
      const transfer = read(root, 'public', 'css', 'pages', 'registry-ui.css');
      const look = (src, sel) => (new RegExp(`\\${sel} \\{([^}]*)\\}`).exec(src) || [])[1] || '';
      for (const prop of ['padding: 0.75rem 1rem', 'background: var(--c-info-bg)']) {
        assert.ok(look(transfer, '.rg-notice').includes(prop), prop);
        assert.ok(look(css, '.gd-notice').includes(prop), prop);
      }
    });
    await check('decisions STU 36 37 41: in roll call P/L/A/E marks the student and moves to the next one (the keyboard hint says so), "All present" and "Save" sit in a bar that stays at the bottom of the screen, and the full-screen QR shows how many have checked in', async () => {
      const en = JSON.parse(read(root, 'public', 'i18n', 'en.json'));
      const out = run(dir, `const en = ${JSON.stringify(JSON.stringify(en))};
        const counts = { present: 1, late: 0, absent: 0, excused: 0 };
        const session = { id: 'ats_1', status: 'open', mode: 'qr', date: '2026-12-11', startsAt: '2026-12-11T02:00:00Z', endsAt: '2026-12-11T02:30:00Z', counts };
        serve([
          [/\\/i18n\\/en\\.json/, () => JSON.parse(en)],
          [/\\/api\\/attendance\\/sessions\\/ats_1\\/code/, { url: '/attend?s=ats_1&t=x', code: '123456', now: '2026-12-11T02:01:00Z', expiresAt: '2026-12-11T02:01:15Z', counts: { present: 5, late: 2, absent: 0, excused: 1 } }],
          [/\\/api\\/attendance\\/sessions\\/ats_1/, { session, section: { courseCode: 'CS101', section: '01' }, readOnly: false, correctable: true,
            marks: [1, 2, 3].map((n) => ({ userId: 'u' + n, studentId: '6500000' + n, name: 'S' + n, status: null, version: 1 })) }],
          [/\\/api\\/attendance\\/sections\\/sec1/, { section: { id: 'sec1', courseCode: 'CS101', courseName: 'X', section: '01' }, sessions: [session], students: [], plan: { plannedSessions: 15, default: true }, total: 1, readOnly: false }],
        ]);
        const { initI18n, t } = await js('core/i18n.js');
        await initI18n('en', { enabled: ['en'], default: 'en', list: [{ code: 'en', native: 'English', short: 'EN', era: 'CE', locale: 'en-GB' }] });
        const { teachView } = await js('pages/attendance-teach.js');
        const box = new El('div');
        await teachView(box, 'sec1');
        const press = async (label) => { const b = walk(box).find((el) => el.tag === 'button' && textOf(el) === label); await Promise.all((b.listeners.click || []).map((f) => f({}))); await tick(); };
        globalThis.tick = () => new Promise((r) => setTimeout(r, 5));
        await press(t('attendance.openSession'));
        const rows = walk(box).filter((el) => el.className === 'att-roll__row');
        rows.forEach((r, i) => { r.nextElementSibling = rows[i + 1] || null; r.previousElementSibling = rows[i - 1] || null; });
        const key = (row, k) => row.listeners.keydown.forEach((f) => f({ key: k, preventDefault() {} }));
        key(rows[0], 'p');
        const afterFirst = rows.indexOf(globalThis.focused);
        const marked = walk(rows[0]).filter((b) => b.attrs && b.attrs['aria-checked'] === 'true').map((b) => b.attrs['data-status']);
        globalThis.focused = null;
        key(rows[2], 'a');
        const atLast = globalThis.focused;
        const bar = walk(box).find((el) => el.className === 'att-roll__bar');
        const inBar = bar ? walk(bar).filter((el) => el.tag === 'button').map((b) => [b.attrs.type, textOf(b)]) : [];
        await press(t('attendance.showQr'));
        await tick();
        const layer = document.body.children.find((el) => el.className === 'att-qr');
        const shown = layer ? walk(layer).filter((el) => el.className === 'att-qr__counts').map(textOf) : [];
        return { afterFirst, marked, atLast, inBar, shown, hint: t('attendance.keysHint') };`);
      assert.equal(out.afterFirst, 1, 'P moves to the next student');
      assert.deepEqual(out.marked, ['present']);
      assert.equal(out.atLast, null, 'the last student keeps focus');
      assert.deepEqual(out.inBar, [['button', en['attendance.allPresent']], ['submit', en['attendance.saveMarks']]]);
      assert.deepEqual(out.shown, ['5 present, 2 late, 0 absent, 1 excused']);
      assert.match(out.hint, /next student/);
      const th = JSON.parse(read(root, 'public', 'i18n', 'th.json'));
      assert.match(th['attendance.keysHint'], /คนถัดไป/);
      const css = read(root, 'public', 'css', 'pages', 'attendance.css');
      assert.match(css, /\.att-roll__bar \{ position: sticky; bottom: calc\(var\(--tabbar-h\) \+ env\(safe-area-inset-bottom\)\);/);
      assert.match(css, /\.att-roll__row \{ scroll-margin-block: 1rem 9rem; \}/);
    });

    await check('decisions STU 41: the QR code answer carries the session\'s live check-in counts', async () => {
      const { attendanceWorld } = require('./attendance');
      const w = await attendanceWorld(root);
      try {
        const s1 = await w.section('AT201', { students: ['student', 'student2'], teachers: ['teacher'] });
        const teacher = await w.user('teacher');
        const opened = (await w.x.open(teacher, s1.id, { mode: 'qr', minutes: 30, lateAfterMinutes: 10 })).session;
        const c = await w.x.code(teacher, opened.id);
        assert.deepEqual(c.counts, { present: 0, late: 0, absent: 0, excused: 0 });
        await w.x.checkIn(await w.user('student'), { sessionId: opened.id, token: c.token }, 'dev-a');
        assert.equal((await w.x.code(teacher, opened.id)).counts.present, 1);
        await w.x.cancel(teacher, opened.id);
      } finally {
        w.cleanup();
      }
    });
    await check('decisions STU 38: the section box of the academic integrity report suggests the sections the teacher teaches (from /api/academics/mine), so nobody has to type 2569-1|CS101|01 by hand', () => {
      const page = read(root, 'public', 'js', 'pages', 'integrity.js');
      const fn = page.slice(page.indexOf('async function reports'), page.indexOf('async function office'));
      assert.match(fn, /const taught = h\('datalist', \{ id: 'ig-sections' \}\);/);
      assert.match(fn, /const section = input\(\{ maxlength: '80', list: 'ig-sections', autocomplete: 'off' \}\);/);
      assert.match(fn, /field\(t\('integrity\.sectionId'\), section, t\('integrity\.sectionHint'\)\), taught,/);
      assert.match(fn, /api\('\/academics\/mine'\)\.then\(\(mine\) => \{\s*taught\.replaceChildren\(\.\.\.\(mine\.teaching \|\| \[\]\)\.map\(\(x\) => h\('option', \{ value: x\.id \}/);
      assert.match(fn, /\}\)\.catch\(\(\) => \{\}\);/);
      const api = read(root, 'server', 'api', 'academics.js');
      assert.match(api.slice(api.indexOf("'/api/academics/mine'")), /teaching: termId \? namesOnly\(await sectionRows\(teaching/);
    });
    await check('decisions STU 39: a grade row that was never saved and not touched shows no status (not "Saved"); a saved row still says saved and a typed row says not saved yet', () => {
      const out = run(dir, `const { createGrid } = await js('pages/grade-entry-grid.js');
        const scale = [{ letter: 'A', points: 4, min: 80, gpa: true }, { letter: 'F', points: 0, min: 0, gpa: true }];
        const sheet = { status: 'open', mode: 'letter', cutoffs: {}, components: [{ id: 'mid', name: { en: 'Mid' }, weight: 100, max: 100 }] };
        const e = (n, extra) => ({ userId: 'u' + n, studentId: '6400' + n, name: 'S' + n, enrollment: 'enrolled', scores: {}, total: null, proposed: null, letter: null, reason: '', version: 0, ...extra });
        const grid = createGrid({ sheet, scale, entries: [e(1), e(2, { version: 2 }), e(3, { scores: { mid: 90 }, total: 90, letter: 'A', proposed: 'A', version: 3 }), e(4, { enrollment: 'withdrawn' })] });
        const state = (row) => [row.cells.state.className, textOf(row.cells.state)];
        const before = grid.rows.map(state);
        const input = grid.rows[0].cells['score:mid'];
        input.value = '50';
        input.listeners.input.forEach((f) => f({}));
        return { before, typed: state(grid.rows[0]) };`);
      assert.deepEqual(out.before[0], ['gs-state', '']);
      for (const i of [1, 2, 3]) assert.deepEqual(out.before[i], ['gs-state gs-state--saved', 'gradestaff.state.saved'], String(i));
      assert.deepEqual(out.typed, ['gs-state gs-state--unsaved', 'gradestaff.state.unsaved']);
    });
    await check('decisions STU 40: the Open button in the teacher\'s section lists looks the same in grade entry, roll call and assignments (outline, small)', () => {
      const grade = read(root, 'public', 'js', 'pages', 'grade-entry.js');
      assert.match(grade, /const open = h\('a', \{ class: 'btn btn--outline btn--sm', href: `#sheet=/);
      const att = read(root, 'public', 'js', 'pages', 'attendance-teach.js');
      assert.match(att, /const btn = \(label, onClick, kind = 'btn--outline'\) => \{\s*const b = h\('button', \{ type: 'button', class: `btn \$\{kind\} btn--sm` \}/);
      assert.match(att, /btn\(t\('attendance\.openSection'\), \(\) => sectionPanel\(box, s\.sectionId\)\)/);
      const asg = read(root, 'public', 'js', 'pages', 'assignments-common.js');
      assert.match(asg, /export function btn\(label, onClick, kind = 'btn--outline'\)/);
      assert.match(read(root, 'public', 'js', 'pages', 'assignments-teach.js'), /btn\(t\('assignments\.openSection'\), \(\) => sectionPanel\(box, s\.sectionId\)\)/);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { decisionsStuChecks };
