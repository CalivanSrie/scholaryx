'use strict';

const { registerType } = require('../imports');

const serviceOf = (ctx) => require('../approvals').flowFor(ctx.db).standing;
function on(ctx) {
  try {
    return serviceOf(ctx).on();
  } catch {
    return false;
  }
}

registerType('standing-list', {
  feature: 'academicStanding',
  enabled: on,
  permission: 'standing.manage',
  name: { en: 'Academic standing', th: 'สถานภาพทางวิชาการ' },
  maxRows: 1,
  columns: [
    { key: 'term_id', type: 'text', max: 13, name: { en: 'Term', th: 'ภาคเรียน' }, help: { en: 'Year and term code.', th: 'ปีและรหัสภาค' }, example: '2569-1' },
    { key: 'student_id', type: 'text', max: 32, name: { en: 'Student ID', th: 'รหัสนักศึกษา' }, help: { en: 'The student\'s account number.', th: 'รหัสบัญชีของนักศึกษา' }, example: '64000001' },
    { key: 'status', type: 'text', max: 20, name: { en: 'Standing', th: 'สถานภาพ' }, help: { en: 'normal, probation, low_probation, retire or not_assessed.', th: 'normal, probation, low_probation, retire หรือ not_assessed' }, example: 'normal' },
    { key: 'gpax', type: 'number', name: { en: 'GPAX', th: 'GPAX' }, help: { en: 'Cumulative GPA at the end of the term.', th: 'เกรดเฉลี่ยสะสมเมื่อจบภาค' }, example: '2.50' },
    { key: 'ca', type: 'number', name: { en: 'Credits counted', th: 'หน่วยกิตที่นับ' }, help: { en: 'Cumulative credits counted.', th: 'หน่วยกิตสะสมที่นับ' }, example: '36' },
    { key: 'published', type: 'bool', name: { en: 'Published', th: 'ประกาศแล้ว' }, help: { en: 'true when approved and published.', th: 'true เมื่ออนุมัติและประกาศแล้ว' }, example: 'true' },
  ],
  parseRow: () => ({ errors: [{ column: '', code: 'export_only' }] }),
  commit: () => ({ created: 0, updated: 0 }),
  exportRows: (ctx, query) => serviceOf(ctx).exportRows(ctx.user, query),
});

module.exports = {};
