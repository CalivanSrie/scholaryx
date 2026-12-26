'use strict';

const docgen = require('../docgen');
const T = require('../docgen/templates');
const { HttpError } = require('../http');

const FEATURE = 'registration';
const TEMPLATE = 'registration_result';
const TERM = /^[0-9]{4}-[a-z0-9]{1,8}$/;
const COUNTED = ['enrolled', 'audit'];
const gradesOn = (features) => !features || typeof features.on !== 'function' || features.on('grades') !== false;
const COLUMNS = {
  en: [{ label: 'Code', width: 1.5, align: 'left' }, { label: 'Course', width: 4.6, align: 'left' }, { label: 'Type', width: 0.9, align: 'center' }, { label: 'Credits', width: 1.4, align: 'center' }, { label: 'Section', width: 1, align: 'center' }],
  th: [{ label: 'รหัสวิชา', width: 1.5, align: 'left' }, { label: 'ชื่อรายวิชา', width: 4.6, align: 'left' }, { label: 'ประเภท', width: 0.9, align: 'center' }, { label: 'หน่วยกิต', width: 1.4, align: 'center' }, { label: 'กลุ่ม', width: 1, align: 'center' }],
};
const FIELDS = {
  en: [{ label: 'Name', value: '{{subject.name}}' }, { label: 'Student ID', value: '{{subject.studentId}}' }, { label: 'Faculty', value: '{{subject.faculty}}' }, { label: 'Term', value: '{{field.termId}}' }, { label: 'Total credits', value: '{{registration.credits}}' }],
  th: [{ label: 'ชื่อ-นามสกุล', value: '{{subject.name}}' }, { label: 'รหัสนักศึกษา', value: '{{subject.studentId}}' }, { label: 'คณะ', value: '{{subject.faculty}}' }, { label: 'ภาคเรียน', value: '{{field.termId}}' }, { label: 'หน่วยกิตรวม', value: '{{registration.credits}}' }],
};

const RESULT = {
  key: TEMPLATE,
  name: { en: 'Registration results', th: 'ผลการลงทะเบียน' },
  kind: 'other',
  approval: 'none',
  feature: FEATURE,
  page: { size: 'A4', orientation: 'portrait', margins: { top: 18, right: 16, bottom: 18, left: 18 } },
  fields: [{ key: 'termId', name: { en: 'Term', th: 'ภาคเรียน' }, type: 'text', required: true }],
  body: {
    en: [
      { type: 'heading', text: '{{institution.name}}', level: 2, align: 'center' },
      { type: 'heading', text: 'Registration results', level: 1, align: 'center' },
      { type: 'fields', rows: FIELDS.en },
      { type: 'table', columns: COLUMNS.en, rows: [], source: 'registration.table' },
      { type: 'paragraph', text: 'GD = graded, SU = satisfactory or unsatisfactory, AU = audit. For information only; this copy has no check code.', align: 'left' },
      { type: 'paragraph', text: 'Printed at {{issue.date}}.', align: 'left' },
    ],
    th: [
      { type: 'heading', text: '{{institution.name}}', level: 2, align: 'center' },
      { type: 'heading', text: 'ผลการลงทะเบียน', level: 1, align: 'center' },
      { type: 'fields', rows: FIELDS.th },
      { type: 'table', columns: COLUMNS.th, rows: [], source: 'registration.table' },
      { type: 'paragraph', text: 'GD = คิดเกรด, SU = ผ่านหรือไม่ผ่าน, AU = ร่วมฟัง ใช้เพื่อดูข้อมูลเท่านั้น ฉบับนี้ไม่มีรหัสตรวจสอบ', align: 'left' },
      { type: 'paragraph', text: 'พิมพ์เมื่อ {{issue.date}}', align: 'left' },
    ],
  },
};

if (!T.DEFAULT_TEMPLATES.some((t) => t.key === TEMPLATE)) T.DEFAULT_TEMPLATES.push(RESULT);
T.UNISSUED_ONLY.add(TEMPLATE);

function mayRead(access, viewer, subject) {
  if (!viewer || viewer.active === false || !subject || !subject.id) return false;
  if (viewer.id === subject.id) return true;
  if (typeof access.isHeld === 'function' && access.isHeld(viewer)) return false;
  return access.can(viewer, 'registration.manage', subject) === true;
}

docgen.registerReader(FEATURE, mayRead);

async function rowsOf(subject, opts) {
  if (!mayRead(opts.access, opts.viewer, subject)) throw new HttpError(403, 'forbidden');
  const termId = String((opts.fields || {}).termId || '');
  if (!TERM.test(termId)) return { rows: [], credits: 0 };
  const { db } = opts;
  const rows = [];
  let credits = 0;
  for (const e of (await db.listSectionEnrollments({ userId: subject.id, termId })).filter((x) => COUNTED.includes(x.status))) {
    const s = await db.getSection(e.sectionId);
    if (!s) continue;
    const c = await db.getCourse(s.courseCode);
    const n = c ? Number(c.credits) || 0 : 0;
    const name = c && c.name ? (opts.lang === 'th' ? c.name.th || c.name.en : c.name.en || c.name.th) || '' : '';
    let type = e.status === 'audit' ? 'AU' : 'GD';
    if (type === 'GD' && gradesOn(opts.features) && typeof db.getGradeSheet === 'function') {
      const sheet = await db.getGradeSheet(s.id).catch(() => null);
      if (sheet && sheet.mode === 'su') type = 'SU';
    }
    if (e.status === 'enrolled') credits += n;
    const hours = (c && c.creditPattern) || '';
    rows.push([s.courseCode, name, type, hours.includes('(') ? hours : hours ? `${n} (${hours})` : String(n), String(s.section || '')]);
  }
  rows.sort((a, b) => a[0].localeCompare(b[0]));
  return { rows, credits };
}

docgen.registerSource('registration.table', {
  feature: FEATURE,
  kind: 'table',
  describe: { en: 'Registered courses of the chosen term', th: 'รายวิชาที่ลงทะเบียนในภาคเรียนที่เลือก' },
  resolve: async (subject, opts) => {
    if (opts.preview) return { rows: [['SAMPLE101', opts.lang === 'th' ? 'รายวิชาตัวอย่าง' : 'Sample course', 'GD', '3 (3-0-6)', '01']] };
    return { rows: (await rowsOf(subject, opts)).rows };
  },
});

docgen.registerSource('registration.credits', {
  feature: FEATURE,
  describe: { en: 'Total registered credits of the chosen term', th: 'หน่วยกิตที่ลงทะเบียนรวมของภาคเรียนที่เลือก' },
  resolve: async (subject, opts) => {
    if (opts.preview) return '3';
    return String((await rowsOf(subject, opts)).credits);
  },
});

async function renderResult(engine, { subject, termId, lang }) {
  const template = await engine.getTemplate(TEMPLATE);
  if (!template) throw new HttpError(404, 'not_found');
  const snapshot = await engine.prepare({ template, subject, lang, fields: { termId }, origin: '', code: '', viewer: subject, unissued: true });
  const out = await engine.render({ ...snapshot, blocks: snapshot.blocks.filter((b) => b.type !== 'qr'), code: '', verifyUrl: '', fingerprint: `unissued-${subject.id}-${snapshot.issuedAt}` });
  return out.pdf;
}

module.exports = { TEMPLATE, RESULT, renderResult, mayRead };
