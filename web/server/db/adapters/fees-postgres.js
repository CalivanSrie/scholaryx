'use strict';

const crypto = require('node:crypto');
const money = require('../../lib/money');
const L = require('../../lib/fees/ledger');

const LIMIT = 5000;
const lim = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const iso = (v) => (v ? new Date(v).toISOString() : null);
const low = (v) => String(v || '').trim().toLowerCase();
const DAY = 864e5;
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const like = (v) => `${low(v).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

function big(v) {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'number') return v;
  if (!/^-?\d{1,16}$/.test(String(v))) throw new RangeError('fees: not an integer amount');
  return Number(v);
}

const SUMS = `LEFT JOIN LATERAL (SELECT coalesce(sum(e.amount_satang) FILTER (WHERE e.bucket = 'charge'), 0) AS charged,
    coalesce(-sum(e.amount_satang) FILTER (WHERE e.bucket = 'payment'), 0) AS paid, coalesce(-sum(e.amount_satang) FILTER (WHERE e.bucket = 'credit'), 0) AS credit
    FROM scx_fee_entries e WHERE e.invoice_id = i.id) s ON true
  LEFT JOIN LATERAL (SELECT coalesce(sum(p.amount_satang), 0) AS pending FROM scx_fee_payments p WHERE p.invoice_id = i.id AND p.status = 'pending') pp ON true`;
const OUT = '(s.charged - s.paid - s.credit)';
const OVERDUE = (day, out) => `(i.status = 'issued' AND ${out} > 0 AND coalesce((SELECT (SELECT coalesce(sum((x->>'amountSatang')::bigint) FILTER (WHERE x->>'dueOn' < ${day}), 0) FROM jsonb_array_elements(ap.parts) x)
  > (SELECT coalesce(sum((x->>'amountSatang')::bigint), 0) FROM jsonb_array_elements(ap.parts) x) - ${out} FROM scx_fee_plans ap WHERE ap.invoice_id = i.id AND ap.status = 'approved' LIMIT 1), i.due_on < ${day}))`;
const ENTRY_OUT = '(SELECT coalesce(sum(e.amount_satang), 0) FROM scx_fee_entries e WHERE e.invoice_id = i.id)';

module.exports = function feesPostgres({ rows, one, inTransaction, ConflictError }) {
  const conflict = (field) => new ConflictError(field);
  const toItem = (r) => r && {
    id: r.id, unitId: r.unit_id, code: r.code, name: r.name || { en: '', th: '' }, kind: r.kind, defaultSatang: big(r.default_satang), active: r.active !== false, version: Number(r.version),
    createdBy: r.created_by || '', createdAt: iso(r.created_at), updatedBy: r.updated_by || '', updatedAt: iso(r.updated_at),
  };
  const toRule = (r) => r && {
    id: r.id, termId: r.term_id, itemId: r.item_id, unitId: r.unit_id, per: r.per, amountSatang: big(r.amount_satang), studyTypes: r.study_types || [], admitYears: r.admit_years || [],
    dueOn: r.due_on || null, active: r.active !== false, version: Number(r.version), createdBy: r.created_by || '', createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
  const toInvoice = (r) => {
    if (!r) return null;
    const out = {
      id: r.id, number: r.number, studentId: r.student_id, unitId: r.unit_id || null, termId: r.term_id || null, kind: r.kind, status: r.status, currency: r.currency, totalSatang: big(r.total_satang),
      dueOn: r.due_on, lines: (r.lines || []).map((l) => ({ ...l, quantity: Number(l.quantity), unitSatang: big(l.unitSatang), amountSatang: big(l.amountSatang) })), sourceKey: r.source_key,
      idemHash: r.idem_hash || '', replaces: r.replaces || null, replacedBy: r.replaced_by || null, issuedBy: r.issued_by, issuedAt: iso(r.issued_at), cancelledBy: r.cancelled_by || null,
      cancelledAt: iso(r.cancelled_at), cancelReason: r.cancel_reason || null, version: Number(r.version),
    };
    if (r.charged !== undefined) {
      Object.assign(out, { chargedSatang: big(r.charged), paidSatang: big(r.paid), creditSatang: big(r.credit), pendingSatang: big(r.pending) });
      out.outstandingSatang = out.chargedSatang - out.paidSatang - out.creditSatang;
    }
    return out;
  };
  const toEntry = (r) => r && {
    id: r.id, studentId: r.student_id, seq: Number(r.seq), invoiceId: r.invoice_id, termId: r.term_id || null, kind: r.kind, bucket: r.bucket, amountSatang: big(r.amount_satang), currency: r.currency,
    reverses: r.reverses || null, paymentId: r.payment_id || null, creditId: r.credit_id || null, idemKey: r.idem_key, by: r.by_user, at: iso(r.at), prevHash: r.prev_hash, hash: r.hash,
  };
  const toPayment = (r) => r && {
    id: r.id, studentId: r.student_id, unitId: r.unit_id || null, invoiceId: r.invoice_id, amountSatang: big(r.amount_satang), currency: r.currency, channel: r.channel, paidOn: r.paid_on,
    reference: r.reference || '', slipFileId: r.slip_file_id || null, batchId: r.batch_id || null, status: r.status, reason: r.reason || null, caseId: r.case_id || null, recordedBy: r.recorded_by,
    recordedAt: iso(r.recorded_at), decidedBy: r.decided_by || null, decidedAt: iso(r.decided_at), receiptId: r.receipt_id || null, idemKey: r.idem_key, idemHash: r.idem_hash || '', version: Number(r.version),
  };
  const toReceipt = (r) => r && {
    id: r.id, number: r.number, paymentId: r.payment_id, studentId: r.student_id, unitId: r.unit_id || null, invoiceId: r.invoice_id, amountSatang: big(r.amount_satang), currency: r.currency,
    issuedOn: r.issued_on, lang: r.lang, documentId: r.document_id || null, status: r.status, cancelReason: r.cancel_reason || null, cancelledBy: r.cancelled_by || null, cancelledAt: iso(r.cancelled_at),
    replaces: r.replaces || null, replacedBy: r.replaced_by || null, createdAt: iso(r.created_at), by: r.by_user || '', version: Number(r.version),
  };
  const toCredit = (r) => r && {
    id: r.id, studentId: r.student_id, termId: r.term_id, invoiceId: r.invoice_id || null, source: r.source, sourceRef: r.source_ref, amountSatang: big(r.amount_satang), appliedSatang: big(r.applied_satang),
    status: r.status, idemKey: r.idem_key, by: r.by_user, at: iso(r.at), withdrawnBy: r.withdrawn_by || null, withdrawnAt: iso(r.withdrawn_at), reason: r.reason || null, version: Number(r.version),
  };
  const toPlan = (r) => r && {
    id: r.id, invoiceId: r.invoice_id, studentId: r.student_id, parts: (r.parts || []).map((p) => ({ n: Number(p.n), dueOn: p.dueOn, amountSatang: big(p.amountSatang) })), reason: r.reason || null,
    status: r.status, caseId: r.case_id || null, createdBy: r.created_by, createdAt: iso(r.created_at), decidedAt: iso(r.decided_at), idemKey: r.idem_key || null, idemHash: r.idem_hash || '', version: Number(r.version),
  };
  const toBatch = (r) => r && {
    id: r.id, fileSha256: r.file_sha256, unitId: r.unit_id || null, rows: Number(r.rows), totalSatang: big(r.total_satang), status: r.status, caseId: r.case_id || null, by: r.by_user, at: iso(r.at),
    decidedBy: r.decided_by || null, decidedAt: iso(r.decided_at), version: Number(r.version),
  };
  const toRun = (r) => r && {
    id: r.id, termId: r.term_id, unitId: r.unit_id, status: r.status, cursor: r.cursor || '', issued: Number(r.issued), skipped: Number(r.skipped), differing: Number(r.differing), by: r.by_user,
    at: iso(r.at), finishedAt: iso(r.finished_at), version: Number(r.version),
  };
  const toDiff = (r) => r && { runId: r.run_id, studentId: r.student_id, invoiceId: r.invoice_id || null, ruleSatang: big(r.rule_satang), invoicedSatang: big(r.invoiced_satang) };

  const lock = (q, studentId) => q('SELECT pg_advisory_xact_lock(hashtext($1))', [`fee|${studentId}`]);
  const lockAll = (q, ids) => q("SELECT pg_advisory_xact_lock(h) FROM (SELECT DISTINCT hashtext('fee|' || u) AS h FROM unnest($1::text[]) AS u ORDER BY 1) AS t", [ids.map(String)]);
  const outstandingQ = async (q, invoiceId) => big((await q("SELECT coalesce(sum(amount_satang), 0) AS n FROM scx_fee_entries WHERE invoice_id = $1", [invoiceId]))[0].n);
  const pendingQ = async (q, invoiceId) => big((await q("SELECT coalesce(sum(amount_satang), 0) AS n FROM scx_fee_payments WHERE invoice_id = $1 AND status = 'pending'", [invoiceId]))[0].n);
  const invoiceQ = async (q, id) => toInvoice((await q('SELECT * FROM scx_fee_invoices WHERE id = $1 FOR UPDATE', [id]))[0]);

  async function nextNumberQ(q, kind, spec) {
    const [{ next }] = await q(`INSERT INTO scx_fee_counters (kind, prefix, next) VALUES ($1, $2, 1)
      ON CONFLICT (kind, prefix) DO UPDATE SET next = scx_fee_counters.next + 1 RETURNING next`, [kind, spec.key]);
    return L.makeNumber(spec, Number(next));
  }

  async function appendQ(q, x) {
    if (!money.isSigned(x.amountSatang)) throw conflict('amount');
    let bucket = x.kind;
    if (x.kind === 'reversal') {
      const t = (await q('SELECT kind, bucket FROM scx_fee_entries WHERE id = $1', [x.reverses]))[0];
      if (!t || t.kind === 'reversal') throw conflict('reverses');
      bucket = t.bucket;
    }
    const last = (await q('SELECT seq, hash FROM scx_fee_entries WHERE student_id = $1 ORDER BY seq DESC LIMIT 1', [x.studentId]))[0];
    const e = {
      id: `fe_${crypto.randomUUID()}`, studentId: x.studentId, seq: last ? Number(last.seq) + 1 : 1, invoiceId: x.invoiceId, termId: x.termId || null, kind: x.kind, bucket, amountSatang: x.amountSatang,
      currency: x.currency, reverses: x.reverses || null, paymentId: x.paymentId || null, creditId: x.creditId || null, idemKey: x.idemKey, by: x.by, at: x.at, prevHash: last ? last.hash : L.ZERO,
    };
    e.hash = L.hashOf(e.prevHash, e);
    try {
      await q(`INSERT INTO scx_fee_entries (id, student_id, seq, invoice_id, term_id, kind, bucket, amount_satang, currency, reverses, payment_id, credit_id, idem_key, by_user, at, prev_hash, hash)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::timestamptz, $16, $17)`, [e.id, e.studentId, e.seq, e.invoiceId, e.termId, e.kind, e.bucket, e.amountSatang, e.currency,
        e.reverses, e.paymentId, e.creditId, e.idemKey, e.by, e.at, e.prevHash, e.hash]);
    } catch (err) {
      if (err && err.code === '23505') throw conflict(String(err.constraint || '').includes('reverses') ? 'reverses' : 'entry');
      throw err;
    }
    return e;
  }

  function checkLines(inv) {
    if (!Array.isArray(inv.lines) || inv.lines.length < 1 || inv.lines.length > 30) throw conflict('lines');
    for (const l of inv.lines) {
      if (!Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > 999 || !money.isAmount(l.unitSatang) || l.amountSatang !== l.quantity * l.unitSatang) throw conflict('lines');
    }
    const total = money.sum(inv.lines.map((l) => l.amountSatang));
    if (total !== inv.totalSatang || total <= 0 || !money.isAmount(total)) throw conflict('lines');
  }

  async function creditRoomQ(q, invoiceId) {
    return (await outstandingQ(q, invoiceId)) - (await pendingQ(q, invoiceId));
  }

  async function applyOneQ(q, c, invoice, by, at) {
    const amount = Math.min(c.amountSatang, Math.max(0, await creditRoomQ(q, invoice.id)));
    if (amount <= 0) return false;
    await appendQ(q, { studentId: c.studentId, invoiceId: invoice.id, termId: invoice.termId, kind: 'credit', amountSatang: -amount, currency: invoice.currency, creditId: c.id, idemKey: `crd|${c.id}|${c.version + 1}`, by, at });
    await q("UPDATE scx_fee_credits SET status = 'applied', invoice_id = $2, applied_satang = $3, version = version + 1 WHERE id = $1", [c.id, invoice.id, amount]);
    await planDoneQ(q, invoice.id);
    return true;
  }

  async function applyWaitingQ(q, invoice, by, at) {
    const out = [];
    const list = (await q("SELECT * FROM scx_fee_credits WHERE student_id = $1 AND term_id = $2 AND status = 'waiting' ORDER BY at, id FOR UPDATE", [invoice.studentId, invoice.termId])).map(toCredit);
    for (const c of list) if (await applyOneQ(q, c, invoice, by, at)) out.push(c.id);
    return out;
  }

  async function insertInvoiceQ(q, inv) {
    checkLines(inv);
    const id = inv.id || `inv_${crypto.randomUUID()}`;
    const number = await nextNumberQ(q, 'invoice', inv.number);
    const [r] = await q(`INSERT INTO scx_fee_invoices (id, number, student_id, unit_id, term_id, kind, status, currency, total_satang, due_on, lines, source_key, idem_hash, replaces, issued_by, issued_at, version)
      VALUES ($1, $2, $3, $4, $5, $6, 'issued', $7, $8, $9, $10::jsonb, $11, $12, $13, $14, $15::timestamptz, 1) RETURNING *`, [id, number, inv.studentId, inv.unitId || null, inv.termId || null, inv.kind,
      inv.currency, inv.totalSatang, inv.dueOn, JSON.stringify(inv.lines), inv.sourceKey, inv.idemHash || '', inv.replaces || null, inv.issuedBy, inv.issuedAt]);
    const row = toInvoice(r);
    await appendQ(q, { studentId: row.studentId, invoiceId: row.id, termId: row.termId, kind: 'charge', amountSatang: row.totalSatang, currency: row.currency, idemKey: `chg|${row.id}`, by: row.issuedBy, at: row.issuedAt });
    const applied = row.kind === 'term' && row.termId ? await applyWaitingQ(q, row, row.issuedBy, row.issuedAt) : [];
    return { row, applied };
  }

  async function reverseCreditQ(q, c, by, at, status) {
    const e = toEntry((await q(`SELECT * FROM scx_fee_entries e WHERE e.kind = 'credit' AND e.credit_id = $1
      AND NOT EXISTS (SELECT 1 FROM scx_fee_entries r WHERE r.reverses = e.id) ORDER BY seq DESC LIMIT 1`, [c.id]))[0]);
    if (e) await appendQ(q, { studentId: c.studentId, invoiceId: e.invoiceId, termId: e.termId, kind: 'reversal', amountSatang: -e.amountSatang, currency: e.currency, reverses: e.id, creditId: c.id, idemKey: `rvc|${e.id}`, by, at });
    if (e && (await outstandingQ(q, e.invoiceId)) > 0) await q("UPDATE scx_fee_plans SET status = 'approved', version = version + 1 WHERE invoice_id = $1 AND status = 'done'", [e.invoiceId]);
    await q('UPDATE scx_fee_credits SET status = $2, invoice_id = CASE WHEN $2 = \'waiting\' THEN NULL ELSE invoice_id END, applied_satang = 0, version = version + 1 WHERE id = $1', [c.id, status]);
  }

  async function planDoneQ(q, invoiceId) {
    if ((await outstandingQ(q, invoiceId)) > 0) return;
    await q("UPDATE scx_fee_plans SET status = 'done', version = version + 1 WHERE invoice_id = $1 AND status = 'approved'", [invoiceId]);
  }

  async function newReceiptQ(q, p, { by, at, lang, number, replaces = null }) {
    const id = `rcp_${crypto.randomUUID().replace(/-/g, '')}`;
    const n = await nextNumberQ(q, 'receipt', number);
    const [r] = await q(`INSERT INTO scx_fee_receipts (id, number, payment_id, student_id, unit_id, invoice_id, amount_satang, currency, issued_on, lang, status, replaces, created_at, by_user, version)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'valid', $11, $12::timestamptz, $13, 1) RETURNING *`, [id, n, p.id, p.studentId, p.unitId, p.invoiceId, p.amountSatang, p.currency, (number && number.on) || at.slice(0, 10), lang, replaces, at, by]);
    return toReceipt(r);
  }

  async function confirmOneQ(q, p, { by, at, lang, number }) {
    const inv = await invoiceQ(q, p.invoiceId);
    if (!inv || inv.status !== 'issued') throw conflict('invoice');
    if (p.amountSatang > await outstandingQ(q, inv.id)) throw conflict('over_outstanding');
    await appendQ(q, { studentId: p.studentId, invoiceId: inv.id, termId: inv.termId, kind: 'payment', amountSatang: -p.amountSatang, currency: p.currency, paymentId: p.id, idemKey: `pay|${p.id}`, by, at });
    const receipt = await newReceiptQ(q, p, { by, at, lang, number });
    const [saved] = await q(`UPDATE scx_fee_payments SET status = 'confirmed', decided_by = $2, decided_at = $3::timestamptz, receipt_id = $4, version = version + 1 WHERE id = $1 RETURNING *`, [p.id, by, at, receipt.id]);
    await planDoneQ(q, inv.id);
    return { payment: toPayment(saved), receipt };
  }

  async function checkPaymentQ(q, p, extra = 0) {
    if (!money.isAmount(p.amountSatang) || p.amountSatang <= 0) throw conflict('amount');
    const inv = await invoiceQ(q, p.invoiceId);
    if (!inv || inv.status !== 'issued' || inv.studentId !== p.studentId) throw conflict('invoice');
    if (p.amountSatang + extra > (await outstandingQ(q, inv.id)) - (await pendingQ(q, inv.id))) throw conflict('over_outstanding');
  }

  async function insertPaymentQ(q, p) {
    try {
      const [r] = await q(`INSERT INTO scx_fee_payments (id, student_id, unit_id, invoice_id, amount_satang, currency, channel, paid_on, reference, slip_file_id, batch_id, status, case_id,
        recorded_by, recorded_at, idem_key, idem_hash, version)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pending', $12, $13, $14::timestamptz, $15, $16, 1) RETURNING *`, [p.id || `pay_${crypto.randomUUID()}`, p.studentId, p.unitId || null,
        p.invoiceId, p.amountSatang, p.currency, p.channel, p.paidOn, p.reference || '', p.slipFileId || null, p.batchId || null, p.caseId || null, p.recordedBy, p.recordedAt, p.idemKey, p.idemHash || '']);
      return toPayment(r);
    } catch (err) {
      if (err && err.code === '23505') throw conflict(String(err.constraint || '').includes('reference') ? 'reference' : String(err.constraint || '').includes('slip') ? 'slip' : 'entry');
      throw err;
    }
  }

  function invoiceWhere({ studentId, studentIds, unitIds, termId, kind, status, outstanding, overdueOn, q, issuedSince, ids, sourceKeys } = {}, params) {
    const out = [];
    if (studentId) out.push(`i.student_id = $${params.push(String(studentId))}`);
    if (Array.isArray(studentIds)) out.push(`i.student_id = ANY($${params.push(studentIds.map(String))}::text[])`);
    if (Array.isArray(unitIds)) out.push(`i.unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    if (termId) out.push(`i.term_id = $${params.push(String(termId))}`);
    if (kind) out.push(`i.kind = $${params.push(String(kind))}`);
    const statuses = asList(status);
    if (statuses) out.push(`i.status = ANY($${params.push(statuses.map(String))}::text[])`);
    if (Array.isArray(ids)) out.push(`i.id = ANY($${params.push(ids.map(String))}::text[])`);
    if (Array.isArray(sourceKeys)) out.push(`i.source_key = ANY($${params.push(sourceKeys.map(String))}::text[])`);
    if (issuedSince) out.push(`i.issued_at >= $${params.push(issuedSince)}::timestamptz`);
    if (q) {
      const n = params.push(like(q));
      out.push(`(lower(i.number) LIKE $${n} OR EXISTS (SELECT 1 FROM scx_users u WHERE u.id = i.student_id AND lower(u.student_id) LIKE $${n}))`);
    }
    if (outstanding === true) out.push(`${OUT} > 0`);
    if (overdueOn) out.push(OVERDUE(`$${params.push(String(overdueOn))}`, OUT));
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  function paymentWhere({ studentId, unitIds, invoiceId, status, channel, batchId, caseId, from, to, ids, decidedBefore, decidedSince, slip, slipFileId, reference } = {}, params) {
    const out = [];
    if (studentId) out.push(`student_id = $${params.push(String(studentId))}`);
    if (Array.isArray(unitIds)) out.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    if (invoiceId) out.push(`invoice_id = $${params.push(String(invoiceId))}`);
    const statuses = asList(status);
    if (statuses) out.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
    if (channel) out.push(`channel = $${params.push(String(channel))}`);
    if (batchId) out.push(`batch_id = $${params.push(String(batchId))}`);
    if (caseId) out.push(`case_id = $${params.push(String(caseId))}`);
    if (Array.isArray(ids)) out.push(`id = ANY($${params.push(ids.map(String))}::text[])`);
    if (from) out.push(`paid_on >= $${params.push(String(from))}`);
    if (to) out.push(`paid_on <= $${params.push(String(to))}`);
    if (decidedBefore) out.push(`decided_at < $${params.push(decidedBefore)}::timestamptz`);
    if (decidedSince) out.push(`decided_at >= $${params.push(decidedSince)}::timestamptz`);
    if (slip === true) out.push('slip_file_id IS NOT NULL');
    if (slipFileId) out.push(`slip_file_id = $${params.push(String(slipFileId))}`);
    if (reference) out.push(`reference = $${params.push(String(reference))}`);
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  function receiptWhere({ studentId, unitIds, status, from, to, q, paymentId, invoiceId } = {}, params) {
    const out = [];
    if (studentId) out.push(`student_id = $${params.push(String(studentId))}`);
    if (Array.isArray(unitIds)) out.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    const statuses = asList(status);
    if (statuses) out.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
    if (from) out.push(`issued_on >= $${params.push(String(from))}`);
    if (to) out.push(`issued_on <= $${params.push(String(to))}`);
    if (q) out.push(`lower(number) LIKE $${params.push(like(q))}`);
    if (paymentId) out.push(`payment_id = $${params.push(String(paymentId))}`);
    if (invoiceId) out.push(`invoice_id = $${params.push(String(invoiceId))}`);
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  function itemWhere({ unitIds, kind, active, q, ids } = {}, params) {
    const out = [];
    if (Array.isArray(unitIds)) out.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    if (kind) out.push(`kind = $${params.push(String(kind))}`);
    if (active === true || active === false) out.push(`active = $${params.push(active)}`);
    if (Array.isArray(ids)) out.push(`id = ANY($${params.push(ids.map(String))}::text[])`);
    if (q) {
      const n = params.push(`%${low(q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
      out.push(`(lower(code) LIKE $${n} OR lower(name->>'en') LIKE $${n} OR lower(name->>'th') LIKE $${n})`);
    }
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  function ruleWhere({ termId, itemId, unitIds, active } = {}, params) {
    const out = [];
    if (termId) out.push(`term_id = $${params.push(String(termId))}`);
    if (itemId) out.push(`item_id = $${params.push(String(itemId))}`);
    if (Array.isArray(unitIds)) out.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    if (active === true || active === false) out.push(`active = $${params.push(active)}`);
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  const STUDENT = "u.active AND EXISTS (SELECT 1 FROM scx_user_roles x WHERE x.user_id = u.id AND x.role_id = 'student')";
  function studentWhere({ unitIds, q, outstanding, overdueOn } = {}, params) {
    const out = [STUDENT];
    if (Array.isArray(unitIds)) out.push(`u.org_unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    if (q) {
      const n = params.push(like(q));
      out.push(`(lower(u.student_id) LIKE $${n} OR lower(u.name) LIKE $${params.push(`%${low(q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`)})`);
    }
    if (outstanding === true) out.push('t.outstanding > 0');
    if (overdueOn) out.push('o.n > 0');
    return `WHERE ${out.join(' AND ')}`;
  }
  const studentJoins = (dayParam) => `LEFT JOIN LATERAL (SELECT coalesce(sum(e.amount_satang), 0) AS outstanding FROM scx_fee_entries e WHERE e.student_id = u.id) t ON true
    LEFT JOIN LATERAL (SELECT count(*)::int AS n FROM scx_fee_invoices i WHERE i.student_id = u.id AND ${OVERDUE(dayParam, ENTRY_OUT)}) o ON true`;

  async function saveSimple(table, cols, vals, expected, toRow, conflicts = {}) {
    const exp = Number(expected) || 0;
    try {
      if (exp === 0) {
        const marks = vals.map((_, i) => `$${i + 1}`).join(', ');
        const made = await one(`INSERT INTO ${table} (${cols.join(', ')}, version) VALUES (${marks}, 1) ON CONFLICT (id) DO NOTHING RETURNING *`, vals);
        if (!made) throw conflict('version');
        return toRow(made);
      }
      const sets = cols.slice(1).map((c, i) => `${c} = $${i + 2}`).join(', ');
      const saved = await one(`UPDATE ${table} SET ${sets}, version = version + 1 WHERE id = $1 AND version = $${vals.length + 1} RETURNING *`, [...vals, exp]);
      if (!saved) throw conflict('version');
      return toRow(saved);
    } catch (err) {
      if (err && err.code === '23505') {
        const name = String(err.constraint || '');
        const hit = Object.keys(conflicts).find((k) => name.includes(k));
        throw conflict(hit ? conflicts[hit] : 'version');
      }
      throw err;
    }
  }

  return {
    async getFeeItem(id) {
      return toItem(await one('SELECT * FROM scx_fee_items WHERE id = $1', [String(id)]));
    },

    async listFeeItems({ limit = 200, offset = 0, ...f } = {}) {
      const params = [];
      const w = itemWhere(f, params);
      return (await rows(`SELECT * FROM scx_fee_items ${w} ORDER BY lower(code), id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toItem);
    },

    async countFeeItems(f = {}) {
      const params = [];
      return Number((await one(`SELECT count(*)::int AS n FROM scx_fee_items ${itemWhere(f, params)}`, params)).n);
    },

    async saveFeeItem(x, { expectedVersion = 0 } = {}) {
      if (!money.isAmount(x.defaultSatang)) throw conflict('amount');
      return saveSimple('scx_fee_items', ['id', 'unit_id', 'code', 'name', 'kind', 'default_satang', 'active', 'created_by', 'created_at', 'updated_by', 'updated_at'],
        [x.id || `fi_${crypto.randomUUID()}`, x.unitId, x.code, JSON.stringify(x.name || {}), x.kind, x.defaultSatang, x.active !== false, x.createdBy || '', x.createdAt || new Date().toISOString(),
          x.updatedBy || '', x.updatedAt || new Date().toISOString()], expectedVersion, toItem, { code: 'code' });
    },

    async getFeeRule(id) {
      return toRule(await one('SELECT * FROM scx_fee_rules WHERE id = $1', [String(id)]));
    },

    async listFeeRules({ limit = 200, offset = 0, ...f } = {}) {
      const params = [];
      const w = ruleWhere(f, params);
      return (await rows(`SELECT * FROM scx_fee_rules ${w} ORDER BY created_at, id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toRule);
    },

    async countFeeRules(f = {}) {
      const params = [];
      return Number((await one(`SELECT count(*)::int AS n FROM scx_fee_rules ${ruleWhere(f, params)}`, params)).n);
    },

    async saveFeeRule(x, { expectedVersion = 0 } = {}) {
      if (!money.isAmount(x.amountSatang)) throw conflict('amount');
      return saveSimple('scx_fee_rules', ['id', 'term_id', 'item_id', 'unit_id', 'per', 'amount_satang', 'study_types', 'admit_years', 'due_on', 'active', 'created_by', 'created_at', 'updated_at'],
        [x.id || `fr_${crypto.randomUUID()}`, x.termId, x.itemId, x.unitId, x.per, x.amountSatang, JSON.stringify(x.studyTypes || []), JSON.stringify(x.admitYears || []), x.dueOn || null, x.active !== false,
          x.createdBy || '', x.createdAt || new Date().toISOString(), x.updatedAt || new Date().toISOString()], expectedVersion, toRule);
    },

    async termCredits({ termId, userIds }) {
      const ids = (userIds || []).slice(0, 500).map(String);
      const out = new Map();
      if (!ids.length) return out;
      const list = await rows(`SELECT e.user_id,
          coalesce(sum((c.credits * 10)::bigint) FILTER (WHERE e.status = 'enrolled' AND coalesce(g.data->>'mode', '') <> 'su'), 0) AS gd,
          coalesce(sum((c.credits * 10)::bigint) FILTER (WHERE e.status = 'enrolled' AND g.data->>'mode' = 'su'), 0) AS su,
          coalesce(sum((c.credits * 10)::bigint) FILTER (WHERE e.status = 'audit'), 0) AS au
        FROM scx_enrollments e JOIN scx_sections s ON s.id = e.section_id JOIN scx_courses c ON c.code = s.course_code LEFT JOIN scx_grade_sheets g ON g.section_id = s.id
        WHERE s.term_id = $1 AND e.user_id = ANY($2::text[]) AND e.status IN ('enrolled', 'audit') GROUP BY e.user_id`, [String(termId), ids]);
      for (const r of list) out.set(r.user_id, { gd: big(r.gd), su: big(r.su), au: big(r.au) });
      return out;
    },

    async studentsForBilling({ unitIds, ids, afterId = '', limit = 200 }) {
      const params = [String(afterId || '')];
      const units = `${Array.isArray(unitIds) ? `AND u.org_unit_id = ANY($${params.push(unitIds.map(String))}::text[])` : ''} ${Array.isArray(ids) ? `AND u.id = ANY($${params.push(ids.map(String))}::text[])` : ''}`;
      const list = await rows(`SELECT u.id, u.org_unit_id, r.open->>'admission.year' AS admit FROM scx_users u LEFT JOIN scx_student_records r ON r.user_id = u.id
        WHERE ${STUDENT} ${units} AND u.id COLLATE "C" > $1 COLLATE "C" ORDER BY u.id COLLATE "C" LIMIT $${params.push(lim(limit || 200))}`, params);
      return list.map((r) => ({ id: r.id, orgUnitId: r.org_unit_id || null, admitYear: /^\d{4}$/.test(String(r.admit || '')) ? Number(r.admit) : null }));
    },

    async issueFeeInvoice(inv) {
      let out = null;
      await inTransaction(async (q) => {
        await lock(q, inv.studentId);
        const had = (await q('SELECT id FROM scx_fee_invoices WHERE source_key = $1', [inv.sourceKey]))[0];
        if (had) {
          out = { id: had.id, existing: true, applied: [] };
          return;
        }
        const { row, applied } = await insertInvoiceQ(q, inv);
        out = { id: row.id, existing: false, applied };
      });
      return { invoice: await this.getFeeInvoice(out.id), existing: out.existing, applied: out.applied };
    },

    async cancelFeeInvoice({ id, expectedVersion, by, at, reason, replacement = null }) {
      let made = null;
      const cur0 = await one('SELECT student_id FROM scx_fee_invoices WHERE id = $1', [String(id)]);
      if (!cur0) throw conflict('version');
      await inTransaction(async (q) => {
        await lock(q, cur0.student_id);
        const cur = await invoiceQ(q, id);
        if (!cur || cur.version !== (Number(expectedVersion) || 0)) throw conflict('version');
        if (cur.status !== 'issued') throw conflict('already_cancelled');
        if ((await q("SELECT 1 FROM scx_fee_payments WHERE invoice_id = $1 AND status IN ('pending', 'confirmed') LIMIT 1", [id])).length) throw conflict('has_payments');
        if (replacement) checkLines(replacement);
        for (const c of (await q("SELECT * FROM scx_fee_credits WHERE invoice_id = $1 AND status = 'applied' ORDER BY at, id FOR UPDATE", [id])).map(toCredit)) await reverseCreditQ(q, c, by, at, 'waiting');
        const charge = toEntry((await q("SELECT * FROM scx_fee_entries e WHERE e.invoice_id = $1 AND e.kind = 'charge' AND NOT EXISTS (SELECT 1 FROM scx_fee_entries r WHERE r.reverses = e.id)", [id]))[0]);
        if (charge) await appendQ(q, { studentId: cur.studentId, invoiceId: id, termId: cur.termId, kind: 'reversal', amountSatang: -charge.amountSatang, currency: charge.currency, reverses: charge.id, idemKey: `rvi|${id}`, by, at });
        await q("UPDATE scx_fee_plans SET status = 'cancelled', decided_at = $2::timestamptz, version = version + 1 WHERE invoice_id = $1 AND status IN ('pending', 'approved')", [id, at]);
        await q("UPDATE scx_fee_invoices SET status = 'cancelled', cancelled_by = $2, cancelled_at = $3::timestamptz, cancel_reason = $4, version = version + 1 WHERE id = $1", [id, by, at, reason]);
        if (replacement) {
          made = (await insertInvoiceQ(q, { ...replacement, replaces: id })).row;
          await q('UPDATE scx_fee_invoices SET replaced_by = $2 WHERE id = $1', [id, made.id]);
        }
      });
      return { invoice: await this.getFeeInvoice(id), replacement: made ? await this.getFeeInvoice(made.id) : null };
    },

    async getFeeInvoice(id) {
      return toInvoice(await one(`SELECT i.*, s.charged, s.paid, s.credit, pp.pending FROM scx_fee_invoices i ${SUMS} WHERE i.id = $1`, [String(id)]));
    },

    async getFeeInvoiceByNumber(number) {
      return toInvoice(await one(`SELECT i.*, s.charged, s.paid, s.credit, pp.pending FROM scx_fee_invoices i ${SUMS} WHERE i.number = $1`, [String(number)]));
    },

    async getFeeInvoiceBySource(sourceKey) {
      return toInvoice(await one(`SELECT i.*, s.charged, s.paid, s.credit, pp.pending FROM scx_fee_invoices i ${SUMS} WHERE i.source_key = $1`, [String(sourceKey)]));
    },

    async listFeeInvoices({ limit = 50, offset = 0, ...f } = {}) {
      const params = [];
      const w = invoiceWhere(f, params);
      return (await rows(`SELECT i.*, s.charged, s.paid, s.credit, pp.pending FROM scx_fee_invoices i ${SUMS} ${w} ORDER BY i.issued_at DESC, i.id DESC
        LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toInvoice);
    },

    async countFeeInvoices(f = {}) {
      const params = [];
      return Number((await one(`SELECT count(*)::int AS n FROM scx_fee_invoices i ${SUMS} ${invoiceWhere(f, params)}`, params)).n);
    },

    async feeBalances({ studentId }) {
      const list = await rows(`SELECT i.*, s.charged, s.paid, s.credit, pp.pending,
          (SELECT row_to_json(p) FROM scx_fee_plans p WHERE p.invoice_id = i.id AND p.status IN ('pending', 'approved', 'done') ORDER BY p.created_at DESC LIMIT 1) AS plan
        FROM scx_fee_invoices i ${SUMS} WHERE i.student_id = $1 ORDER BY i.issued_at DESC, i.id DESC`, [String(studentId)]);
      const invoices = list.map((r) => ({ ...toInvoice(r), plan: r.plan ? toPlan(r.plan) : null }));
      const terms = new Map();
      for (const i of invoices) {
        const key = i.termId || '';
        if (!terms.has(key)) terms.set(key, { termId: i.termId || null, chargedSatang: 0, paidSatang: 0, creditSatang: 0, outstandingSatang: 0 });
        const t = terms.get(key);
        t.chargedSatang += i.chargedSatang;
        t.paidSatang += i.paidSatang;
        t.creditSatang += i.creditSatang;
        t.outstandingSatang += i.outstandingSatang;
      }
      return { invoices, terms: [...terms.values()] };
    },

    async feeOverdue({ studentId, today, graceDays = 0 }) {
      const grace = Number(graceDays) || 0;
      const list = await rows(`SELECT i.id, i.due_on, (SELECT coalesce(sum(e.amount_satang), 0) FROM scx_fee_entries e WHERE e.invoice_id = i.id) AS outstanding,
          (SELECT p.parts FROM scx_fee_plans p WHERE p.invoice_id = i.id AND p.status = 'approved' LIMIT 1) AS parts
        FROM scx_fee_invoices i WHERE i.student_id = $1 AND i.status = 'issued'
          AND (SELECT coalesce(sum(e.amount_satang), 0) FROM scx_fee_entries e WHERE e.invoice_id = i.id) > 0`, [String(studentId)]);
      let count = 0;
      let amount = 0;
      for (const r of list) {
        const out = big(r.outstanding);
        const over = r.parts ? L.planDue({ parts: r.parts.map((p) => ({ dueOn: p.dueOn, amountSatang: big(p.amountSatang) })) }, out, today, grace, addDays) : addDays(r.due_on, grace) < today ? out : 0;
        if (over > 0) {
          count += 1;
          amount += over;
        }
      }
      return { invoices: count, overdueSatang: amount };
    },

    async listFeeEntries({ studentId, invoiceId, limit = 200, offset = 0 } = {}) {
      const params = [];
      const w = [];
      if (studentId) w.push(`student_id = $${params.push(String(studentId))}`);
      if (invoiceId) w.push(`invoice_id = $${params.push(String(invoiceId))}`);
      if (!w.length) return [];
      return (await rows(`SELECT * FROM scx_fee_entries WHERE ${w.join(' AND ')} ORDER BY student_id, seq LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toEntry);
    },

    async feeChain({ studentId, fromSeq = 1, limit = 2000 } = {}) {
      return (await rows('SELECT * FROM scx_fee_entries WHERE student_id = $1 AND seq >= $2 ORDER BY seq LIMIT $3', [String(studentId), Number(fromSeq) || 1, Math.min(LIMIT * 4, Number(limit) || 2000)])).map(toEntry);
    },

    async feeChainStudents({ afterId = '', limit = 2000 } = {}) {
      return (await rows('SELECT student_id FROM scx_fee_entries WHERE student_id COLLATE "C" > $1 COLLATE "C" GROUP BY student_id ORDER BY student_id COLLATE "C" LIMIT $2', [String(afterId || ''), lim(limit || 2000)])).map((r) => r.student_id);
    },

    async recordFeePayment(p) {
      let out = null;
      await inTransaction(async (q) => {
        await lock(q, p.studentId);
        const had = toPayment((await q('SELECT * FROM scx_fee_payments WHERE idem_key = $1', [p.idemKey]))[0]);
        if (had) {
          out = { payment: had, existing: true };
          return;
        }
        await checkPaymentQ(q, p);
        if (p.reference && (await q("SELECT 1 FROM scx_fee_payments WHERE channel = $1 AND reference = $2 AND status IN ('pending', 'confirmed') LIMIT 1", [p.channel, p.reference])).length) throw conflict('reference');
        if (p.maxPendingSlips) {
          const [{ n }] = await q("SELECT count(*)::int AS n FROM scx_fee_payments WHERE student_id = $1 AND channel = 'slip' AND status = 'pending'", [p.studentId]);
          if (Number(n) >= p.maxPendingSlips) throw conflict('too_many_pending');
        }
        if (p.slipFileId && (await q('SELECT 1 FROM scx_fee_payments WHERE slip_file_id = $1 LIMIT 1', [p.slipFileId])).length) throw conflict('slip');
        out = { payment: await insertPaymentQ(q, p), existing: false };
      });
      return out;
    },

    async setFeePaymentCase({ id, caseId }) {
      await rows('UPDATE scx_fee_payments SET case_id = $2 WHERE id = $1 AND case_id IS NULL', [String(id), caseId]);
      return toPayment(await one('SELECT * FROM scx_fee_payments WHERE id = $1', [String(id)]));
    },

    async confirmFeePayment({ id, expectedVersion, by, at, lang, number }) {
      const head = await one('SELECT student_id FROM scx_fee_payments WHERE id = $1', [String(id)]);
      if (!head) throw conflict('version');
      let out = null;
      await inTransaction(async (q) => {
        await lock(q, head.student_id);
        const p = toPayment((await q('SELECT * FROM scx_fee_payments WHERE id = $1 FOR UPDATE', [id]))[0]);
        if (p.status === 'confirmed') {
          out = { payment: p, receipt: p.receiptId ? toReceipt((await q('SELECT * FROM scx_fee_receipts WHERE id = $1', [p.receiptId]))[0]) : null, existing: true };
          return;
        }
        if (p.status !== 'pending' || p.version !== (Number(expectedVersion) || 0)) throw conflict('version');
        out = { ...(await confirmOneQ(q, p, { by, at, lang, number })), existing: false };
      });
      return out;
    },

    async rejectFeePayment({ id, expectedVersion, by, at, reason }) {
      let out = null;
      await inTransaction(async (q) => {
        const p = toPayment((await q('SELECT * FROM scx_fee_payments WHERE id = $1 FOR UPDATE', [String(id)]))[0]);
        if (!p) throw conflict('version');
        if (p.status === 'rejected') {
          out = { payment: p, existing: true };
          return;
        }
        if (p.status !== 'pending' || p.version !== (Number(expectedVersion) || 0)) throw conflict('version');
        const [r] = await q("UPDATE scx_fee_payments SET status = 'rejected', reason = $2, decided_by = $3, decided_at = $4::timestamptz, version = version + 1 WHERE id = $1 RETURNING *", [id, reason || null, by, at]);
        out = { payment: toPayment(r), existing: false };
      });
      return out;
    },

    async reverseFeePayment({ id, expectedVersion, by, at, reason }) {
      const head = await one('SELECT student_id FROM scx_fee_payments WHERE id = $1', [String(id)]);
      if (!head) throw conflict('version');
      let out = null;
      await inTransaction(async (q) => {
        await lock(q, head.student_id);
        const p = toPayment((await q('SELECT * FROM scx_fee_payments WHERE id = $1 FOR UPDATE', [id]))[0]);
        if (p.status === 'reversed') {
          out = { payment: p, receipt: null, existing: true };
          return;
        }
        if (p.status !== 'confirmed' || p.version !== (Number(expectedVersion) || 0)) throw conflict('version');
        const e = toEntry((await q("SELECT * FROM scx_fee_entries e WHERE e.kind = 'payment' AND e.payment_id = $1 AND NOT EXISTS (SELECT 1 FROM scx_fee_entries r WHERE r.reverses = e.id)", [id]))[0]);
        if (e) await appendQ(q, { studentId: p.studentId, invoiceId: p.invoiceId, termId: e.termId, kind: 'reversal', amountSatang: -e.amountSatang, currency: e.currency, reverses: e.id, paymentId: p.id, idemKey: `rev|${p.id}`, by, at });
        const [saved] = await q("UPDATE scx_fee_payments SET status = 'reversed', reason = $2, version = version + 1 WHERE id = $1 RETURNING *", [id, reason || null]);
        const [r] = await q("UPDATE scx_fee_receipts SET status = 'cancelled', cancel_reason = $2, cancelled_by = $3, cancelled_at = $4::timestamptz, version = version + 1 WHERE payment_id = $1 AND status = 'valid' RETURNING *", [id, reason, by, at]);
        if ((await outstandingQ(q, p.invoiceId)) > 0) await q("UPDATE scx_fee_plans SET status = 'approved', version = version + 1 WHERE invoice_id = $1 AND status = 'done'", [p.invoiceId]);
        out = { payment: toPayment(saved), receipt: r ? toReceipt(r) : null, existing: false };
      });
      return out;
    },

    async reissueFeeReceipt({ id, expectedVersion, by, at, reason, lang, number }) {
      const head = await one('SELECT student_id FROM scx_fee_receipts WHERE id = $1', [String(id)]);
      if (!head) throw conflict('version');
      let out = null;
      await inTransaction(async (q) => {
        await lock(q, head.student_id);
        const old = toReceipt((await q('SELECT * FROM scx_fee_receipts WHERE id = $1 FOR UPDATE', [id]))[0]);
        if (old.status === 'cancelled' && old.replacedBy) {
          out = { old, receipt: toReceipt((await q('SELECT * FROM scx_fee_receipts WHERE id = $1', [old.replacedBy]))[0]), existing: true };
          return;
        }
        if (old.status !== 'valid' || old.version !== (Number(expectedVersion) || 0)) throw conflict('version');
        const p = toPayment((await q('SELECT * FROM scx_fee_payments WHERE id = $1 FOR UPDATE', [old.paymentId]))[0]);
        if (!p || p.status !== 'confirmed') throw conflict('version');
        await q("UPDATE scx_fee_receipts SET status = 'cancelled', cancel_reason = $2, cancelled_by = $3, cancelled_at = $4::timestamptz, version = version + 1 WHERE id = $1", [id, reason, by, at]);
        const r = await newReceiptQ(q, p, { by, at, lang, number, replaces: id });
        const [o] = await q('UPDATE scx_fee_receipts SET replaced_by = $2 WHERE id = $1 RETURNING *', [id, r.id]);
        await q('UPDATE scx_fee_payments SET receipt_id = $2 WHERE id = $1', [p.id, r.id]);
        out = { old: toReceipt(o), receipt: r, existing: false };
      });
      return out;
    },

    async setFeeReceiptDocument({ id, documentId }) {
      await rows("UPDATE scx_fee_receipts SET document_id = $2 WHERE id = $1 AND document_id IS NULL AND status = 'valid'", [String(id), documentId]);
      return toReceipt(await one('SELECT * FROM scx_fee_receipts WHERE id = $1', [String(id)]));
    },

    async getFeePayment(id) {
      return toPayment(await one('SELECT * FROM scx_fee_payments WHERE id = $1', [String(id)]));
    },

    async listFeePayments({ limit = 50, offset = 0, ...f } = {}) {
      const params = [];
      const w = paymentWhere(f, params);
      return (await rows(`SELECT * FROM scx_fee_payments ${w} ORDER BY recorded_at DESC, id DESC LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toPayment);
    },

    async countFeePayments(f = {}) {
      const params = [];
      return Number((await one(`SELECT count(*)::int AS n FROM scx_fee_payments ${paymentWhere(f, params)}`, params)).n);
    },

    async getFeeReceipt(id) {
      return toReceipt(await one('SELECT * FROM scx_fee_receipts WHERE id = $1', [String(id)]));
    },

    async getFeeReceiptByNumber(number) {
      return toReceipt(await one('SELECT * FROM scx_fee_receipts WHERE number = $1', [String(number)]));
    },

    async listFeeReceipts({ limit = 50, offset = 0, ...f } = {}) {
      const params = [];
      const w = receiptWhere(f, params);
      return (await rows(`SELECT * FROM scx_fee_receipts ${w} ORDER BY created_at DESC, id DESC LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toReceipt);
    },

    async countFeeReceipts(f = {}) {
      const params = [];
      return Number((await one(`SELECT count(*)::int AS n FROM scx_fee_receipts ${receiptWhere(f, params)}`, params)).n);
    },

    async addFeeBatch(batch, list) {
      if (!Array.isArray(list) || !list.length || list.length > 2000) throw conflict('rows');
      let out = null;
      await inTransaction(async (q) => {
        await lockAll(q, list.map((p) => p.studentId));
        if ((await q('SELECT 1 FROM scx_fee_batches WHERE file_sha256 = $1', [batch.fileSha256])).length) throw conflict('batch_seen');
        const id = batch.id || `fib_${crypto.randomUUID()}`;
        try {
          await q(`INSERT INTO scx_fee_batches (id, file_sha256, unit_id, rows, total_satang, status, case_id, by_user, at, version) VALUES ($1, $2, $3, $4, $5, 'pending', $6, $7, $8::timestamptz, 1)`,
            [id, batch.fileSha256, batch.unitId || null, list.length, money.sum(list.map((p) => p.amountSatang)), batch.caseId || null, batch.by, batch.at]);
        } catch (err) {
          if (err && err.code === '23505') throw conflict('batch_seen');
          throw err;
        }
        const made = [];
        for (const p of list) {
          await checkPaymentQ(q, p);
          if (p.reference && (await q("SELECT 1 FROM scx_fee_payments WHERE channel = $1 AND reference = $2 AND status IN ('pending', 'confirmed') LIMIT 1", [p.channel, p.reference])).length) throw conflict('reference');
          made.push(await insertPaymentQ(q, { ...p, batchId: id, caseId: batch.caseId || p.caseId || null }));
        }
        out = { batch: toBatch((await q('SELECT * FROM scx_fee_batches WHERE id = $1', [id]))[0]), payments: made };
      });
      return out;
    },

    async getFeeBatch(id) {
      return toBatch(await one('SELECT * FROM scx_fee_batches WHERE id = $1', [String(id)]));
    },

    async listFeeBatches({ status, limit = 50, offset = 0 } = {}) {
      const statuses = asList(status);
      return (await rows(`SELECT * FROM scx_fee_batches ${statuses ? 'WHERE status = ANY($3::text[])' : ''} ORDER BY at DESC, id DESC LIMIT $1 OFFSET $2`, [lim(limit), off(offset), ...(statuses ? [statuses] : [])])).map(toBatch);
    },

    async decideFeeBatch({ id, expectedVersion, approve, by, at, lang, langs = {}, number }) {
      let out = null;
      await inTransaction(async (q) => {
        const students = (await q("SELECT DISTINCT student_id FROM scx_fee_payments WHERE batch_id = $1 AND status = 'pending'", [id])).map((r) => r.student_id);
        await lockAll(q, students);
        const b = toBatch((await q('SELECT * FROM scx_fee_batches WHERE id = $1 FOR UPDATE', [id]))[0]);
        if (!b) throw conflict('version');
        const decided = approve ? 'confirmed' : 'rejected';
        if (b.status === decided) {
          out = { batch: b, receipts: [], existing: true };
          return;
        }
        if (b.status !== 'pending' || b.version !== (Number(expectedVersion) || 0)) throw conflict('version');
        const list = (await q("SELECT * FROM scx_fee_payments WHERE batch_id = $1 AND status = 'pending' ORDER BY recorded_at, id FOR UPDATE", [id])).map(toPayment);
        const receipts = [];
        for (const p of list) {
          if (approve) receipts.push((await confirmOneQ(q, p, { by, at, lang: langs[p.studentId] || lang, number })).receipt);
          else await q("UPDATE scx_fee_payments SET status = 'rejected', reason = 'batch_rejected', decided_by = $2, decided_at = $3::timestamptz, version = version + 1 WHERE id = $1", [p.id, by, at]);
        }
        const [saved] = await q('UPDATE scx_fee_batches SET status = $2, decided_by = $3, decided_at = $4::timestamptz, version = version + 1 WHERE id = $1 RETURNING *', [id, decided, by, at]);
        out = { batch: toBatch(saved), receipts, existing: false };
      });
      return out;
    },

    async dropFeeBatch({ id }) {
      let out = false;
      await inTransaction(async (q) => {
        const students = (await q('SELECT DISTINCT student_id FROM scx_fee_payments WHERE batch_id = $1', [String(id)])).map((r) => r.student_id);
        await lockAll(q, students);
        const b = toBatch((await q('SELECT * FROM scx_fee_batches WHERE id = $1 FOR UPDATE', [String(id)]))[0]);
        if (!b || b.status !== 'pending') return;
        if ((await q("SELECT 1 FROM scx_fee_payments WHERE batch_id = $1 AND status <> 'pending' LIMIT 1", [String(id)])).length) return;
        await q('DELETE FROM scx_fee_payments WHERE batch_id = $1', [String(id)]);
        await q('DELETE FROM scx_fee_batches WHERE id = $1', [String(id)]);
        out = true;
      });
      return out;
    },

    async setFeeBatchCase({ id, caseId }) {
      await rows('UPDATE scx_fee_batches SET case_id = $2 WHERE id = $1 AND case_id IS NULL', [String(id), caseId]);
      await rows('UPDATE scx_fee_payments SET case_id = $2 WHERE batch_id = $1 AND case_id IS NULL', [String(id), caseId]);
      return toBatch(await one('SELECT * FROM scx_fee_batches WHERE id = $1', [String(id)]));
    },

    async applyFeeCredit(c) {
      if (!money.isAmount(c.amountSatang) || c.amountSatang <= 0) throw conflict('amount');
      let out = null;
      await inTransaction(async (q) => {
        await lock(q, c.studentId);
        const had = toCredit((await q('SELECT * FROM scx_fee_credits WHERE idem_key = $1', [c.idemKey]))[0]);
        if (had) {
          out = { id: had.id, existing: true };
          return;
        }
        const id = `fc_${crypto.randomUUID()}`;
        await q(`INSERT INTO scx_fee_credits (id, student_id, term_id, source, source_ref, amount_satang, applied_satang, status, idem_key, by_user, at, version)
          VALUES ($1, $2, $3, $4, $5, $6, 0, 'waiting', $7, $8, $9::timestamptz, 1)`, [id, c.studentId, c.termId, c.source, c.sourceRef, c.amountSatang, c.idemKey, c.by, c.at]);
        const list = (await q("SELECT * FROM scx_fee_invoices WHERE student_id = $1 AND term_id = $2 AND kind = 'term' AND status = 'issued' ORDER BY issued_at, id LIMIT 50", [c.studentId, c.termId])).map(toInvoice);
        let inv = null;
        for (const i of list) {
          if ((await creditRoomQ(q, i.id)) > 0) {
            inv = i;
            break;
          }
        }
        if (inv) await applyOneQ(q, { id, studentId: c.studentId, amountSatang: c.amountSatang, version: 1 }, inv, c.by, c.at);
        out = { id, existing: false };
      });
      return { credit: toCredit(await one('SELECT * FROM scx_fee_credits WHERE id = $1', [out.id])), existing: out.existing };
    },

    async withdrawFeeCredit({ idemKey, by, at, reason }) {
      const head = await one('SELECT student_id FROM scx_fee_credits WHERE idem_key = $1', [String(idemKey)]);
      if (!head) return null;
      let out = null;
      await inTransaction(async (q) => {
        await lock(q, head.student_id);
        const c = toCredit((await q('SELECT * FROM scx_fee_credits WHERE idem_key = $1 FOR UPDATE', [idemKey]))[0]);
        if (c.status === 'withdrawn') {
          out = { id: c.id, existing: true };
          return;
        }
        await reverseCreditQ(q, c, by, at, 'withdrawn');
        await q('UPDATE scx_fee_credits SET withdrawn_by = $2, withdrawn_at = $3::timestamptz, reason = $4 WHERE id = $1', [c.id, by, at, reason]);
        out = { id: c.id, existing: false };
      });
      return { credit: toCredit(await one('SELECT * FROM scx_fee_credits WHERE id = $1', [out.id])), existing: out.existing };
    },

    async getFeeCreditByKey(idemKey) {
      return toCredit(await one('SELECT * FROM scx_fee_credits WHERE idem_key = $1', [String(idemKey)]));
    },

    async listFeeCredits({ studentId, termId, status, invoiceId, limit = 50, offset = 0 } = {}) {
      const params = [];
      const w = [];
      if (studentId) w.push(`student_id = $${params.push(String(studentId))}`);
      if (termId) w.push(`term_id = $${params.push(String(termId))}`);
      if (invoiceId) w.push(`invoice_id = $${params.push(String(invoiceId))}`);
      const statuses = asList(status);
      if (statuses) w.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
      return (await rows(`SELECT * FROM scx_fee_credits ${w.length ? `WHERE ${w.join(' AND ')}` : ''} ORDER BY at DESC, id DESC LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toCredit);
    },

    async getFeePlan(id) {
      return toPlan(await one('SELECT * FROM scx_fee_plans WHERE id = $1', [String(id)]));
    },

    async listFeePlans({ invoiceId, invoiceIds, studentId, status, unitIds, caseId, decidedSince, limit = 50, offset = 0 } = {}) {
      const params = [];
      const w = [];
      if (invoiceId) w.push(`p.invoice_id = $${params.push(String(invoiceId))}`);
      if (Array.isArray(invoiceIds)) w.push(`p.invoice_id = ANY($${params.push(invoiceIds.map(String))}::text[])`);
      if (studentId) w.push(`p.student_id = $${params.push(String(studentId))}`);
      if (caseId) w.push(`p.case_id = $${params.push(String(caseId))}`);
      if (decidedSince) w.push(`p.decided_at >= $${params.push(decidedSince)}::timestamptz`);
      const statuses = asList(status);
      if (statuses) w.push(`p.status = ANY($${params.push(statuses.map(String))}::text[])`);
      if (Array.isArray(unitIds)) w.push(`EXISTS (SELECT 1 FROM scx_fee_invoices i WHERE i.id = p.invoice_id AND i.unit_id = ANY($${params.push(unitIds.map(String))}::text[]))`);
      return (await rows(`SELECT p.* FROM scx_fee_plans p ${w.length ? `WHERE ${w.join(' AND ')}` : ''} ORDER BY p.created_at DESC, p.id DESC LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toPlan);
    },

    async saveFeePlan(x, { expectedVersion = 0 } = {}) {
      if (Number(expectedVersion) === 0 && x.idemKey) {
        const had = toPlan(await one('SELECT * FROM scx_fee_plans WHERE idem_key = $1', [x.idemKey]));
        if (had) return { ...had, existing: true };
      }
      if (Number(expectedVersion) > 0 && x.status === 'approved') {
        let saved = null;
        await inTransaction(async (q) => {
          await lock(q, x.studentId);
          const inv = await invoiceQ(q, x.invoiceId);
          const [cur] = await q('SELECT parts, version FROM scx_fee_plans WHERE id = $1 FOR UPDATE', [String(x.id)]);
          if (!cur || Number(cur.version) !== Number(expectedVersion)) throw conflict('version');
          if (!inv || inv.status !== 'issued' || (await outstandingQ(q, inv.id)) !== money.sum(cur.parts.map((p) => p.amountSatang))) throw conflict('plan_amount');
          [saved] = await q("UPDATE scx_fee_plans SET status = 'approved', decided_at = $2::timestamptz, version = version + 1 WHERE id = $1 RETURNING *", [String(x.id), x.decidedAt || null]);
        });
        return toPlan(saved);
      }
      try {
        return await saveSimple('scx_fee_plans', ['id', 'invoice_id', 'student_id', 'parts', 'reason', 'status', 'case_id', 'created_by', 'created_at', 'decided_at', 'idem_key', 'idem_hash'],
          [x.id || `fp_${crypto.randomUUID()}`, x.invoiceId, x.studentId, JSON.stringify(x.parts || []), x.reason || null, x.status, x.caseId || null, x.createdBy, x.createdAt, x.decidedAt || null, x.idemKey || null, x.idemHash || ''],
          expectedVersion, toPlan, { active: 'plan_exists', idem: 'plan_idem' });
      } catch (err) {
        const retry = Number(expectedVersion) === 0 && x.idemKey && err instanceof ConflictError && (err.field === 'plan_idem' || err.field === 'plan_exists');
        if (!retry) throw err;
        const had = toPlan(await one('SELECT * FROM scx_fee_plans WHERE idem_key = $1', [x.idemKey]));
        if (!had) throw conflict('plan_exists');
        return { ...had, existing: true };
      }
    },

    async getFeeRun(id) {
      return toRun(await one('SELECT * FROM scx_fee_runs WHERE id = $1', [String(id)]));
    },

    async listFeeRuns({ termId, status, limit = 50, offset = 0 } = {}) {
      const params = [];
      const w = [];
      if (termId) w.push(`term_id = $${params.push(String(termId))}`);
      const statuses = asList(status);
      if (statuses) w.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
      return (await rows(`SELECT * FROM scx_fee_runs ${w.length ? `WHERE ${w.join(' AND ')}` : ''} ORDER BY at, id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toRun);
    },

    async saveFeeRun(x, { expectedVersion = 0 } = {}) {
      return saveSimple('scx_fee_runs', ['id', 'term_id', 'unit_id', 'status', 'cursor', 'issued', 'skipped', 'differing', 'by_user', 'at', 'finished_at'],
        [x.id || `frn_${crypto.randomUUID()}`, x.termId, x.unitId, x.status, x.cursor || '', Number(x.issued) || 0, Number(x.skipped) || 0, Number(x.differing) || 0, x.by, x.at, x.finishedAt || null],
        expectedVersion, toRun, { active: 'run_active' });
    },

    async addFeeRunDiffs(list) {
      if (!Array.isArray(list) || !list.length) return 0;
      await rows(`INSERT INTO scx_fee_run_diffs (run_id, student_id, invoice_id, rule_satang, invoiced_satang)
        SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::bigint[], $5::bigint[])
        ON CONFLICT (run_id, student_id) DO UPDATE SET invoice_id = EXCLUDED.invoice_id, rule_satang = EXCLUDED.rule_satang, invoiced_satang = EXCLUDED.invoiced_satang`,
      [list.map((d) => d.runId), list.map((d) => d.studentId), list.map((d) => d.invoiceId || null), list.map((d) => d.ruleSatang), list.map((d) => d.invoicedSatang)]);
      return list.length;
    },

    async listFeeRunDiffs({ runId, studentId, limit = 50, offset = 0 } = {}) {
      const params = [String(runId)];
      const extra = studentId ? `AND student_id = $${params.push(String(studentId))}` : '';
      return (await rows(`SELECT * FROM scx_fee_run_diffs WHERE run_id = $1 ${extra} ORDER BY student_id COLLATE "C" LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toDiff);
    },

    async countFeeRunDiffs({ runId }) {
      return Number((await one('SELECT count(*)::int AS n FROM scx_fee_run_diffs WHERE run_id = $1', [String(runId)])).n);
    },

    async feeCounts({ unitIds, termId, today = new Date().toISOString().slice(0, 10) } = {}) {
      const params = [String(today)];
      const w = [];
      if (Array.isArray(unitIds)) w.push(`i.unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
      if (termId) w.push(`i.term_id = $${params.push(String(termId))}`);
      const r = await one(`SELECT count(*) FILTER (WHERE i.status = 'issued')::int AS invoices, coalesce(sum(s.charged), 0) AS charged, coalesce(sum(s.paid), 0) AS paid, coalesce(sum(s.credit), 0) AS credit,
          count(*) FILTER (WHERE ${OVERDUE('$1', OUT)})::int AS overdue, coalesce(sum(pp.n), 0)::int AS pending
        FROM scx_fee_invoices i
        LEFT JOIN LATERAL (SELECT coalesce(sum(e.amount_satang) FILTER (WHERE e.bucket = 'charge'), 0) AS charged, coalesce(-sum(e.amount_satang) FILTER (WHERE e.bucket = 'payment'), 0) AS paid,
          coalesce(-sum(e.amount_satang) FILTER (WHERE e.bucket = 'credit'), 0) AS credit FROM scx_fee_entries e WHERE e.invoice_id = i.id) s ON true
        LEFT JOIN LATERAL (SELECT count(*) AS n FROM scx_fee_payments p WHERE p.invoice_id = i.id AND p.status = 'pending') pp ON true
        ${w.length ? `WHERE ${w.join(' AND ')}` : ''}`, params);
      const charged = big(r.charged);
      const paid = big(r.paid);
      const credit = big(r.credit);
      return { invoices: Number(r.invoices), chargedSatang: charged, paidSatang: paid, creditSatang: credit, outstandingSatang: charged - paid - credit, overdue: Number(r.overdue), pendingPayments: Number(r.pending) };
    },

    async feeStudents({ limit = 50, offset = 0, ...f } = {}) {
      const params = [String(f.overdueOn || f.day || new Date().toISOString().slice(0, 10))];
      const w = studentWhere(f, params);
      const list = await rows(`SELECT u.id, u.student_id, u.name, u.org_unit_id, t.outstanding, o.n AS overdue FROM scx_users u ${studentJoins('$1')} ${w}
        ORDER BY u.student_id, u.id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params);
      return list.map((r) => ({ userId: r.id, studentId: r.student_id || '', name: r.name || '', unitId: r.org_unit_id || null, outstandingSatang: big(r.outstanding), overdue: Number(r.overdue) }));
    },

    async countFeeStudents(f = {}) {
      const params = [String(f.overdueOn || new Date().toISOString().slice(0, 10))];
      const w = studentWhere(f, params);
      return Number((await one(`SELECT count(*)::int AS n FROM scx_users u ${studentJoins('$1')} ${w}`, params)).n);
    },
  };
};
