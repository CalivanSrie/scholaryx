'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { readPdf, extractText } = require('../lib/pdf-read');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');

const PAGE_FILES = ['grades.js', 'grades-terms.js', 'grades-trend.js', 'grades-whatif.js', 'grades-target.js'];
const ADMIN_PW = 'scholaryx-admin';

const DOM_STUB = `
export const $ = () => null;
export function h(tag, props = {}, ...children) {
  const node = { tag, props: props || {}, children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false), addEventListener() {} };
  node.append = (...more) => { node.children.push(...more.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false)); };
  return node;
}
`;
const I18N_STUB = `
export const t = (key, vars) => (vars ? key + JSON.stringify(vars) : key);
export const pick = (v) => (v && typeof v === 'object' ? v.en || v.th || '' : String(v ?? ''));
export const formatDate = (v) => String(v);
`;

const SCALE = [
  ...[['A', 4, 80], ['B+', 3.5, 75], ['B', 3, 70], ['C+', 2.5, 65], ['C', 2, 60], ['D+', 1.5, 55], ['D', 1, 50], ['F', 0, 0]]
    .map(([letter, points, min]) => ({ letter, name: { en: letter, th: letter }, points, min, gpa: true, earn: letter !== 'F', register: true })),
  { letter: 'S', name: { en: 'S', th: 'S' }, points: null, min: null, gpa: false, earn: true, register: true },
  { letter: 'U', name: { en: 'U', th: 'U' }, points: null, min: null, gpa: false, earn: false, register: true },
  { letter: 'I', name: { en: 'I', th: 'I' }, points: null, min: null, gpa: false, earn: false, register: true },
  { letter: 'W', name: { en: 'W', th: 'W' }, points: null, min: null, gpa: false, earn: false, register: true },
  { letter: 'AU', name: { en: 'AU', th: 'AU' }, points: null, min: null, gpa: false, earn: false, register: false },
];

const sum = (register, earn, ca, gp, gpa) => ({ register, earn, ca, gp, gpa });
const row = (gradeId, courseCode, credits, letter, extra = {}) => ({
  gradeId, courseCode, courseName: { en: `Course ${courseCode}`, th: `วิชา ${courseCode}` }, credits, creditPattern: '', letter, locked: false, status: 'published', repeat: 'counted', appeal: null, ...extra,
});

function viewFixture({ locked = false, leak = false } = {}) {
  const held = locked ? row('g6', 'CS102', 3, leak ? 'B' : null, { locked: true }) : row('g6', 'CS102', 3, 'B');
  return {
    terms: [
      {
        termId: '2568-1', name: { en: 'Semester 1/2025', th: 'ภาคการศึกษาที่ 1/2568' }, state: 'calculated',
        rows: [row('g1', 'CS101', 3, 'A'), row('g2', 'MA101', 3, 'B+'), row('g3', 'EN101', 1.5, 'F', { repeat: 'superseded' })],
        term: sum(7.5, 6, 7.5, 22.5, 3), cumulative: sum(7.5, 6, 7.5, 22.5, 3),
      },
      {
        termId: '2568-2', name: { en: 'Semester 2/2025', th: 'ภาคการศึกษาที่ 2/2568' }, state: 'calculated',
        rows: [row('g4', 'EN101', 1.5, 'C'), row('g5', 'PE101', 1, 'S'), held],
        term: locked ? sum(5.5, 2.5, 1.5, 3, 2) : sum(5.5, 5.5, 4.5, 12, 2.66),
        cumulative: locked ? sum(13, 8.5, 7.5, 25.5, 3.4) : sum(13, 11.5, 10.5, 34.5, 3.28),
      },
    ],
    overall: locked ? sum(13, 8.5, 7.5, 25.5, 3.4) : sum(13, 11.5, 10.5, 34.5, 3.28),
    scale: SCALE, decimals: 2, maxPoints: 4, asOf: '2026-05-30T03:00:00.000Z',
    lockLink: locked ? { href: '/evaluation', label: { en: 'Course evaluation', th: 'ประเมินการสอน' } } : null,
  };
}

const PLAN = {
  curriculumId: 'cur1', totalCredits: 130,
  remaining: [{ courseCode: 'CS201', name: { en: 'Data structures', th: 'โครงสร้างข้อมูล' }, credits: 3, categoryKey: 'core', required: true }],
  ungraded: [{ sectionId: 'sec-9', termId: '2569-1', courseCode: 'CS150', name: { en: 'Discrete maths', th: 'คณิตศาสตร์ไม่ต่อเนื่อง' }, credits: 3 }],
};

const near = (a, b, label) => assert.ok(Math.abs(Number(a) - Number(b)) < 1e-9, `${label}: ${a} ≠ ${b}`);
function sameSum(got, want, label) {
  assert.ok(got, `${label}: no figures`);
  for (const k of ['register', 'earn', 'ca', 'gp']) near(got[k], want[k], `${label}.${k}`);
  if (want.gpa === null) assert.equal(got.gpa, null, `${label}.gpa`);
  else near(got.gpa, want.gpa, `${label}.gpa`);
}

function textOf(node) {
  if (node === null || node === undefined) return '';
  if (typeof node !== 'object') return String(node);
  return (node.children || []).map(textOf).join(' ');
}

function findAll(node, test, out = []) {
  if (node && typeof node === 'object') {
    if (test(node)) out.push(node);
    for (const c of node.children || []) findAll(c, test, out);
  }
  return out;
}

async function loadPages(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-grade-student-'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  fs.mkdirSync(path.join(dir, 'core'));
  fs.mkdirSync(path.join(dir, 'pages'));
  fs.copyFileSync(path.join(root, 'public', 'js', 'core', 'gpa-math.js'), path.join(dir, 'core', 'gpa-math.js'));
  fs.writeFileSync(path.join(dir, 'core', 'dom.js'), DOM_STUB);
  fs.writeFileSync(path.join(dir, 'core', 'i18n.js'), I18N_STUB);
  for (const f of ['grades-terms.js', 'grades-whatif.js', 'grades-target.js']) fs.copyFileSync(path.join(root, 'public', 'js', 'pages', f), path.join(dir, 'pages', f));
  const url = (f) => pathToFileURL(path.join(dir, f)).href;
  return {
    gm: await import(url('core/gpa-math.js')),
    terms: await import(url('pages/grades-terms.js')),
    whatif: await import(url('pages/grades-whatif.js')),
    target: await import(url('pages/grades-target.js')),
    done: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

function useStudentViews(root, views, calls) {
  const transcriptFile = path.join(root, 'server', 'lib', 'grades', 'transcript.js');
  const summaryFile = path.join(root, 'server', 'lib', 'grades', 'summary.js');
  const stub = async (ctx, viewer, student) => {
    calls.push({ viewer: viewer && viewer.id, student: student && student.id });
    const v = views.get(student.id);
    return v ? JSON.parse(JSON.stringify(v)) : { terms: [], overall: sum(0, 0, 0, 0, null), scale: SCALE, decimals: 2, maxPoints: 4, asOf: null, lockLink: null };
  };
  if (fs.existsSync(summaryFile)) {
    const real = require(summaryFile);
    const saved = real.studentView;
    real.studentView = stub;
    return () => { real.studentView = saved; };
  }
  const virtual = path.join(path.dirname(transcriptFile), 'summary.check-stand-in.js');
  const resolve = Module._resolveFilename;
  Module._resolveFilename = function (request, parent, ...rest) {
    if (request === './summary' && parent && parent.filename === transcriptFile) return virtual;
    return resolve.call(this, request, parent, ...rest);
  };
  require.cache[virtual] = { id: virtual, filename: virtual, loaded: true, exports: { studentView: stub }, children: [], paths: [] };
  return () => {
    Module._resolveFilename = resolve;
    delete require.cache[virtual];
  };
}

function loadRoutes(root) {
  const features = require(path.join(root, 'server', 'lib', 'features'));
  const apiFile = path.join(root, 'server', 'api', 'grades-transcript.js');
  const real = features.validSpec;
  delete require.cache[apiFile];
  if (!real('grades')) features.validSpec = (spec) => spec === 'grades' || real(spec);
  try {
    return require(apiFile);
  } finally {
    features.validSpec = real;
    delete require.cache[apiFile];
  }
}

async function unitChecks({ check, root }) {
  const pages = await loadPages(root);
  const { gm, terms, whatif, target } = pages;
  const pageText = PAGE_FILES.map((f) => fs.readFileSync(path.join(root, 'public', 'js', 'pages', f), 'utf8'));
  try {
    await check(`grade page: the client numbers (the real gpa-math) give the server figures for every term and cumulatively; a held result counts only in C.Register`, () => {
      for (const locked of [false, true]) {
        const view = viewFixture({ locked });
        const list = gm.cumulative(whatif.termOrder(view, null), whatif.simulationRows(view, null, {}), { repeat: 'latest', decimals: 2, scale: SCALE });
        view.terms.forEach((term, i) => {
          sameSum(list[i].term, term.term, `${locked ? 'locked' : 'open'} ${term.termId} term`);
          sameSum(list[i].cumulative, term.cumulative, `${locked ? 'locked' : 'open'} ${term.termId} cumulative`);
        });
        sameSum(whatif.simulate(view, null, {}), view.overall, `${locked ? 'locked' : 'open'} overall`);
      }
      assert.equal(gm.truncate(3.456, 2), 3.45, 'truncated, never rounded');
    });

    await check('grade page: what-if treats a held result as ungraded, adds this term and the curriculum, and never sends anything', () => {
      const view = viewFixture({ locked: true });
      const list = whatif.candidates(view, PLAN);
      assert.deepEqual(list.map((c) => c.group), ['locked', 'ungraded', 'remaining']);
      sameSum(whatif.simulate(view, PLAN, { 'locked:g6': 'A' }), sum(13, 11.5, 10.5, 37.5, 3.57), 'held result tried as A');
      sameSum(whatif.simulate(view, PLAN, { 'locked:g6': 'A', 'section:sec-9': 'B', 'course:CS201': 'S' }), sum(19, 17.5, 13.5, 46.5, 3.44), 'plus this term and the curriculum');
      sameSum(whatif.simulate(view, PLAN, { 'section:sec-9': 'F' }), sum(16, 8.5, 10.5, 25.5, 2.42), 'an F counts in CA but not C.Earn');
      assert.deepEqual(whatif.choosable(SCALE).map((s) => s.letter), ['A', 'B+', 'B', 'C+', 'C', 'D+', 'D', 'F', 'S', 'U']);
      for (const [i, file] of PAGE_FILES.entries()) {
        if (file === 'grades.js') continue;
        assert.ok(!/\bapi\(|fetch\(|XMLHttpRequest|sendBeacon|WebSocket|core\/api\.js|localStorage|sessionStorage/.test(pageText[i]), `${file} sends or keeps nothing`);
      }
    });

    await check('grade page: an applied appeal shows as accepted, an open window shows the button with its end date, and the what-if follows the repeat rule and does not double a course', () => {
      const box = { replaceChildren(...kids) { this.kids = kids; } };
      const future = new Date(Date.now() + 5 * 86400000).toISOString();
      const view = viewFixture();
      view.terms[1].rows[0].appeal = { canAppeal: true, until: future };
      view.terms[1].rows[1].appeal = { id: 'ap1', status: 'applied', note: 'Raised to B' };
      view.terms[0].rows[0].appeal = { id: 'ap2', status: 'pending' };
      let asked = null;
      terms.renderTerms(box, view, { onAppeal: (r) => { asked = r.courseCode; } });
      const cells = findAll({ children: box.kids }, (n) => n.tag === 'td' && n.props.class === 'gp-appeal');
      const text = cells.map(textOf);
      assert.ok(text.some((x) => x.includes('gradepage.appeal.status.accepted')), 'applied is shown as accepted');
      assert.ok(!text.some((x) => x.includes('gradepage.appeal.status.applied')));
      assert.equal(text.filter((x) => x.includes('gradepage.appeal.status.pending')).length, 1, 'only the pending appeal is pending');
      const open = cells.find((c) => textOf(c).includes('gradepage.appeal.ask'));
      assert.ok(open, 'the appeal button shows while the window is open');
      assert.ok(textOf(open).includes(future), 'the end date is shown');
      findAll(open, (n) => n.tag === 'button')[0].props.onclick();
      assert.equal(asked, 'EN101');

      const held = viewFixture({ locked: true });
      const plan = { ...PLAN, remaining: [...PLAN.remaining, { courseCode: 'CS102', name: { en: 'Held course', th: 'วิชา' }, credits: 3 }, { courseCode: 'CS150', name: { en: 'Discrete', th: 'ไม่ต่อเนื่อง' }, credits: 3 }] };
      const list = whatif.candidates(held, plan);
      assert.deepEqual(list.filter((c) => c.group === 'remaining').map((c) => c.courseCode), ['CS201'], 'a course already held or ungraded is not also remaining');
      assert.equal(target.defaultRemaining(held, plan), 9, 'its credits are counted once');

      const again = viewFixture();
      again.terms[0].rows[2] = row('g3', 'EN101', 1.5, 'F', { repeat: 'counted' });
      const latest = whatif.simulate({ ...again, repeat: 'latest' }, null, {});
      const all = whatif.simulate({ ...again, repeat: 'all' }, null, {});
      assert.notEqual(latest.ca, all.ca, 'the repeat rule from the server changes the figures');
      assert.equal(whatif.simulate(again, null, {}).ca, latest.ca, 'latest when the server sends none');
    });

    await check('grade page: target GPAX rounds the needed average up, says when it cannot be reached with the highest possible GPAX, and when it is already reachable', () => {
      const view = { ...viewFixture(), overall: sum(60, 60, 60, 180, 3) };
      const needed = target.targetFor(view, 30, 3.2);
      near(needed.needed, 3.6, 'needed');
      assert.equal(needed.state, 'possible');
      near(target.targetFor({ ...view, overall: sum(3, 3, 3, 10, 3.33) }, 3, 3.5).needed, 3.67, 'rounded up, not truncated');
      const no = target.targetFor(view, 30, 3.9);
      assert.equal(no.state, 'impossible');
      near(no.maxPossible, 3.33, 'max possible');
      assert.equal(target.targetFor(view, 30, 2).state, 'already');
      assert.equal(target.defaultRemaining(viewFixture({ locked: true }), PLAN), 9, 'held, ungraded and curriculum credits');
    });

    await check('grade page: each term shows its courses, -LOCK- for a held result (never its letter), and both THIS SEMESTER and CUMULATIVE TO THIS SEMESTER figures', () => {
      const box = { replaceChildren(...kids) { this.kids = kids; } };
      terms.renderTerms(box, viewFixture({ locked: true, leak: true }));
      assert.equal(box.kids.length, 2);
      for (const card of box.kids) {
        const sums = findAll(card, (n) => n.tag === 'table' && n.props.class === 'gp-sum');
        assert.equal(sums.length, 1);
        const text = textOf(sums[0]);
        assert.ok(text.includes('gradepage.sum.thisSemester') && text.includes('gradepage.sum.cumulative'));
        for (const k of ['C.Register', 'C.Earn', 'CA', 'GP', 'GPA']) assert.ok(text.includes(k), k);
      }
      const heldRow = findAll(box.kids[1], (n) => n.tag === 'tr' && /gp-row--locked/.test(n.props.class || ''))[0];
      assert.ok(heldRow, 'the held row is marked');
      const cells = heldRow.children.map(textOf);
      assert.ok(cells.includes('-LOCK-'));
      assert.ok(!cells.some((c) => /^B\b/.test(c.trim())), 'the letter of a held result is never shown');
      assert.ok(textOf(box.kids[1]).includes('3.40'), 'cumulative GPA shown truncated');
      assert.ok(textOf(box.kids[0]).includes('(F)'), 'a replaced attempt is shown in brackets');
    });

    await check('grade page: no innerHTML, every gradepage word in both languages, page and menu rows behind the grades system', () => {
      const own = [...pageText, fs.readFileSync(path.join(root, 'views', 'grades.html'), 'utf8')];
      for (const text of own) assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(text));
      const en = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'en.json'), 'utf8'));
      const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));
      const used = new Set(own.join('\n').match(/gradepage\.[A-Za-z0-9_.]+[A-Za-z0-9_]/g));
      for (const k of ['register', 'earn', 'ca', 'gp', 'gpa']) used.add(`gradepage.sum.${k}`);
      for (const k of ['pending', 'accepted', 'rejected', 'withdrawn']) used.add(`gradepage.appeal.status.${k}`);
      for (const k of ['locked', 'ungraded', 'remaining']) used.add(`gradepage.whatif.group.${k}`);
      for (const key of used) {
        if (!(key in en) && Object.keys(en).some((k) => k.startsWith(`${key}.`))) continue;
        assert.ok(typeof en[key] === 'string' && en[key], `en ${key}`);
        assert.ok(typeof th[key] === 'string' && th[key], `th ${key}`);
      }
      const index = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
      assert.match(index, /'\/grades': \{ view: 'grades', auth: true, students: true, title: 'gradepage\.pageTitle', feature: 'grades' \}/);
      const menus = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'menus.js'), 'utf8');
      assert.match(menus, /id: 'grades', href: '\/grades'.*feature: 'grades', show: \(can, me\) => Boolean\(me\.grades && me\.grades\.own\)/);
      assert.match(fs.readFileSync(path.join(root, 'public', 'js', 'core', 'app-shell.js'), 'utf8'), /'\/grades'/);
      assert.match(fs.readFileSync(path.join(root, 'server', 'router.js'), 'utf8'), /require\('\.\/api\/grades-transcript'\)/);
    });
  } finally {
    pages.done();
  }

  const docgen = require(path.join(root, 'server', 'lib', 'docgen'));
  const transcript = require(path.join(root, 'server', 'lib', 'grades', 'transcript'));
  const { createDb } = require(path.join(root, 'server', 'db'));
  const vault = require(path.join(root, 'server', 'lib', 'vault'));
  vault.initVault({ secret: () => 'grade-student-check-key', setSecret() {} });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-grade-student-db-'));
  const views = new Map();
  const calls = [];
  const restore = useStudentViews(root, views, calls);
  try {
    const realDb = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: SAMPLE_SEED } }, { root });
    const student = await realDb.findUserByLogin('64000001');
    const other = { id: 'u-other', name: 'Other', role: 'student', active: true };
    const staff = { id: 'u-viewer', name: 'Viewer', role: 'staff', active: true };
    const access = {
      can: (u, perm) => perm === 'grades.view' && u && u.id === staff.id,
      is: { student: (u) => Boolean(u) && u.role === 'student' },
    };
    let gradesOn = true;
    const features = { on: (k) => k !== 'grades' || gradesOn };
    const engine = docgen.createDocgen({ db: realDb, access, settings: { get: () => ({}) }, branding: { institution: { name: 'Example University', nameLocal: 'มหาวิทยาลัยตัวอย่าง' } }, features });
    const official = await engine.getTemplate(transcript.OFFICIAL);
    const unofficial = await engine.getTemplate(transcript.UNOFFICIAL);

    await check('transcript: the sources read grades for the student and for holders of grades.view over them; anyone else gets 403 docgen_grades_hidden; always through studentView as the student', async () => {
      views.set(student.id, viewFixture());
      calls.length = 0;
      await engine.checkSources({ template: official, subject: student, lang: 'en', fields: {}, viewer: student });
      await engine.checkSources({ template: official, subject: student, lang: 'en', fields: {}, viewer: staff });
      assert.ok(calls.length >= 2 && calls.every((c) => c.viewer === student.id && c.student === student.id), 'locks always applied: the subject is the viewer');
      for (const viewer of [other, null, { ...staff, active: false }]) {
        await assert.rejects(engine.checkSources({ template: unofficial, subject: student, lang: 'en', fields: {}, viewer }), (e) => e.status === 403 && e.code === 'docgen_grades_hidden');
      }
    });

    await check('transcript: per term a heading row, course rows, THIS SEMESTER and CUMULATIVE rows; a held result prints -LOCK- and never its letter', () => {
      const rows = transcript.tableRows(viewFixture({ locked: true, leak: true }), 'en');
      assert.equal(rows.length, 2 * 3 + 6);
      assert.deepEqual(rows[0], ['', 'Semester 1/2025', '', '']);
      const held = rows.find((r) => r[0] === 'CS102');
      assert.equal(held[3], '-LOCK-');
      assert.ok(rows.some((r) => r[0] === 'EN101' && r[3] === '(F)'));
      const last = rows.slice(-2);
      assert.match(last[0][1], /^THIS SEMESTER: C\.Register 5\.5 · C\.Earn 2\.5 · CA 1\.5 · GP 3\.00$/);
      assert.match(last[1][1], /^CUMULATIVE TO THIS SEMESTER: C\.Register 13 · C\.Earn 8\.5 · CA 7\.5 · GP 25\.50$/);
      assert.equal(last[1][3], 'GPA 3.40');
      assert.ok(transcript.tableRows(viewFixture(), 'th')[1][1].startsWith('วิชา'));
    });

    await check('transcript: the unofficial PDF says UNOFFICIAL, has no check code and no QR, shows -LOCK-, and its GPAX leaves the held result out', async () => {
      views.set(student.id, viewFixture({ locked: true, leak: true }));
      for (const lang of ['en', 'th']) {
        const pdf = await engine.renderUnissued({ templateKey: transcript.UNOFFICIAL, subject: student, lang, viewer: student });
        const parsed = readPdf(pdf);
        const text = extractText(parsed).flat().join(' ');
        const flat = text.replace(/\s+/g, '');
        assert.ok(flat.includes('-LOCK-'), `${lang}: -LOCK-`);
        assert.ok(flat.includes(lang === 'en' ? 'UNOFFICIALTRANSCRIPT' : 'ฉบับไม่เป็นทางการ'), `${lang}: heading`);
        assert.ok(flat.includes('3.40'), `${lang}: GPAX without the held result`);
        assert.ok(!docgen.CODE.test(text) && !/[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}/.test(text), `${lang}: no check code`);
        assert.ok(!/verify/i.test(text), `${lang}: no link to /verify`);
      }
      assert.equal(await realDb.listIssuedDocuments({ subjectUserId: student.id, limit: 5 }).then((l) => l.length), 0, 'nothing is issued or kept');
    });

    await check('transcript: the official transcript refuses while a result is held (409 grades_locked); both transcript templates are gone while the grades system is off', async () => {
      views.set(student.id, viewFixture({ locked: true }));
      await assert.rejects(engine.checkSources({ template: official, subject: student, lang: 'en', fields: {}, viewer: student }), (e) => e.status === 409 && e.code === 'grades_locked');
      await engine.checkSources({ template: unofficial, subject: student, lang: 'en', fields: {}, viewer: student });
      views.set(student.id, viewFixture());
      await engine.checkSources({ template: official, subject: student, lang: 'en', fields: {}, viewer: student });
      const preview = await engine.previewRender(official, 'en');
      assert.ok(extractText(readPdf(preview.pdf)).flat().join('').includes('SAMPLE101'), 'the preview uses sample rows, never a real student');
      gradesOn = false;
      assert.equal(await engine.getTemplate(transcript.OFFICIAL), null);
      assert.ok(!(await engine.listTemplates()).some((t) => t.key.startsWith('transcript_')));
      assert.ok(!engine.sources().some((s) => s.name.startsWith('grades.')));
      gradesOn = true;
      assert.ok((await engine.listTemplates()).some((t) => t.key === transcript.OFFICIAL));
    });

    await check('transcript routes: students only; no results → 409 no_grades; a held result → 409 grades_locked; one waiting request → 409 transcript_pending; the password is asked last; the request carries ids only', async () => {
      const { hashPassword } = require(path.join(root, 'server', 'lib', 'password'));
      const passwordHash = await hashPassword('Grade-student-check-2569');
      const routes = new Map();
      const audits = [];
      const gradeViews = [];
      let openCases = [];
      const started = [];
      const db = Object.assign(Object.create(Object.getPrototypeOf(realDb)), realDb, {
        addGradeView: async (v) => { gradeViews.push(v); return v; },
        listCases: async (q) => openCases.filter((c) => c.subjectUserId === q.subjectUserId),
        findUserById: async (id) => {
          const found = await realDb.findUserById(id);
          return found && found.id === student.id ? { ...found, passwordHash } : found;
        },
      });
      const ctx = {
        db, access, features: { on: () => true }, config: {}, mail: null,
        settings: { get: () => ({ site: { publicUrl: 'https://grades.example.edu' } }), audit: (e) => audits.push(e) },
        auth: { listSessions: () => [] },
        workflow: { ready: () => true, start: async (c) => { started.push(c); return { id: 'wf_check_1', reference: 'TR-0001', ...c }; } },
      };
      ctx.docgen = docgen.createDocgen({ db, access, settings: ctx.settings, features: ctx.features });
      loadRoutes(root).register((method, pattern, handler, opts) => routes.set(`${method} ${pattern}`, { handler, opts }), ctx);
      const pdfRoute = routes.get('GET /api/grades/me/transcript.pdf');
      const askRoute = routes.get('POST /api/grades/me/transcript/request');
      assert.ok(pdfRoute && askRoute, 'both routes');
      assert.equal(pdfRoute.opts.feature, 'grades');
      assert.equal(askRoute.opts.feature, 'grades');
      const me = { ...student, passwordHash };
      const res = () => ({ statusCode: 200, headers: null, body: null, writeHead(s, h) { this.statusCode = s; this.headers = h; }, end(b) { this.body = b; } });
      const getPdf = (user, lang = 'en') => {
        const r = res();
        return pdfRoute.handler({ req: { headers: {} }, res: r, user, query: new URLSearchParams({ lang }) }).then(() => r);
      };
      const ask = (user, body) => askRoute.handler({ req: { headers: {}, socket: {} }, res: res(), user, body });

      await assert.rejects(getPdf({ id: 'u-demo-staff', role: 'staff' }), (e) => e.status === 403 && e.code === 'not_allowed');
      await assert.rejects(ask({ id: 'u-demo-staff', role: 'staff' }, {}), (e) => e.status === 403);
      views.delete(student.id);
      await assert.rejects(getPdf(me), (e) => e.status === 409 && e.code === 'no_grades');
      await assert.rejects(ask(me, {}), (e) => e.status === 409 && e.code === 'no_grades');
      views.set(student.id, viewFixture({ locked: true }));
      await assert.rejects(ask(me, { lang: 'en', password: 'Grade-student-check-2569' }), (e) => e.status === 409 && e.code === 'grades_locked');
      const r = await getPdf(me, 'th');
      assert.equal(r.statusCode, 200);
      assert.equal(r.headers['Content-Type'], 'application/pdf');
      assert.match(r.headers['Cache-Control'], /no-store/);
      assert.ok(Buffer.isBuffer(r.body) && r.body.subarray(0, 5).toString() === '%PDF-');
      assert.deepEqual(gradeViews.map((v) => [v.studentId, v.viewerId, v.what]), [[student.id, student.id, 'transcript']]);
      views.set(student.id, viewFixture());
      openCases = [{ id: 'wf_old', type: 'docgen.certificate', status: 'pending', subjectUserId: student.id, payload: { templateKey: 'student_status' } }];
      await assert.rejects(ask(me, { lang: 'en' }), (e) => e.status === 403 && e.code === 'proof_needed', 'another kind of document does not block it; the password comes last');
      openCases.push({ id: 'wf_tr', type: 'docgen.certificate', status: 'pending', subjectUserId: student.id, payload: { templateKey: transcript.OFFICIAL } });
      await assert.rejects(ask(me, { lang: 'en', password: 'Grade-student-check-2569' }), (e) => e.status === 409 && e.code === 'transcript_pending');
      openCases = [];
      await assert.rejects(ask(me, { lang: 'en', extra: 1, password: 'Grade-student-check-2569' }), (e) => e.status === 400);
      const out = await ask(me, { lang: 'en', password: 'Grade-student-check-2569' });
      assert.deepEqual(out, { pending: { caseId: 'wf_check_1', reference: 'TR-0001' } });
      assert.equal(started.length, 1);
      assert.equal(started[0].payload.templateKey, transcript.OFFICIAL);
      assert.equal(started[0].subjectUserId, student.id);
      assert.equal(started[0].payload.origin, 'https://grades.example.edu');
      const payload = JSON.stringify(started[0]).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z?/g, '').replace(/[A-Za-z0-9_+/=-]{12,}/g, '');
      for (const secret of ['3.28', '34.5', '"A"', 'B+', 'CS101']) assert.ok(!payload.includes(secret), `no grade figure in the case (${secret})`);
      assert.deepEqual(audits.map((a) => a.action), ['grade_transcript_requested']);
      assert.ok(!/\d\.\d\d/.test(audits[0].name), 'the history names ids only');
      for (let i = 0; i < 9; i += 1) await getPdf(me).catch((e) => { if (e.status !== 429) throw e; });
      await assert.rejects(getPdf(me), (e) => e.status === 429, 'ten unofficial PDFs an hour');
    });
  } finally {
    restore();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function serverChecks({ check, root }) {
  const port = await testPort(process.env.SCX_GRADE_STUDENT_PORT, 'SCX_GRADE_STUDENT_PORT');
  const base = `http://127.0.0.1:${port}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-grade-student-server-'));
  const privateDir = path.join(tmp, 'private');
  useSampleConfig(privateDir);
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: path.join(tmp, 'db.json'), SCX_SEED_FILE: SAMPLE_SEED,
      SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'),
      SCX_SITE_DIR: path.join(tmp, 'site'), SCX_TWO_FACTOR_ROLES: '', SCX_PUBLIC_URL: base, SCX_SMTP_URL: '', SCX_BACKUP_DIR: path.join(tmp, 'backups'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  const jars = {};
  async function call(as, method, url, body) {
    const res = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(jars[as] ? { Cookie: jars[as] } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const line of res.headers.getSetCookie()) if (line.startsWith('scx_sid=')) jars[as] = line.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json().catch(() => null) : null };
  }
  const signIn = async (as, identifier, password) => {
    const r = await call(as, 'POST', '/api/auth/login', { identifier, password });
    assert.equal(r.status, 200, `${identifier}: ${JSON.stringify(r.data)}`);
  };
  try {
    await waitForServer(server, port, () => log);
    await signIn('admin', 'admin', ADMIN_PW);
    await signIn('student', '64000001', 'scholaryx-demo');
    await check('grade page (server): a student opens /grades; without results the transcript routes answer 409 no_grades with no-store; staff get 403; grades off → page, routes and templates are 404 or gone, on again → back', async () => {
      assert.equal((await call('student', 'GET', '/grades')).status, 200);
      const pdf = await call('student', 'GET', '/api/grades/me/transcript.pdf?lang=en');
      assert.equal(pdf.status, 409);
      assert.equal(pdf.data.error, 'no_grades');
      assert.match(pdf.headers.get('cache-control') || '', /no-store/);
      assert.equal((await call('student', 'POST', '/api/grades/me/transcript/request', { lang: 'en' })).data.error, 'no_grades');
      assert.equal((await call('admin', 'GET', '/api/grades/me/transcript.pdf')).status, 403);
      assert.ok((await call('admin', 'GET', '/api/admin/docgen/templates')).data.templates.some((t) => t.key === 'transcript_official'));
      const flip = async (on) => assert.equal((await call('admin', 'POST', '/api/admin/features', { changes: { grades: on }, password: ADMIN_PW })).status, 200);
      await flip(false);
      try {
        assert.equal((await call('student', 'GET', '/grades')).status, 404);
        assert.equal((await call('student', 'GET', '/api/grades/me/transcript.pdf')).status, 404);
        assert.equal((await call('student', 'POST', '/api/grades/me/transcript/request', {})).status, 404);
        assert.ok(!(await call('admin', 'GET', '/api/admin/docgen/templates')).data.templates.some((t) => t.key.startsWith('transcript_')));
      } finally {
        await flip(true);
      }
      assert.equal((await call('student', 'GET', '/grades')).status, 200);
    });
  } finally {
    server.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function gradeStudentChecks({ check, root }) {
  await unitChecks({ check, root });
  const { validSpec } = require(path.join(root, 'server', 'lib', 'features'));
  if (validSpec('grades')) await serverChecks({ check, root });
  else console.log('grade-student: the server checks wait for the grades system (G-A)');
}

module.exports = { gradeStudentChecks };
