'use strict';

const { registerType } = require('../imports');
const AR = require('../academics/rules');
const { evaluate, ADDS } = require('./rules');

const FEATURE = 'registration';
const ACTIONS = ['add', 'drop', 'withdraw', 'audit'];
const CLASS_CODE = /^[A-Za-z0-9-]{4,20}$/;
const COUNTED = ['enrolled', 'audit'];
const EXPORT_MAX = 50000;
const USER_BATCH = 500;
const norm = (s) => String(s == null ? '' : s).normalize('NFC').replace(/\s+/g, ' ').trim();
const serviceOf = (ctx) => require('../approvals').flowFor(ctx.db).registration;
function regOn(ctx) {
  try {
    return serviceOf(ctx).on();
  } catch {
    return false;
  }
}

const STUDENT_COL = { key: 'student_id', required: true, type: 'text', max: 32, name: { en: 'Student ID', th: 'รหัสนักศึกษา' }, help: { en: 'The student\'s account number.', th: 'รหัสบัญชีของนักศึกษา' }, example: '64000001' };
const TERM_COL = { key: 'term_id', required: true, type: 'text', max: 13, name: { en: 'Term', th: 'ภาคเรียน' }, help: { en: 'Year and term code, for example 2569-1.', th: 'ปีและรหัสภาค เช่น 2569-1' }, example: '2569-1' };
const SECTION_COL = { key: 'section_id', required: true, type: 'text', max: 80, name: { en: 'Section ID', th: 'รหัสกลุ่มเรียน' }, help: { en: 'The section as term|course|section, for example 2569-1|CS101|01.', th: 'กลุ่มเรียนแบบ ภาค|รายวิชา|กลุ่ม เช่น 2569-1|CS101|01' }, example: '2569-1|CS101|01' };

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

async function sectionOf(ctx, raw) {
  const id = norm(raw);
  ctx.state.sections = ctx.state.sections || new Map();
  if (!ctx.state.sections.has(id)) ctx.state.sections.set(id, id.length <= 120 ? await ctx.db.getSection(id) : null);
  return ctx.state.sections.get(id);
}

const refusalCode = (code) => (code.startsWith('blocked:') ? 'blocked' : code === 'section_unknown' ? 'unknown_reference' : code);

async function refusalsOf(svc, student, termId, rows) {
  const items = rows.map((x, i) => ({ itemId: `r${i}`, action: x.action, sectionId: x.sectionId }));
  const ev = await evaluate(svc, { student, termId, items });
  return ev.refusals.filter((r) => r.itemId).map((r) => ({ index: Number(r.itemId.slice(1)), code: refusalCode(r.code) }));
}

function coveringUnit(ctx, units) {
  const tree = ctx.access.tree();
  const scopes = ctx.access.scopesHeld(ctx.user, 'registration.manage').filter((s) => s !== null);
  return scopes.includes(tree.rootId) ? tree.rootId : scopes.find((s) => units.every((u) => tree.covers(s, u))) || null;
}

function mixedUnits(items, ctx) {
  if (!items.length) return [];
  const tree = ctx.access.tree();
  const unitOf = (v) => v.orgUnitId || tree.rootId;
  if (coveringUnit(ctx, [...new Set(items.map((x) => unitOf(x.value)))])) return [];
  const lead = coveringUnit(ctx, [unitOf(items[0].value)]);
  return items.filter((x) => !lead || !tree.covers(lead, unitOf(x.value))).map((x) => ({ line: x.line, column: 'student_id', code: 'units_mixed' }));
}

function duplicates(items, keyOf, column) {
  const seen = new Set();
  const out = [];
  for (const { line, value } of items) {
    const k = keyOf(value);
    if (seen.has(k)) out.push({ line, column, code: 'duplicate_in_file' });
    seen.add(k);
  }
  return out;
}

registerType('registration-requests', {
  feature: FEATURE,
  enabled: regOn,
  permission: 'registration.manage',
  name: { en: 'Registration requests', th: 'คำขอลงทะเบียน' },
  maxRows: 5000,
  columns: [
    STUDENT_COL,
    TERM_COL,
    SECTION_COL,
    { key: 'action', required: true, type: 'enum', enum: ACTIONS, name: { en: 'Action', th: 'การดำเนินการ' }, help: { en: 'add, drop, withdraw or audit.', th: 'add (เพิ่ม), drop (ลด), withdraw (ถอน) หรือ audit (ร่วมฟัง)' }, example: 'add' },
  ],
  async parseRow(typed, ctx) {
    const svc = serviceOf(ctx);
    const student = await studentOf(ctx, typed.student_id);
    if (!student || !ctx.access.is.student(student)) return { errors: [{ column: 'student_id', code: 'unknown_reference' }] };
    if (student.id === ctx.user.id) return { errors: [{ column: 'student_id', code: 'own_request' }] };
    if (!svc.rights.manages(ctx.user, student)) return { errors: [{ column: 'student_id', code: 'out_of_scope' }] };
    const termId = norm(typed.term_id);
    if (!AR.TERM_ID.test(termId)) return { errors: [{ column: 'term_id', code: 'invalid' }] };
    const section = await sectionOf(ctx, typed.section_id);
    if (!section || section.termId !== termId) return { errors: [{ column: 'section_id', code: 'unknown_reference' }] };
    if (!ACTIONS.includes(typed.action)) return { errors: [{ column: 'action', code: 'invalid' }] };
    const refused = await refusalsOf(svc, student, termId, [{ action: typed.action, sectionId: section.id }]);
    if (refused.length) return { errors: [{ column: 'section_id', code: refused[0].code }] };
    return { value: { userId: student.id, orgUnitId: student.orgUnitId || null, termId, sectionId: section.id, courseCode: section.courseCode, action: typed.action } };
  },
  checkAll(items, ctx) {
    const out = duplicates(items, (v) => `${v.userId}|${v.sectionId}`, 'section_id');
    out.push(...mixedUnits(items, ctx));
    const first = items.length ? items[0].value.termId : '';
    for (const { line, value } of items) if (value.termId !== first) out.push({ line, column: 'term_id', code: 'term_mixed' });
    const courses = new Map();
    for (const { line, value } of items) {
      if (!ADDS.includes(value.action) || !value.courseCode) continue;
      const k = `${value.userId}|${value.courseCode}`;
      if (!courses.has(k)) courses.set(k, value.sectionId);
      else if (courses.get(k) !== value.sectionId) out.push({ line, column: 'section_id', code: 'duplicate_course' });
    }
    return out;
  },
  summarize: (values) => ({ create: values.length, update: 0 }),
  async commit(items, ctx) {
    const svc = serviceOf(ctx);
    const errors = [];
    const rows = [];
    const byStudent = new Map();
    const users = new Map();
    const enrolments = new Map();
    const courseOf = svc.courseCache();
    const userOf = async (id) => {
      if (!users.has(id)) users.set(id, await ctx.db.findUserById(id));
      return users.get(id);
    };
    const currentOf = async (sectionId, userId) => {
      if (!enrolments.has(sectionId)) enrolments.set(sectionId, new Map((await ctx.db.listSectionEnrollments({ sectionId })).map((e) => [e.userId, e])));
      return enrolments.get(sectionId).get(userId) || null;
    };
    for (const { line, value } of items) {
      const u = await userOf(value.userId);
      if (!u || !ctx.access.is.student(u)) errors.push({ line, column: 'student_id', code: 'unknown_reference' });
      else if (u.id === ctx.user.id) errors.push({ line, column: 'student_id', code: 'own_request' });
      else if (!svc.rights.manages(ctx.user, u)) errors.push({ line, column: 'student_id', code: 'out_of_scope' });
      const section = await sectionOf(ctx, value.sectionId);
      if (!section) {
        errors.push({ line, column: 'section_id', code: 'unknown_reference' });
        continue;
      }
      const course = await courseOf(section.courseCode);
      const current = await currentOf(section.id, value.userId);
      rows.push({ ...value, orgUnitId: u ? u.orgUnitId || null : null, courseCode: section.courseCode, credits: course ? Number(course.credits) || 0 : 0, baseStatus: current ? current.status : null });
      if (u) {
        if (!byStudent.has(u.id)) byStudent.set(u.id, { student: u, lines: [], rows: [] });
        byStudent.get(u.id).lines.push(line);
        byStudent.get(u.id).rows.push(value);
      }
    }
    for (const { student, lines, rows: list } of byStudent.values()) {
      for (const r of await refusalsOf(svc, student, list[0].termId, list)) errors.push({ line: lines[r.index], column: 'section_id', code: r.code });
    }
    if (errors.length) {
      const err = svc.fail(409, 'import_has_errors');
      err.detail = JSON.stringify(errors.slice(0, 200));
      throw err;
    }
    if (!rows.length) return { created: 0, updated: 0 };
    const unitId = coveringUnit(ctx, [...new Set(rows.map((r) => r.orgUnitId || ctx.access.tree().rootId))]);
    if (!unitId) throw svc.fail(403, 'forbidden');
    const request = await svc.startImport(ctx.user, rows, { unitId, termId: rows[0].termId });
    return { created: 0, updated: 0, pending: rows.length, caseId: request.caseId };
  },
  exportRows: () => [],
});

registerType('section-class-codes', {
  feature: FEATURE,
  enabled: regOn,
  permission: 'registration.manage',
  name: { en: 'Class codes', th: 'รหัสชั้นเรียน' },
  maxRows: 5000,
  columns: [
    SECTION_COL,
    { key: 'class_code', type: 'text', max: 20, name: { en: 'Class code', th: 'รหัสชั้นเรียน' }, help: { en: '4 to 20 letters, digits or -, such as a Google Classroom code. Empty removes it.', th: 'ตัวอักษร ตัวเลข หรือ - 4 ถึง 20 ตัว เช่น รหัส Google Classroom เว้นว่างเพื่อลบ' }, example: 'abc123x' },
  ],
  scopeColumn: 'section_id',
  prepare(ctx) {
    const svc = serviceOf(ctx);
    if (!svc.rights.live(ctx.user)) throw svc.fail(403, 'forbidden');
  },
  async unitsOf(value, ctx) {
    return [serviceOf(ctx).rights.sectionUnit(await ctx.db.getSection(value.sectionId)).unitId];
  },
  async parseRow(typed, ctx) {
    const svc = serviceOf(ctx);
    const section = await sectionOf(ctx, typed.section_id);
    if (!section) return { errors: [{ column: 'section_id', code: 'unknown_reference' }] };
    if (!svc.rights.can(ctx.user, 'registration.manage', svc.rights.sectionUnit(section))) return { errors: [{ column: 'section_id', code: 'out_of_scope' }] };
    const code = norm(typed.class_code);
    if (code && !CLASS_CODE.test(code)) return { errors: [{ column: 'class_code', code: 'invalid' }] };
    const now = await ctx.db.getSectionLink(section.id);
    return { value: { sectionId: section.id, classCode: code || null, existed: Boolean(now) } };
  },
  checkAll(items) {
    return duplicates(items, (v) => v.sectionId, 'section_id');
  },
  summarize: (values) => ({ create: values.filter((v) => !v.existed).length, update: values.filter((v) => v.existed).length }),
  async commit(items, ctx) {
    const out = { created: 0, updated: 0 };
    for (const { value } of items) {
      await ctx.db.saveSectionLink({ sectionId: value.sectionId, classCode: value.classCode, updatedAt: new Date().toISOString(), updatedBy: ctx.user.id });
      if (value.existed) out.updated += 1;
      else out.created += 1;
    }
    ctx.settings.audit({ action: 'class_code_changed', name: `import: ${items.length}`, by: ctx.user.id, byName: ctx.user.name });
    return out;
  },
  async exportRows(ctx, query) {
    const svc = serviceOf(ctx);
    const termId = norm(query && typeof query.get === 'function' ? query.get('termId') : '');
    if (!AR.TERM_ID.test(termId)) return [];
    const scope = svc.rights.scopeOf(ctx.user, ['registration.manage']);
    if (scope && !scope.length) return [];
    const sections = await ctx.db.listSections({ termId, ...(scope ? { unitIds: scope } : {}), limit: 5000 });
    const links = new Map((await ctx.db.listSectionLinks(sections.map((s) => s.id))).map((l) => [l.sectionId, l.classCode]));
    return sections.filter((s) => links.has(s.id)).map((s) => ({ section_id: s.id, class_code: links.get(s.id) }));
  },
});

registerType('registration-results', {
  feature: FEATURE,
  enabled: regOn,
  permission: 'registration.manage',
  exportPermissions: ['registration.approve'],
  name: { en: 'Registration results', th: 'ผลการลงทะเบียน' },
  maxRows: 1,
  columns: [
    { ...TERM_COL, required: false },
    { ...STUDENT_COL, required: false },
    { ...SECTION_COL, required: false },
    { key: 'course_code', type: 'text', max: 20, name: { en: 'Course code', th: 'รหัสวิชา' }, help: { en: 'The course.', th: 'รายวิชา' }, example: 'CS101' },
    { key: 'credits', type: 'number', name: { en: 'Credits', th: 'หน่วยกิต' }, help: { en: 'Credits of the course.', th: 'หน่วยกิตของรายวิชา' }, example: '3' },
    { key: 'status', type: 'text', max: 20, name: { en: 'Status', th: 'สถานะ' }, help: { en: 'enrolled, audit, waitlisted or withdrawn.', th: 'enrolled, audit, waitlisted หรือ withdrawn' }, example: 'enrolled' },
  ],
  parseRow: () => ({ errors: [{ column: '', code: 'export_only' }] }),
  commit: () => ({ created: 0, updated: 0 }),
  async exportRows(ctx, query) {
    const svc = serviceOf(ctx);
    const termId = norm(query && typeof query.get === 'function' ? query.get('termId') : '');
    if (!AR.TERM_ID.test(termId)) return [];
    if (!svc.rights.office(ctx.user)) return [];
    const rows = [];
    const sections = new Map();
    const courseOf = svc.courseCache();
    const list = await ctx.db.listSectionEnrollments({ termId });
    const ids = [...new Set(list.map((e) => e.userId))];
    const users = new Map();
    for (let i = 0; i < ids.length; i += USER_BATCH) {
      const chunk = ids.slice(i, i + USER_BATCH);
      for (const u of await ctx.db.listUsers({ ids: chunk, limit: chunk.length })) users.set(u.id, u);
    }
    for (const e of list) {
      if (rows.length >= EXPORT_MAX) throw svc.fail(409, 'export_too_large');
      const u = users.get(e.userId);
      if (!u || u.id === ctx.user.id || !svc.rights.OFFICE.some((k) => svc.rights.can(ctx.user, k, u))) continue;
      if (!sections.has(e.sectionId)) {
        const s = await ctx.db.getSection(e.sectionId);
        const c = s ? await courseOf(s.courseCode) : null;
        sections.set(e.sectionId, s ? { s, credits: c ? Number(c.credits) || 0 : 0 } : null);
      }
      const got = sections.get(e.sectionId);
      if (!got) continue;
      rows.push({ term_id: termId, student_id: u.studentId || '', section_id: got.s.id, course_code: got.s.courseCode, credits: got.credits, status: e.status });
    }
    return rows.filter((r) => COUNTED.includes(r.status) || r.status === 'waitlisted' || r.status === 'withdrawn');
  },
});

module.exports = { FEATURE };
