'use strict';

const { createAssistService, TYPE } = require('../assistance');
const { personal } = require('../exams/live');

const STEPS = [{
  id: 'assist', name: { en: 'Special assistance office', th: 'ผู้ดูแลความช่วยเหลือพิเศษ' }, approvers: [{ kind: 'permission', permission: 'assist.manage' }],
  mode: 'any', parallel: false, slaHours: 72, escalateTo: null, requireProof: true,
}];

function describe(c) {
  const p = c.payload || {};
  return [
    { key: 'requestId', label: { en: 'Request', th: 'คำขอ' }, value: String(p.requestId || '') },
    { label: { en: 'Arrangements asked', th: 'จำนวนรายการที่ขอ' }, value: String(p.count || 0) },
  ];
}

function registerTypes(registry, flowFor) {
  const x = (db) => flowFor(db).assistance;
  registry.registerType(TYPE, {
    feature: 'assistance',
    name: { en: 'Special assistance request', th: 'คำขอความช่วยเหลือพิเศษ' },
    defaultSteps: STEPS,
    describe,
    href: (c, user) => (user && user.id === c.subjectUserId ? `/assistance?case=${encodeURIComponent(c.id)}` : `/assistance?case=${encodeURIComponent(c.id)}#office`),
    actions: ['approve', 'return', 'reject'],
    forceProof: true,
    requiredSteps: ['assist'],
    guard: (c, opts) => x(opts.db).guard(c, opts),
    eligible: (c, user, { db, step = null }) => x(db).eligible(c, user, step),
    personal,
    hiddenFrom: (c, user, { db }) => x(db).hiddenFrom(c, user),
    onDecided: (c, { db }) => x(db).onDecided(c),
  });
}

const createAssistFlow = (deps) => createAssistService(deps);

module.exports = { registerTypes, createAssistFlow, TYPE, STEPS };
