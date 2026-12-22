'use strict';

const OUTSTANDING_LINK = { href: '/fees#outstanding', label: { en: 'See outstanding fees', th: 'ดูยอดค้างชำระ' } };
const INVOICE_LABEL = { en: 'Print the payment slip', th: 'พิมพ์ใบแจ้งชำระเงิน' };
const GRAD_LABEL = { en: 'Graduation fee invoice', th: 'ใบแจ้งยอดค่าแจ้งสำเร็จการศึกษา' };

const feesOf = (db) => {
  try {
    const x = require('../approvals').flowFor(db).fees;
    return x && x.on() ? x : null;
  } catch {
    return null;
  }
};

const ctxFees = (ctx) => {
  const x = require('../approvals').attach(ctx).fees;
  if (!x || !x.on()) {
    const err = new Error('fees_unavailable');
    err.code = 'fees_unavailable';
    throw err;
  }
  return x;
};

function hook() {
  let blocks = null;
  let grad = null;
  let credits = null;
  try {
    blocks = require('../registration/blocks');
    grad = require('../graduation/hooks');
    credits = require('../fee-credits');
  } catch {
    return false;
  }
  blocks.useBlock({
    key: 'fees_outstanding',
    feature: 'fees',
    blocked: async ({ db, studentId }) => {
      const x = feesOf(db);
      if (!x || !x.config().hold.registration) return null;
      const due = await db.feeOverdue({ studentId, today: x.today(), graceDays: x.config().hold.graceDays });
      return due.invoices > 0 ? { code: 'fees_outstanding', link: OUTSTANDING_LINK } : null;
    },
  });
  blocks.useLink({
    key: 'fees_invoice',
    feature: 'fees',
    link: async ({ db, studentId, termId }) => {
      const x = feesOf(db);
      if (!x || !termId) return null;
      const [inv] = await db.listFeeInvoices({ studentId, termId, kind: 'term', status: 'issued', limit: 1 });
      return inv ? { href: `/fees?invoice=${encodeURIComponent(inv.id)}`, label: INVOICE_LABEL } : null;
    },
  });
  grad.useGraduationLink({
    key: 'fees_graduation',
    feature: 'fees',
    link: async ({ db, studentId, application }) => {
      const x = feesOf(db);
      if (!x || !application || !application.id) return null;
      const inv = await db.getFeeInvoiceBySource(`grad|${application.id}`);
      return inv && inv.studentId === studentId && inv.status === 'issued' ? { href: '/fees#graduation', label: GRAD_LABEL } : null;
    },
  });
  credits.useCreditSink({
    grant: async (ctx, args) => ctxFees(ctx).grantCredit(args),
    withdraw: async (ctx, args) => ctxFees(ctx).withdrawCredit(args),
    status: async (ctx, idemKey) => ctxFees(ctx).creditStatus(idemKey),
  });
  return true;
}

const hooked = hook();

module.exports = { hooked, hook, OUTSTANDING_LINK };
