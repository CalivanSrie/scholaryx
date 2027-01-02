'use strict';

const crypto = require('node:crypto');
const money = require('../money');
const { startWithRecord, recordAtStart } = require('../workflow/start-with');

const REASONS = {
  reverse_payment: ['bounced', 'wrong_student', 'wrong_amount', 'duplicate'],
  reissue_receipt: ['wrong_details', 'language'],
  cancel_invoice: ['error', 'duplicate', 'waived'],
};
const PLAN_REASONS = ['income', 'family', 'other'];

module.exports = function corrections(svc) {
  const { db } = svc;
  const T = svc.TYPES;

  async function targetOf(kind, targetId) {
    if (kind === 'reverse_payment') {
      const p = svc.idOf('payment', targetId) ? await db.getFeePayment(targetId) : null;
      return p ? { row: p, studentId: p.studentId, number: (await db.getFeeInvoice(p.invoiceId) || {}).number || p.id } : null;
    }
    if (kind === 'reissue_receipt') {
      const r = svc.idOf('receipt', targetId) ? await db.getFeeReceipt(targetId) : null;
      return r ? { row: r, studentId: r.studentId, number: r.number } : null;
    }
    const i = svc.idOf('invoice', targetId) ? await db.getFeeInvoice(targetId) : null;
    return i ? { row: i, studentId: i.studentId, number: i.number } : null;
  }

  async function correctable(kind, row) {
    if (kind === 'reverse_payment') return row.status === 'confirmed' ? null : 'correction_changed';
    if (kind === 'reissue_receipt') return row.status === 'valid' ? null : 'correction_changed';
    if (row.status !== 'issued') return 'already_cancelled';
    if (await db.countFeePayments({ invoiceId: row.id, status: ['pending', 'confirmed'] })) return 'has_payments';
    return null;
  }

  async function replacementLines(spec, invoice, { fresh = false } = {}) {
    const items = new Map((await db.listFeeItems({ ids: spec.lines.map((l) => (l && typeof l.itemId === 'string' ? l.itemId : '')).filter(Boolean), limit: 200 })).map((x) => [x.id, x]));
    const priced = new Map();
    for (const l of invoice.lines || []) priced.set(l.itemId, [...(priced.get(l.itemId) || []), l.unitSatang]);
    const used = new Map();
    return spec.lines.map((l, i) => {
      const item = l && items.get(l.itemId);
      const quantity = l && l.quantity !== undefined ? l.quantity : 1;
      if (!item || (!priced.has(item.id) && !svc.itemFor(item, invoice.unitId))) return { error: [`replacement.lines.${i}.itemId`, 'invalid'] };
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) return { error: [`replacement.lines.${i}.quantity`, 'invalid'] };
      const prices = priced.get(item.id) || [];
      const n = used.get(item.id) || 0;
      used.set(item.id, n + 1);
      const asked = !fresh && l.unitSatang !== undefined ? l.unitSatang : item.defaultSatang;
      const unit = prices.length ? prices[Math.min(n, prices.length - 1)] : asked;
      if (!priced.has(item.id) && (!item.active || asked <= 0)) return { error: fresh && !item.active ? ['inactive'] : [`replacement.lines.${i}.itemId`, 'invalid'] };
      if (!money.isAmount(unit) || unit <= 0 || !money.isAmount(quantity * unit)) return { error: [`replacement.lines.${i}.quantity`, 'invalid'] };
      return { line: svc.lineOf(item, quantity, unit) };
    });
  }

  async function readReplacement(given, user, student, invoice) {
    if (given === undefined || given === null) return null;
    if (typeof given !== 'object' || Array.isArray(given) || !Array.isArray(given.lines) || !given.lines.length || given.lines.length > 30) throw svc.invalid({ replacement: 'invalid' });
    if (given.dueOn !== undefined && (!svc.validDate(given.dueOn) || given.dueOn < svc.today())) throw svc.invalid({ 'replacement.dueOn': 'invalid' });
    const built = await replacementLines(given, invoice, { fresh: true });
    const bad = built.find((b) => b.error);
    if (bad && bad.error[0] === 'inactive') throw svc.fail(409, 'item_inactive');
    if (bad) throw svc.invalid({ [bad.error[0]]: bad.error[1] });
    try {
      if (!money.isAmount(money.sum(built.map((b) => b.line.amountSatang)))) throw new RangeError('total');
    } catch {
      throw svc.invalid({ replacement: 'invalid' });
    }
    if (!svc.rights.collects(user, student)) throw svc.fail(403, 'forbidden');
    const billed = new Set((invoice.lines || []).map((l) => l.itemId));
    return { lines: built.map(({ line }) => ({ itemId: line.itemId, quantity: line.quantity, ...(billed.has(line.itemId) ? {} : { unitSatang: line.unitSatang }) })), dueOn: given.dueOn || null };
  }

  svc.askCorrection = async (user, given) => {
    const body = svc.plainBody(given);
    svc.onlyKeys(body, ['kind', 'targetId', 'reason', 'replacement', 'lang', 'idemKey']);
    const { key, hash } = svc.idem(body);
    if (typeof body.kind !== 'string' || !Object.hasOwn(REASONS, body.kind)) throw svc.invalid({ kind: 'invalid' });
    const target = await targetOf(body.kind, body.targetId);
    const student = target ? await db.findUserById(target.studentId) : null;
    if (!target || !student || !svc.rights.sees(user, student)) throw svc.fail(404, 'not_found');
    if (!svc.rights.collects(user, student)) throw svc.fail(403, 'forbidden');
    svc.notOwn(user, student);
    const caseId = svc.caseIdFor(`corr|${user.id}|${key}`);
    const had = typeof db.getCase === 'function' ? await db.getCase(caseId) : null;
    if (had) {
      if (had.type !== T.reversal || (had.payload || {}).h !== hash) throw svc.fail(409, 'idempotency_mismatch');
      return { caseId };
    }
    if (!REASONS[body.kind].includes(body.reason)) throw svc.invalid({ reason: 'invalid' });
    if (body.kind !== 'cancel_invoice' && body.replacement !== undefined) throw svc.invalid({ replacement: 'invalid' });
    const lang = body.lang === undefined ? null : body.lang;
    if (lang !== null && (body.kind !== 'reissue_receipt' || !svc.langs().includes(lang))) throw svc.invalid({ lang: 'invalid' });
    const replacement = body.kind === 'cancel_invoice' ? await readReplacement(body.replacement, user, student, target.row) : null;
    const blocked = await correctable(body.kind, target.row);
    if (blocked) throw svc.fail(409, blocked);
    await svc.startCase({
      id: caseId, type: T.reversal, subjectUserId: student.id, createdBy: user.id, unitId: student.orgUnitId,
      title: { en: `Correction ${target.number}`, th: `การแก้ไข ${target.number}` },
      payload: { kind: body.kind, targetId: target.row.id, reason: body.reason, version: target.row.version, number: target.number, lang, replacement, h: hash },
    });
    return { caseId };
  };

  svc.reversalGuard = async (c, { action, user }) => {
    const p = c.payload || {};
    if (action === 'cancel') {
      if (!user || !svc.rights.active(user) || user.id !== c.createdBy) throw svc.fail(404, 'not_found');
      return;
    }
    const target = REASONS[p.kind] ? await targetOf(p.kind, p.targetId) : null;
    if (!target || target.row.version !== p.version) throw svc.fail(409, 'correction_changed');
    if (action === 'approve') {
      const blocked = await correctable(p.kind, target.row);
      if (blocked === 'has_payments') throw svc.fail(409, 'has_payments');
      if (blocked) throw svc.fail(409, 'correction_changed');
      if (p.kind === 'cancel_invoice' && p.replacement && (await replacementOf(p.replacement, target.row, user ? user.id : 'system')) === false) throw svc.fail(409, 'correction_changed');
    }
  };

  svc.reversalEligible = async (c, user, step) => {
    if (!svc.rights.active(user)) return false;
    const p = c.payload || {};
    const target = REASONS[p.kind] ? await targetOf(p.kind, p.targetId) : null;
    if (!target || target.studentId === user.id) return false;
    const recorder = target.row.recordedBy || '';
    if (recorder === user.id) return false;
    return svc.live.eligible(c, user, step, { finance: { exclude: async (cc, u) => u.id === recorder || u.id === target.studentId } });
  };

  async function replacementOf(spec, invoice, by) {
    if (!spec) return null;
    const built = await replacementLines(spec, invoice);
    if (built.some((b) => b.error)) return false;
    const lines = built.map((b) => b.line);
    let totalSatang;
    try {
      totalSatang = money.sum(lines.map((l) => l.amountSatang));
    } catch {
      return false;
    }
    if (!money.isAmount(totalSatang)) return false;
    return {
      studentId: invoice.studentId, unitId: invoice.unitId, termId: invoice.termId, kind: invoice.kind, currency: invoice.currency, dueOn: spec.dueOn && spec.dueOn >= svc.today() ? spec.dueOn : svc.addDays(svc.today(), svc.config().dueDays),
      lines, totalSatang, sourceKey: `repl|${invoice.id}`, number: svc.numberOf('invoice'), issuedBy: by, issuedAt: svc.nowIso(),
    };
  }

  svc.reversalDecided = async (c) => {
    if (c.status !== 'approved') return;
    const p = c.payload || {};
    const by = svc.deciderOf(c) || 'system';
    const at = svc.nowIso();
    const who = { id: by, name: '' };
    if (p.kind === 'reverse_payment') {
      const pay = await db.getFeePayment(p.targetId);
      if (!pay) return;
      let receipt = pay.receiptId ? await db.getFeeReceipt(pay.receiptId) : null;
      if (pay.status === 'confirmed') {
        const out = await db.reverseFeePayment({ id: pay.id, expectedVersion: pay.version, by, at, reason: p.reason });
        if (!out.existing) {
          svc.audit({ action: 'fee_payment_reversed', name: `${pay.id} ${p.reason}` }, who);
          if (out.receipt) svc.audit({ action: 'fee_receipt_cancelled', name: `${out.receipt.id} ${out.receipt.number}` }, who);
        }
        receipt = out.receipt || receipt;
      }
      if (receipt) await svc.revokeReceipt(await db.getFeeReceipt(receipt.id), by, p.reason);
      return;
    }
    if (p.kind === 'reissue_receipt') {
      const old = await db.getFeeReceipt(p.targetId);
      if (!old) return;
      const lang = p.lang || old.lang;
      const out = await db.reissueFeeReceipt({ id: old.id, expectedVersion: old.version, by, at, reason: p.reason, lang, number: svc.numberOf('receipt') });
      if (!out.existing) {
        svc.audit({ action: 'fee_receipt_cancelled', name: `${old.id} ${old.number}` }, who);
        svc.audit({ action: 'fee_receipt_issued', name: `${out.receipt.id} ${out.receipt.number}` }, who);
      }
      await svc.revokeReceipt(await db.getFeeReceipt(old.id), by, p.reason);
      await svc.receiptDocument(await db.getFeeReceipt(out.receipt.id), by);
      return;
    }
    if (p.kind === 'cancel_invoice') {
      const inv = await db.getFeeInvoice(p.targetId);
      if (!inv) return;
      const closePlans = async () => {
        for (const plan of await db.listFeePlans({ invoiceId: inv.id, status: 'cancelled', limit: 50 })) if (plan.caseId) await svc.cancelCase(plan.caseId, by);
      };
      if (inv.status !== 'issued') {
        if (inv.status === 'cancelled') await closePlans();
        return;
      }
      const replacement = await replacementOf(p.replacement, inv, by);
      if (replacement === false) {
        svc.log.warn(`[fees] the replacement of invoice ${inv.id} could not be built; the invoice stays issued`);
        throw svc.fail(409, 'correction_changed');
      }
      const out = await db.cancelFeeInvoice({ id: inv.id, expectedVersion: inv.version, by, at, reason: p.reason, replacement });
      await closePlans();
      svc.audit({ action: 'fee_invoice_cancelled', name: `${inv.id} ${inv.number} ${p.reason}` }, who);
      if (out.replacement) svc.audit({ action: 'fee_invoice_issued', name: `${out.replacement.id} ${out.replacement.number}` }, who);
      svc.forgetOwn(inv.studentId);
    }
  };

  svc.pubPlan = (p) => (p ? { id: p.id, invoiceId: p.invoiceId, parts: p.parts, reason: p.reason, status: p.status, caseId: p.caseId, createdAt: p.createdAt, decidedAt: p.decidedAt, version: p.version } : null);

  svc.askPlan = async (user, given, { staff = false } = {}) => {
    const body = svc.plainBody(given);
    svc.onlyKeys(body, ['invoiceId', 'parts', 'reason', 'idemKey']);
    const cfg = svc.config();
    const { key, hash } = svc.idem(body);
    const invoice = svc.idOf('invoice', body.invoiceId) ? await db.getFeeInvoice(body.invoiceId) : null;
    const student = invoice ? await db.findUserById(invoice.studentId) : null;
    if (!invoice || !student) throw svc.fail(404, 'not_found');
    if (staff) {
      if (!svc.rights.sees(user, student)) throw svc.fail(404, 'not_found');
      if (!svc.rights.collects(user, student)) throw svc.fail(403, 'forbidden');
      svc.notOwn(user, student);
    } else if (!svc.rights.own(user, student)) throw svc.fail(404, 'not_found');
    if (!cfg.installments.enabled) throw svc.fail(404, 'not_found');
    const idemKey = `pl|${user.id}|${key}`;
    const [again] = await db.listFeePlans({ invoiceId: invoice.id, limit: 50 }).then((list) => list.filter((x) => x.idemKey === idemKey));
    if (again) {
      if (again.idemHash !== hash) throw svc.fail(409, 'idempotency_mismatch');
      return { plan: svc.pubPlan(again) };
    }
    if (invoice.status !== 'issued') throw svc.fail(409, 'invoice_changed');
    const outstanding = invoice.outstandingSatang;
    const min = cfg.installments.minPartSatang;
    const parts = Array.isArray(body.parts) ? body.parts : [];
    const today = svc.today();
    let ok = outstanding >= 2 * min && parts.length >= 2 && parts.length <= cfg.installments.maxParts;
    let prev = '';
    const clean = [];
    for (const [i, x] of parts.entries()) {
      if (!ok) break;
      const dueOn = x && x.dueOn;
      const amount = x && x.amountSatang;
      if (!svc.validDate(dueOn) || dueOn < today || (prev && dueOn <= prev) || !money.isAmount(amount) || amount < min) ok = false;
      else clean.push({ n: i + 1, dueOn, amountSatang: amount });
      prev = dueOn;
    }
    if (ok && clean[clean.length - 1].dueOn > svc.addDays(invoice.dueOn, cfg.installments.lastDueDays)) ok = false;
    if (ok && money.sum(clean.map((x) => x.amountSatang)) !== outstanding) ok = false;
    const reason = body.reason === undefined || body.reason === null ? null : body.reason;
    if (reason !== null && !PLAN_REASONS.includes(reason)) ok = false;
    if (!ok) throw svc.fail(400, 'plan_invalid');
    const caseId = svc.newCaseId();
    const row = {
      invoiceId: invoice.id, studentId: student.id, parts: clean, reason, status: 'pending', caseId, createdBy: user.id, createdAt: svc.nowIso(), decidedAt: null, idemKey, idemHash: hash,
    };
    const id = `fp_${crypto.randomUUID()}`;
    let plan;
    try {
      plan = await startWithRecord({
        db, step: ['saveFeePlan', { ...row, id }, { expectedVersion: 0 }], record: { ...row, id, version: 1 }, log: svc.log,
        start: (save) => svc.startCase({
          id: caseId, type: T.installment, subjectUserId: student.id, createdBy: user.id, unitId: student.orgUnitId,
          title: { en: `Installments ${invoice.number}`, th: `ผ่อนชำระ ${invoice.number}` }, payload: { planId: id, invoiceId: invoice.id, version: 1, parts: clean.length, number: invoice.number }, save: save && save.create,
        }),
        undo: (made) => db.saveFeePlan({ ...made, status: 'cancelled', decidedAt: svc.nowIso() }, { expectedVersion: made.version }).catch(() => {}),
      });
    } catch (err) {
      throw svc.mapConflict(err, { '*': 'plan_exists' });
    }
    if (plan.existing && (plan.idemHash !== hash || plan.invoiceId !== invoice.id)) throw svc.fail(409, 'idempotency_mismatch');
    return { plan: svc.pubPlan(plan) };
  };

  svc.cancelPlan = async (user, id, given) => {
    const body = svc.plainBody(given);
    const plan = svc.idOf('plan', id) ? await db.getFeePlan(id) : null;
    if (!plan || plan.createdBy !== user.id || !svc.rights.active(user)) throw svc.fail(404, 'not_found');
    if (plan.status !== 'pending' || svc.versionOf(body) !== plan.version) throw svc.fail(409, 'plan_changed');
    await svc.withdrawCase(plan.caseId, user.id, 'plan_changed');
    let saved = await db.getFeePlan(plan.id);
    if (saved.status === 'pending') {
      try {
        saved = await db.saveFeePlan({ ...plan, status: 'cancelled', decidedAt: svc.nowIso() }, { expectedVersion: plan.version });
      } catch (err) {
        throw svc.mapConflict(err, { '*': 'plan_changed' });
      }
    }
    if (saved.status !== 'cancelled') throw svc.fail(409, 'plan_changed');
    return { plan: svc.pubPlan(saved) };
  };

  const casePlan = async (c) => {
    const first = recordAtStart(db, c.id);
    if (first) return first;
    const plan = svc.idOf('plan', (c.payload || {}).planId) ? await db.getFeePlan(c.payload.planId) : null;
    return plan && plan.caseId === c.id ? plan : null;
  };

  svc.planGuard = async (c, { action, user }) => {
    const plan = await casePlan(c);
    if (action === 'cancel') {
      if (!user || !svc.rights.active(user)) throw svc.fail(404, 'not_found');
      if (!plan || plan.status !== 'pending') return;
      if (plan.createdBy !== user.id) throw svc.fail(404, 'not_found');
      return;
    }
    if (!plan || plan.status !== 'pending' || plan.version !== (c.payload || {}).version) throw svc.fail(409, 'plan_changed');
    const inv = await db.getFeeInvoice(plan.invoiceId);
    if (action === 'approve' && (!inv || inv.status !== 'issued' || inv.outstandingSatang !== money.sum(plan.parts.map((x) => x.amountSatang)))) throw svc.fail(409, 'plan_changed');
  };

  svc.planEligible = async (c, user, step) => {
    if (!svc.rights.active(user)) return false;
    const plan = await casePlan(c);
    if (!plan || plan.createdBy === user.id || plan.studentId === user.id) return false;
    return svc.live.eligible(c, user, step, { finance: { exclude: async (cc, u) => u.id === plan.createdBy || u.id === plan.studentId } });
  };

  svc.planDecided = async (c) => {
    const plan = await casePlan(c);
    if (!plan || plan.status !== 'pending') return;
    let status = c.status === 'approved' ? 'approved' : c.status === 'cancelled' ? 'cancelled' : 'rejected';
    const save = () => db.saveFeePlan({ ...plan, status, decidedAt: svc.nowIso() }, { expectedVersion: plan.version });
    try {
      await save().catch((err) => {
        if (!svc.conflict(err) || err.field !== 'plan_amount') throw err;
        status = 'rejected';
        return save();
      });
    } catch (err) {
      if (!svc.conflict(err)) throw err;
      return;
    }
    if (status !== 'cancelled') svc.audit({ action: 'fee_plan_decided', name: `${plan.id} ${status}` }, { id: svc.deciderOf(c) || 'system', name: '' });
  };
};

module.exports.REASONS = REASONS;
