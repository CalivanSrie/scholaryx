'use strict';

const { createRecords, describe, href, TYPES } = require('../records');
const { cancellable } = require('../records/case-rights');

const step = (id, name, permission, requireProof) => ({
  id, name, approvers: [{ kind: 'permission', permission }], mode: 'any', parallel: false, slaHours: 72, escalateTo: null, requireProof,
});
const REGISTRAR = { en: 'Registrar in the student\'s unit', th: 'งานทะเบียนในหน่วยของนักศึกษา' };
const ANOTHER = { en: 'Another registrar', th: 'เจ้าหน้าที่ทะเบียนอีกคน' };

const DEFS = [
  [TYPES.change, { en: 'Student record change', th: 'คำขอแก้ไขระเบียนประวัติ' }, [step('registrar', REGISTRAR, 'records.approve', false)], ['approve', 'return', 'reject']],
  [TYPES.evidence, { en: 'Student record change with evidence', th: 'คำขอแก้ไขระเบียนประวัติพร้อมหลักฐาน' }, [step('registrar', REGISTRAR, 'records.approve', true)], ['approve', 'return', 'reject']],
  [TYPES.sensitive, { en: 'Sensitive student record change', th: 'คำขอแก้ไขข้อมูลอ่อนไหวในระเบียนประวัติ' }, [step('sensitive', { en: 'Holder of the sensitive data right', th: 'ผู้มีสิทธิ์ข้อมูลอ่อนไหว' }, 'records.sensitive', true)], ['approve', 'return', 'reject']],
  [TYPES.registry, { en: 'Student record edit by the registrar', th: 'งานทะเบียนแก้ไขระเบียนประวัติ' }, [step('registrar', ANOTHER, 'records.approve', true)], ['approve', 'reject']],
  [TYPES.import, { en: 'Student record import', th: 'การนำเข้าระเบียนประวัติ' }, [step('registrar', ANOTHER, 'records.approve', true)], ['approve', 'reject']],
];

function registerTypes(registry, flowFor) {
  for (const [type, name, steps, actions] of DEFS) {
    registry.registerType(type, {
      feature: 'studentRecords',
      name,
      defaultSteps: steps,
      describe,
      href,
      actions,
      guard: (c, opts) => flowFor(opts.db).records.guard(c, opts),
      eligible: (c, user, { db }) => flowFor(db).records.eligible(c, user),
      cancellable,
      hiddenFrom: (c, user, { db }) => flowFor(db).records.hiddenFrom(c, user),
      currentUnit: (c, { db }) => flowFor(db).records.currentUnit(c),
      onDecided: (c, { db }) => flowFor(db).records.onDecided(c),
    });
  }
}

const createRecordFlow = (deps) => createRecords(deps);

module.exports = { registerTypes, createRecordFlow, TYPES, DEFS };
