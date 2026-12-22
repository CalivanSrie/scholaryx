'use strict';

const { createIntegrity, TYPE } = require('../integrity');
const { subjectUnit } = require('../workflow/types');

const step = (id, name, permission) => ({ id, name, approvers: [{ kind: 'permission', permission }], mode: 'any', parallel: false, slaHours: 72, escalateTo: null, requireProof: true });

const STEPS = [
  step('investigate', { en: 'Investigation', th: 'การสอบสวน' }, 'integrity.manage'),
  step('decide', { en: 'Decision', th: 'การตัดสิน' }, 'integrity.decide'),
];

function registerTypes(registry, flowFor) {
  const t = (db) => flowFor(db).integrity;
  registry.registerType(TYPE, {
    feature: 'integrity',
    name: { en: 'Academic integrity case', th: 'กรณีความซื่อสัตย์ทางวิชาการ' },
    defaultSteps: STEPS,
    describe: (c) => [{ label: { en: 'Case', th: 'กรณี' }, value: String((c.payload || {}).integrityId || '') }],
    href: (c) => `/integrity?case=${encodeURIComponent(c.id)}`,
    actions: (c, s) => (s && s.stepId === 'investigate' ? ['approve', 'reject'] : ['approve', 'return', 'reject']),
    forceProof: true,
    requiredSteps: ['investigate', 'decide'],
    guard: (c, opts) => t(opts.db).guard(c, opts),
    eligible: (c, user, { db, step = null }) => t(db).eligible(c, user, step),
    hiddenFrom: (c, user) => Boolean(user) && user.id === c.subjectUserId,
    cancellable: () => false,
    currentUnit: subjectUnit,
    onDecided: (c, { db }) => t(db).onDecided(c),
  });
}

const createIntegrityFlow = (deps) => createIntegrity(deps);

module.exports = { registerTypes, createIntegrityFlow, TYPE, STEPS };
