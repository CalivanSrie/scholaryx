'use strict';

const { createFees, TYPES } = require('../fees');
const F = require('./facts');

const FACTS = { [TYPES.payment]: F.payment, [TYPES.batch]: F.bankFile, [TYPES.reversal]: F.correction, [TYPES.installment]: F.instalments };

const STEPS = [{
  id: 'finance', name: { en: 'Finance (a second person confirms)', th: 'การเงิน (ผู้ยืนยันคนที่สอง)' }, approvers: [{ kind: 'permission', permission: 'fees.confirm' }],
  mode: 'any', parallel: false, slaHours: 72, escalateTo: null, requireProof: true,
}];

const value = (v) => String(v === undefined || v === null ? '' : v);

const DEFS = [
  {
    type: TYPES.payment,
    name: { en: 'Payment to confirm', th: 'การชำระที่รอยืนยัน' },
    describe: (c) => [
      { key: 'paymentId', label: { en: 'Payment', th: 'การชำระ' }, value: value((c.payload || {}).paymentId) },
      { label: { en: 'Invoice', th: 'ใบแจ้งหนี้' }, value: value((c.payload || {}).number) },
      { label: { en: 'Channel', th: 'ช่องทาง' }, value: value((c.payload || {}).channel) },
      { label: { en: 'Paid on', th: 'วันที่ชำระ' }, value: value((c.payload || {}).paidOn) },
    ],
    guard: 'paymentGuard', eligible: 'paymentEligible', decided: 'paymentDecided', ownNotice: true,
  },
  {
    type: TYPES.batch,
    name: { en: 'Bank file to confirm', th: 'ไฟล์ธนาคารที่รอยืนยัน' },
    describe: (c) => [
      { key: 'batchId', label: { en: 'Bank file', th: 'ไฟล์ธนาคาร' }, value: value((c.payload || {}).batchId) },
      { label: { en: 'Rows', th: 'จำนวนรายการ' }, value: value((c.payload || {}).rows) },
      { label: { en: 'Imported on', th: 'นำเข้าเมื่อ' }, value: value(c.createdAt).slice(0, 10) },
    ],
    guard: 'batchGuard', eligible: 'batchEligible', decided: 'batchDecided',
  },
  {
    type: TYPES.reversal,
    name: { en: 'Fee correction', th: 'การแก้ไขรายการเงิน' },
    describe: (c) => [
      { label: { en: 'Correction', th: 'การแก้ไข' }, value: value((c.payload || {}).kind) },
      { label: { en: 'Number', th: 'เลขที่' }, value: value((c.payload || {}).number) },
      { label: { en: 'Reason', th: 'เหตุผล' }, value: value((c.payload || {}).reason) },
    ],
    guard: 'reversalGuard', eligible: 'reversalEligible', decided: 'reversalDecided',
    href: (c) => `/fees-office?${(c.payload || {}).kind === 'reissue_receipt' ? 'receipt' : 'invoice'}=${encodeURIComponent(value((c.payload || {}).number))}`,
  },
  {
    type: TYPES.installment,
    name: { en: 'Installment plan', th: 'การผ่อนชำระ' },
    describe: (c) => [
      { key: 'planId', label: { en: 'Plan', th: 'แผนผ่อนชำระ' }, value: value((c.payload || {}).planId) },
      { label: { en: 'Invoice', th: 'ใบแจ้งหนี้' }, value: value((c.payload || {}).number) },
      { label: { en: 'Parts', th: 'จำนวนงวด' }, value: value((c.payload || {}).parts) },
    ],
    guard: 'planGuard', eligible: 'planEligible', decided: 'planDecided', ownNotice: true,
    href: (c) => `/fees-office?invoice=${encodeURIComponent(value((c.payload || {}).number))}`,
  },
];

function registerTypes(registry, flowFor) {
  const x = (db) => flowFor(db).fees;
  for (const d of DEFS) {
    registry.registerType(d.type, {
      feature: 'fees',
      name: d.name,
      defaultSteps: STEPS,
      describe: d.describe,
      facts: FACTS[d.type],
      href: d.href || ((c) => `/fees-office?case=${encodeURIComponent(c.id)}`),
      actions: ['approve', 'reject'],
      requiredSteps: ['finance'],
      guard: (c, opts) => x(opts.db)[d.guard](c, opts),
      eligible: (c, user, { db, step = null }) => x(db)[d.eligible](c, user, step),
      personal: () => true,
      cancellable: (c, user) => Boolean(user) && user.id === c.createdBy && c.status === 'pending',
      hiddenFrom: (c, user, { db }) => x(db).live.hiddenFrom(c, user),
      ownNotice: d.ownNotice ? (c, user) => user.id === c.subjectUserId : null,
      onDecided: (c, { db }) => x(db)[d.decided](c),
    });
  }
}

const createFeeFlow = (deps) => createFees(deps);

module.exports = { registerTypes, createFeeFlow, TYPES, STEPS };
