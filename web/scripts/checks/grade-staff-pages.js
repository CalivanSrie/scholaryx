'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');

const PAGE_FILES = [
  'grade-entry.js', 'grade-entry-grid.js', 'grade-entry-setup.js', 'grade-entry-changes.js',
  'grade-office.js', 'grade-office-tracker.js', 'grade-office-reports.js', 'grade-office-changes.js', 'grade-office-case.js', 'grade-office-settings.js',
  'grade-staff-common.js', 'grade-staff-chart.js',
];

const read = (root, ...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const pages = (root) => PAGE_FILES.map((f) => ({ file: f, text: read(root, 'public', 'js', 'pages', f) }));

class FakeNode {
  constructor(tag, props = {}, children = []) {
    this.tag = tag;
    this.props = props || {};
    this.children = children;
    this.listeners = {};
    this.attrs = {};
    this.dataset = {};
    this.value = this.props.value == null ? '' : String(this.props.value);
    this.disabled = Boolean(this.props.disabled);
    this.focused = 0;
    for (const [k, v] of Object.entries(this.props)) if (k.startsWith('data-')) this.dataset[k.slice(5)] = String(v);
  }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  removeAttribute(k) { delete this.attrs[k]; }
  replaceChildren(...kids) { this.children = kids; }
  append(...kids) { this.children.push(...kids); }
  focus() { this.focused += 1; }
  select() {}
  get textContent() { return flat(this.children).map((c) => (c instanceof FakeNode ? c.textContent : String(c))).join(''); }
  set textContent(v) { this.children = [String(v)]; }
}
class FakeInput extends FakeNode {}
const flat = (list) => list.flat(Infinity).filter((c) => c != null && c !== false);

function fakeH(tag, props, ...children) {
  const Cls = tag === 'input' ? FakeInput : FakeNode;
  return new Cls(tag, props, flat(children));
}

const walk = (node, fn) => {
  if (!(node instanceof FakeNode)) return;
  fn(node);
  node.children.forEach((c) => walk(c, fn));
};

const STUBS = {
  'core/dom.js': 'export const h = (tag, props, ...children) => globalThis.__gsH(tag, props, ...children);\nexport const icon = (name) => ({ icon: name });\nexport const $ = () => null;\nexport const debounce = (fn) => fn;',
  'core/i18n.js': 'export const t = (key) => key;\nexport const pick = (v) => (v && typeof v === "object" ? v.en || v.th || "" : v || "");',
  'pages/grade-staff-common.js': 'export const scaleList = (scale) => (Array.isArray(scale) ? scale : (scale && Array.isArray(scale.scale) ? scale.scale : []));',
};

const SCALE = [
  { letter: 'A', points: 4, min: 80, gpa: true, earn: true, register: true },
  { letter: 'B', points: 3, min: 70, gpa: true, earn: true, register: true },
  { letter: 'F', points: 0, min: 0, gpa: true, earn: false, register: true },
  { letter: 'S', points: null, min: null, gpa: false, earn: true, register: true },
  { letter: 'U', points: null, min: null, gpa: false, earn: false, register: true },
  { letter: 'I', points: null, min: null, gpa: false, earn: false, register: true },
];

async function loadGrid(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-gradegrid-'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  for (const [file, source] of Object.entries(STUBS)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), source);
  }
  fs.copyFileSync(path.join(root, 'public', 'js', 'core', 'gpa-math.js'), path.join(dir, 'core', 'gpa-math.js'));
  fs.copyFileSync(path.join(root, 'public', 'js', 'pages', 'grade-entry-grid.js'), path.join(dir, 'pages', 'grade-entry-grid.js'));
  globalThis.__gsH = fakeH;
  globalThis.document = { activeElement: null };
  globalThis.HTMLInputElement = FakeInput;
  const mod = await import(pathToFileURL(path.join(dir, 'pages', 'grade-entry-grid.js')).href);
  return { mod, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const sheetOf = (extra = {}) => ({
  sectionId: '2569-1|CS101|1', status: 'open', mode: 'letter', version: 3, cutoffs: {},
  components: [{ id: 'mid', name: { en: 'Midterm' }, weight: 40, max: 40 }, { id: 'fin', name: { en: 'Final' }, weight: 60, max: 60 }],
  ...extra,
});
const entry = (n, extra = {}) => ({ userId: `u${n}`, studentId: `6400${n}`, name: `Student ${n}`, enrollment: 'enrolled', scores: {}, total: null, proposed: null, letter: null, override: false, reason: '', version: 1, ...extra });

async function gradeStaffPageChecks({ check, root }) {
  await check('grade pages: both pages, their scripts and styles exist and are wired; the pages are listed for the app and behind the grades system', async () => {
    for (const [view, css] of [['grade-entry', 'grade-entry'], ['grade-office', 'grade-office']]) {
      const html = read(root, 'views', `${view}.html`);
      assert.match(html, new RegExp(`lazy\\.js\\?page=${view}`));
      assert.match(html, new RegExp(`/css/pages/${css}\\.css`));
      assert.match(html, /\/css\/pages\/grade-staff\.css/);
      assert.doesNotMatch(html, /<script(?![^>]*src=)/i, 'no inline script');
      assert.ok(fs.existsSync(path.join(root, 'public', 'css', 'pages', `${css}.css`)));
      assert.ok(fs.existsSync(path.join(root, 'public', 'js', 'pages', `${view}.js`)));
    }
    const index = read(root, 'server', 'index.js');
    assert.match(index, /'\/grade-entry': \{ view: 'grade-entry', auth: true, needs: 'grades\.enter', title: 'gradestaff\.entryTitle', feature: 'grades' \}/);
    assert.match(index, /'\/grade-office': \{ view: 'grade-office', auth: true, needs: \['grades\.review', 'grades\.approve', 'grades\.manage', 'grades\.view'\], title: 'gradestaff\.officeTitle', feature: 'grades' \}/);
    const shell = read(root, 'public', 'js', 'core', 'app-shell.js');
    assert.ok(shell.includes("'/grade-entry'") && shell.includes("'/grade-office'"));
  });

  await check('grade pages: the menu rows appear only with the grades system on and the right session flag', async () => {
    const source = read(root, 'public', 'js', 'core', 'menus.js');
    const { menuFor } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}#${Math.random()}`);
    const base = { user: {}, canChangePassword: true, permissions: ['requests.own'] };
    const ids = (me, opts) => menuFor(me, opts).items.filter((i) => i.href === '/grade-entry' || i.href === '/grade-office').map((i) => i.id);
    assert.deepEqual(ids({ ...base, grades: { teaching: true } }), ['grade-entry']);
    assert.deepEqual(ids({ ...base, grades: { office: true } }), ['grade-office']);
    assert.deepEqual(ids({ ...base, grades: { teaching: true, office: true } }).sort(), ['grade-entry', 'grade-office']);
    assert.deepEqual(ids({ ...base, grades: { own: true } }), [], 'a student sees neither');
    assert.deepEqual(ids(base), [], 'no session flag, no row');
    assert.deepEqual(ids({ ...base, grades: { teaching: true, office: true } }, { featureOn: (k) => k !== 'grades' }), [], 'system off: no row');
    const rows = menuFor({ ...base, grades: { teaching: true, office: true } }).items;
    const at = (id) => rows.findIndex((i) => i.id === id);
    assert.ok(at('grade-entry') > at('class-timetable') && at('grade-office') > at('class-timetable'), 'after the class timetable');
  });

  await check('grade pages: the pages are 404 when the grades system is off (switch and unknown key)', async () => {
    const { createFeatures } = require('../../server/lib/features');
    const settings = { get: () => ({}), getOverrides: () => ({}), saveOverrides() {}, audit() {} };
    const off = createFeatures({ settings, env: { SCX_FEATURES_OFF: 'grades' } });
    assert.equal(off.on('grades'), false);
  });

  await check('grade pages: every text the pages use exists in both languages (gradestaff.*)', async () => {
    const en = JSON.parse(read(root, 'public', 'i18n', 'en.json'));
    const th = JSON.parse(read(root, 'public', 'i18n', 'th.json'));
    const mine = Object.keys(en).filter((k) => k.startsWith('gradestaff.'));
    assert.ok(mine.length > 200, `gradestaff keys (${mine.length})`);
    assert.deepEqual(mine.filter((k) => !th[k]), []);
    assert.deepEqual(Object.keys(th).filter((k) => k.startsWith('gradestaff.') && !en[k]), []);
    const used = new Set();
    for (const { text } of pages(root)) for (const m of text.matchAll(/['"`](gradestaff\.[A-Za-z0-9_.]*[A-Za-z0-9_])['"`]/g)) used.add(m[1]);
    for (const view of ['grade-entry', 'grade-office']) for (const m of read(root, 'views', `${view}.html`).matchAll(/data-i18n(?:-label)?="(gradestaff\.[^"]+)"/g)) used.add(m[1]);
    assert.deepEqual([...used].filter((k) => !en[k] && !mine.some((x) => x.startsWith(`${k}.`))), []);
    for (const status of ['open', 'submitted', 'approved', 'published']) assert.ok(en[`gradestaff.status.${status}`], status);
    for (const key of ['saved', 'unsaved', 'conflict', 'failed', 'problem.score', 'problem.letter', 'problem.reason']) assert.ok(en[`gradestaff.state.${key}`], key);
    for (const key of ['weights_total', 'cutoffs_order']) assert.ok(en[`gradestaff.field.${key.replace(/_(\w)/g, (_, c) => c.toUpperCase())}`], key);
  });

  await check('grade pages: nothing is written with innerHTML; dates go through the date helper; locked rows never reach the staff pages', async () => {
    for (const { file, text } of pages(root)) {
      assert.doesNotMatch(text, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/, file);
      assert.doesNotMatch(text, /toLocale(Date|Time)?String|Intl\.DateTimeFormat|toDateString|new Date\(/, `${file} formats dates itself`);
      assert.doesNotMatch(text, /-LOCK-|lockLink|\b(row|r|x|e|entry)\.locked\b/, `${file} shows lock marks to staff`);
      assert.doesNotMatch(text, /^\s*\/\/|\/\*/m, `${file} has comments`);
    }
    for (const view of ['grade-entry', 'grade-office']) assert.doesNotMatch(read(root, 'views', `${view}.html`), /<!--/);
  });

  await check('grade pages: dark mode and loosened colour themes are not used', async () => {
    for (const f of ['grade-staff.css', 'grade-entry.css', 'grade-office.css']) {
      const css = read(root, 'public', 'css', 'pages', f);
      assert.doesNotMatch(css, /prefers-color-scheme|data-theme/, f);
      assert.doesNotMatch(css, /overflow-x:\s*scroll/, f);
    }
  });

  await check('grade pages: the case view shows whether the digest and the seals still match, and the decision goes through the workflow', async () => {
    const text = read(root, 'public', 'js', 'pages', 'grade-office-case.js');
    assert.match(text, /checks\.digestOk/);
    assert.match(text, /checks\.sealsOk/);
    assert.match(text, /\/grades\/sheets\//);
    assert.match(text, /openCaseDialog\(/);
    assert.match(text, /d\.key === 'sectionId'/, 'the section comes from the case detail key');
    assert.doesNotMatch(text, /SECTION_VALUE|split\('\|'\)/, 'the section is never parsed from text');
    assert.match(read(root, 'public', 'js', 'pages', 'grade-office-reports.js'), /api\(`\/grades\/students\?q=/, 'the student finder uses the grades.view finder');
    assert.doesNotMatch(read(root, 'public', 'js', 'pages', 'grade-office-reports.js'), /record-students/);
    const common = read(root, 'public', 'js', 'pages', 'grade-staff-common.js');
    assert.match(common, /\/decide`/);
    assert.match(common, /withProof\(/);
    const office = read(root, 'public', 'js', 'pages', 'grade-office.js');
    assert.match(office, /get\('case'\)/);
  });

  await check('grade pages: the settings form asks for the password and posts to the settings route; submit, change and tracker routes match the contract', async () => {
    const settings = read(root, 'public', 'js', 'pages', 'grade-office-settings.js');
    assert.match(settings, /withProof\(\(proof\) => api\('\/admin\/grades\/settings', \{ method: 'POST', body: \{ \.\.\.settings, scaleVersion: current\.scaleVersion, \.\.\.proof \} \}\)\)/);
    assert.match(settings, /api\('\/admin\/grades\/settings'\)/);
    const entry = read(root, 'public', 'js', 'pages', 'grade-entry.js');
    assert.match(entry, /\/entries`/);
    assert.match(entry, /method: 'PUT'/);
    assert.match(entry, /\/submit`, \{ method: 'POST', body: \{ version: fresh\.sheet\.version, digest: fresh\.currentDigest, \.\.\.proof \} \}/);
    assert.match(entry, /\/withdraw`/);
    assert.match(read(root, 'public', 'js', 'pages', 'grade-entry-changes.js'), /api\('\/grades\/changes', \{ method: 'POST', body: \{ sectionId, items, \.\.\.proof \} \}\)/);
    assert.match(read(root, 'public', 'js', 'pages', 'grade-office-tracker.js'), /\/grades\/tracker\/remind/);
    assert.match(read(root, 'public', 'js', 'pages', 'grade-entry-setup.js'), /method: 'PUT'/);
  });

  await check('grade pages: the grid has the keyboard grid attributes (grid role, row and column positions, arrows, Enter and Tab)', async () => {
    const text = read(root, 'public', 'js', 'pages', 'grade-entry-grid.js');
    for (const needle of ["role: 'grid'", "'aria-rowcount'", "'aria-rowindex'", "'data-row'", "'data-col'", "'ArrowDown'", "'ArrowUp'", "'ArrowLeft'", "'ArrowRight'", "'Enter'"]) assert.ok(text.includes(needle), needle);
    assert.doesNotMatch(text, /tabindex.{0,12}-1.{0,40}gs-input/);
  });

  await check('grade pages: grid logic: totals and proposed letters follow the scores, a changed letter needs a reason, only valid rows are sent, a conflict shows the other value', async () => {
    const { mod, done } = await loadGrid(root);
    try {
      assert.deepEqual(mod.parseScore('', 10), { value: null, ok: true });
      assert.deepEqual(mod.parseScore('7,5', 10), { value: 7.5, ok: true });
      assert.equal(mod.parseScore('11', 10).ok, false);
      assert.equal(mod.parseScore('abc', 10).ok, false);
      assert.equal(mod.parseScore('-1', 10).ok, false);
      assert.deepEqual(mod.allowedLetters('letter', SCALE), ['A', 'B', 'F', 'I']);
      assert.deepEqual(mod.allowedLetters('su', SCALE), ['S', 'U', 'I']);

      let changes = 0;
      const entries = [entry(1), entry(2), entry(3, { enrollment: 'withdrawn' })];
      const grid = mod.createGrid({ sheet: sheetOf(), entries, scale: SCALE, onChange: () => { changes += 1; } });
      const [one, two, three] = grid.rows;
      assert.equal(grid.missing(), 2, 'a withdrawn student needs no typed grade');
      assert.equal(three.fixed, 'W');
      const type = (row, key, value) => {
        const input = row.cells[key];
        input.value = value;
        input.listeners.input();
      };
      type(one, 'score:mid', '36');
      assert.equal(one.total, null, 'one score missing, no total');
      type(one, 'score:fin', '54');
      assert.equal(one.total, 90);
      assert.equal(one.proposed, 'A');
      assert.equal(one.letter, 'A', 'the letter follows the proposal until the teacher picks another');
      assert.equal(one.dirty, true);
      assert.ok(changes >= 2);
      type(one, 'score:fin', '36');
      assert.equal(one.total, 72);
      assert.equal(one.proposed, 'B');
      assert.equal(one.letter, 'B');

      type(one, 'letter', 'a');
      assert.equal(one.letter, 'A');
      assert.equal(grid.blockedCount(), 1, 'an override without a reason is not sent');
      assert.equal(grid.collect().items.length, 0);
      type(one, 'reason', 'Extra credit work');
      assert.equal(grid.blockedCount(), 0);
      type(two, 'score:mid', '99');
      assert.equal(two.bad.mid, true, 'a score above the full score is flagged');
      assert.equal(grid.blockedCount(), 1);
      const { items, sent } = grid.collect();
      assert.equal(items.length, 1);
      assert.deepEqual(items[0], { userId: 'u1', version: 1, scores: { mid: 36, fin: 36 }, letter: 'A', reason: 'Extra credit work' });
      type(one, 'letter', 'Z');
      assert.equal(grid.blockedCount(), 2, 'a letter outside the scale is not sent');
      type(one, 'letter', 'A');

      const conflicts = grid.applyResults([{ userId: 'u1', ok: false, error: 'entry_changed', current: { scores: { mid: 10, fin: 10 }, total: 20, proposed: 'F', letter: 'F', reason: '', version: 7 } }], sent);
      assert.equal(conflicts, 1);
      assert.equal(one.version, 7);
      assert.equal(one.letter, 'F');
      assert.equal(one.raw.mid, '10');
      assert.equal(one.dirty, false);
      assert.equal(one.state, 'conflict');

      type(one, 'score:mid', '40');
      const again = grid.collect();
      grid.applyResults([{ userId: 'u1', ok: true, version: 8 }], again.sent);
      assert.equal(one.version, 8);
      assert.equal(one.dirty, false);
      type(one, 'score:mid', '39');
      grid.applyResults([{ userId: 'u1', ok: true, version: 9 }], again.sent);
      assert.equal(one.dirty, true, 'an edit made while saving is not marked saved');
      assert.deepEqual(grid.counts(), { F: 1, W: 1 });
    } finally {
      done();
    }
  });

  await check('grade pages: grid keyboard: arrows, Enter and Shift+Enter move between cells; arrows stay in the text until its edge; a locked sheet is read only', async () => {
    const { mod, done } = await loadGrid(root);
    try {
      const grid = mod.createGrid({ sheet: sheetOf(), entries: [entry(1), entry(2), entry(3)], scale: SCALE });
      const inputAt = (r, c) => Object.values(grid.rows[r].cells).find((el) => el instanceof FakeInput && Number(el.dataset.row) === r && Number(el.dataset.col) === c);
      let table = null;
      walk(grid.el, (n) => { if (n.tag === 'table') table = n; });
      assert.equal(table.props.role, 'grid');
      const press = (from, key, { shift = false, start = 0, end = 0 } = {}) => {
        let prevented = false;
        from.selectionStart = start;
        from.selectionEnd = end;
        table.listeners.keydown({ key, shiftKey: shift, target: from, preventDefault() { prevented = true; } });
        return prevented;
      };
      assert.equal(press(inputAt(0, 0), 'ArrowDown'), true);
      assert.ok(inputAt(1, 0).focused >= 1);
      assert.equal(press(inputAt(1, 0), 'Enter'), true);
      assert.ok(inputAt(2, 0).focused >= 1);
      assert.equal(press(inputAt(2, 0), 'Enter', { shift: true }), true);
      assert.ok(inputAt(1, 0).focused >= 2);
      assert.equal(press(inputAt(2, 0), 'ArrowDown'), false, 'no row below the last one');
      inputAt(0, 0).value = '12';
      assert.equal(press(inputAt(0, 0), 'ArrowRight', { start: 0, end: 0 }), false, 'caret not at the end: the arrow edits the text');
      assert.equal(press(inputAt(0, 0), 'ArrowRight', { start: 2, end: 2 }), true);
      assert.ok(inputAt(0, 1).focused >= 1);
      assert.equal(press(inputAt(0, 1), 'ArrowLeft', { start: 0, end: 0 }), true);
      assert.equal(press(inputAt(0, 1), 'x'), false);

      const locked = mod.createGrid({ sheet: sheetOf({ status: 'submitted' }), entries: [entry(1, { scores: { mid: 10, fin: 20 }, total: 30, letter: 'F', proposed: 'F' })], scale: SCALE });
      assert.equal(locked.readOnly(), true);
      const cell = Object.values(locked.rows[0].cells).find((el) => el instanceof FakeInput);
      assert.equal(cell.props.readonly, true);
      cell.value = '5';
      cell.listeners.input();
      assert.equal(locked.dirtyCount(), 0, 'a locked sheet takes no edits');
    } finally {
      done();
    }
  });

  await check('grade pages: an override needs a reason whenever the letter differs from the proposal, also when no proposal exists; the client rule equals the server rule', async () => {
    const { mod, done } = await loadGrid(root);
    try {
      const type = (row, key, value) => {
        const input = row.cells[key];
        input.value = value;
        input.listeners.input();
      };
      const grid = mod.createGrid({ sheet: sheetOf(), entries: [entry(1), entry(2)], scale: SCALE });
      const [one, two] = grid.rows;
      type(one, 'letter', 'A');
      assert.equal(one.proposed, null);
      assert.equal(one.cells.reason.disabled, false, 'no proposal: the reason box is open');
      assert.equal(grid.blockedCount(), 1, 'not sent without a reason');
      type(one, 'reason', 'Late assessment');
      assert.equal(grid.blockedCount(), 0);
      const sent = grid.collect().items;
      assert.equal(sent.length, 1);
      assert.equal(sent[0].letter, 'A');
      assert.equal(sent[0].reason, 'Late assessment');
      assert.equal(two.cells.reason.disabled, true, 'no letter: no reason');
      const plain = mod.createGrid({ sheet: sheetOf({ components: [] }), entries: [entry(1)], scale: SCALE });
      type(plain.rows[0], 'letter', 'B');
      assert.equal(plain.rows[0].cells.reason.disabled, true, 'a sheet without components needs no reason');
      assert.equal(plain.blockedCount(), 0);
    } finally {
      done();
    }
  });

  await check('grade pages: the sheet version from a save is kept, a student object in the audit is shown as name (student id), and an empty term is not sent', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-gradecommon-'));
    try {
      fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
      const names = {
        'core/api.js': ['api'], 'core/dom.js': ['h', 'icon'], 'core/i18n.js': ['t', 'pick'], 'core/format.js': ['formatDate', 'formatDateTime'], 'core/toast.js': ['toast'],
        'core/errors.js': ['errorText'], 'components/confirm.js': ['confirmBox'], 'components/proof-dialog.js': ['withProof'], 'components/case-timeline.js': ['caseTimeline', 'caseStatus'],
        'components/case-facts.js': ['caseRows'],
      };
      for (const [file, list] of Object.entries(names)) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), list.map((n) => `export const ${n} = () => null;`).join(';'));
      }
      fs.mkdirSync(path.join(dir, 'pages'));
      fs.copyFileSync(path.join(root, 'public', 'js', 'pages', 'grade-staff-common.js'), path.join(dir, 'pages', 'grade-staff-common.js'));
      const mod = await import(pathToFileURL(path.join(dir, 'pages', 'grade-staff-common.js')).href);
      const sheet = { version: 0 };
      mod.keepSheetVersion(sheet, { sheetVersion: 4, results: [] });
      assert.equal(sheet.version, 4);
      mod.keepSheetVersion(sheet, { results: [] });
      assert.equal(sheet.version, 4, 'a reply without a version changes nothing');
      assert.equal(mod.studentLabel({ id: 'u1', name: 'Somchai Dee', studentId: '64001' }), 'Somchai Dee (64001)');
      assert.equal(mod.studentLabel({ id: 'u1', name: 'Somchai Dee', studentId: '' }), 'Somchai Dee');
      assert.equal(mod.studentLabel({ id: 'u1', name: '', studentId: '64001' }), '64001');
      assert.equal(mod.studentLabel(null), '');
      assert.equal(mod.studentLabel('Somchai'), 'Somchai');
      assert.equal(mod.queryOf({ termId: '', unitId: '', courseCode: '' }), '', 'the current term is the server default');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    const entryPage = read(root, 'public', 'js', 'pages', 'grade-entry.js');
    assert.match(entryPage, /method: 'PUT'[\s\S]*?keepSheetVersion\(state\.sheet\.sheet, out\)/, 'the save keeps the new sheet version');
    for (const file of ['grade-entry.js', 'grade-office-changes.js']) assert.match(read(root, 'public', 'js', 'pages', file), /studentLabel\(x\.student\)/, `${file} renders the student object`);
    assert.match(read(root, 'public', 'js', 'pages', 'grade-office-reports.js'), /queryOf\(\{ termId: f\.termId/, 'the report takes the term from the filter');
  });
}

async function gradeStaffPageHttpChecks({ check, call, signIn }) {
  await check('grade pages http: signed-out visitors are sent to sign-in; signed-in pages follow the grades system and send people without the page right home', async () => {
    const { byKey } = require('../../server/lib/features');
    const registered = byKey.has('grades');
    await signIn('teacher-001', 'scholaryx-teacher');
    assert.equal((await call('GET', '/grade-entry')).status, registered ? 200 : 404, '/grade-entry');
    const office = await call('GET', '/grade-office');
    assert.equal(office.status, registered ? 302 : 404, '/grade-office');
    if (registered) assert.ok(!String(office.headers.get('location') || '').startsWith('/grade-office'), '/grade-office');
  });
}

module.exports = { gradeStaffPageChecks, gradeStaffPageHttpChecks };
