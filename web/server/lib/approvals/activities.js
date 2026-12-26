'use strict';

const { createActivities, TYPE } = require('../activities');
const F = require('./facts');

const STEPS = [{
  id: 'office', name: { en: 'Student activities office', th: 'งานกิจกรรมนักศึกษา' }, approvers: [{ kind: 'permission', permission: 'activities.manage' }],
  mode: 'any', parallel: false, slaHours: 168, escalateTo: null, requireProof: false,
}];

function registerTypes(registry, flowFor) {
  const x = (db) => flowFor(db).activities;
  registry.registerType(TYPE, {
    feature: 'activities',
    quiet: true,
    noMail: true,
    name: { en: 'Activity hours claim', th: 'คำขอชั่วโมงกิจกรรมจากภายนอก' },
    defaultSteps: STEPS,
    describe: (c) => [
      { key: 'claimId', label: { en: 'Claim', th: 'คำขอ' }, value: String((c.payload || {}).claimId || '') },
      { label: { en: 'Category', th: 'ประเภท' }, value: String((c.payload || {}).category || '') },
      { label: { en: 'Date', th: 'วันที่' }, value: String((c.payload || {}).on || '') },
      { label: { en: 'Minutes', th: 'นาที' }, value: String((c.payload || {}).minutes || '') },
    ],
    facts: F.activity(x),
    href: (c) => `/activities-office?case=${encodeURIComponent(c.id)}`,
    actions: ['approve', 'reject'],
    requiredSteps: ['office'],
    guard: (c, opts) => x(opts.db).guard(c, opts),
    eligible: (c, user, { db, step = null }) => x(db).eligible(c, user, step),
    personal: () => true,
    cancellable: (c, user) => Boolean(user) && user.id === c.subjectUserId && c.status === 'pending',
    hiddenFrom: (c, user, { db }) => x(db).hiddenFrom(c, user),
    onDecided: (c, { db }) => x(db).onDecided(c),
  });
}

const createActivityFlow = (deps) => createActivities(deps);

module.exports = { registerTypes, createActivityFlow, TYPE, STEPS };
