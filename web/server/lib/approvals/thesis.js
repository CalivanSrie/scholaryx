'use strict';

const { createThesis, TYPES } = require('../thesis');
const F = require('./facts');
const live = require('../transfer/live');
const { personal } = require('../exams/live');
const { subjectUnit } = require('../workflow/types');

const step = (id, name, approvers, { requireProof = false } = {}) => ({ id, name, approvers, mode: 'any', parallel: false, slaHours: 72, escalateTo: null, requireProof });
const HEAD = { en: 'Head of department', th: 'หัวหน้าสาขา' };
const ADVISOR = { en: 'Thesis advisor', th: 'อาจารย์ที่ปรึกษาวิทยานิพนธ์' };
const REGISTRAR = { en: 'Graduate studies office', th: 'งานบัณฑิตศึกษา' };
const head = () => step('head', HEAD, [{ kind: 'role', roleId: 'department_head', scope: 'case' }]);
const advisor = () => step('advisor', ADVISOR, [{ kind: 'context', key: 'advisors' }]);
const registrar = (requireProof) => step('registrar', REGISTRAR, [{ kind: 'permission', permission: 'thesis.manage' }], { requireProof });

const DEFS = [
  [TYPES.topic, { en: 'Thesis topic', th: 'หัวข้อวิทยานิพนธ์/โครงงาน' }, [advisor(), head()], ['approve', 'return', 'reject'], false, ['advisor']],
  [TYPES.result, { en: 'Thesis examination result', th: 'ผลสอบวิทยานิพนธ์/โครงงาน' }, [head(), registrar(true)], ['approve', 'return'], true, ['registrar']],
  [TYPES.submission, { en: 'Final thesis file', th: 'ไฟล์วิทยานิพนธ์ฉบับสมบูรณ์' }, [advisor(), registrar(true)], ['approve', 'return'], false, ['registrar']],
];

function describe(c) {
  const p = c.payload || {};
  return [
    { label: { en: 'Thesis', th: 'วิทยานิพนธ์/โครงงาน' }, value: String(p.thesisId || '') },
    ...(p.eventId ? [{ label: { en: 'Examination', th: 'การสอบ' }, value: String(p.eventId) }] : []),
    ...(p.submissionId ? [{ label: { en: 'Round', th: 'ครั้งที่ส่ง' }, value: String(p.round || '') }] : []),
  ];
}

function registerTypes(registry, flowFor) {
  const t = (db) => flowFor(db).thesis;
  for (const [type, name, steps, actions, forceProof, requiredSteps] of DEFS) {
    registry.registerType(type, {
      feature: 'thesis',
      name,
      defaultSteps: steps,
      describe,
      facts: F.thesis,
      href: (c) => `/thesis?case=${encodeURIComponent(c.id)}`,
      actions,
      forceProof,
      requiredSteps,
      personal,
      guard: (c, opts) => t(opts.db).guard(c, opts),
      eligible: (c, user, { db, step = null }) => t(db).eligible(c, user, step),
      hiddenFrom: (c, user, { db }) => Boolean(user) && (user.id === c.subjectUserId || user.id === c.createdBy) && live.held(t(db).access, user),
      cancellable: (c, user) => Boolean(user) && user.id === c.subjectUserId && c.type !== TYPES.result,
      currentUnit: subjectUnit,
      onDecided: (c, { db }) => t(db).onDecided(c),
    });
  }
}

const createThesisFlow = (deps) => createThesis(deps);

module.exports = { registerTypes, createThesisFlow, TYPES, DEFS };
