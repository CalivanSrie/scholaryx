'use strict';

const EV = require('../evaluation');
const F = require('./facts');

const STEPS = [{
  id: 'approve', name: { en: 'Approval to open the evaluation', th: 'อนุมัติเปิดการประเมินการสอน' }, approvers: [{ kind: 'permission', permission: 'evaluation.manage' }],
  mode: 'any', parallel: false, slaHours: 72, escalateTo: null, requireProof: true,
}];

function describe(c) {
  const p = c.payload || {};
  return [
    { key: 'roundId', label: { en: 'Round', th: 'รอบการประเมิน' }, value: String(p.roundId || '') },
    { label: { en: 'Term', th: 'ภาคเรียน' }, value: String(p.termId || '') },
    { label: { en: 'Unit', th: 'หน่วยงาน' }, value: String(c.unitId || '') },
    { label: { en: 'Sections', th: 'จำนวนกลุ่มเรียน' }, value: String(p.count || 0) },
  ];
}

function registerTypes(registry, flowFor) {
  const x = (db) => flowFor(db).evaluation;
  registry.registerType(EV.TYPE, {
    feature: 'evaluation',
    name: { en: 'Teaching evaluation round to open', th: 'รอบประเมินการสอนที่ขอเปิด' },
    defaultSteps: STEPS,
    describe,
    facts: F.inTerm({ en: 'Sections', th: 'จำนวนกลุ่มเรียน' }),
    href: (c) => `/evaluation-office?case=${encodeURIComponent(c.id)}`,
    actions: ['approve', 'return', 'reject'],
    forceProof: true,
    requiredSteps: ['approve'],
    guard: (c, opts) => x(opts.db).guard(c, opts),
    eligible: (c, user, { db, step = null }) => x(db).eligible(c, user, step),
    personal: () => false,
    hiddenFrom: (c, user, { db }) => x(db).hiddenFrom(c, user),
    onDecided: (c, { db }) => x(db).onDecided(c),
  });
}

const createEvaluationFlow = (deps) => EV.createEvaluation(deps);

module.exports = { registerTypes, createEvaluationFlow, TYPE: EV.TYPE, STEPS };
