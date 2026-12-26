'use strict';

const { createAbsenceService, TYPES } = require('../absences');
const F = require('./facts');
const { personal } = require('../exams/live');

const step = (id, name, approvers, { requireProof = false, slaHours = 72 } = {}) => ({ id, name, approvers, mode: 'any', parallel: false, slaHours, escalateTo: null, requireProof });
const TEACHER = step('teacher', { en: 'Teachers of the section', th: 'อาจารย์ผู้สอนกลุ่มเรียน' }, [{ kind: 'context', key: 'teachers' }]);
const HEAD = step('head', { en: 'Head of department', th: 'หัวหน้าสาขา' }, [{ kind: 'role', roleId: 'department_head', scope: 'case' }]);
const DEAN = step('dean', { en: 'Dean', th: 'คณบดี' }, [{ kind: 'role', roleId: 'dean', scope: 'case' }]);
const ADVISOR = step('advisor', { en: 'Advisor', th: 'อาจารย์ที่ปรึกษา' }, [{ kind: 'advisor' }]);
const REGISTRAR = (proof) => step('registrar', { en: 'Registrar', th: 'งานทะเบียน' }, [{ kind: 'permission', permission: 'absences.manage' }], { requireProof: proof });

const DEFS = [
  [TYPES.class, { en: 'Class leave', th: 'การลาเรียน' }, [TEACHER], ['approve', 'reject'], false, ['teacher']],
  [TYPES.makeup, { en: 'Missed exam and make-up exam', th: 'การขาดสอบและสอบชดเชย' }, [TEACHER, HEAD, REGISTRAR(true)], ['approve', 'return', 'reject'], false, ['teacher', 'registrar']],
  [TYPES.termleave, { en: 'Leave of absence for a term', th: 'การลาพักการศึกษา' }, [ADVISOR, HEAD, DEAN, REGISTRAR(true)], ['approve', 'return', 'reject'], true, ['registrar']],
];

function describe(c) {
  const p = c.payload || {};
  return [
    { key: 'absenceId', label: { en: 'Request', th: 'คำขอ' }, value: String(p.absenceId || '') },
    ...(p.sectionId ? [{ key: 'sectionId', label: { en: 'Section', th: 'กลุ่มเรียน' }, value: String(p.sectionId) }] : []),
    { label: { en: 'Cases in the request', th: 'จำนวนเรื่องในคำขอ' }, value: String(p.count || 0) },
  ];
}

function registerTypes(registry, flowFor) {
  const x = (db) => flowFor(db).absences;
  for (const [type, name, steps, actions, forceProof, requiredSteps] of DEFS) {
    registry.registerType(type, {
      feature: 'absences',
      name,
      defaultSteps: steps,
      describe,
      facts: F.absence(x),
      href: (c, user, { db } = {}) => {
        const teaches = ((c.context && c.context.teachers) || []).includes(user && user.id);
        return !user || !db || user.id === c.subjectUserId || teaches || x(db).can(user, 'absences.manage') ? `/absences?case=${encodeURIComponent(c.id)}` : '';
      },
      actions,
      forceProof,
      requiredSteps,
      guard: (c, opts) => x(opts.db).guard(c, opts),
      eligible: (c, user, { db, step: s = null }) => x(db).eligible(c, user, s),
      personal,
      hiddenFrom: (c, user, { db }) => x(db).hiddenFrom(c, user),
      onDecided: (c, { db }) => x(db).onDecided(c),
    });
  }
}

const createAbsenceFlow = (deps) => createAbsenceService(deps);

module.exports = { registerTypes, createAbsenceFlow, TYPES, DEFS };
