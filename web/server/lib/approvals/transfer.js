'use strict';

const { createTransfer, TYPE } = require('../transfer');
const F = require('./facts');
const live = require('../transfer/live');
const { personal } = require('../exams/live');
const { subjectUnit } = require('../workflow/types');

const step = (id, name, approvers, { requireProof = false, slaHours = 72 } = {}) => ({ id, name, approvers, mode: 'any', parallel: false, slaHours, escalateTo: null, requireProof });
const HEAD = { en: 'Head of department', th: 'หัวหน้าสาขา' };
const ADVISOR = { en: 'Advisor', th: 'อาจารย์ที่ปรึกษา' };
const REGISTRAR = { en: 'Registrar', th: 'งานทะเบียน' };

const STEPS = [
  step('advisor', ADVISOR, [{ kind: 'advisor' }]),
  step('head', HEAD, [{ kind: 'role', roleId: 'department_head', scope: 'case' }]),
  step('registrar', REGISTRAR, [{ kind: 'permission', permission: 'transfer.approve' }], { requireProof: true }),
];

function registerTypes(registry, flowFor) {
  const t = (db) => flowFor(db).transfer;
  registry.registerType(TYPE, {
    feature: 'creditTransfer',
    name: { en: 'Credit transfer', th: 'การเทียบโอนหน่วยกิต' },
    defaultSteps: STEPS,
    describe: (c) => [
      { label: { en: 'Request', th: 'คำขอ' }, value: String((c.payload || {}).requestId || '') },
      { label: { en: 'Courses', th: 'จำนวนรายวิชา' }, value: String((c.payload || {}).count || 0) },
    ],
    facts: F.transfer,
    href: (c) => `/credit-transfer?case=${encodeURIComponent(c.id)}`,
    actions: ['approve', 'return', 'reject'],
    requiredSteps: ['registrar'],
    personal,
    guard: (c, opts) => t(opts.db).guard(c, opts),
    eligible: (c, user, { db, step = null }) => t(db).eligible(c, user, step),
    hiddenFrom: (c, user, { db }) => Boolean(user) && (user.id === c.subjectUserId || user.id === c.createdBy) && live.held(t(db).access, user),
    cancellable: (c, user) => Boolean(user) && user.id === c.subjectUserId,
    currentUnit: subjectUnit,
    onDecided: (c, { db }) => t(db).onDecided(c),
  });
}

const createTransferFlow = (deps) => createTransfer(deps);

module.exports = { registerTypes, createTransferFlow, TYPE, STEPS };
