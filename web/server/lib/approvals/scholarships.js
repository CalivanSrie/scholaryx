'use strict';

const { createScholarships, TYPE } = require('../scholarships');
const F = require('./facts');

const STEPS = [
  {
    id: 'advisor', name: { en: 'Advisor', th: 'อาจารย์ที่ปรึกษา' }, approvers: [{ kind: 'context', key: 'advisor' }], onlyIf: 'advisor',
    mode: 'any', parallel: false, slaHours: 120, escalateTo: null, requireProof: false,
  },
  {
    id: 'committee', name: { en: 'Scholarship committee', th: 'คณะกรรมการทุน' }, approvers: [{ kind: 'context', key: 'committee' }],
    mode: 'any', parallel: false, slaHours: 336, escalateTo: null, requireProof: false,
  },
  {
    id: 'finance', name: { en: 'Finance (award)', th: 'การเงิน (อนุมัติผลทุน)' }, approvers: [{ kind: 'permission', permission: 'scholarships.award' }],
    mode: 'any', parallel: false, slaHours: 168, escalateTo: null, requireProof: true,
  },
];

function describe(c) {
  const p = c.payload || {};
  const h = [...(c.history || [])].reverse().find((x) => x && (x.action === 'started' || x.action === 'revised'));
  return [
    { key: 'applicationId', label: { en: 'Application', th: 'ใบสมัคร' }, value: String(p.applicationId || '') },
    { key: 'callCode', label: { en: 'Scholarship', th: 'ทุน' }, value: String(c.title && c.title.en ? c.title.en.replace(/^Scholarship application:? /, '') : '') },
    { label: { en: 'Submitted on', th: 'วันที่ส่ง' }, value: typeof p.submittedOn === 'string' ? p.submittedOn : h && h.at ? String(h.at).slice(0, 10) : '' },
  ];
}

function registerTypes(registry, flowFor) {
  const x = (db) => flowFor(db).scholarships;
  registry.registerType(TYPE, {
    feature: 'scholarships',
    name: { en: 'Scholarship application', th: 'ใบสมัครทุนการศึกษา' },
    defaultSteps: STEPS,
    describe,
    facts: F.scholarship,
    href: (c, user, { db }) => x(db).caseHref(c, user),
    actions: ['approve', 'reject', 'return'],
    requiredSteps: ['committee', 'finance'],
    guard: (c, opts) => x(opts.db).guard(c, opts),
    eligible: (c, user, { db, step = null }) => x(db).eligible(c, user, step),
    personal: () => true,
    cancellable: (c, user, { db } = {}) => Boolean(user) && user.id === c.subjectUserId && ['pending', 'returned'].includes(c.status) && x(db).rights.active(user),
    hiddenFrom: (c, user, { db }) => x(db).hiddenFrom(c, user),
    ownerMask: (c, user, { db }) => x(db).ownerMask(c),
    quiet: true,
    noMail: true,
    onDecided: (c, { db }) => x(db).onDecided(c),
  });
}

const createScholarshipFlow = (deps) => createScholarships(deps);

module.exports = { registerTypes, createScholarshipFlow, TYPE, STEPS };
