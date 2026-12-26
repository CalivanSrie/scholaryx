'use strict';

const { createRegistrationService } = require('../registration');
const F = require('./facts');
const { TYPES, personal, describe } = require('../registration/requests');

const step = (id, name, approvers, extra = {}) => ({ id, name, approvers, mode: 'any', parallel: false, slaHours: 72, escalateTo: null, requireProof: false, ...extra });
const REGISTRAR = { en: 'Registrar', th: 'งานทะเบียน' };

const REQUIRED = { [TYPES.request]: ['registrar'], [TYPES.import]: ['registrar'] };

const DEFS = [
  [TYPES.request, { en: 'Course registration request', th: 'คำขอลงทะเบียนรายวิชา' }, [
    step('advisor', { en: 'Advisor', th: 'อาจารย์ที่ปรึกษา' }, [{ kind: 'advisor' }], { escalateTo: { kind: 'role', roleId: 'department_head', scope: 'case' } }),
    step('head', { en: 'Head of department', th: 'หัวหน้าสาขา' }, [{ kind: 'role', roleId: 'department_head', scope: 'case' }], { onlyIf: 'exceptions' }),
    step('registrar', REGISTRAR, [{ kind: 'permission', permission: 'registration.approve' }], { slaHours: 48, requireProof: true }),
  ], ['approve', 'return', 'reject'], false],
  [TYPES.import, { en: 'Registration import', th: 'การนำเข้าการลงทะเบียน' }, [
    step('registrar', REGISTRAR, [{ kind: 'permission', permission: 'registration.approve' }], { requireProof: true }),
  ], ['approve', 'reject'], true],
];

function href(c, user) {
  if (c.type === TYPES.request && user && user.id === c.subjectUserId) return `/registration?case=${encodeURIComponent(c.id)}`;
  return `/registration-office?case=${encodeURIComponent(c.id)}`;
}

function registerTypes(registry, flowFor) {
  const r = (db) => flowFor(db).registration;
  for (const [type, name, steps, actions, forceProof] of DEFS) {
    registry.registerType(type, {
      feature: 'registration',
      name,
      defaultSteps: steps,
      describe,
      facts: F.registration,
      href,
      actions,
      forceProof,
      requiredSteps: REQUIRED[type],
      personal,
      guard: (c, opts) => r(opts.db).guard(c, opts),
      eligible: (c, user, { db, step: s = null }) => r(db).eligible(c, user, s),
      hiddenFrom: (c, user, { db }) => Boolean(user) && (user.id === c.subjectUserId || user.id === c.createdBy) && r(db).rights.held(user),
      onDecided: (c, { db }) => r(db).onDecided(c),
    });
  }
}

const createRegistrationFlow = (deps) => createRegistrationService(deps);

module.exports = { registerTypes, createRegistrationFlow, TYPES, DEFS, REQUIRED };
