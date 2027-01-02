'use strict';

const { registerType } = require('../imports');
const { usersByIds } = require('./live');

const FEATURE = 'creditTransfer';
const COURSE_CODE = /^[A-Z0-9][A-Z0-9-]{1,19}$/;
const norm = (v) => (v === null || v === undefined ? '' : String(v)).normalize('NFC').trim();
const serviceOf = (ctx) => require('../approvals').flowFor(ctx.db).transfer;

function transferOn(ctx) {
  try {
    return serviceOf(ctx).on();
  } catch {
    return false;
  }
}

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

registerType('transfer-credits', {
  feature: FEATURE,
  enabled: transferOn,
  permission: 'transfer.approve',
  name: { en: 'Transferred credits', th: 'หน่วยกิตเทียบโอน' },
  maxRows: 5000,
  columns: [
    { key: 'student_id', required: true, type: 'text', max: 32, name: { en: 'Student ID', th: 'รหัสนักศึกษา' }, help: { en: 'The student\'s account number.', th: 'รหัสบัญชีของนักศึกษา' }, example: '64000001' },
    { key: 'curriculum_id', required: true, type: 'text', max: 80, name: { en: 'Curriculum ID', th: 'รหัสหลักสูตร' }, help: { en: 'The student\'s curriculum.', th: 'หลักสูตรของนักศึกษา' }, example: '' },
    { key: 'course_code', required: true, type: 'text', max: 20, name: { en: 'Course code', th: 'รหัสวิชา' }, help: { en: 'A course of the curriculum that the credits count for.', th: 'รายวิชาในหลักสูตรที่ได้รับเทียบโอน' }, example: 'CS101' },
    { key: 'credits', required: true, type: 'number', name: { en: 'Credits', th: 'หน่วยกิต' }, help: { en: 'The credits of the course.', th: 'หน่วยกิตของรายวิชา' }, example: '3' },
    { key: 'institution', required: true, type: 'text', max: 200, name: { en: 'Institution', th: 'สถาบันเดิม' }, help: { en: 'Where the course was taken.', th: 'สถาบันที่เรียนรายวิชาเดิม' }, example: '' },
    { key: 'country', required: true, type: 'text', max: 2, name: { en: 'Country', th: 'ประเทศ' }, help: { en: 'The two-letter country code (ISO 3166), for example TH.', th: 'รหัสประเทศสองตัวอักษร (ISO 3166) เช่น TH' }, example: 'TH' },
  ],
  scopeColumn: 'student_id',
  hiddenIds: ['student_id'],
  async unitsOf(value, ctx) {
    const student = await ctx.db.findUserById(value.studentId);
    return [student ? student.orgUnitId || null : null];
  },
  async parseRow(typed, ctx) {
    const student = await studentOf(ctx, typed.student_id);
    if (!student || !ctx.access.is.student(student)) return { errors: [{ column: 'student_id', code: 'unknown_reference' }] };
    if (!ctx.access.can(ctx.user, 'transfer.approve', { orgUnitId: student.orgUnitId || '' })) return { errors: [{ column: 'student_id', code: 'out_of_scope' }] };
    const rec = typeof ctx.db.getStudentRecord === 'function' ? await ctx.db.getStudentRecord(student.id) : null;
    const curriculumId = norm(typed.curriculum_id);
    if (!rec || !rec.open || rec.open.curriculumId !== curriculumId) return { errors: [{ column: 'curriculum_id', code: 'unknown_reference' }] };
    const curriculum = await ctx.db.getCurriculum(curriculumId);
    const code = norm(typed.course_code).toUpperCase();
    if (!curriculum || !COURSE_CODE.test(code) || !(curriculum.courses || []).some((c) => c.courseCode === code)) return { errors: [{ column: 'course_code', code: 'unknown_reference' }] };
    const credits = Number(typed.credits);
    if (!Number.isFinite(credits) || credits <= 0 || credits > 30) return { errors: [{ column: 'credits', code: 'invalid' }] };
    const course = await ctx.db.getCourse(code);
    if (!course || credits !== Number(course.credits)) return { errors: [{ column: 'credits', code: 'not_course_credits' }] };
    const country = norm(typed.country).toUpperCase();
    if (!/^[A-Z]{2}$/.test(country)) return { errors: [{ column: 'country', code: 'invalid' }] };
    return { value: { studentId: student.id, curriculumId, courseCode: code, credits, institution: norm(typed.institution).slice(0, 200), country } };
  },
  async checkAll(items) {
    const seen = new Set();
    const out = [];
    for (const { line, value } of items) {
      const key = `${value.studentId}|${value.courseCode}`;
      if (seen.has(key)) out.push({ line, column: 'course_code', code: 'duplicate_in_file' });
      seen.add(key);
    }
    return out;
  },
  summarize: (values) => ({ create: new Set(values.map((v) => v.studentId)).size, update: 0 }),
  async commit(items, ctx) {
    const rows = [];
    for (const { line, value } of items) {
      const student = await ctx.db.findUserById(value.studentId);
      if (student) rows.push({ line, student, ...value });
    }
    return serviceOf(ctx).importRequests(ctx.user, rows);
  },
  async exportRows(ctx) {
    const svc = serviceOf(ctx);
    const scope = ctx.access.scopeUnits(ctx.user, 'transfer.approve');
    const out = [];
    const requests = await ctx.db.listTransferRequests({ status: 'applied', ...(scope === null ? {} : { unitIds: scope }), limit: 5000 });
    const people = await usersByIds(ctx.db, requests.map((r) => r.userId));
    for (const r of requests) {
      const s = people.get(r.userId);
      for (const c of await ctx.db.listTransferCredits({ requestId: r.id, status: 'current' })) {
        out.push({ student_id: s ? s.studentId : '', curriculum_id: c.curriculumId || '', course_code: c.courseCode, credits: c.credits, institution: (r.institution || {}).name || '', country: (r.institution || {}).country || '' });
      }
    }
    return svc ? out : [];
  },
});

module.exports = { FEATURE };
