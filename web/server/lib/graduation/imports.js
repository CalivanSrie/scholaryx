'use strict';

const { registerType } = require('../imports');

const serviceOf = (ctx) => require('../approvals').flowFor(ctx.db).graduation;
function on(ctx) {
  try {
    return serviceOf(ctx).on();
  } catch {
    return false;
  }
}

registerType('graduation-candidates', {
  feature: 'graduation',
  enabled: on,
  permission: 'graduation.manage',
  name: { en: 'Graduation candidates', th: 'ผู้ขอสำเร็จการศึกษา' },
  maxRows: 1,
  columns: [
    { key: 'student_id', type: 'text', max: 32, name: { en: 'Student ID', th: 'รหัสนักศึกษา' }, help: { en: 'The student\'s account number.', th: 'รหัสบัญชีของนักศึกษา' }, example: '64000001' },
    { key: 'curriculum_id', type: 'text', max: 80, name: { en: 'Curriculum', th: 'หลักสูตร' }, help: { en: 'The curriculum checked.', th: 'หลักสูตรที่ตรวจ' }, example: 'cur-cs-2564' },
    { key: 'term_id', type: 'text', max: 13, name: { en: 'Term', th: 'ภาคเรียน' }, help: { en: 'The term of graduation.', th: 'ภาคเรียนที่ขอสำเร็จการศึกษา' }, example: '2569-2' },
    { key: 'status', type: 'text', max: 20, name: { en: 'Status', th: 'สถานะ' }, help: { en: 'pending or approved.', th: 'pending หรือ approved' }, example: 'approved' },
    { key: 'honours', type: 'text', max: 10, name: { en: 'Honours', th: 'เกียรตินิยม' }, help: { en: 'first, second or empty.', th: 'first, second หรือว่าง' }, example: '' },
  ],
  parseRow: () => ({ errors: [{ column: '', code: 'export_only' }] }),
  commit: () => ({ created: 0, updated: 0 }),
  exportRows: (ctx) => serviceOf(ctx).exportRows(ctx.user),
});

module.exports = {};
