'use strict';

const CP = require('../competency');
const F = require('./facts');

const step = (id, name, approvers, requireProof = true) => ({ id, name, approvers, mode: 'any', parallel: false, slaHours: 72, escalateTo: null, requireProof });

const STEPS = [step('approve', { en: 'Approval of the results', th: 'อนุมัติผลสอบ' }, [{ kind: 'permission', permission: CP.APPROVE }])];

function registerTypes(registry, flowFor) {
  const s = (db) => flowFor(db).competency;
  registry.registerType(CP.TYPE, {
    feature: CP.FEATURE,
    name: { en: 'Competency test results', th: 'ผลสอบวัดสมรรถนะ' },
    defaultSteps: STEPS,
    describe: CP.describe,
    facts: F.competency,
    href: CP.href,
    actions: ['approve', 'return', 'reject'],
    forceProof: true,
    requiredSteps: ['approve'],
    guard: (c, opts) => s(opts.db).guard(c, opts),
    eligible: (c, user, { db, step: st = null }) => s(db).eligible(c, user, st),
    personal: () => false,
    hiddenFrom: (c, user, { db }) => s(db).hiddenFrom(c, user),
    onDecided: (c, { db }) => s(db).onDecided(c),
  });
}

const createCompetencyFlow = (deps) => CP.createCompetencyService(deps);

module.exports = { registerTypes, createCompetencyFlow, STEPS };
