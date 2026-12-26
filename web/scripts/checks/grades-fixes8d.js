'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');


class Node {
  constructor(tag, props = {}, children = []) {
    this.tag = tag;
    this.props = props || {};
    this.children = children;
    this.listeners = {};
    this.value = this.props.value == null ? '' : String(this.props.value);
    this.checked = Boolean(this.props.checked);
    this.disabled = Boolean(this.props.disabled);
    this.hidden = Boolean(this.props.hidden);
  }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  replaceChildren(...kids) { this.children = kids; }
  append(...kids) { this.children.push(...kids); }
  remove() {}
  focus() {}
  get textContent() { return ''; }
  set textContent(v) { this.text = String(v); }
}
const flat = (list) => list.flat(Infinity).filter((c) => c != null && c !== false);
const walk = (node, fn) => {
  if (!(node instanceof Node)) return;
  fn(node);
  node.children.forEach((c) => walk(c, fn));
};

async function loadSettingsPage(root, api) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-gradeset-'));
  const stubs = {
    'package.json': '{"type":"module"}',
    'core/api.js': 'export const api = (...a) => globalThis.__gsApi(...a);',
    'core/dom.js': 'export const h = (tag, props, ...children) => globalThis.__gsH(tag, props, ...children);\nexport const icon = (name) => ({ icon: name });',
    'core/i18n.js': 'export const t = (key) => key;\nexport const langLabel = (s) => s;',
    'core/toast.js': 'export const toast = () => {};',
    'components/states.js': 'export const skeletons = () => [];\nexport const errorState = () => null;',
    'components/proof-dialog.js': 'export const withProof = (fn) => fn({});',
    'components/table-cards.js': 'export const cardTable = (table) => table;',
    'pages/grade-staff-common.js': 'export const gradeError = (e) => String(e && e.code);\nexport const busy = () => {};\nexport const field = (id, label, input) => input;',
  };
  for (const [file, source] of Object.entries(stubs)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), source);
  }
  fs.copyFileSync(path.join(root, 'public', 'js', 'pages', 'grade-office-settings.js'), path.join(dir, 'pages', 'grade-office-settings.js'));
  globalThis.__gsH = (tag, props, ...children) => new Node(tag, props, flat(children));
  globalThis.__gsApi = api;
  const mod = await import(pathToFileURL(path.join(dir, 'pages', 'grade-office-settings.js')).href);
  return { mod, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

async function gradeFix8dChecks({ check, root }) {
  const { gradeWorld } = require('./grades-flow');
  const w = await gradeWorld(root);
  const { db, grades: g, engine, ids, user, section } = w;
  const S = require('../../server/lib/grades/scale');
  const prove = async () => {};
  const fill = async (s, letters, who = 'teacher') => {
    const t = await user(who);
    const v = await g.view(t, s.id);
    const items = Object.entries(letters).map(([k, letter]) => ({ userId: ids[k] || k, version: (v.entries.find((e) => e.userId === (ids[k] || k)) || { version: 0 }).version, letter }));
    return g.saveEntries(t, s.id, { sheetVersion: v.sheet.version, items });
  };
  const submit = async (s, who = 'teacher') => {
    const t = await user(who);
    const v = await g.view(t, s.id);
    return g.submit(t, s.id, { version: v.sheet.version, digest: v.currentDigest }, { prove });
  };
  const decide = async (who, caseId, action = 'approve', note = '') => {
    const c = await db.getCase(caseId);
    return engine.decide(caseId, await user(who), { action, version: c.version, note }, { prove });
  };
  const imported = (id, userId, termId, courseCode, letter = 'C') => ({
    id, userId, termId, sectionId: null, courseCode, courseName: { en: 'x', th: 'x' }, credits: 3, creditPattern: '', letter, points: 2, gpa: true, earn: true, register: true,
    scaleVersion: 1, source: 'import', status: 'current', version: 1, publishedAt: new Date().toISOString(), publishedBy: 'check', caseId: null,
  });
  const person = async (sid, roles, home) => {
    const id = (await db.createUser({ studentId: sid, email: `${sid}@example.org`, name: sid, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: home, roles })).id;
    await require('../lib/grant-keeper').confirmHolders(db);
    await w.access.reload(db);
    return id;
  };

  try {
    await check('grades fixes8 D5: an approved sheet that cannot publish because a student already has a grade for the course is not marked done; it fails, is reported once by the job, and publishes on retry after the clash is cleared', async () => {
      const s = await section('GR114');
      const [dup] = (await db.createGrades([imported('gr_fix8d_dup', ids.student, s.termId, s.courseCode)])).created;
      await fill(s, { student: 'A', student2: 'B' });
      const { caseId } = await submit(s);
      await decide('head', caseId);
      await decide('registrar', caseId);
      assert.equal((await db.getGradeSheet(s.id)).status, 'approved');
      const state = engine.effectOf(await db.getCase(caseId));
      assert.notEqual(state.state, 'done', 'the effect is not marked done');
      const before = w.audits.filter((a) => a.action === 'grade_sheet_publish_failed').length;
      const r1 = await g.releaseDue();
      const r2 = await g.releaseDue();
      assert.equal(r1.published + r2.published, 0);
      assert.equal(w.audits.filter((a) => a.action === 'grade_sheet_publish_failed').length - before, 1, 'reported once');
      await db.updateGrade(dup.id, { status: 'void' }, { expectedVersion: dup.version });
      const after = await engine.runEffect(await db.getCase(caseId), { force: true });
      assert.equal(after.state, 'done');
      assert.equal((await db.getGradeSheet(s.id)).status, 'published');
      assert.equal((await db.listGrades({ sectionId: s.id })).length, 2);
    });

    await check('grades fixes8 D14: approving an earlier-results import reads each course once, writes grades and their audit rows together, and a retry after a failed close neither loses nor repeats audit rows', async () => {
      const registrar = await user('registrar');
      const rows = [
        { userId: ids.student, termId: '2566-2', courseCode: 'GR110', credits: 3, letter: 'B' },
        { userId: ids.student2, termId: '2566-2', courseCode: 'GR110', credits: 3, letter: 'A' },
        { userId: ids.student, termId: '2566-2', courseCode: 'GR111', credits: 3, letter: 'A' },
        { userId: ids.student2, termId: '2566-2', courseCode: 'GR111', credits: 3, letter: 'C' },
      ];
      const change = await g.startImport(registrar, rows, { unitId: w.units.fac.id });
      const getCourse = db.getCourse;
      const updateChange = db.updateGradeChange;
      let reads = 0;
      let fails = 1;
      db.getCourse = async (...a) => {
        reads += 1;
        return getCourse.apply(db, a);
      };
      db.updateGradeChange = async (...a) => {
        if (a[1] && a[1].status === 'applied' && fails > 0) {
          fails -= 1;
          throw new Error('connection lost');
        }
        return updateChange.apply(db, a);
      };
      try {
        await decide('registrar2', change.caseId);
        assert.equal((await db.getGradeChange(change.id)).status, 'pending');
        assert.equal(engine.effectOf(await db.getCase(change.caseId)).state, 'failed');
        await engine.runEffect(await db.getCase(change.caseId), { force: true });
      } finally {
        db.getCourse = getCourse;
        db.updateGradeChange = updateChange;
      }
      assert.ok(reads <= 4, `courses read once per course and try, got ${reads}`);
      assert.equal((await db.getGradeChange(change.id)).status, 'applied');
      assert.equal((await db.listGrades({ termId: '2566-2' })).length, 4);
      const audit = (await db.listGradeAudit({ limit: 1000 })).filter((a) => a.caseId === change.caseId && a.what === 'grade');
      assert.equal(audit.length, 4, 'one audit row per imported grade');
    });

    await check('grades fixes8 D15: the student search asks the database for students in the searcher\'s units only with a small limit, and the distribution report loads sections without one read per section', async () => {
      const listUsers = db.listUsers;
      const getSection = db.getSection;
      const asked = [];
      let sectionReads = 0;
      db.listUsers = async (q = {}) => {
        asked.push(q);
        return listUsers.call(db, q);
      };
      db.getSection = async (...a) => {
        sectionReads += 1;
        return getSection.apply(db, a);
      };
      try {
        const head = await user('head');
        const found = await g.findStudents(head, new URLSearchParams({ q: 'Grade Student' }));
        const names = found.students.map((s) => s.id);
        assert.ok(names.includes(ids.student) && names.includes(ids.student2), 'students of the department are found');
        assert.ok(!names.includes(ids.student3), 'a student of another department is not');
        assert.ok(asked.length && asked.every((q) => q.limit <= 100), `small limit: ${JSON.stringify(asked.map((q) => q.limit))}`);
        assert.ok(asked.every((q) => Array.isArray(q.orgUnitIds) && q.orgUnitIds.includes(w.units.dept.id) && !q.orgUnitIds.includes(w.units.dept2.id)), 'scoped to the searcher\'s units');
        const scoped = await listUsers.call(db, { orgUnitIds: [w.units.dept2.id], roleId: 'student', limit: 50 });
        assert.deepEqual(scoped.map((u) => u.id), [ids.student3]);
        sectionReads = 0;
        const report = await g.distribution(await user('registrar'), new URLSearchParams({ termId: '2567-1' }));
        assert.ok(report.sections.length >= 1, 'the term has published sections');
        assert.ok(report.sections.every((x) => x.courseCode && x.section), 'each row names its course and section');
        assert.equal(sectionReads, 0, 'no read per section');
      } finally {
        db.listUsers = listUsers;
        db.getSection = getSection;
      }
    });

    await check('grades fixes8 D12: the sheet of a published section tells the change dialog each student\'s current grade and the letters a change may use today', async () => {
      const s = await section('GR113', { termId: '2567-3' });
      await fill(s, { student: 'C', student2: 'D' });
      const { caseId } = await submit(s);
      await decide('head', caseId);
      await decide('registrar', caseId);
      const mine = (await db.listGrades({ sectionId: s.id })).find((x) => x.userId === ids.student);
      await db.updateGrade(mine.id, { letter: 'B' }, { expectedVersion: mine.version });
      const v = await g.view(await user('teacher'), s.id);
      const e = v.entries.find((x) => x.userId === ids.student);
      assert.equal(e.letter, 'C', 'the frozen sheet entry stays');
      assert.equal(e.currentLetter, 'B', 'the current published grade is given');
      assert.deepEqual([...v.changeLetters].sort(), [...S.typable(S.settingsOf(w.settings).scale, 'letter')].sort());
      const src = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'grade-entry-changes.js'), 'utf8');
      assert.ok(/currentLetter/.test(src) && /changeLetters/.test(src), 'the dialog uses the current grade and letters');
    });

    await check('grades fixes8 D13: the settings form keeps an existing non-GPA letter savable, sends no points or minimum for it, and the server accepts what it sends', async () => {
      const base = S.settingsOf(w.settings);
      const scale = [...base.scale, { letter: 'TR', name: { en: 'Transfer', th: 'โอน' }, points: null, min: null, gpa: false, earn: true, register: true }];
      const current = { ...base, scale };
      let sent = null;
      const { mod, done } = await loadSettingsPage(root, async (url, opts) => {
        if (opts && opts.method === 'POST') {
          sent = opts.body;
          return { settings: current };
        }
        return { settings: current };
      });
      try {
        const box = new Node('div');
        const view = mod.setUpSettings(box);
        await view.load();
        const form = box.children[0];
        let save = null;
        let tr = null;
        walk(form, (n) => {
          if (n.tag === 'button' && n.props.type === 'submit') save = n;
          if (n.tag === 'input' && n.props.class && n.props.class.includes('gs-input--letter') && n.value === 'TR') tr = n;
        });
        assert.ok(save && tr);
        assert.equal(save.disabled, false, 'an existing non-GPA letter does not block saving');
        await form.listeners.submit({ preventDefault() {} });
        assert.ok(sent, 'the form was sent');
        const row = sent.scale.find((e) => e.letter === 'TR');
        assert.equal(row.points, null);
        assert.equal(row.min, null);
        const { password, code, scaleVersion, ...given } = sent;
        const next = S.readSettings(given, { current: base });
        assert.ok(next.scale.some((e) => e.letter === 'TR' && e.gpa === false));
      } finally {
        done();
      }
    });

    await check('grades fixes8 D20: when only rights outside the protected list are added at start, the in-memory roles are reloaded at once', async () => {
      const { grantRoles } = require('../../server/lib/grades/migrate');
      const role = (await db.listRoles()).find((r) => r.id === 'teacher');
      const have = role.permissions.filter((k) => k !== 'grades.enter');
      await db.updateRole('teacher', { permissions: have, grandfathered: [] });
      await w.access.reload(db);
      const t = await user('teacher');
      assert.equal(w.access.can(t, 'grades.enter'), false);
      const changed = await grantRoles({ db, access: w.access, settings: w.settings }, [{ role: (await db.listRoles()).find((r) => r.id === 'teacher'), have, missing: ['grades.enter'] }]);
      assert.ok(changed.length);
      assert.equal(w.access.can(await user('teacher'), 'grades.enter'), true, 'teachers hold grades.enter without a restart');
    });

    await check('grades fixes8 D23: the session tells the office page whether the settings tab can be used (whole-university grades.manage only)', async () => {
      const top = await person('grfix8d-top', [{ roleId: 'registrar', scopeUnitId: w.units.top.id }], w.units.top.id);
      assert.equal((await g.session(await user('registrar'))).settings, false, 'a faculty registrar gets no settings tab');
      assert.equal((await g.session(await user(top))).settings, true, 'a whole-university registrar does');
      const src = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'grade-office.js'), 'utf8');
      assert.ok(src.includes('me.grades.settings') && src.includes("can('grades.manage') && settings"), 'the tab follows the session flag');
    });
  } finally {
    fs.rmSync(w.tmp, { recursive: true, force: true });
  }
}

module.exports = { gradeFix8dChecks };
