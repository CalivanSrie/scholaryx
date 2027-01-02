'use strict';

const crypto = require('node:crypto');
const money = require('../money');
const L = require('./ledger');
const C = require('./channels');
const { startWithRecord, recordAtStart } = require('../workflow/start-with');
const { holdOwnFiles } = require('../keyed-lock');
const { turnFor } = require('../upload-quota');

const MAX_PENDING_SLIPS = 3;
const REF_MAX = 60;

module.exports = function payments(svc) {
  const { db } = svc;
  const T = svc.TYPES;

  svc.pubPayment = (p, staff) => ({
    id: p.id, invoiceId: p.invoiceId, amountSatang: p.amountSatang, currency: p.currency, channel: p.channel, paidOn: p.paidOn, status: p.status, reason: p.reason, version: p.version,
    recordedAt: p.recordedAt, decidedAt: p.decidedAt, receiptId: p.receiptId, slip: Boolean(p.slipFileId), caseId: p.caseId,
    ...(staff ? { reference: p.reference, recordedBy: p.recordedBy, decidedBy: p.decidedBy, batchId: p.batchId, studentId: p.studentId } : {}),
  });

  const conflictCode = { over_outstanding: 'over_outstanding', reference: 'reference_taken', invoice: 'invoice_changed', too_many_pending: 'too_many_pending', entry: 'idempotency_mismatch', amount: 'invalid', slip: 'slip_used' };

  const caseOf = (p, { student, creator, invoice }) => ({
    id: p.caseId, type: T.payment, subjectUserId: student.id, createdBy: creator.id, unitId: student.orgUnitId,
    title: { en: `Payment ${invoice.number}`, th: `การชำระ ${invoice.number}` }, payload: { paymentId: p.id, invoiceId: invoice.id, version: p.version, number: invoice.number, channel: p.channel, paidOn: p.paidOn },
  });
  const giveUp = (p) => db.rejectFeePayment({ id: p.id, expectedVersion: p.version, by: 'system', at: svc.nowIso(), reason: 'system' }).catch(() => {});

  async function record(given, { student, creator, invoice, hash }) {
    const p = { ...given, id: `pay_${crypto.randomUUID()}` };
    const first = { ...p, status: 'pending', version: 1 };
    let out;
    try {
      out = await startWithRecord({
        db, step: ['recordFeePayment', p], record: first, log: svc.log, undo: (made) => giveUp(made.payment),
        start: (save) => svc.startCase({ ...caseOf(first, { student, creator, invoice }), save: save && save.create }),
      });
    } catch (err) {
      const mapped = svc.mapConflict(err, conflictCode);
      if (mapped !== err) throw mapped;
      throw err;
    }
    if (out.existing) {
      svc.sameIdem(out.payment, hash);
      if (out.payment.status === 'pending' && out.payment.caseId && typeof db.getCase === 'function' && !(await db.getCase(out.payment.caseId))) {
        await svc.startCase(caseOf(out.payment, { student, creator, invoice })).catch(async (err) => {
          await giveUp(out.payment);
          throw err;
        });
      }
      return out.payment;
    }
    svc.audit({ action: 'fee_payment_recorded', name: `${out.payment.id} ${invoice.number} ${out.payment.channel}` }, creator);
    return out.payment;
  }

  svc.invoiceFor = async (id) => (svc.idOf('invoice', id) ? db.getFeeInvoice(id) : null);

  svc.recordPayment = async (user, given) => {
    const body = svc.plainBody(given);
    svc.onlyKeys(body, ['invoiceId', 'amountSatang', 'channel', 'paidOn', 'reference', 'idemKey']);
    const { key, hash } = svc.idem(body);
    const invoice = await svc.invoiceFor(body.invoiceId);
    const student = invoice ? await db.findUserById(invoice.studentId) : null;
    if (!invoice || !student || !svc.rights.sees(user, student)) throw svc.fail(404, 'not_found');
    if (!svc.rights.collects(user, student)) throw svc.fail(403, 'forbidden');
    svc.notOwn(user, student);
    const fields = {};
    const ch = C.channel(body.channel);
    if (!ch || !ch.staff || body.channel === 'bank_file' || !svc.config().channels.includes(body.channel)) fields.channel = 'invalid';
    const amount = svc.amountOf(body.amountSatang);
    if (!amount) fields.amountSatang = 'invalid';
    const today = svc.today();
    if (!svc.validDate(body.paidOn) || body.paidOn > today || body.paidOn < svc.addDays(today, -366)) fields.paidOn = 'invalid';
    const reference = svc.text(body.reference, REF_MAX + 1);
    if (Array.from(reference).length > REF_MAX) fields.reference = 'too_long';
    else if (ch && ch.needsReference && !reference) fields.reference = 'required';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    if (invoice.status !== 'issued') throw svc.fail(409, 'invoice_changed');
    const p = {
      studentId: student.id, unitId: student.orgUnitId, invoiceId: invoice.id, amountSatang: amount, currency: invoice.currency, channel: body.channel, paidOn: body.paidOn, reference,
      caseId: svc.newCaseId(), recordedBy: user.id, recordedAt: svc.nowIso(), idemKey: `st|${user.id}|${key}`, idemHash: hash,
    };
    const saved = await record(p, { student, creator: user, invoice, hash });
    return { payment: svc.pubPayment(saved, true), caseId: saved.caseId };
  };

  svc.slipAmount = (invoice) => {
    const left = invoice.outstandingSatang - invoice.pendingSatang;
    if (left <= 0) return 0;
    if (invoice.plan && invoice.plan.status === 'approved') {
      const next = L.nextPart(invoice.plan, invoice.outstandingSatang);
      return next ? Math.min(next.amountSatang, left) : 0;
    }
    return left;
  };

  svc.ownInvoice = async (user, id) => {
    const invoice = await svc.invoiceFor(id);
    if (!invoice || !svc.rights.own(user, { id: invoice.studentId })) throw svc.fail(404, 'not_found');
    const [plan] = await db.listFeePlans({ invoiceId: invoice.id, status: ['pending', 'approved'], limit: 1 });
    return { ...invoice, plan: plan || null };
  };

  svc.usedSlips = async (user) => new Set((await db.listFeePayments({ studentId: user.id, slip: true, limit: 5000 })).map((p) => p.slipFileId));

  svc.uploadSlip = async (user, buffer) => {
    if (!svc.rights.isStudent(user) || !svc.rights.active(user) || !svc.slipsOn()) throw svc.fail(404, 'not_found');
    try {
      const ref = await svc.files.save(user.id, buffer, () => svc.usedSlips(user), { turn: turnFor(svc.uploads, user, buffer) });
      return { file: { id: ref.id, name: `slip.${ref.ext}`, size: ref.size, type: ref.ext } };
    } catch (err) {
      if (err.code === 'records_key_missing') throw svc.fail(404, 'not_found');
      if (err.code === 'too_many_files') throw svc.fail(409, 'too_many_files');
      throw err;
    }
  };

  svc.sendSlip = async (user, given) => {
    const body = svc.plainBody(given);
    svc.onlyKeys(body, ['invoiceId', 'amountSatang', 'paidOn', 'fileId', 'idemKey']);
    if (!svc.rights.isStudent(user) || !svc.rights.active(user) || !svc.slipsOn()) throw svc.fail(404, 'not_found');
    const { key, hash } = svc.idem(body);
    const invoice = await svc.ownInvoice(user, body.invoiceId);
    const had = await db.listFeePayments({ studentId: user.id, channel: 'slip', limit: 5000 });
    const again = had.find((p) => p.idemKey === `sl|${user.id}|${key}`);
    if (again) {
      svc.sameIdem(again, hash);
      return { payment: svc.pubPayment(again, false) };
    }
    const fields = {};
    const expected = svc.slipAmount(invoice);
    if (invoice.status !== 'issued' || expected <= 0) throw svc.fail(409, 'over_outstanding');
    if (body.amountSatang !== expected) fields.amountSatang = 'invalid';
    if (!svc.validDate(body.paidOn) || body.paidOn > svc.today() || body.paidOn < svc.addDays(svc.today(), -366)) fields.paidOn = 'invalid';
    const fileOk = typeof body.fileId === 'string' && svc.files.ID.test(body.fileId) && svc.files.find(user.id, body.fileId) && !had.some((p) => p.slipFileId === body.fileId);
    if (!fileOk) fields.fileId = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    const p = {
      studentId: user.id, unitId: user.orgUnitId || null, invoiceId: invoice.id, amountSatang: expected, currency: invoice.currency, channel: 'slip', paidOn: body.paidOn, reference: '',
      slipFileId: body.fileId, caseId: svc.newCaseId(), recordedBy: user.id, recordedAt: svc.nowIso(), idemKey: `sl|${user.id}|${key}`, idemHash: hash, maxPendingSlips: MAX_PENDING_SLIPS,
    };
    const saved = await record(p, { student: user, creator: user, invoice, hash });
    return { payment: svc.pubPayment(saved, false) };
  };

  svc.withdrawPayment = async (user, id, given) => {
    const body = svc.plainBody(given);
    const p = svc.idOf('payment', id) ? await db.getFeePayment(id) : null;
    if (!p || p.recordedBy !== user.id || !svc.rights.active(user)) throw svc.fail(404, 'not_found');
    if (p.status !== 'pending' || svc.versionOf(body) !== p.version || p.batchId) throw svc.fail(409, 'payment_changed');
    await svc.withdrawCase(p.caseId, user.id, 'payment_changed');
    let now = await db.getFeePayment(p.id);
    if (now.status === 'pending') {
      const out = await db.rejectFeePayment({ id: p.id, expectedVersion: p.version, by: user.id, at: svc.nowIso(), reason: 'withdrawn' }).catch((err) => {
        throw svc.mapConflict(err, { '*': 'payment_changed' });
      });
      if (!out.existing) svc.audit({ action: 'fee_payment_rejected', name: `${p.id} withdrawn` }, user);
      now = out.payment;
    }
    if (now.status !== 'rejected') throw svc.fail(409, 'payment_changed');
    return { payment: svc.pubPayment(now, p.studentId !== user.id) };
  };

  svc.slipFile = async (user, id) => {
    const p = svc.idOf('payment', id) ? await db.getFeePayment(id) : null;
    const student = p ? await db.findUserById(p.studentId) : null;
    if (!p || !p.slipFileId || !svc.files || !student || !(svc.rights.sees(user, student) || svc.rights.own(user, student))) throw svc.fail(404, 'not_found');
    const file = await svc.files.read(p.studentId, p.slipFileId);
    if (!file) throw svc.fail(404, 'not_found');
    return file;
  };

  svc.receiptDocument = async (receipt, byId) => {
    if (!receipt || receipt.documentId || receipt.status !== 'valid') return receipt;
    const maker = svc.docgen();
    if (!maker) throw Object.assign(new Error('docgen_unavailable'), { code: 'docgen_unavailable' });
    const by = (await db.findUserById(byId)) || { id: byId, name: '' };
    const made = await maker.issue({ id: docIdOf(receipt), templateKey: 'fee_receipt', subjectUserId: receipt.studentId, lang: receipt.lang, fields: { receipt_id: receipt.id }, issuedBy: by, source: 'fees', origin: svc.publicOrigin() });
    const saved = await db.setFeeReceiptDocument({ id: receipt.id, documentId: made.document.id });
    if (saved && saved.status !== 'valid') await svc.revokeReceipt(saved, byId, saved.cancelReason || 'cancelled');
    return saved;
  };

  const docIdOf = (receipt) => `doc_${receipt.id.replace('_', '')}`;

  svc.revokeReceipt = async (receipt, byId, reason) => {
    const maker = svc.docgen();
    if (!receipt || !maker || typeof db.getIssuedDocument !== 'function') return;
    const record = await db.getIssuedDocument(receipt.documentId || docIdOf(receipt));
    if (record && !record.revokedAt) await maker.revoke(record, { id: byId }, reason);
  };

  svc.receiptLangs = async (studentIds) => {
    const on = svc.langs();
    const out = {};
    for (const u of (await svc.namesOf(studentIds)).values()) if (u && on.includes(u.lang)) out[u.id] = u.lang;
    return out;
  };

  svc.confirmPayment = async (p, decider) => {
    const langs = await svc.receiptLangs([p.studentId]);
    const out = await db.confirmFeePayment({ id: p.id, expectedVersion: p.version, by: decider, at: svc.nowIso(), lang: langs[p.studentId] || svc.config().receiptLang, number: svc.numberOf('receipt') });
    if (!out.existing) {
      svc.audit({ action: 'fee_payment_confirmed', name: `${p.id} ${out.receipt.number}` }, { id: decider, name: '' });
      svc.audit({ action: 'fee_receipt_issued', name: `${out.receipt.id} ${out.receipt.number}` }, { id: decider, name: '' });
    }
    if (out.receipt) await svc.receiptDocument(out.receipt, decider);
    return out;
  };

  const casePayment = async (c) => {
    const first = recordAtStart(db, c.id);
    if (first) return first;
    const p = svc.idOf('payment', (c.payload || {}).paymentId) ? await db.getFeePayment(c.payload.paymentId) : null;
    return p && p.caseId === c.id ? p : null;
  };

  const notMine = (p) => async (c, user) => Boolean(p) && (user.id === p.recordedBy || user.id === p.studentId);

  svc.paymentGuard = async (c, { action, user }) => {
    const p = await casePayment(c);
    if (action === 'cancel') {
      if (!user || !svc.rights.active(user)) throw svc.fail(404, 'not_found');
      if (!p || p.status !== 'pending') return;
      if (p.recordedBy !== user.id) throw svc.fail(404, 'not_found');
      return;
    }
    if (!p || p.status !== 'pending' || p.version !== (c.payload || {}).version) throw svc.fail(409, 'payment_changed');
    if (action === 'approve') {
      const inv = await db.getFeeInvoice(p.invoiceId);
      if (!inv || inv.status !== 'issued') throw svc.fail(409, 'payment_changed');
      if (p.amountSatang > inv.outstandingSatang) throw svc.fail(409, 'over_outstanding');
    }
  };

  svc.paymentEligible = async (c, user, step) => {
    if (!svc.rights.active(user)) return false;
    const p = await casePayment(c);
    if (!p || p.recordedBy === user.id || p.studentId === user.id) return false;
    return svc.live.eligible(c, user, step, { finance: { exclude: notMine(p) } });
  };

  svc.paymentDecided = async (c) => {
    const p = await casePayment(c);
    if (!p) return;
    if (c.status === 'approved') {
      if (p.status === 'pending' || p.status === 'confirmed') await svc.confirmPayment(p, svc.deciderOf(c));
      return;
    }
    if (p.status !== 'pending') return;
    const reason = c.status === 'cancelled' ? 'withdrawn' : 'rejected';
    const by = svc.deciderOf(c) || 'system';
    const out = await db.rejectFeePayment({ id: p.id, expectedVersion: p.version, by, at: svc.nowIso(), reason }).catch((err) => {
      if (!svc.conflict(err)) throw err;
      return null;
    });
    if (out && !out.existing) svc.audit({ action: 'fee_payment_rejected', name: `${p.id} ${reason}` }, { id: by, name: '' });
  };

  const caseBatch = async (c) => {
    const first = recordAtStart(db, c.id);
    if (first) return first;
    const b = svc.idOf('batch', (c.payload || {}).batchId) ? await db.getFeeBatch(c.payload.batchId) : null;
    return b && b.caseId === c.id ? b : null;
  };

  svc.batchGuard = async (c, { action, user }) => {
    const b = await caseBatch(c);
    if (action === 'cancel') {
      if (!user || !svc.rights.active(user)) throw svc.fail(404, 'not_found');
      if (!b || b.status !== 'pending') return;
      if (b.by !== user.id) throw svc.fail(404, 'not_found');
      return;
    }
    if (!b || b.status !== 'pending' || b.version !== (c.payload || {}).version) throw svc.fail(409, 'payment_changed');
  };

  svc.batchEligible = async (c, user, step) => {
    if (!svc.rights.active(user)) return false;
    const b = await caseBatch(c);
    if (!b || b.by === user.id) return false;
    const students = new Set(b.studentIds || (await db.listFeePayments({ batchId: b.id, limit: 2000 })).map((p) => p.studentId));
    if (students.has(user.id)) return false;
    return svc.live.eligible(c, user, step, { finance: { exclude: async (cc, u) => u.id === b.by || students.has(u.id) } });
  };

  svc.batchDecided = async (c) => {
    const b = await caseBatch(c);
    if (!b) return;
    const decider = svc.deciderOf(c) || 'system';
    if (b.status === 'pending') {
      const approve = c.status === 'approved';
      const langs = approve ? await svc.receiptLangs((await db.listFeePayments({ batchId: b.id, limit: 2000 })).map((p) => p.studentId)) : {};
      const out = await db.decideFeeBatch({ id: b.id, expectedVersion: b.version, approve, by: decider, at: svc.nowIso(), lang: svc.config().receiptLang, langs, number: svc.numberOf('receipt') });
      if (!out.existing) {
        svc.audit({ action: 'fee_batch_decided', name: `${b.id} ${approve ? 'confirmed' : 'rejected'} ${b.rows}` }, { id: decider, name: '' });
        for (const r of out.receipts) svc.audit({ action: 'fee_receipt_issued', name: `${r.id} ${r.number}` }, { id: decider, name: '' });
      }
    }
    if (c.status !== 'approved') return;
    for (const p of await db.listFeePayments({ batchId: b.id, status: 'confirmed', limit: 2000 })) {
      const r = p.receiptId ? await db.getFeeReceipt(p.receiptId) : null;
      if (r && !r.documentId) await svc.receiptDocument(r, decider);
    }
  };

  svc.importBatch = async (user, rows, fileSha256) => {
    const list = [];
    const units = [];
    const at = svc.nowIso();
    for (const r of rows) {
      list.push({
        studentId: r.studentId, unitId: r.unitId, invoiceId: r.invoiceId, amountSatang: r.amountSatang, currency: r.currency, channel: 'bank_file', paidOn: r.paidOn, reference: r.reference,
        recordedBy: user.id, recordedAt: at, idemKey: `bf|${fileSha256.slice(0, 32)}|${r.line}`, idemHash: '',
      });
      units.push(r.unitId);
    }
    if (rows.some((r) => r.studentId === user.id)) throw svc.fail(403, 'own_request');
    if (!rows.length || rows.some((r) => !svc.rights.collects(user, { orgUnitId: r.unitId }))) throw svc.fail(403, 'forbidden');
    const unitId = svc.commonUnit(units);
    const caseId = svc.newCaseId();
    const batch = { id: `fib_${crypto.randomUUID()}`, fileSha256, unitId, caseId, by: user.id, at };
    let out;
    try {
      out = await startWithRecord({
        db, step: ['addFeeBatch', batch, list], record: { ...batch, status: 'pending', version: 1, studentIds: rows.map((r) => r.studentId) }, log: svc.log, undoSaved: true,
        start: (save) => svc.startCase({
          id: caseId, type: T.batch, subjectUserId: user.id, createdBy: user.id, unitId,
          title: { en: `Bank file ${batch.id}`, th: `ไฟล์ธนาคาร ${batch.id}` }, payload: { batchId: batch.id, version: 1, rows: list.length }, save: save && save.create,
        }),
        undo: async (made) => {
          const dropped = typeof db.dropFeeBatch === 'function' ? await db.dropFeeBatch({ id: made.batch.id }).catch(() => false) : false;
          await svc.cancelCase(caseId, user.id);
          if (!dropped) await db.decideFeeBatch({ id: made.batch.id, expectedVersion: made.batch.version, approve: false, by: 'system', at: svc.nowIso(), lang: 'en', number: svc.numberOf('receipt') }).catch(() => {});
        },
      });
    } catch (err) {
      throw svc.mapConflict(err, { batch_seen: 'batch_seen', over_outstanding: 'over_outstanding', reference: 'reference_taken', invoice: 'invoice_changed', '*': 'invoice_changed' });
    }
    svc.audit({ action: 'fee_batch_imported', name: `${out.batch.id} ${out.batch.rows}` }, user);
    return out;
  };

  svc.checkRowsAmount = (text) => (typeof text === 'string' ? money.parse(text) : null);

  holdOwnFiles(svc, ['sendSlip']);
};
