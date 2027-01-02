'use strict';

const { registerType } = require('../imports');
const AR = require('../academics/rules');
const S = require('./scale');
const { gradesOf } = require('./summary');

const FEATURE = 'grades';
const EXPORT_MAX = 20000;
const PAGE = 1000;
const norm = (s) => String(s == null ? '' : s).normalize('NFC').replace(/\s+/g, ' ').trim();
const serviceOf = (ctx) => require('../approvals').flowFor(ctx.db).grades;
function gradesOn(ctx) {
  try {
    return serviceOf(ctx).on();
  } catch {
    return false;
  }
}

const SECTION_COL = { key: 'section_id', required: true, type: 'text', max: 80, name: { en: 'Section ID', th: 'รหัสกลุ่มเรียน' }, help: { en: 'The section as term|course|section, for example 2569-1|CS101|01.', th: 'กลุ่มเรียนแบบ ภาค|รายวิชา|กลุ่ม เช่น 2569-1|CS101|01' }, example: '2569-1|CS101|01' };
const STUDENT_COL = { key: 'student_id', required: true, type: 'text', max: 32, name: { en: 'Student ID', th: 'รหัสนักศึกษา' }, help: { en: 'The student\'s account number.', th: 'รหัสบัญชีของนักศึกษา' }, example: '64000001' };

async function studentOf(ctx, raw) {
  const key = norm(raw).toLowerCase();
  if (!key) return null;
  ctx.state.students = ctx.state.students || new Map();
  if (!ctx.state.students.has(key)) {
    const u = await ctx.db.findUserByLogin(norm(raw));
    ctx.state.students.set(key, u && norm(u.studentId).toLowerCase() === key ? u : null);
  }
  return ctx.state.students.get(key);
}

async function sectionState(ctx, rawId) {
  const id = norm(rawId);
  ctx.state.sections = ctx.state.sections || new Map();
  if (!ctx.state.sections.has(id)) {
    const svc = serviceOf(ctx);
    const section = id.length <= 80 ? await ctx.db.getSection(id) : null;
    if (!section) ctx.state.sections.set(id, null);
    else {
      const sheet = await ctx.db.getGradeSheet(section.id);
      const roster = await svc.rosterOf(section);
      const entries = new Map((await ctx.db.listGradeEntries(section.id)).map((e) => [e.userId, e]));
      ctx.state.sections.set(id, { section, sheet: sheet || svc.blankSheet(section), roster, entries, enter: await svc.rights.canEnter(ctx.user, section) });
    }
  }
  return ctx.state.sections.get(id);
}

async function rowBase(typed, ctx) {
  const st = await sectionState(ctx, typed.section_id);
  if (!st) return { errors: [{ column: 'section_id', code: 'unknown_reference' }] };
  if (!st.enter) return { errors: [{ column: 'section_id', code: 'out_of_scope' }] };
  if (st.sheet.status !== 'open') return { errors: [{ column: 'section_id', code: 'sheet_locked' }] };
  const student = await studentOf(ctx, typed.student_id);
  const enr = student ? st.roster.get(student.id) : null;
  if (!student || !enr) return { errors: [{ column: 'student_id', code: 'unknown_reference' }] };
  if (enr.status !== 'enrolled') return { errors: [{ column: 'student_id', code: 'letter_not_allowed' }] };
  const entry = st.entries.get(student.id);
  return { st, student, entryVersion: entry ? entry.version : 0, sheetVersion: st.sheet.version };
}

async function staleRows(items, ctx) {
  const out = [];
  const sheets = new Map();
  const entries = new Map();
  for (const { line, value } of items) {
    if (!sheets.has(value.sectionId)) {
      sheets.set(value.sectionId, await ctx.db.getGradeSheet(value.sectionId));
      entries.set(value.sectionId, new Map((await ctx.db.listGradeEntries(value.sectionId)).map((e) => [e.userId, e.version])));
    }
    const sheet = sheets.get(value.sectionId);
    const version = entries.get(value.sectionId).get(value.userId) || 0;
    if ((sheet ? sheet.version : 0) !== value.sheetVersion || (sheet && sheet.status !== 'open') || version !== value.entryVersion) out.push({ line, column: 'student_id', code: 'entry_changed' });
  }
  return out;
}

function duplicates(items, keyOf, column) {
  const seen = new Set();
  const out = [];
  for (const { line, value } of items) {
    const key = keyOf(value);
    if (seen.has(key)) out.push({ line, column, code: 'duplicate_in_file' });
    seen.add(key);
  }
  return out;
}

async function commitEntries(items, ctx, build) {
  const svc = serviceOf(ctx);
  const bySection = new Map();
  for (const { line, value } of items) {
    if (!bySection.has(value.sectionId)) bySection.set(value.sectionId, []);
    bySection.get(value.sectionId).push({ line, value });
  }
  const out = { created: 0, updated: 0, errors: [] };
  const scale = svc.config().scale;
  for (const [sectionId, rows] of bySection) {
    const section = await svc.sectionOr404(sectionId);
    await svc.serial(`sheet:${section.id}`, async () => {
      const refuse = (list, column, code) => {
        for (const r of list) out.errors.push({ line: r.line, column, code });
      };
      if (!(await svc.rights.canEnter(ctx.user, section))) return refuse(rows, 'section_id', 'out_of_scope');
      let sheet = await ctx.db.getGradeSheet(section.id);
      if (sheet && sheet.status !== 'open') return refuse(rows, 'section_id', 'sheet_locked');
      const version = sheet ? sheet.version : 0;
      refuse(rows.filter((r) => r.value.sheetVersion !== version), 'student_id', 'entry_changed');
      const fresh = rows.filter((r) => r.value.sheetVersion === version);
      if (!fresh.length) return undefined;
      if (!sheet) sheet = await svc.createSheet(section, ctx.user);
      const byUser = new Map();
      for (const r of fresh) {
        if (!byUser.has(r.value.userId)) byUser.set(r.value.userId, { lines: [], item: { userId: r.value.userId, version: r.value.entryVersion } });
        const got = byUser.get(r.value.userId);
        got.lines.push(r.line);
        build(got.item, r.value);
      }
      let results;
      try {
        results = await svc.writeEntries(ctx.user, section, sheet, scale, [...byUser.values()].map((x) => x.item));
      } catch (err) {
        if (!err || !err.status) throw err;
        for (const x of byUser.values()) for (const line of x.lines) out.errors.push({ line, column: 'student_id', code: err.code });
        return undefined;
      }
      for (const r of results) {
        const x = byUser.get(r.userId);
        if (r.ok) {
          if (r.version === 1) out.created += 1;
          else out.updated += 1;
        } else for (const line of x.lines) out.errors.push({ line, column: 'student_id', code: 'entry_changed' });
      }
      return undefined;
    });
  }
  return out;
}

registerType('grade-scores', {
  feature: FEATURE,
  enabled: gradesOn,
  permission: 'grades.enter',
  name: { en: 'Scores', th: 'คะแนน' },
  maxRows: 20000,
  hiddenIds: ['section_id'],
  ownOnly: true,
  columns: [
    SECTION_COL,
    STUDENT_COL,
    { key: 'component', required: true, type: 'text', max: 20, name: { en: 'Score part', th: 'ส่วนของคะแนน' }, help: { en: 'The id of the score part on the grade sheet, for example midterm.', th: 'รหัสส่วนของคะแนนในใบส่งเกรด เช่น midterm' }, example: 'midterm' },
    { key: 'score', type: 'number', name: { en: 'Score', th: 'คะแนน' }, help: { en: 'From 0 to the full score of the part. Empty clears it.', th: 'ตั้งแต่ 0 ถึงคะแนนเต็มของส่วนนั้น ว่าง = ลบคะแนน' }, example: '25' },
  ],
  async parseRow(typed, ctx) {
    const base = await rowBase(typed, ctx);
    if (base.errors) return base;
    const comp = base.st.sheet.components.find((c) => c.id === norm(typed.component));
    if (!comp) return { errors: [{ column: 'component', code: 'unknown_reference' }] };
    const score = typed.score === null || typed.score === undefined ? null : Number(typed.score);
    if (score !== null && (!Number.isFinite(score) || score < 0 || score > comp.max || Math.abs(Math.round(score * 100) - score * 100) > 1e-7)) return { errors: [{ column: 'score', code: 'invalid' }] };
    return { value: { sectionId: base.st.section.id, userId: base.student.id, componentId: comp.id, score, entryVersion: base.entryVersion, sheetVersion: base.sheetVersion } };
  },
  async checkAll(items, ctx) {
    return [...duplicates(items, (v) => `${v.sectionId}|${v.userId}|${v.componentId}`, 'component'), ...await staleRows(items, ctx)];
  },
  summarize: (values) => ({ create: 0, update: values.length }),
  commit: (items, ctx) => commitEntries(items, ctx, (item, v) => {
    item.scores = { ...(item.scores || {}), [v.componentId]: v.score };
  }),
  async exportRows(ctx, query) {
    const svc = serviceOf(ctx);
    const sectionId = norm(query && typeof query.get === 'function' ? query.get('sectionId') : '');
    const section = sectionId ? await ctx.db.getSection(sectionId) : null;
    if (!section || !(await svc.rights.canEnter(ctx.user, section))) return [];
    const sheet = await ctx.db.getGradeSheet(section.id);
    if (!sheet) return [];
    const rows = [];
    const users = await svc.namesOf((await ctx.db.listGradeEntries(section.id)).map((e) => e.userId));
    for (const e of await ctx.db.listGradeEntries(section.id)) {
      const u = users.get(e.userId);
      for (const c of sheet.components) rows.push({ section_id: section.id, student_id: u ? u.studentId : '', component: c.id, score: e.scores && e.scores[c.id] !== undefined && e.scores[c.id] !== null ? e.scores[c.id] : '' });
    }
    return rows;
  },
});

registerType('grade-letters', {
  feature: FEATURE,
  enabled: gradesOn,
  permission: 'grades.enter',
  name: { en: 'Grades of a section', th: 'เกรดของกลุ่มเรียน' },
  maxRows: 20000,
  hiddenIds: ['section_id'],
  ownOnly: true,
  columns: [
    SECTION_COL,
    STUDENT_COL,
    { key: 'letter', required: true, type: 'text', max: 4, name: { en: 'Grade', th: 'เกรด' }, help: { en: 'A grade of the grade scale, for example B+.', th: 'เกรดตามเกณฑ์ เช่น B+' }, example: 'B+' },
    { key: 'reason', type: 'text', max: 300, name: { en: 'Reason', th: 'เหตุผล' }, help: { en: 'Needed when the grade differs from the one the scores give.', th: 'ต้องกรอกเมื่อเกรดต่างจากเกรดที่คำนวณจากคะแนน' }, example: '' },
  ],
  async parseRow(typed, ctx) {
    const base = await rowBase(typed, ctx);
    if (base.errors) return base;
    const svc = serviceOf(ctx);
    const scale = svc.config().scale;
    const letter = norm(typed.letter).toUpperCase();
    if (!S.typable(scale, base.st.sheet.mode).has(letter)) return { errors: [{ column: 'letter', code: 'letter_not_allowed' }] };
    const reason = norm(typed.reason);
    const entry = base.st.entries.get(base.student.id);
    if (base.st.sheet.components.length && entry && entry.proposed !== letter && !reason) return { errors: [{ column: 'reason', code: 'reason_required' }] };
    if (base.st.sheet.components.length && !entry && !reason) return { errors: [{ column: 'reason', code: 'reason_required' }] };
    return { value: { sectionId: base.st.section.id, userId: base.student.id, letter, reason, entryVersion: base.entryVersion, sheetVersion: base.sheetVersion } };
  },
  async checkAll(items, ctx) {
    return [...duplicates(items, (v) => `${v.sectionId}|${v.userId}`, 'student_id'), ...await staleRows(items, ctx)];
  },
  summarize: (values) => ({ create: 0, update: values.length }),
  commit: (items, ctx) => commitEntries(items, ctx, (item, v) => {
    item.letter = v.letter;
    if (v.reason) item.reason = v.reason;
  }),
  async exportRows(ctx, query) {
    const svc = serviceOf(ctx);
    const sectionId = norm(query && typeof query.get === 'function' ? query.get('sectionId') : '');
    const section = sectionId ? await ctx.db.getSection(sectionId) : null;
    if (!section || !(await svc.rights.canEnter(ctx.user, section))) return [];
    const list = await ctx.db.listGradeEntries(section.id);
    const users = await svc.namesOf(list.map((e) => e.userId));
    return list.filter((e) => e.letter).map((e) => ({ section_id: section.id, student_id: (users.get(e.userId) || {}).studentId || '', letter: e.letter, reason: e.reason || '' }));
  },
});

registerType('grades-history', {
  feature: FEATURE,
  enabled: gradesOn,
  permission: 'grades.manage',
  name: { en: 'Earlier results', th: 'ผลการเรียนเดิม' },
  maxRows: 5000,
  hiddenIds: ['student_id'],
  columns: [
    STUDENT_COL,
    { key: 'term_id', required: true, type: 'text', max: 13, name: { en: 'Term', th: 'ภาคเรียน' }, help: { en: 'Year and term code, for example 2566-1.', th: 'ปีและรหัสภาค เช่น 2566-1' }, example: '2566-1' },
    { key: 'course_code', required: true, type: 'text', max: 20, name: { en: 'Course code', th: 'รหัสวิชา' }, help: { en: 'Capital letters, digits and -.', th: 'อักษรอังกฤษตัวใหญ่ ตัวเลข และ -' }, example: 'CS101' },
    { key: 'credits', required: true, type: 'number', name: { en: 'Credits', th: 'หน่วยกิต' }, help: { en: 'From 0 to 30, one decimal at most.', th: 'ตั้งแต่ 0 ถึง 30 ทศนิยมไม่เกิน 1 ตำแหน่ง' }, example: '3' },
    { key: 'letter', required: true, type: 'text', max: 4, name: { en: 'Grade', th: 'เกรด' }, help: { en: 'A grade of the grade scale.', th: 'เกรดตามเกณฑ์' }, example: 'A' },
  ],
  async prepare(ctx) {
    ctx.state.existing = new Map();
  },
  async parseRow(typed, ctx) {
    const svc = serviceOf(ctx);
    const student = await studentOf(ctx, typed.student_id);
    if (!student || !ctx.access.is.student(student)) return { errors: [{ column: 'student_id', code: 'unknown_reference' }] };
    if (student.id === ctx.user.id) return { errors: [{ column: 'student_id', code: 'own_request' }] };
    if (!ctx.access.can(ctx.user, 'grades.manage', student)) return { errors: [{ column: 'student_id', code: 'out_of_scope' }] };
    const termId = norm(typed.term_id);
    if (!AR.TERM_ID.test(termId)) return { errors: [{ column: 'term_id', code: 'invalid' }] };
    const courseCode = norm(typed.course_code).toUpperCase();
    if (!AR.COURSE_CODE.test(courseCode)) return { errors: [{ column: 'course_code', code: 'invalid' }] };
    const credits = Number(typed.credits);
    if (!Number.isFinite(credits) || credits < 0 || credits > 30 || Math.abs(Math.round(credits * 10) - credits * 10) > 1e-7) return { errors: [{ column: 'credits', code: 'invalid' }] };
    const letter = norm(typed.letter).toUpperCase();
    if (!S.entryOf(svc.config().scale, letter)) return { errors: [{ column: 'letter', code: 'letter_not_allowed' }] };
    if (!ctx.state.existing.has(student.id)) ctx.state.existing.set(student.id, new Set((await gradesOf(ctx.db, student.id)).map((g) => `${g.termId}|${g.courseCode}`)));
    if (ctx.state.existing.get(student.id).has(`${termId}|${courseCode}`)) return { errors: [{ column: 'course_code', code: 'duplicate' }] };
    return { value: { userId: student.id, termId, courseCode, credits, letter, unitId: student.orgUnitId || null } };
  },
  checkAll(items) {
    return duplicates(items, (v) => `${v.userId}|${v.termId}|${v.courseCode}`, 'course_code');
  },
  summarize: (values) => ({ create: values.length, update: 0 }),
  async commit(items, ctx) {
    const svc = serviceOf(ctx);
    const errors = [];
    const students = new Map();
    const users = await svc.namesOf([...new Set(items.map(({ value }) => value.userId))]);
    const held = new Map();
    const heldBy = async (userId) => {
      if (!held.has(userId)) held.set(userId, new Set((await gradesOf(ctx.db, userId)).map((g) => `${g.termId}|${g.courseCode}`)));
      return held.get(userId);
    };
    for (const { line, value } of items) {
      const u = users.get(value.userId);
      if (!u || !ctx.access.is.student(u)) errors.push({ line, column: 'student_id', code: 'unknown_reference' });
      else if (u.id === ctx.user.id) errors.push({ line, column: 'student_id', code: 'own_request' });
      else if (!svc.rights.can(ctx.user, 'grades.manage', u)) errors.push({ line, column: 'student_id', code: 'out_of_scope' });
      else if ((await heldBy(u.id)).has(`${value.termId}|${value.courseCode}`)) errors.push({ line, column: 'course_code', code: 'duplicate' });
      else students.set(u.id, u);
    }
    if (errors.length) throw svc.fail(409, 'import_has_errors', errors.slice(0, 200));
    const rows = items.map(({ value }) => ({ userId: value.userId, termId: value.termId, courseCode: value.courseCode, credits: value.credits, letter: value.letter }));
    const tree = ctx.access.tree();
    let common = null;
    for (const u of students.values()) {
      const chain = tree.ancestors(u.orgUnitId && tree.byId.has(u.orgUnitId) ? u.orgUnitId : tree.rootId);
      common = common ? common.filter((id) => chain.includes(id)) : chain;
    }
    const unitId = (common && common[0]) || tree.rootId;
    const scopes = ctx.access.scopesHeld(ctx.user, 'grades.manage').filter((s) => s !== null);
    if (!scopes.some((s) => s === tree.rootId || tree.covers(s, unitId))) throw svc.fail(403, 'forbidden');
    const change = await svc.startImport(ctx.user, rows, { unitId });
    return { created: 0, updated: 0, pending: rows.length, caseId: change.caseId };
  },
  exportRows: () => [],
});

registerType('grades-published', {
  feature: FEATURE,
  enabled: gradesOn,
  permission: 'grades.view',
  name: { en: 'Published grades', th: 'เกรดที่ประกาศแล้ว' },
  maxRows: 1,
  columns: [
    STUDENT_COL,
    { key: 'term_id', type: 'text', max: 13, name: { en: 'Term', th: 'ภาคเรียน' }, help: { en: 'Year and term code.', th: 'ปีและรหัสภาค' }, example: '2569-1' },
    { key: 'course_code', type: 'text', max: 20, name: { en: 'Course code', th: 'รหัสวิชา' }, help: { en: 'The course.', th: 'รายวิชา' }, example: 'CS101' },
    { key: 'section_id', type: 'text', max: 80, name: { en: 'Section ID', th: 'รหัสกลุ่มเรียน' }, help: { en: 'Empty for earlier results.', th: 'ว่างสำหรับผลการเรียนเดิม' }, example: '' },
    { key: 'credits', type: 'number', name: { en: 'Credits', th: 'หน่วยกิต' }, help: { en: 'Credits of the course.', th: 'หน่วยกิตของรายวิชา' }, example: '3' },
    { key: 'letter', type: 'text', max: 4, name: { en: 'Grade', th: 'เกรด' }, help: { en: 'The published grade.', th: 'เกรดที่ประกาศ' }, example: 'A' },
  ],
  parseRow: () => ({ errors: [{ column: '', code: 'export_only' }] }),
  commit: () => ({ created: 0, updated: 0 }),
  async exportRows(ctx, query) {
    const svc = serviceOf(ctx);
    const termId = norm(query && typeof query.get === 'function' ? query.get('termId') : '');
    const scope = svc.rights.scopeOf(ctx.user, ['grades.view']);
    if (scope && !scope.length) return [];
    const filter = { status: 'current', ...(AR.TERM_ID.test(termId) ? { termId } : {}), ...(scope ? { studentUnitIds: scope } : {}) };
    const rows = [];
    const seen = new Set();
    for (let offset = 0; ; offset += PAGE) {
      const list = await ctx.db.listGrades({ ...filter, limit: PAGE, offset });
      if (offset >= EXPORT_MAX && list.length) throw svc.fail(409, 'export_too_large');
      const users = await svc.namesOf([...new Set(list.map((g) => g.userId))]);
      for (const g of list) {
        const u = users.get(g.userId);
        if (!u || u.id === ctx.user.id || !svc.rights.can(ctx.user, 'grades.view', u)) continue;
        rows.push({ student_id: u.studentId || '', term_id: g.termId, course_code: g.courseCode, section_id: g.sectionId || '', credits: g.credits, letter: g.letter });
        seen.add(u.id);
      }
      if (list.length < PAGE) break;
    }
    if (seen.size) await ctx.db.addGradeViews([...seen].map((studentId) => ({ studentId, viewerId: ctx.user.id, what: 'grades' })));
    return rows;
  },
});

module.exports = { FEATURE };
