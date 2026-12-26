'use strict';

const G = require('../graduation');
const F = require('./facts');

const step = (id, name, approvers, requireProof = true) => ({ id, name, approvers, mode: 'any', parallel: false, slaHours: 72, escalateTo: null, requireProof });

const STEPS = [
  step('registrar', { en: 'Graduation check by the registrar', th: 'งานทะเบียนตรวจสอบการสำเร็จการศึกษา' }, [{ kind: 'permission', permission: G.MANAGE }]),
  step('dean', { en: 'Dean', th: 'คณบดี' }, [{ kind: 'role', roleId: 'dean', scope: 'case' }]),
];

function registerTypes(registry, flowFor) {
  const g = (db) => flowFor(db).graduation;
  registry.registerType(G.TYPE, {
    feature: G.FEATURE,
    name: { en: 'Graduation application', th: 'คำขอสำเร็จการศึกษา' },
    defaultSteps: STEPS,
    describe: G.describe,
    facts: F.graduation,
    href: G.href,
    actions: ['approve', 'return', 'reject'],
    forceProof: true,
    requiredSteps: ['registrar'],
    guard: (c, opts) => g(opts.db).guard(c, opts),
    eligible: (c, user, { db, step: s = null }) => g(db).eligible(c, user, s),
    personal: () => false,
    hiddenFrom: (c, user, { db }) => g(db).hiddenFrom(c, user),
    onDecided: (c, { db }) => g(db).onDecided(c),
  });
}

const createGraduationFlow = (deps) => G.createGraduationService(deps);

module.exports = { registerTypes, createGraduationFlow, STEPS };
