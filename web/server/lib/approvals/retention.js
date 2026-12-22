'use strict';

const RT = require('../retention');

const STEPS = [{
  id: 'privacy', name: { en: 'Second privacy officer', th: 'เจ้าหน้าที่คุ้มครองข้อมูลส่วนบุคคลอีกคนหนึ่ง' }, approvers: [{ kind: 'permission', permission: RT.RIGHT }],
  mode: 'any', parallel: false, slaHours: 168, escalateTo: null, requireProof: true,
}];

function describe(c) {
  const p = c.payload || {};
  return [
    { key: 'kind', label: { en: 'Kind of data', th: 'ชนิดข้อมูล' }, value: String(p.key || '') },
    { label: { en: 'Keep for (days)', th: 'เก็บไว้ (วัน)' }, value: String(Number.isInteger(p.days) ? p.days : '') },
    { label: { en: 'Rows affected today', th: 'จำนวนรายการที่จะถูกล้างหากใช้วันนี้' }, value: String(Number.isInteger(p.count) ? p.count : 0) },
  ];
}

function registerTypes(registry, flowFor) {
  const x = (db) => flowFor(db).retention;
  registry.registerType(RT.TYPE, {
    feature: RT.FEATURE,
    quiet: true,
    noMail: true,
    name: { en: 'Data retention period', th: 'ระยะเวลาเก็บข้อมูล' },
    defaultSteps: STEPS,
    describe,
    href: () => '/privacy-office#retention',
    actions: ['approve', 'reject'],
    forceProof: true,
    requiredSteps: ['privacy'],
    guard: (c, opts) => x(opts.db).guard(c, opts),
    eligible: (c, user, { db, step = null }) => x(db).eligible(c, user, step),
    personal: () => true,
    cancellable: (c, user) => Boolean(user) && user.id === c.createdBy && c.status === 'pending',
    onDecided: (c, { db }) => x(db).onDecided(c),
  });
}

const createRetentionFlow = ({ ctx }) => RT.forCtx(ctx);

module.exports = { registerTypes, createRetentionFlow, describe, STEPS };
