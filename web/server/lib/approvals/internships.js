'use strict';

const { createInternships, TYPE } = require('../internships');
const F = require('./facts');

const STEPS = [
  {
    id: 'advisor', name: { en: 'Advisor', th: 'อาจารย์ที่ปรึกษา' }, approvers: [{ kind: 'context', key: 'advisor' }],
    mode: 'any', parallel: false, slaHours: 120, escalateTo: null, requireProof: false, onlyIf: 'advisor',
  },
  {
    id: 'office', name: { en: 'Internship office', th: 'งานฝึกงาน' }, approvers: [{ kind: 'permission', permission: 'internships.manage' }],
    mode: 'any', parallel: false, slaHours: 168, escalateTo: null, requireProof: false,
  },
];

function registerTypes(registry, flowFor) {
  const x = (db) => flowFor(db).internships;
  registry.registerType(TYPE, {
    feature: 'internships',
    name: { en: 'Internship application', th: 'คำขอฝึกงาน' },
    defaultSteps: STEPS,
    describe: (c) => {
      const p = c.payload || {};
      return [
        { key: 'internshipId', label: { en: 'Internship', th: 'การฝึกงาน' }, value: String(p.internshipId || '') },
        { label: { en: 'Term', th: 'ภาคเรียน' }, value: String(p.termId || '') },
        { label: { en: 'Kind', th: 'ประเภท' }, value: String(p.kind || '') },
        { label: { en: 'From', th: 'ตั้งแต่' }, value: String(p.fromDate || '') },
      ];
    },
    facts: F.internship,
    href: (c, user, { db } = {}) => {
      if (user && user.id === c.subjectUserId) return `/internships?id=${encodeURIComponent(String((c.payload || {}).internshipId || ''))}`;
      return !user || !db || x(db).rights.managesAny(user) ? `/internships-office?case=${encodeURIComponent(c.id)}` : '';
    },
    quiet: true,
    tells: true,
    noMail: true,
    actions: ['approve', 'reject', 'return'],
    requiredSteps: ['office'],
    guard: (c, opts) => x(opts.db).guard(c, opts),
    eligible: (c, user, { db, step = null }) => x(db).eligible(c, user, step),
    personal: () => true,
    cancellable: (c, user) => Boolean(user) && user.id === c.subjectUserId && ['pending', 'returned'].includes(c.status),
    hiddenFrom: (c, user, { db }) => x(db).hiddenFrom(c, user),
    onDecided: (c, { db }) => x(db).onDecided(c),
  });
}

const createInternshipFlow = (deps) => createInternships(deps);

module.exports = { registerTypes, createInternshipFlow, TYPE, STEPS };
