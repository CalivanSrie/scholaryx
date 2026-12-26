'use strict';

const crypto = require('node:crypto');
const money = require('../../lib/money');
const L = require('../../lib/fees/ledger');

const LIMIT = 5000;
const page = (list, limit, offset) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return list.slice(from, from + Math.max(0, Math.min(LIMIT, Math.floor(Number(limit) || 0))));
};
const low = (v) => String(v || '').trim().toLowerCase();
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const DAY = 864e5;
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const HOLDING = new Set(['pending', 'confirmed']);
const ACTIVE_PLAN = new Set(['pending', 'approved']);
const ACTIVE_RUN = new Set(['queued', 'running']);
const ITEM_FIELDS = ['unitId', 'code', 'name', 'kind', 'defaultSatang', 'active', 'createdBy', 'createdAt', 'updatedBy', 'updatedAt'];
const RULE_FIELDS = ['termId', 'itemId', 'unitId', 'per', 'amountSatang', 'studyTypes', 'admitYears', 'dueOn', 'active', 'createdBy', 'createdAt', 'updatedAt'];
const PLAN_FIELDS = ['invoiceId', 'studentId', 'parts', 'reason', 'status', 'caseId', 'createdBy', 'createdAt', 'decidedAt', 'idemKey', 'idemHash'];
const RUN_FIELDS = ['termId', 'unitId', 'status', 'cursor', 'issued', 'skipped', 'differing', 'by', 'at', 'finishedAt'];

function fail(field, ConflictError) {
  return new ConflictError(field);
}

module.exports = function feesJson({ data, persist, copy, ConflictError }) {
  const conflict = (field) => fail(field, ConflictError);
  for (const k of ['feeItems', 'feeRules', 'feeInvoices', 'feeEntries', 'feePayments', 'feeReceipts', 'feeCredits', 'feePlans', 'feeBatches', 'feeRuns', 'feeRunDiffs']) data[k] = data[k] || [];
  data.feeCounters = data.feeCounters && typeof data.feeCounters === 'object' ? data.feeCounters : {};

  const items = new Map(data.feeItems.map((x) => [x.id, x]));
  const rules = new Map(data.feeRules.map((x) => [x.id, x]));
  const invoices = new Map();
  const invoiceBySource = new Map();
  const invoiceByNumber = new Map();
  const invoicesOfStudent = new Map();
  const entries = new Map();
  const entryByIdem = new Map();
  const entriesOfStudent = new Map();
  const entriesOfInvoice = new Map();
  const reversed = new Set();
  const sums = new Map();
  const payments = new Map();
  const paymentByIdem = new Map();
  const paymentsOfInvoice = new Map();
  const receipts = new Map();
  const receiptByNumber = new Map();
  const credits = new Map();
  const creditByKey = new Map();
  const plans = new Map(data.feePlans.map((x) => [x.id, x]));
  const batches = new Map(data.feeBatches.map((x) => [x.id, x]));
  const runs = new Map(data.feeRuns.map((x) => [x.id, x]));
  const push = (map, key, value) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(value);
  };
  const sumOf = (id) => {
    if (!sums.has(id)) sums.set(id, { charged: 0, paid: 0, credit: 0 });
    return sums.get(id);
  };
  const addSum = (e) => {
    const s = sumOf(e.invoiceId);
    if (e.bucket === 'charge') s.charged += e.amountSatang;
    else if (e.bucket === 'payment') s.paid -= e.amountSatang;
    else if (e.bucket === 'credit') s.credit -= e.amountSatang;
  };
  for (const i of data.feeInvoices) {
    invoices.set(i.id, i);
    invoiceBySource.set(i.sourceKey, i);
    invoiceByNumber.set(i.number, i);
    push(invoicesOfStudent, i.studentId, i);
  }
  for (const e of data.feeEntries) {
    entries.set(e.id, e);
    entryByIdem.set(e.idemKey, e);
    push(entriesOfStudent, e.studentId, e);
    push(entriesOfInvoice, e.invoiceId, e);
    if (e.reverses) reversed.add(e.reverses);
    addSum(e);
  }
  for (const list of entriesOfStudent.values()) list.sort((a, b) => a.seq - b.seq);
  for (const p of data.feePayments) {
    payments.set(p.id, p);
    paymentByIdem.set(p.idemKey, p);
    push(paymentsOfInvoice, p.invoiceId, p);
  }
  for (const r of data.feeReceipts) {
    receipts.set(r.id, r);
    receiptByNumber.set(r.number, r);
  }
  for (const c of data.feeCredits) {
    credits.set(c.id, c);
    creditByKey.set(c.idemKey, c);
  }

  const pendingOf = (invoiceId) => money.sum((paymentsOfInvoice.get(invoiceId) || []).filter((p) => p.status === 'pending').map((p) => p.amountSatang));
  const withSums = (i) => {
    const s = sumOf(i.id);
    const pending = pendingOf(i.id);
    return { ...copy(i), chargedSatang: s.charged, paidSatang: s.paid, creditSatang: s.credit, pendingSatang: pending, outstandingSatang: s.charged - s.paid - s.credit };
  };
  const outstandingOf = (invoiceId) => {
    const s = sumOf(invoiceId);
    return s.charged - s.paid - s.credit;
  };

  function nextNumber(kind, spec) {
    const key = `${kind}|${spec.key}`;
    const n = (Number(data.feeCounters[key]) || 0) + 1;
    const number = L.makeNumber(spec, n);
    const taken = kind === 'invoice' ? invoiceByNumber.has(number) : receiptByNumber.has(number);
    if (taken) throw conflict('number');
    data.feeCounters[key] = n;
    return number;
  }

  function appendEntry(x) {
    if (!money.isSigned(x.amountSatang)) throw conflict('amount');
    if (entryByIdem.has(x.idemKey)) throw conflict('entry');
    let bucket = x.kind;
    if (x.kind === 'reversal') {
      const target = entries.get(x.reverses);
      if (!target || reversed.has(target.id) || target.kind === 'reversal') throw conflict('reverses');
      bucket = target.bucket;
    }
    const list = entriesOfStudent.get(x.studentId) || [];
    const last = list.length ? list[list.length - 1] : null;
    const e = {
      id: `fe_${crypto.randomUUID()}`, studentId: x.studentId, seq: last ? last.seq + 1 : 1, invoiceId: x.invoiceId, termId: x.termId || null, kind: x.kind, bucket,
      amountSatang: x.amountSatang, currency: x.currency, reverses: x.reverses || null, paymentId: x.paymentId || null, creditId: x.creditId || null, idemKey: x.idemKey,
      by: x.by, at: x.at, prevHash: last ? last.hash : L.ZERO, hash: '',
    };
    e.hash = L.hashOf(e.prevHash, e);
    data.feeEntries.push(e);
    entries.set(e.id, e);
    entryByIdem.set(e.idemKey, e);
    push(entriesOfStudent, e.studentId, e);
    push(entriesOfInvoice, e.invoiceId, e);
    if (e.reverses) reversed.add(e.reverses);
    addSum(e);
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

  function insertInvoice(inv) {
    checkLines(inv);
    const row = {
      id: inv.id || `inv_${crypto.randomUUID()}`, number: nextNumber('invoice', inv.number), studentId: inv.studentId, unitId: inv.unitId || null, termId: inv.termId || null,
      kind: inv.kind, status: 'issued', currency: inv.currency, totalSatang: inv.totalSatang, dueOn: inv.dueOn, lines: copy(inv.lines), sourceKey: inv.sourceKey, idemHash: inv.idemHash || '',
      replaces: inv.replaces || null, replacedBy: null, issuedBy: inv.issuedBy, issuedAt: inv.issuedAt, cancelledBy: null, cancelledAt: null, cancelReason: null, version: 1,
    };
    if (invoices.has(row.id)) throw conflict('id');
    data.feeInvoices.push(row);
    invoices.set(row.id, row);
    invoiceBySource.set(row.sourceKey, row);
    invoiceByNumber.set(row.number, row);
    push(invoicesOfStudent, row.studentId, row);
    appendEntry({ studentId: row.studentId, invoiceId: row.id, termId: row.termId, kind: 'charge', amountSatang: row.totalSatang, currency: row.currency, idemKey: `chg|${row.id}`, by: row.issuedBy, at: row.issuedAt });
    const applied = row.kind === 'term' && row.termId ? applyWaiting(row, row.issuedBy, row.issuedAt) : [];
    return { row, applied };
  }

  function creditAmount(c, invoice) {
    const room = outstandingOf(invoice.id) - pendingOf(invoice.id);
    return Math.min(c.amountSatang, Math.max(0, room));
  }

  function applyOne(c, invoice, by, at) {
    const amount = creditAmount(c, invoice);
    if (amount <= 0) return false;
    appendEntry({ studentId: c.studentId, invoiceId: invoice.id, termId: invoice.termId, kind: 'credit', amountSatang: -amount, currency: invoice.currency, creditId: c.id, idemKey: `crd|${c.id}|${c.version + 1}`, by, at });
    Object.assign(c, { status: 'applied', invoiceId: invoice.id, appliedSatang: amount, version: c.version + 1 });
    planDone(invoice.id);
    return true;
  }

  function applyWaiting(invoice, by, at) {
    const out = [];
    for (const c of data.feeCredits) {
      if (c.studentId !== invoice.studentId || c.termId !== invoice.termId || c.status !== 'waiting') continue;
      if (applyOne(c, invoice, by, at)) out.push(c.id);
    }
    return out;
  }

  function termInvoiceOf(studentId, termId) {
    const list = (invoicesOfStudent.get(studentId) || []).filter((i) => i.kind === 'term' && i.termId === termId && i.status === 'issued').sort((a, b) => a.issuedAt.localeCompare(b.issuedAt) || a.id.localeCompare(b.id));
    return list.find((i) => outstandingOf(i.id) - pendingOf(i.id) > 0) || list[0] || null;
  }

  function creditEntryOf(c) {
    const list = entriesOfInvoice.get(c.invoiceId) || [];
    return list.filter((e) => e.kind === 'credit' && e.creditId === c.id && !reversed.has(e.id)).pop() || null;
  }

  function reverseCredit(c, by, at, status) {
    const e = creditEntryOf(c);
    if (e) appendEntry({ studentId: c.studentId, invoiceId: e.invoiceId, termId: e.termId, kind: 'reversal', amountSatang: -e.amountSatang, currency: e.currency, reverses: e.id, creditId: c.id, idemKey: `rvc|${e.id}`, by, at });
    if (e && outstandingOf(e.invoiceId) > 0) for (const plan of data.feePlans) if (plan.invoiceId === e.invoiceId && plan.status === 'done') Object.assign(plan, { status: 'approved', version: plan.version + 1 });
    Object.assign(c, { status, invoiceId: status === 'waiting' ? null : c.invoiceId, appliedSatang: 0, version: c.version + 1 });
  }

  function planDone(invoiceId) {
    if (outstandingOf(invoiceId) > 0) return;
    for (const p of data.feePlans) if (p.invoiceId === invoiceId && p.status === 'approved') Object.assign(p, { status: 'done', version: p.version + 1 });
  }

  const unitSet = (unitIds) => (Array.isArray(unitIds) ? new Set(unitIds) : null);
  const usersById = () => new Map((data.users || []).map((u) => [u.id, u]));
  const byNewest = (a, b) => String(b.issuedAt).localeCompare(String(a.issuedAt)) || b.id.localeCompare(a.id);

  function invoiceMatches({ studentId, studentIds, unitIds, termId, kind, status, outstanding, overdueOn, q, issuedSince, ids, sourceKeys } = {}) {
    const units = unitSet(unitIds);
    const sources = Array.isArray(sourceKeys) ? new Set(sourceKeys) : null;
    const students = Array.isArray(studentIds) ? new Set(studentIds) : null;
    const statuses = asList(status);
    const only = Array.isArray(ids) ? new Set(ids) : null;
    const needle = low(q);
    const users = needle ? usersById() : null;
    return (i) => {
      if (studentId && i.studentId !== studentId) return false;
      if (students && !students.has(i.studentId)) return false;
      if (units && !units.has(i.unitId)) return false;
      if (termId && i.termId !== termId) return false;
      if (kind && i.kind !== kind) return false;
      if (statuses && !statuses.includes(i.status)) return false;
      if (only && !only.has(i.id)) return false;
      if (sources && !sources.has(i.sourceKey)) return false;
      if (issuedSince && !(i.issuedAt >= issuedSince)) return false;
      if (needle) {
        const u = users.get(i.studentId);
        if (!low(i.number).startsWith(needle) && !(u && low(u.studentId).startsWith(needle))) return false;
      }
      if (outstanding === true && !(outstandingOf(i.id) > 0)) return false;
      if (overdueOn && !overdueAt(i, overdueOn)) return false;
      return true;
    };
  }

  function paymentMatches({ studentId, unitIds, invoiceId, status, channel, batchId, caseId, from, to, ids, decidedBefore, decidedSince, slip, slipFileId, reference } = {}) {
    const units = unitSet(unitIds);
    const statuses = asList(status);
    const only = Array.isArray(ids) ? new Set(ids) : null;
    return (p) => (!studentId || p.studentId === studentId) && (!units || units.has(p.unitId)) && (!invoiceId || p.invoiceId === invoiceId) && (!statuses || statuses.includes(p.status))
      && (!channel || p.channel === channel) && (!batchId || p.batchId === batchId) && (!caseId || p.caseId === caseId) && (!only || only.has(p.id))
      && (!from || p.paidOn >= from) && (!to || p.paidOn <= to) && (!decidedBefore || (p.decidedAt && p.decidedAt < decidedBefore))
      && (!decidedSince || (p.decidedAt && p.decidedAt >= decidedSince)) && (slip !== true || Boolean(p.slipFileId)) && (!slipFileId || p.slipFileId === slipFileId) && (!reference || p.reference === reference);
  }
  const byRecorded = (a, b) => String(b.recordedAt).localeCompare(String(a.recordedAt)) || b.id.localeCompare(a.id);

  function receiptMatches({ studentId, unitIds, status, from, to, q, paymentId, invoiceId } = {}) {
    const units = unitSet(unitIds);
    const statuses = asList(status);
    const needle = low(q);
    return (r) => (!studentId || r.studentId === studentId) && (!units || units.has(r.unitId)) && (!statuses || statuses.includes(r.status))
      && (!from || r.issuedOn >= from) && (!to || r.issuedOn <= to) && (!needle || low(r.number).startsWith(needle)) && (!paymentId || r.paymentId === paymentId) && (!invoiceId || r.invoiceId === invoiceId);
  }
  const byReceipt = (a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || b.id.localeCompare(a.id);

  function newReceipt(p, { by, at, lang, number, replaces = null }) {
    const r = {
      id: `rcp_${crypto.randomUUID().replace(/-/g, '')}`, number: nextNumber('receipt', number), paymentId: p.id, studentId: p.studentId, unitId: p.unitId, invoiceId: p.invoiceId,
      amountSatang: p.amountSatang, currency: p.currency, issuedOn: (number && number.on) || at.slice(0, 10), lang, documentId: null, status: 'valid', cancelReason: null, cancelledBy: null, cancelledAt: null,
      replaces, replacedBy: null, createdAt: at, by, version: 1,
    };
    data.feeReceipts.push(r);
    receipts.set(r.id, r);
    receiptByNumber.set(r.number, r);
    return r;
  }

  function validReceiptOf(paymentId) {
    return data.feeReceipts.find((r) => r.paymentId === paymentId && r.status === 'valid') || null;
  }

  function confirmOne(p, { by, at, lang, number, issuedOn }) {
    const inv = invoices.get(p.invoiceId);
    if (!inv || inv.status !== 'issued') throw conflict('invoice');
    if (p.amountSatang > outstandingOf(inv.id)) throw conflict('over_outstanding');
    const e = appendEntry({ studentId: p.studentId, invoiceId: inv.id, termId: inv.termId, kind: 'payment', amountSatang: -p.amountSatang, currency: p.currency, paymentId: p.id, idemKey: `pay|${p.id}`, by, at });
    Object.assign(p, { status: 'confirmed', decidedBy: by, decidedAt: at, version: p.version + 1 });
    const r = newReceipt(p, { by, at, lang, number });
    if (issuedOn) r.issuedOn = issuedOn;
    p.receiptId = r.id;
    planDone(inv.id);
    return { entry: e, receipt: r };
  }

  function checkPayment(p, inv) {
    if (!money.isAmount(p.amountSatang) || p.amountSatang <= 0) throw conflict('amount');
    if (!inv || inv.status !== 'issued' || inv.studentId !== p.studentId) throw conflict('invoice');
    if (p.amountSatang > outstandingOf(inv.id) - pendingOf(inv.id)) throw conflict('over_outstanding');
    if (p.reference && data.feePayments.some((x) => x.channel === p.channel && x.reference === p.reference && HOLDING.has(x.status))) throw conflict('reference');
  }

  function insertPayment(p) {
    const row = {
      id: p.id || `pay_${crypto.randomUUID()}`, studentId: p.studentId, unitId: p.unitId || null, invoiceId: p.invoiceId, amountSatang: p.amountSatang, currency: p.currency, channel: p.channel,
      paidOn: p.paidOn, reference: p.reference || '', slipFileId: p.slipFileId || null, batchId: p.batchId || null, status: 'pending', reason: null, caseId: p.caseId || null,
      recordedBy: p.recordedBy, recordedAt: p.recordedAt, decidedBy: null, decidedAt: null, receiptId: null, idemKey: p.idemKey, idemHash: p.idemHash || '', version: 1,
    };
    data.feePayments.push(row);
    payments.set(row.id, row);
    paymentByIdem.set(row.idemKey, row);
    push(paymentsOfInvoice, row.invoiceId, row);
    return row;
  }

  function studentOutstanding(studentId) {
    return money.sum((entriesOfStudent.get(studentId) || []).map((e) => e.amountSatang));
  }

  function overdueOf(studentId, today, graceDays) {
    let count = 0;
    let amount = 0;
    for (const i of invoicesOfStudent.get(studentId) || []) {
      if (i.status !== 'issued') continue;
      const out = outstandingOf(i.id);
      if (out <= 0) continue;
      const plan = data.feePlans.find((p) => p.invoiceId === i.id && p.status === 'approved');
      const over = plan ? L.planDue(plan, out, today, graceDays, addDays) : addDays(i.dueOn, graceDays) < today ? out : 0;
      if (over > 0) {
        count += 1;
        amount += over;
      }
    }
    return { invoices: count, overdueSatang: amount };
  }

  const isStudent = (u) => Array.isArray(u.roles) && u.roles.some((r) => r && r.roleId === 'student');
  const admitOf = () => {
    const out = new Map();
    for (const r of data.studentRecords || []) {
      const y = r.open && r.open['admission.year'];
      if (y !== undefined && y !== null && /^\d{4}$/.test(String(y))) out.set(r.userId, Number(y));
    }
    return out;
  };

  function studentMatches({ unitIds, q, outstanding, overdueOn }) {
    const units = unitSet(unitIds);
    const needle = low(q);
    return (u) => {
      if (u.active === false || !isStudent(u)) return false;
      if (units && !units.has(u.orgUnitId || null)) return false;
      if (needle && !low(u.studentId).startsWith(needle) && !low(u.name).includes(needle)) return false;
      if (outstanding === true && !(studentOutstanding(u.id) > 0)) return false;
      if (overdueOn && !(overdueCount(u.id, overdueOn) > 0)) return false;
      return true;
    };
  }
  function overdueAt(i, day) {
    const out = outstandingOf(i.id);
    if (i.status !== 'issued' || !(out > 0)) return false;
    const plan = data.feePlans.find((p) => p.invoiceId === i.id && p.status === 'approved');
    if (!plan) return i.dueOn < day;
    const parts = Array.isArray(plan.parts) ? plan.parts : [];
    const due = parts.filter((p) => p.dueOn < day).reduce((n, p) => n + p.amountSatang, 0);
    return due > parts.reduce((n, p) => n + p.amountSatang, 0) - out;
  }
  function overdueCount(studentId, day) {
    return (invoicesOfStudent.get(studentId) || []).filter((i) => overdueAt(i, day)).length;
  }

  function saveRow(list, map, row, expectedVersion, fields, prefix, extra = () => {}) {
    const cur = row.id ? map.get(row.id) : null;
    if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw conflict('version');
    const next = { id: row.id || `${prefix}${crypto.randomUUID()}` };
    for (const k of fields) next[k] = row[k] === undefined ? (cur ? cur[k] : null) : copy(row[k]);
    next.version = (cur ? cur.version : 0) + 1;
    extra(next, cur);
    if (cur) Object.assign(cur, next);
    else {
      list.push(next);
      map.set(next.id, next);
    }
    return copy(cur || next);
  }

  return {
    async getFeeItem(id) {
      const x = items.get(id);
      return x ? copy(x) : null;
    },

    async listFeeItems({ limit = 200, offset = 0, ...f } = {}) {
      return page(data.feeItems.filter(itemMatches(f)).sort((a, b) => low(a.code).localeCompare(low(b.code)) || a.id.localeCompare(b.id)), limit, offset).map(copy);
    },

    async countFeeItems(f = {}) {
      return data.feeItems.filter(itemMatches(f)).length;
    },

    async saveFeeItem(item, { expectedVersion = 0 } = {}) {
      if (data.feeItems.some((x) => x.id !== item.id && low(x.code) === low(item.code))) throw conflict('code');
      if (!money.isAmount(item.defaultSatang)) throw conflict('amount');
      const saved = saveRow(data.feeItems, items, item, expectedVersion, ITEM_FIELDS, 'fi_');
      await persist();
      return saved;
    },

    async getFeeRule(id) {
      const x = rules.get(id);
      return x ? copy(x) : null;
    },

    async listFeeRules({ limit = 200, offset = 0, ...f } = {}) {
      return page(data.feeRules.filter(ruleMatches(f)).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || a.id.localeCompare(b.id)), limit, offset).map(copy);
    },

    async countFeeRules(f = {}) {
      return data.feeRules.filter(ruleMatches(f)).length;
    },

    async saveFeeRule(rule, { expectedVersion = 0 } = {}) {
      if (!money.isAmount(rule.amountSatang)) throw conflict('amount');
      const saved = saveRow(data.feeRules, rules, rule, expectedVersion, RULE_FIELDS, 'fr_');
      await persist();
      return saved;
    },

    async termCredits({ termId, userIds }) {
      const wanted = new Set((userIds || []).slice(0, 500));
      const out = new Map();
      if (!wanted.size) return out;
      const A = data.academics || {};
      const sections = new Map((A.sections || []).filter((s) => s.termId === termId).map((s) => [s.id, s]));
      const courses = new Map((A.courses || []).map((c) => [c.code, c]));
      const sheets = new Map((data.gradeSheets || []).map((s) => [s.sectionId, s]));
      for (const e of A.enrollments || []) {
        if (!wanted.has(e.userId) || !['enrolled', 'audit'].includes(e.status)) continue;
        const s = sections.get(e.sectionId);
        if (!s) continue;
        const c = courses.get(s.courseCode);
        const tenths = c ? tenthsOf(c.credits) : 0;
        const type = e.status === 'audit' ? 'au' : (sheets.get(s.id) || {}).mode === 'su' ? 'su' : 'gd';
        if (!out.has(e.userId)) out.set(e.userId, { gd: 0, su: 0, au: 0 });
        out.get(e.userId)[type] += tenths;
      }
      return out;
    },

    async studentsForBilling({ unitIds, ids, afterId = '', limit = 200 }) {
      const units = unitSet(unitIds);
      const only = Array.isArray(ids) ? new Set(ids.map(String)) : null;
      const admit = admitOf();
      return (data.users || []).filter((u) => u.active !== false && isStudent(u) && (!units || units.has(u.orgUnitId || null)) && (!only || only.has(u.id)) && u.id > (afterId || ''))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).slice(0, Math.min(LIMIT, Number(limit) || 200))
        .map((u) => ({ id: u.id, orgUnitId: u.orgUnitId || null, admitYear: admit.has(u.id) ? admit.get(u.id) : null }));
    },

    async issueFeeInvoice(inv) {
      const had = invoiceBySource.get(inv.sourceKey);
      if (had) return { invoice: withSums(had), existing: true, applied: [] };
      const { row, applied } = insertInvoice(inv);
      await persist();
      return { invoice: withSums(row), existing: false, applied };
    },

    async cancelFeeInvoice({ id, expectedVersion, by, at, reason, replacement = null }) {
      const cur = invoices.get(id);
      if (!cur || cur.version !== (Number(expectedVersion) || 0)) throw conflict('version');
      if (cur.status !== 'issued') throw conflict('already_cancelled');
      if ((paymentsOfInvoice.get(id) || []).some((p) => HOLDING.has(p.status))) throw conflict('has_payments');
      if (replacement) checkLines(replacement);
      for (const c of data.feeCredits) if (c.invoiceId === id && c.status === 'applied') reverseCredit(c, by, at, 'waiting');
      const charge = (entriesOfInvoice.get(id) || []).find((e) => e.kind === 'charge' && !reversed.has(e.id));
      if (charge) appendEntry({ studentId: cur.studentId, invoiceId: id, termId: cur.termId, kind: 'reversal', amountSatang: -charge.amountSatang, currency: charge.currency, reverses: charge.id, idemKey: `rvi|${id}`, by, at });
      for (const p of data.feePlans) if (p.invoiceId === id && ACTIVE_PLAN.has(p.status)) Object.assign(p, { status: 'cancelled', decidedAt: at, version: p.version + 1 });
      Object.assign(cur, { status: 'cancelled', cancelledBy: by, cancelledAt: at, cancelReason: reason, version: cur.version + 1 });
      let made = null;
      if (replacement) {
        made = insertInvoice({ ...replacement, replaces: id }).row;
        cur.replacedBy = made.id;
      }
      await persist();
      return { invoice: withSums(cur), replacement: made ? withSums(made) : null };
    },

    async getFeeInvoice(id) {
      const i = invoices.get(id);
      return i ? withSums(i) : null;
    },

    async getFeeInvoiceByNumber(number) {
      const i = invoiceByNumber.get(String(number));
      return i ? withSums(i) : null;
    },

    async getFeeInvoiceBySource(sourceKey) {
      const i = invoiceBySource.get(String(sourceKey));
      return i ? withSums(i) : null;
    },

    async listFeeInvoices({ limit = 50, offset = 0, ...f } = {}) {
      const base = f.studentId ? invoicesOfStudent.get(f.studentId) || [] : data.feeInvoices;
      return page(base.filter(invoiceMatches(f)).sort(byNewest), limit, offset).map(withSums);
    },

    async countFeeInvoices(f = {}) {
      const base = f.studentId ? invoicesOfStudent.get(f.studentId) || [] : data.feeInvoices;
      return base.filter(invoiceMatches(f)).length;
    },

    async feeBalances({ studentId }) {
      const list = (invoicesOfStudent.get(studentId) || []).slice().sort(byNewest).map(withSums);
      const plansOf = new Map();
      for (const p of data.feePlans) if (p.studentId === studentId && ['pending', 'approved', 'done'].includes(p.status)) plansOf.set(p.invoiceId, copy(p));
      const terms = new Map();
      for (const i of list) {
        i.plan = plansOf.get(i.id) || null;
        const key = i.termId || '';
        if (!terms.has(key)) terms.set(key, { termId: i.termId || null, chargedSatang: 0, paidSatang: 0, creditSatang: 0, outstandingSatang: 0 });
        const t = terms.get(key);
        t.chargedSatang += i.chargedSatang;
        t.paidSatang += i.paidSatang;
        t.creditSatang += i.creditSatang;
        t.outstandingSatang += i.outstandingSatang;
      }
      return { invoices: list, terms: [...terms.values()] };
    },

    async feeOverdue({ studentId, today, graceDays = 0 }) {
      return overdueOf(studentId, today, Number(graceDays) || 0);
    },

    async listFeeEntries({ studentId, invoiceId, limit = 200, offset = 0 } = {}) {
      const base = invoiceId ? entriesOfInvoice.get(invoiceId) || [] : entriesOfStudent.get(studentId) || [];
      return page(base.filter((e) => (!studentId || e.studentId === studentId) && (!invoiceId || e.invoiceId === invoiceId)).sort((a, b) => a.seq - b.seq), limit, offset).map(copy);
    },

    async feeChain({ studentId, fromSeq = 1, limit = 2000 } = {}) {
      const list = entriesOfStudent.get(studentId) || [];
      return list.filter((e) => e.seq >= fromSeq).slice(0, Math.min(LIMIT * 4, Number(limit) || 2000)).map(copy);
    },

    async feeChainStudents({ afterId = '', limit = 2000 } = {}) {
      return [...entriesOfStudent.keys()].filter((id) => id > afterId).sort().slice(0, Math.min(LIMIT, Number(limit) || 2000));
    },

    async recordFeePayment(p) {
      const had = paymentByIdem.get(p.idemKey);
      if (had) return { payment: copy(had), existing: true };
      checkPayment(p, invoices.get(p.invoiceId));
      if (p.maxPendingSlips && data.feePayments.filter((x) => x.studentId === p.studentId && x.channel === 'slip' && x.status === 'pending').length >= p.maxPendingSlips) throw conflict('too_many_pending');
      if (p.slipFileId && data.feePayments.some((x) => x.slipFileId === p.slipFileId)) throw conflict('slip');
      const row = insertPayment(p);
      await persist();
      return { payment: copy(row), existing: false };
    },

    async setFeePaymentCase({ id, caseId }) {
      const p = payments.get(id);
      if (!p) return null;
      if (!p.caseId) {
        p.caseId = caseId;
        await persist();
      }
      return copy(p);
    },

    async confirmFeePayment({ id, expectedVersion, by, at, lang, number }) {
      const p = payments.get(id);
      if (!p) throw conflict('version');
      if (p.status === 'confirmed') return { payment: copy(p), receipt: p.receiptId ? copy(receipts.get(p.receiptId)) : null, existing: true };
      if (p.status !== 'pending' || p.version !== (Number(expectedVersion) || 0)) throw conflict('version');
      const { receipt } = confirmOne(p, { by, at, lang, number });
      await persist();
      return { payment: copy(p), receipt: copy(receipt), existing: false };
    },

    async rejectFeePayment({ id, expectedVersion, by, at, reason }) {
      const p = payments.get(id);
      if (!p) throw conflict('version');
      if (p.status === 'rejected') return { payment: copy(p), existing: true };
      if (p.status !== 'pending' || p.version !== (Number(expectedVersion) || 0)) throw conflict('version');
      Object.assign(p, { status: 'rejected', reason: reason || null, decidedBy: by, decidedAt: at, version: p.version + 1 });
      await persist();
      return { payment: copy(p), existing: false };
    },

    async reverseFeePayment({ id, expectedVersion, by, at, reason }) {
      const p = payments.get(id);
      if (!p) throw conflict('version');
      if (p.status === 'reversed') return { payment: copy(p), receipt: null, existing: true };
      if (p.status !== 'confirmed' || p.version !== (Number(expectedVersion) || 0)) throw conflict('version');
      const e = (entriesOfInvoice.get(p.invoiceId) || []).find((x) => x.kind === 'payment' && x.paymentId === p.id && !reversed.has(x.id));
      if (e) appendEntry({ studentId: p.studentId, invoiceId: p.invoiceId, termId: e.termId, kind: 'reversal', amountSatang: -e.amountSatang, currency: e.currency, reverses: e.id, paymentId: p.id, idemKey: `rev|${p.id}`, by, at });
      Object.assign(p, { status: 'reversed', reason: reason || null, version: p.version + 1 });
      const r = validReceiptOf(p.id);
      if (r) Object.assign(r, { status: 'cancelled', cancelReason: reason, cancelledBy: by, cancelledAt: at, version: r.version + 1 });
      for (const plan of data.feePlans) if (plan.invoiceId === p.invoiceId && plan.status === 'done' && outstandingOf(p.invoiceId) > 0) Object.assign(plan, { status: 'approved', version: plan.version + 1 });
      await persist();
      return { payment: copy(p), receipt: r ? copy(r) : null, existing: false };
    },

    async reissueFeeReceipt({ id, expectedVersion, by, at, reason, lang, number }) {
      const old = receipts.get(id);
      if (!old) throw conflict('version');
      if (old.status === 'cancelled' && old.replacedBy) return { old: copy(old), receipt: copy(receipts.get(old.replacedBy)), existing: true };
      if (old.status !== 'valid' || old.version !== (Number(expectedVersion) || 0)) throw conflict('version');
      const p = payments.get(old.paymentId);
      if (!p || p.status !== 'confirmed') throw conflict('version');
      Object.assign(old, { status: 'cancelled', cancelReason: reason, cancelledBy: by, cancelledAt: at, version: old.version + 1 });
      const r = newReceipt(p, { by, at, lang, number, replaces: old.id });
      old.replacedBy = r.id;
      p.receiptId = r.id;
      await persist();
      return { old: copy(old), receipt: copy(r), existing: false };
    },

    async setFeeReceiptDocument({ id, documentId }) {
      const r = receipts.get(id);
      if (!r) return null;
      if (!r.documentId && r.status === 'valid') {
        r.documentId = documentId;
        await persist();
      }
      return copy(r);
    },

    async getFeePayment(id) {
      const p = payments.get(id);
      return p ? copy(p) : null;
    },

    async listFeePayments({ limit = 50, offset = 0, ...f } = {}) {
      const base = f.invoiceId ? paymentsOfInvoice.get(f.invoiceId) || [] : data.feePayments;
      return page(base.filter(paymentMatches(f)).sort(byRecorded), limit, offset).map(copy);
    },

    async countFeePayments(f = {}) {
      const base = f.invoiceId ? paymentsOfInvoice.get(f.invoiceId) || [] : data.feePayments;
      return base.filter(paymentMatches(f)).length;
    },

    async getFeeReceipt(id) {
      const r = receipts.get(id);
      return r ? copy(r) : null;
    },

    async getFeeReceiptByNumber(number) {
      const r = receiptByNumber.get(String(number));
      return r ? copy(r) : null;
    },

    async listFeeReceipts({ limit = 50, offset = 0, ...f } = {}) {
      return page(data.feeReceipts.filter(receiptMatches(f)).sort(byReceipt), limit, offset).map(copy);
    },

    async countFeeReceipts(f = {}) {
      return data.feeReceipts.filter(receiptMatches(f)).length;
    },

    async addFeeBatch(batch, list) {
      if (data.feeBatches.some((b) => b.fileSha256 === batch.fileSha256)) throw conflict('batch_seen');
      if (!Array.isArray(list) || !list.length || list.length > 2000) throw conflict('rows');
      const seen = new Set();
      const extra = new Map();
      for (const p of list) {
        const inv = invoices.get(p.invoiceId);
        if (!money.isAmount(p.amountSatang) || p.amountSatang <= 0) throw conflict('amount');
        if (!inv || inv.status !== 'issued' || inv.studentId !== p.studentId) throw conflict('invoice');
        const used = (extra.get(inv.id) || 0) + p.amountSatang;
        if (used > outstandingOf(inv.id) - pendingOf(inv.id)) throw conflict('over_outstanding');
        extra.set(inv.id, used);
        const ref = `${p.channel}|${p.reference}`;
        if (p.reference && (seen.has(ref) || data.feePayments.some((x) => x.channel === p.channel && x.reference === p.reference && HOLDING.has(x.status)))) throw conflict('reference');
        if (paymentByIdem.has(p.idemKey)) throw conflict('entry');
        seen.add(ref);
      }
      const row = {
        id: batch.id || `fib_${crypto.randomUUID()}`, fileSha256: batch.fileSha256, unitId: batch.unitId || null, rows: list.length, totalSatang: money.sum(list.map((p) => p.amountSatang)),
        status: 'pending', caseId: batch.caseId || null, by: batch.by, at: batch.at, decidedBy: null, decidedAt: null, version: 1,
      };
      data.feeBatches.push(row);
      batches.set(row.id, row);
      const made = list.map((p) => insertPayment({ ...p, batchId: row.id, caseId: batch.caseId || p.caseId || null }));
      await persist();
      return { batch: copy(row), payments: made.map(copy) };
    },

    async getFeeBatch(id) {
      const b = batches.get(id);
      return b ? copy(b) : null;
    },

    async listFeeBatches({ status, limit = 50, offset = 0 } = {}) {
      const statuses = asList(status);
      return page(data.feeBatches.filter((b) => !statuses || statuses.includes(b.status)).sort((a, b) => String(b.at).localeCompare(String(a.at))), limit, offset).map(copy);
    },

    async decideFeeBatch({ id, expectedVersion, approve, by, at, lang, langs = {}, number }) {
      const b = batches.get(id);
      if (!b) throw conflict('version');
      const decided = approve ? 'confirmed' : 'rejected';
      if (b.status === decided) return { batch: copy(b), receipts: [], existing: true };
      if (b.status !== 'pending' || b.version !== (Number(expectedVersion) || 0)) throw conflict('version');
      const list = data.feePayments.filter((p) => p.batchId === id && p.status === 'pending');
      if (approve) {
        for (const p of list) {
          const inv = invoices.get(p.invoiceId);
          if (!inv || inv.status !== 'issued' || p.amountSatang > outstandingOf(inv.id)) throw conflict('over_outstanding');
        }
      }
      const made = [];
      for (const p of list) {
        if (approve) made.push(confirmOne(p, { by, at, lang: langs[p.studentId] || lang, number }).receipt);
        else Object.assign(p, { status: 'rejected', reason: 'batch_rejected', decidedBy: by, decidedAt: at, version: p.version + 1 });
      }
      Object.assign(b, { status: decided, decidedBy: by, decidedAt: at, version: b.version + 1 });
      await persist();
      return { batch: copy(b), receipts: made.map(copy), existing: false };
    },

    async dropFeeBatch({ id }) {
      const b = batches.get(id);
      if (!b || b.status !== 'pending') return false;
      const list = data.feePayments.filter((p) => p.batchId === id);
      if (list.some((p) => p.status !== 'pending')) return false;
      const gone = new Set(list.map((p) => p.id));
      const keep = (arr, out) => {
        for (let i = arr.length - 1; i >= 0; i -= 1) if (out(arr[i])) arr.splice(i, 1);
      };
      keep(data.feePayments, (p) => gone.has(p.id));
      for (const p of list) {
        payments.delete(p.id);
        if (paymentByIdem.get(p.idemKey) === p) paymentByIdem.delete(p.idemKey);
        keep(paymentsOfInvoice.get(p.invoiceId) || [], (x) => x.id === p.id);
      }
      keep(data.feeBatches, (x) => x.id === id);
      batches.delete(id);
      await persist();
      return true;
    },

    async setFeeBatchCase({ id, caseId }) {
      const b = batches.get(id);
      if (!b) return null;
      if (!b.caseId) {
        b.caseId = caseId;
        for (const p of data.feePayments) if (p.batchId === id && !p.caseId) p.caseId = caseId;
        await persist();
      }
      return copy(b);
    },

    async applyFeeCredit(c) {
      const had = creditByKey.get(c.idemKey);
      if (had) return { credit: copy(had), existing: true };
      if (!money.isAmount(c.amountSatang) || c.amountSatang <= 0) throw conflict('amount');
      const row = {
        id: `fc_${crypto.randomUUID()}`, studentId: c.studentId, termId: c.termId, invoiceId: null, source: c.source, sourceRef: c.sourceRef, amountSatang: c.amountSatang, appliedSatang: 0,
        status: 'waiting', idemKey: c.idemKey, by: c.by, at: c.at, withdrawnBy: null, withdrawnAt: null, reason: null, version: 1,
      };
      data.feeCredits.push(row);
      credits.set(row.id, row);
      creditByKey.set(row.idemKey, row);
      const inv = termInvoiceOf(row.studentId, row.termId);
      if (inv) applyOne(row, inv, c.by, c.at);
      await persist();
      return { credit: copy(row), existing: false };
    },

    async withdrawFeeCredit({ idemKey, by, at, reason }) {
      const c = creditByKey.get(idemKey);
      if (!c) return null;
      if (c.status === 'withdrawn') return { credit: copy(c), existing: true };
      reverseCredit(c, by, at, 'withdrawn');
      Object.assign(c, { withdrawnBy: by, withdrawnAt: at, reason });
      await persist();
      return { credit: copy(c), existing: false };
    },

    async getFeeCreditByKey(idemKey) {
      const c = creditByKey.get(idemKey);
      return c ? copy(c) : null;
    },

    async listFeeCredits({ studentId, termId, status, invoiceId, limit = 50, offset = 0 } = {}) {
      const statuses = asList(status);
      return page(data.feeCredits.filter((c) => (!studentId || c.studentId === studentId) && (!termId || c.termId === termId) && (!statuses || statuses.includes(c.status))
        && (!invoiceId || c.invoiceId === invoiceId)).sort((a, b) => String(b.at).localeCompare(String(a.at)) || b.id.localeCompare(a.id)), limit, offset).map(copy);
    },

    async getFeePlan(id) {
      const p = plans.get(id);
      return p ? copy(p) : null;
    },

    async listFeePlans({ invoiceId, invoiceIds, studentId, status, unitIds, caseId, decidedSince, limit = 50, offset = 0 } = {}) {
      const statuses = asList(status);
      const among = Array.isArray(invoiceIds) ? new Set(invoiceIds) : null;
      const units = unitSet(unitIds);
      return page(data.feePlans.filter((p) => (!invoiceId || p.invoiceId === invoiceId) && (!among || among.has(p.invoiceId)) && (!studentId || p.studentId === studentId) && (!statuses || statuses.includes(p.status))
        && (!caseId || p.caseId === caseId) && (!decidedSince || (p.decidedAt && p.decidedAt >= decidedSince))
        && (!units || units.has((invoices.get(p.invoiceId) || {}).unitId))).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || b.id.localeCompare(a.id)), limit, offset).map(copy);
    },

    async saveFeePlan(plan, { expectedVersion = 0 } = {}) {
      if (Number(expectedVersion) === 0) {
        const had = plan.idemKey ? data.feePlans.find((p) => p.idemKey === plan.idemKey) : null;
        if (had) return { ...copy(had), existing: true };
        if (data.feePlans.some((p) => p.invoiceId === plan.invoiceId && ACTIVE_PLAN.has(p.status))) throw conflict('plan_exists');
      } else if (ACTIVE_PLAN.has(plan.status) && data.feePlans.some((p) => p.id !== plan.id && p.invoiceId === plan.invoiceId && ACTIVE_PLAN.has(p.status))) throw conflict('plan_exists');
      const cur = Number(expectedVersion) > 0 && plan.status === 'approved' ? plans.get(plan.id) : null;
      if (cur && cur.version === Number(expectedVersion)) {
        const inv = invoices.get(cur.invoiceId);
        if (!inv || inv.status !== 'issued' || outstandingOf(inv.id) !== money.sum(cur.parts.map((p) => p.amountSatang))) throw conflict('plan_amount');
      }
      const saved = saveRow(data.feePlans, plans, plan, expectedVersion, PLAN_FIELDS, 'fp_');
      await persist();
      return saved;
    },

    async getFeeRun(id) {
      const r = runs.get(id);
      return r ? copy(r) : null;
    },

    async listFeeRuns({ termId, status, limit = 50, offset = 0 } = {}) {
      const statuses = asList(status);
      return page(data.feeRuns.filter((r) => (!termId || r.termId === termId) && (!statuses || statuses.includes(r.status))).sort((a, b) => String(a.at).localeCompare(String(b.at)) || a.id.localeCompare(b.id)), limit, offset).map(copy);
    },

    async saveFeeRun(run, { expectedVersion = 0 } = {}) {
      if (ACTIVE_RUN.has(run.status) && data.feeRuns.some((r) => r.id !== run.id && r.termId === run.termId && r.unitId === run.unitId && ACTIVE_RUN.has(r.status))) throw conflict('run_active');
      const saved = saveRow(data.feeRuns, runs, run, expectedVersion, RUN_FIELDS, 'frn_');
      await persist();
      return saved;
    },

    async addFeeRunDiffs(list) {
      for (const d of list || []) {
        const i = data.feeRunDiffs.findIndex((x) => x.runId === d.runId && x.studentId === d.studentId);
        const row = { runId: d.runId, studentId: d.studentId, invoiceId: d.invoiceId, ruleSatang: d.ruleSatang, invoicedSatang: d.invoicedSatang };
        if (i >= 0) data.feeRunDiffs[i] = row;
        else data.feeRunDiffs.push(row);
      }
      await persist();
      return (list || []).length;
    },

    async listFeeRunDiffs({ runId, studentId, limit = 50, offset = 0 } = {}) {
      return page(data.feeRunDiffs.filter((d) => d.runId === runId && (!studentId || d.studentId === studentId)).sort((a, b) => a.studentId.localeCompare(b.studentId)), limit, offset).map(copy);
    },

    async countFeeRunDiffs({ runId }) {
      return data.feeRunDiffs.filter((d) => d.runId === runId).length;
    },

    async feeCounts({ unitIds, termId, today = new Date().toISOString().slice(0, 10) } = {}) {
      const units = unitSet(unitIds);
      const out = { invoices: 0, chargedSatang: 0, paidSatang: 0, creditSatang: 0, outstandingSatang: 0, overdue: 0, pendingPayments: 0 };
      for (const i of data.feeInvoices) {
        if ((units && !units.has(i.unitId)) || (termId && i.termId !== termId)) continue;
        const s = sumOf(i.id);
        if (i.status === 'issued') out.invoices += 1;
        out.chargedSatang += s.charged;
        out.paidSatang += s.paid;
        out.creditSatang += s.credit;
        const o = s.charged - s.paid - s.credit;
        out.outstandingSatang += o;
        if (overdueAt(i, today)) out.overdue += 1;
      }
      out.pendingPayments = data.feePayments.filter((p) => p.status === 'pending' && (!units || units.has((invoices.get(p.invoiceId) || {}).unitId)) && (!termId || (invoices.get(p.invoiceId) || {}).termId === termId)).length;
      return out;
    },

    async feeStudents({ limit = 50, offset = 0, ...f } = {}) {
      const list = (data.users || []).filter(studentMatches(f)).sort((a, b) => String(a.studentId).localeCompare(String(b.studentId)) || a.id.localeCompare(b.id));
      const day = f.overdueOn || f.day || new Date().toISOString().slice(0, 10);
      return page(list, limit, offset).map((u) => ({ userId: u.id, studentId: u.studentId || '', name: u.name || '', unitId: u.orgUnitId || null, outstandingSatang: studentOutstanding(u.id), overdue: overdueCount(u.id, day) }));
    },

    async countFeeStudents(f = {}) {
      return (data.users || []).filter(studentMatches(f)).length;
    },
  };

  function itemMatches({ unitIds, kind, active, q, ids } = {}) {
    const units = unitSet(unitIds);
    const only = Array.isArray(ids) ? new Set(ids) : null;
    const needle = low(q);
    return (x) => (!units || units.has(x.unitId)) && (!kind || x.kind === kind) && (active === undefined || active === null || x.active === active) && (!only || only.has(x.id))
      && (!needle || low(x.code).includes(needle) || low(x.name && x.name.en).includes(needle) || low(x.name && x.name.th).includes(needle));
  }

  function ruleMatches({ termId, itemId, unitIds, active } = {}) {
    const units = unitSet(unitIds);
    return (r) => (!termId || r.termId === termId) && (!itemId || r.itemId === itemId) && (!units || units.has(r.unitId)) && (active === undefined || active === null || r.active === active);
  }

  function tenthsOf(credits) {
    const m = /^(\d{1,4})(?:\.(\d))?/.exec(String(credits === undefined || credits === null ? 0 : credits));
    return m ? Number(m[1]) * 10 + Number(m[2] || 0) : 0;
  }
};
