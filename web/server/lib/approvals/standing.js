'use strict';

const SV = require('../standing');
const F = require('./facts');

const step = (id, name, approvers, requireProof = true) => ({ id, name, approvers, mode: 'any', parallel: false, slaHours: 72, escalateTo: null, requireProof });

const STEPS = [
  step('registrar', { en: 'Check by the registrar', th: 'งานทะเบียนตรวจสอบ' }, [{ kind: 'permission', permission: SV.MANAGE }]),
  step('dean', { en: 'Dean', th: 'คณบดี' }, [{ kind: 'role', roleId: 'dean', scope: 'case' }]),
];

function registerTypes(registry, flowFor) {
  const s = (db) => flowFor(db).standing;
  registry.registerType(SV.TYPE, {
    feature: SV.FEATURE,
    name: { en: 'Academic standing of a term', th: 'สถานภาพทางวิชาการประจำภาค' },
    defaultSteps: STEPS,
    describe: SV.describe,
    facts: F.inTerm(),
    href: SV.href,
    actions: ['approve', 'return'],
    forceProof: true,
    requiredSteps: ['registrar'],
    guard: (c, opts) => s(opts.db).guard(c, opts),
    eligible: (c, user, { db, step: st = null }) => s(db).eligible(c, user, st),
    personal: () => false,
    hiddenFrom: (c, user, { db }) => s(db).hiddenFrom(c, user),
    onDecided: (c, { db }) => s(db).onDecided(c),
  });
}

const createStandingFlow = (deps) => SV.createStandingService(deps);

module.exports = { registerTypes, createStandingFlow, STEPS };
