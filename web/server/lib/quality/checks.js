'use strict';

const { validSpec } = require('../features');

const KEY = /^[a-z][a-z0-9_]{2,39}$/;
const SEVERITIES = ['high', 'medium', 'low'];
const ACCOUNT_ROLES = ['student', 'teacher', 'department_head', 'dean', 'registrar', 'finance', 'staff', 'admin'];
const CHECKS = new Map();

const isText = (v) => typeof v === 'string' && v.length > 0 && v.length <= 300;
const sitePath = (v) => typeof v === 'string' && v.startsWith('/') && !v.startsWith('//') && v.length <= 300 && !/[\s\\\u0000-\u001f]/.test(v);
const pair = (v) => Boolean(v) && typeof v === 'object' && isText(v.en) && isText(v.th);

function defineCheck(def) {
  if (!def || !KEY.test(def.key || '')) throw new Error(`quality: bad check key "${def && def.key}"`);
  if (CHECKS.has(def.key)) throw new Error(`quality: check "${def.key}" twice`);
  const feature = def.feature === undefined ? null : def.feature;
  if (feature !== null && !validSpec(feature)) throw new Error(`quality: check "${def.key}" has an unknown feature`);
  const right = Array.isArray(def.right) ? def.right : [def.right];
  if (!right.length || !right.every((r) => typeof r === 'string' && r)) throw new Error(`quality: check "${def.key}" needs its own right`);
  if (!SEVERITIES.includes(def.severity)) throw new Error(`quality: check "${def.key}" has a bad severity`);
  if (!pair(def.name)) throw new Error(`quality: check "${def.key}" needs a name in English and Thai`);
  if (!def.fix || !sitePath(def.fix.href) || !pair(def.fix.label)) throw new Error(`quality: check "${def.key}" needs a fix link`);
  if (typeof def.count !== 'function' || typeof def.list !== 'function') throw new Error(`quality: check "${def.key}" needs count() and list()`);
  CHECKS.set(def.key, Object.freeze({
    key: def.key, feature, right: Object.freeze([...right]), severity: def.severity, name: def.name, fix: { href: def.fix.href, label: def.fix.label },
    root: def.root === true, snapshot: def.snapshot !== false, available: typeof def.available === 'function' ? def.available : () => true,
    count: def.count, list: def.list,
  }));
}

const fromDb = (key) => ({
  count: async (q, viewer, o) => q.db.qualityCount(key, await q.filterOf(o)),
  list: async (q, viewer, o) => q.db.qualityList(key, await q.filterOf(o)),
  available: (q) => typeof q.db.qualityCount === 'function',
});

const fromRows = (key, rowsOf) => ({
  count: async (q, viewer, o) => (await q.pickRows(key, await rowsOf(q, viewer), { ...o, limit: 0 })).total,
  list: async (q, viewer, o) => q.pickRows(key, await rowsOf(q, viewer), o),
});

function twoStepRoles(access) {
  const ids = new Set([...access.roles().map((r) => r.id), ...ACCOUNT_ROLES]);
  return [...ids].filter((id) => access.twoFactorRequired({ id: '', orgUnitId: 'quality-probe', roles: [{ roleId: id, scopeUnitId: null }] }));
}

async function twoStepRows(q) {
  const list = await q.db.qualityTwoStepUsers({ roleIds: twoStepRoles(q.access) });
  return list.filter((u) => u.active !== false && !(u.twoFactor && u.twoFactor.enabled) && q.access.twoFactorRequired(u))
    .map((u) => ({ ref: u.id, label: `${u.studentId || ''} ${u.name || ''}`.trim(), unitId: q.rootId(), detail: ['two_step_off'] }));
}

async function contentRows(q) {
  const { list } = await require('../translate').missing(q.ctx, { lang: 'en' });
  return list.map((x) => ({
    ref: `${x.source}|${x.id}|${x.path}`.slice(0, 300),
    label: { en: [x.sourceName.en, x.label.en || x.label.th, x.name.en].filter(Boolean).join(' · '), th: [x.sourceName.th, x.label.th || x.label.en, x.name.th].filter(Boolean).join(' · ') },
    unitId: q.rootId(),
    detail: ['no_english'],
  }));
}

function recordsCheck() {
  const { createQuality } = require('../records/quality');
  const { recordOf } = require('../records/store');
  const F = require('../records/fields');
  const run = async (q, viewer, o) => {
    if (!viewer) return { items: [], total: 0 };
    const ignores = await q.ignoresOf('records_incomplete');
    const units = Array.isArray(o.unitIds) ? new Set(o.unitIds) : null;
    const refs = Array.isArray(o.refs) ? new Set(o.refs) : null;
    const want = o.ignored === 'all' ? null : o.ignored === true;
    const rootId = q.rootId();
    const seen = new Map();
    const view = Object.create(q.db);
    view.listUsers = async (args) => (await q.db.listUsers(args)).filter((u) => {
      const unitId = u.orgUnitId || rootId;
      const keep = (!units || units.has(unitId)) && (!refs || refs.has(u.id)) && (want === null || ignores.has(u.id) === want);
      if (keep) seen.set(u.id, unitId);
      return keep;
    });
    const report = createQuality({ db: view, access: q.access, settings: q.settings, store: { recordOf } }).report;
    const out = await report(viewer, { limit: Math.max(1, Math.min(100, o.limit || 1)), offset: o.offset || 0 });
    const items = (o.limit === 0 ? [] : out.items).map((x) => ({
      ref: x.student.id, label: `${x.student.studentId || ''} ${x.student.name || ''}`.trim(), unitId: seen.get(x.student.id) || rootId, detail: x.missing, ignore: q.ignoreView(ignores.get(x.student.id)),
    }));
    const names = {};
    for (const key of new Set(items.flatMap((x) => x.detail))) {
      const field = F.BY_KEY.get(key);
      if (field && field.name) names[key] = { en: field.name.en, th: field.name.th };
    }
    return { items, total: out.incomplete, names };
  };
  return {
    count: async (q, viewer, o) => (await run(q, viewer, { ...o, limit: 0 })).total,
    list: run,
    available: (q) => typeof q.db.listStudentRecords === 'function' && typeof q.db.listUsers === 'function',
  };
}

const L = (en, th) => ({ en, th });

const BUILT_IN = [
  { key: 'students_no_advisor', feature: 'academics', right: ['academics.view', 'records.view'], severity: 'high', name: L('Students without an advisor', 'นักศึกษาที่ไม่มีอาจารย์ที่ปรึกษา'), fix: { href: '/console#users', label: L('Accounts', 'บัญชีผู้ใช้') }, ...fromDb('students_no_advisor') },
  { key: 'students_advisor_unconfirmed', feature: 'academics', right: ['academics.view', 'records.view'], severity: 'medium', name: L('Students whose advisor is not confirmed in the records', 'นักศึกษาที่อาจารย์ที่ปรึกษายังไม่ได้รับการยืนยันในระเบียน'), fix: { href: '/console#users', label: L('Accounts', 'บัญชีผู้ใช้') }, ...fromDb('students_advisor_unconfirmed') },
  { key: 'sections_no_teacher', feature: 'academics', right: ['academics.view'], severity: 'high', name: L('Sections of the current or next term without a teacher', 'กลุ่มเรียนของภาคเรียนปัจจุบันหรือภาคถัดไปที่ไม่มีผู้สอน'), fix: { href: '/academics#sections', label: L('Sections', 'กลุ่มเรียน') }, ...fromDb('sections_no_teacher') },
  { key: 'terms_no_dates', feature: 'academics', right: ['academics.manage'], root: true, severity: 'high', name: L('Terms without a start or end date', 'ภาคเรียนที่ไม่มีวันเริ่มหรือวันสิ้นสุด'), fix: { href: '/academics#terms', label: L('Terms', 'ภาคเรียน') }, ...fromDb('terms_no_dates') },
  { key: 'terms_no_events', feature: 'academics', right: ['academics.manage'], root: true, severity: 'medium', name: L('Current or next term without registration, exam or grade deadline dates', 'ภาคเรียนปัจจุบันหรือภาคถัดไปที่ไม่มีวันลงทะเบียน วันสอบ หรือวันส่งเกรด'), fix: { href: '/academics#terms', label: L('Terms', 'ภาคเรียน') }, ...fromDb('terms_no_events') },
  { key: 'courses_no_english', feature: 'academics', right: ['academics.view'], severity: 'medium', name: L('Courses without an English name', 'รายวิชาที่ไม่มีชื่อภาษาอังกฤษ'), fix: { href: '/academics#courses', label: L('Courses', 'รายวิชา') }, ...fromDb('courses_no_english') },
  { key: 'curricula_no_courses', feature: 'academics', right: ['academics.view'], severity: 'low', name: L('Active curricula without courses', 'หลักสูตรที่ใช้อยู่แต่ไม่มีรายวิชา'), fix: { href: '/academics#curricula', label: L('Curricula', 'หลักสูตร') }, ...fromDb('curricula_no_courses') },
  { key: 'accounts_no_unit', right: ['admin.users'], root: true, severity: 'medium', name: L('Active accounts without a unit', 'บัญชีที่ใช้งานอยู่แต่ไม่ได้อยู่ในหน่วยงานใด'), fix: { href: '/console#users', label: L('Accounts', 'บัญชีผู้ใช้') }, ...fromDb('accounts_no_unit') },
  { key: 'accounts_need_two_step', right: ['admin.users'], root: true, severity: 'high', name: L('Accounts that must use two-step sign-in but have it off', 'บัญชีที่ต้องใช้การยืนยันตัวตนสองขั้นตอนแต่ยังไม่ได้เปิด'), fix: { href: '/console#users', label: L('Accounts', 'บัญชีผู้ใช้') }, ...fromRows('accounts_need_two_step', twoStepRows), available: (q) => typeof q.db.qualityTwoStepUsers === 'function' },
  { key: 'org_units_no_code', right: ['admin.org'], root: true, severity: 'low', name: L('Active units without a code', 'หน่วยงานที่ใช้อยู่แต่ไม่มีรหัส'), fix: { href: '/console#org', label: L('Organisation', 'โครงสร้างองค์กร') }, ...fromDb('org_units_no_code') },
  { key: 'records_incomplete', feature: 'studentRecords', right: ['records.manage'], severity: 'medium', snapshot: false, name: L('Student records with required fields missing', 'ระเบียนประวัตินักศึกษาที่ข้อมูลจำเป็นยังไม่ครบ'), fix: { href: '/record', label: L('Student records', 'ระเบียนประวัติ') }, ...recordsCheck() },
  { key: 'content_no_english', feature: 'translator', right: ['translate.use'], root: true, severity: 'medium', name: L('Content without English', 'เนื้อหาที่ไม่มีภาษาอังกฤษ'), fix: { href: '/console#translations', label: L('Translations', 'งานแปล') }, ...fromRows('content_no_english', contentRows) },
  { key: 'exam_slots_no_room', feature: 'examTimetable', right: ['exams.manage'], severity: 'medium', name: L('Published exams of the current or next term without a room', 'รายการสอบที่ประกาศแล้วของภาคเรียนปัจจุบันหรือภาคถัดไปที่ไม่มีห้องสอบ'), fix: { href: '/exam-office', label: L('Exam office', 'งานจัดสอบ') }, ...fromDb('exam_slots_no_room') },
  { key: 'grades_missing', feature: 'grades', right: ['grades.manage'], severity: 'high', name: L('Sections of ended terms without approved grades', 'กลุ่มเรียนของภาคเรียนที่สิ้นสุดแล้วที่ยังไม่มีเกรดที่อนุมัติ'), fix: { href: '/grade-office', label: L('Grade office', 'งานเกรด') }, ...fromDb('grades_missing') },
  { key: 'fee_items_unpriced', feature: 'fees', right: ['fees.manage'], severity: 'low', name: L('Active fee items without a default amount', 'รายการค่าธรรมเนียมที่ใช้อยู่แต่ไม่มีจำนวนเงินตั้งต้น'), fix: { href: '/fees-office', label: L('Fees office', 'งานค่าธรรมเนียม') }, ...fromDb('fee_items_unpriced') },
];

for (const def of BUILT_IN) defineCheck(def);

const list = () => [...CHECKS.values()];
const get = (key) => (typeof key === 'string' && KEY.test(key) ? CHECKS.get(key) || null : null);

module.exports = { defineCheck, list, get, KEY, SEVERITIES };
