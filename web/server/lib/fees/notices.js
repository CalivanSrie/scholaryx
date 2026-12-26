'use strict';

const { instantOf } = require('../bookings/rules');
const L = require('./ledger');

const EVENTS = {
  fee_invoice_issued: { en: 'invoice issued, due {due}', th: 'ออกใบแจ้งหนี้แล้ว ครบกำหนด {due}' },
  fee_due_soon: { en: 'due within 7 days ({due})', th: 'ครบกำหนดชำระภายใน 7 วัน ({due})' },
  fee_overdue: { en: 'overdue since {due}', th: 'เกินกำหนดชำระตั้งแต่ {due}' },
  fee_payment_confirmed: { en: 'payment confirmed, receipt issued', th: 'ยืนยันการชำระแล้ว ออกใบเสร็จแล้ว' },
  fee_payment_rejected: { en: 'payment not confirmed', th: 'ไม่ยืนยันการชำระ' },
  fee_plan_approved: { en: 'installment plan approved', th: 'อนุมัติการผ่อนชำระแล้ว' },
  fee_plan_rejected: { en: 'installment plan not approved', th: 'ไม่อนุมัติการผ่อนชำระ' },
};

module.exports = function notices(svc) {
  const { db } = svc;
  const fill = (text, due) => text.replace('{due}', due);

  svc.noticesFor = async (user, since) => {
    if (!svc.on() || !user || !svc.rights.active(user)) return [];
    const from = new Date(since).toISOString();
    const now = svc.nowIso();
    const tz = svc.timezone();
    const out = [];
    const add = (kind, number, at, href, due = '', event = kind) => out.push({ kind, at, href, title: { en: `${number}: ${fill(EVENTS[event].en, due)}`, th: `${number}: ${fill(EVENTS[event].th, due)}` } });
    if (svc.rights.isStudent(user)) {
      const grace = svc.config().hold.graceDays;
      const [fresh, open, decided, plans] = await Promise.all([
        db.listFeeInvoices({ studentId: user.id, status: 'issued', issuedSince: from, limit: 50 }),
        db.listFeeInvoices({ studentId: user.id, status: 'issued', outstanding: true, limit: 100 }),
        db.listFeePayments({ studentId: user.id, status: ['confirmed', 'rejected'], decidedSince: from, limit: 50 }),
        db.listFeePlans({ studentId: user.id, status: ['approved', 'rejected'], decidedSince: from, limit: 20 }),
      ]);
      for (const i of fresh) add('fee_invoice_issued', i.number, i.issuedAt, `/fees?invoice=${encodeURIComponent(i.id)}`, i.dueOn);
      const approved = open.length ? new Map((await db.listFeePlans({ invoiceIds: open.map((i) => i.id), status: 'approved', limit: 200 })).map((p) => [p.invoiceId, p])) : new Map();
      const today = svc.today();
      for (const i of open) {
        const href = `/fees?invoice=${encodeURIComponent(i.id)}`;
        const plan = approved.get(i.id);
        const dates = plan ? plan.parts.map((x) => x.dueOn) : [i.dueOn];
        const unpaid = plan ? new Set(L.unpaidParts(plan, i.outstandingSatang).map((x) => x.dueOn)) : null;
        for (const due of dates) {
          const soon = instantOf(svc.addDays(due, -7), '00:00', tz);
          const next = plan ? L.nextPart(plan, i.outstandingSatang) : null;
          if (soon >= from && soon <= now && (!plan || (next && next.dueOn === due))) add('fee_due_soon', i.number, soon, href, due);
          const late = instantOf(svc.addDays(due, 1 + grace), '00:00', tz);
          if (late >= from && late <= now && (!plan || (unpaid.has(due) && L.planDue(plan, i.outstandingSatang, today, grace, svc.addDays) > 0))) add('fee_overdue', i.number, late, href, due);
        }
      }
      const ids = [...new Set([...decided.map((p) => p.invoiceId), ...plans.map((p) => p.invoiceId)])];
      const numbers = new Map((ids.length ? await db.listFeeInvoices({ ids, studentId: user.id, limit: 200 }) : []).map((i) => [i.id, i.number]));
      for (const p of decided) {
        if (p.reason === 'withdrawn') continue;
        add(p.status === 'confirmed' ? 'fee_payment_confirmed' : 'fee_payment_rejected', numbers.get(p.invoiceId) || '', p.decidedAt, `/fees?invoice=${encodeURIComponent(p.invoiceId)}`);
      }
      for (const p of plans) add('fee_plan_decided', numbers.get(p.invoiceId) || '', p.decidedAt, `/fees?invoice=${encodeURIComponent(p.invoiceId)}`, '', p.status === 'approved' ? 'fee_plan_approved' : 'fee_plan_rejected');
    }
    if (svc.rights.managesRoot(user)) {
      const state = svc.chainState();
      if (state.found > 0 && state.at && state.at >= from) {
        out.push({ kind: 'fees_chain_broken', at: state.at, href: '/fees-office#report', title: { en: `Ledger check found breaks: ${state.found}`, th: `การตรวจบัญชีพบความผิดปกติ: ${state.found} รายการ` } });
      }
    }
    return out;
  };
};
