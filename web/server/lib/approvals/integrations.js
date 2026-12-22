'use strict';

const IG = require('../integrations');

const STEPS = [{
  id: 'admin', name: { en: 'Second connections administrator', th: 'ผู้ดูแลการเชื่อมต่ออีกคนหนึ่ง' }, approvers: [{ kind: 'permission', permission: IG.RIGHT }],
  mode: 'any', parallel: false, slaHours: 72, escalateTo: null, requireProof: true,
}];

function describe(c) {
  const p = c.payload || {};
  return [
    { key: 'key', label: { en: 'API key', th: 'คีย์ API' }, value: String(p.keyId || '') },
    { label: { en: 'What it may read', th: 'สิ่งที่อ่านได้' }, value: Array.isArray(p.scopes) ? p.scopes.filter((s) => typeof s === 'string').join(', ') : '' },
  ];
}

function registerTypes(registry, flowFor) {
  const x = (db) => flowFor(db).integrations;
  registry.registerType(IG.TYPE, {
    feature: IG.FEATURE,
    quiet: true,
    noMail: true,
    name: { en: 'API key with personal data', th: 'คีย์ API ที่อ่านข้อมูลส่วนบุคคล' },
    defaultSteps: STEPS,
    describe,
    href: (c) => `/integrations?case=${encodeURIComponent(c.id)}#keys`,
    actions: ['approve', 'reject'],
    forceProof: true,
    requiredSteps: ['admin'],
    guard: (c, opts) => x(opts.db).guard(c, opts),
    eligible: (c, user, { db, step = null }) => x(db).eligible(c, user, step),
    personal: () => true,
    cancellable: (c, user) => Boolean(user) && user.id === c.createdBy && c.status === 'pending',
    onDecided: (c, { db }) => x(db).onDecided(c),
  });
}

const createIntegrationsFlow = ({ ctx }) => IG.forCtx(ctx);

module.exports = { registerTypes, createIntegrationsFlow, describe, STEPS };
