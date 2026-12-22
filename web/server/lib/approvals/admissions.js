'use strict';

const review = require('../admissions/review');

const { TYPES, FEATURE } = review;

const APPLICATION_STEPS = [{
  id: 'committee', name: { en: 'Admission committee', th: 'คณะกรรมการคัดเลือก' }, approvers: [{ kind: 'context', key: 'committee' }],
  mode: 'all', parallel: false, slaHours: 336, escalateTo: null, requireProof: false,
}];

const RESULTS_STEPS = [{
  id: 'decide', name: { en: 'Approval of the admission results', th: 'การอนุมัติผลการคัดเลือก' }, approvers: [{ kind: 'permission', permission: 'admissions.decide' }],
  mode: 'any', parallel: false, slaHours: 168, escalateTo: null, requireProof: true,
}];

const text = (v) => (typeof v === 'string' ? v.slice(0, 80) : '');
const count = (v) => String(Number.isInteger(v) ? v : 0);

function describeApplication(c) {
  const p = c.payload || {};
  return [
    { key: 'applicationId', label: { en: 'Application', th: 'ใบสมัคร' }, value: text(p.number) || text(p.applicationId) },
  ];
}

function describeResults(c) {
  const p = c.payload || {};
  const n = p.counts || {};
  return [
    { key: 'roundId', label: { en: 'Admission round', th: 'รอบรับสมัคร' }, value: text(p.code) },
    { label: { en: 'Passed', th: 'ผ่านการคัดเลือก' }, value: count(n.passed) },
    { label: { en: 'Waiting list', th: 'สำรอง' }, value: count(n.waitlist) },
    { label: { en: 'Not passed', th: 'ไม่ผ่านการคัดเลือก' }, value: count(n.failed) },
  ];
}

function registerTypes(registry, flowFor) {
  const x = (db) => flowFor(db).admissions;
  registry.registerType(TYPES.application, {
    feature: FEATURE,
    name: { en: 'Admission application review', th: 'การพิจารณาใบสมัครเข้าศึกษา' },
    defaultSteps: APPLICATION_STEPS,
    describe: describeApplication,
    href: (c) => `/admissions-office?application=${encodeURIComponent(text((c.payload || {}).applicationId))}#review`,
    actions: ['approve'],
    requiredSteps: ['committee'],
    guard: (c, opts) => x(opts.db).applicationCase.guard(c, opts),
    eligible: (c, user, { db, step = null }) => x(db).applicationCase.eligible(c, user, step),
    personal: () => true,
    cancellable: () => false,
    quiet: true,
    noMail: true,
  });
  registry.registerType(TYPES.results, {
    feature: FEATURE,
    name: { en: 'Admission results', th: 'ผลการคัดเลือกเข้าศึกษา' },
    defaultSteps: RESULTS_STEPS,
    describe: describeResults,
    href: (c) => `/admissions-office?round=${encodeURIComponent(text((c.payload || {}).roundId))}#review`,
    actions: ['approve', 'reject'],
    forceProof: true,
    requiredSteps: ['decide'],
    guard: (c, opts) => x(opts.db).resultsCase.guard(c, opts),
    eligible: (c, user, { db, step = null }) => x(db).resultsCase.eligible(c, user, step),
    personal: () => true,
    cancellable: (c, user, { db } = {}) => x(db).resultsCase.cancellable(c, user),
    quiet: true,
    noMail: true,
    onDecided: (c, { db }) => x(db).resultsCase.onDecided(c),
  });
}

const createAdmissionsFlow = ({ ctx }) => review.forCtx(ctx);

module.exports = { registerTypes, createAdmissionsFlow, APPLICATION_STEPS, RESULTS_STEPS, TYPES };
