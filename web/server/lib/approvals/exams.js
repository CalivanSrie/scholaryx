'use strict';

const { createExamService, TYPE } = require('../exams');
const F = require('./facts');
const { personal } = require('../exams/live');

const STEPS = [{
  id: 'approve', name: { en: 'Approval to publish', th: 'อนุมัติประกาศตารางสอบ' }, approvers: [{ kind: 'permission', permission: 'exams.approve' }],
  mode: 'any', parallel: false, slaHours: 72, escalateTo: null, requireProof: true,
}];

function describe(c) {
  const p = c.payload || {};
  return [
    { key: 'batchId', label: { en: 'Batch', th: 'ชุดตารางสอบ' }, value: String(p.batchId || '') },
    { label: { en: 'Term', th: 'ภาคเรียน' }, value: String(p.termId || '') },
    { label: { en: 'Exam slots', th: 'จำนวนรายการสอบ' }, value: String(p.count || 0) },
  ];
}

function registerTypes(registry, flowFor) {
  const x = (db) => flowFor(db).exams;
  registry.registerType(TYPE, {
    feature: 'examTimetable',
    name: { en: 'Exam timetable to publish', th: 'ตารางสอบที่ขอประกาศ' },
    defaultSteps: STEPS,
    describe,
    facts: F.exams,
    href: (c) => `/exam-office?case=${encodeURIComponent(c.id)}`,
    actions: ['approve', 'return', 'reject'],
    forceProof: true,
    requiredSteps: ['approve'],
    guard: (c, opts) => x(opts.db).guard(c, opts),
    eligible: (c, user, { db, step = null }) => x(db).eligible(c, user, step),
    personal,
    hiddenFrom: (c, user, { db }) => x(db).hiddenFrom(c, user),
    onDecided: (c, { db }) => x(db).onDecided(c),
  });
}

const createExamFlow = (deps) => createExamService(deps);

module.exports = { registerTypes, createExamFlow, TYPE, STEPS };
