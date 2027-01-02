'use strict';

const crypto = require('node:crypto');
const { registerType } = require('../imports');
const { HttpError } = require('../http');
const money = require('../money');
const L = require('./ledger');
const { KINDS } = require('./rules');

const MAX_BATCH = 2000;
const EXPORT_MAX = 20000;
const feesOf = (ctx) => {
  const x = require('../approvals').flowFor(ctx.db).fees;
  if (!x || !x.on()) throw new HttpError(404, 'not_found');
  return x;
};
const name = (en, th) => ({ en, th });

async function allPages(fn, max = EXPORT_MAX) {
  const out = [];
  for (let offset = 0; offset < max; offset += 5000) {
    const page = await fn(5000, offset);
    out.push(...page);
    if (page.length < 5000) break;
  }
  return out.slice(0, max);
}

const scopeOf = (x, user, rights) => {
  const s = x.scopeOf(user, rights);
  return s ? { unitIds: s } : {};
};

registerType('fee-items', {
  feature: 'fees',
  permission: 'fees.manage',
  name: name('Fee items', 'รายการค่าธรรมเนียม'),
  columns: [
    { key: 'code', type: 'text', required: true, max: 20, name: name('Code', 'รหัส'), example: 'REG' },
    { key: 'name_en', type: 'text', required: true, max: 120, name: name('Name in English', 'ชื่อภาษาอังกฤษ'), example: 'Registration and tuition fee' },
    { key: 'name_th', type: 'text', max: 120, name: name('Name in Thai', 'ชื่อภาษาไทย'), example: 'ค่าลงทะเบียนและค่าบำรุงการศึกษา' },
    { key: 'kind', type: 'enum', required: true, enum: KINDS, name: name('Kind', 'ประเภท'), example: 'tuition' },
    { key: 'default_amount', type: 'text', required: true, max: 20, name: name('Default amount', 'จำนวนเงินตั้งต้น'), help: name('Plain number with at most two decimals, for example 12500.00', 'ตัวเลขทศนิยมไม่เกินสองตำแหน่ง เช่น 12500.00'), example: '12500.00' },
    { key: 'active', type: 'bool', name: name('In use', 'ใช้งาน'), example: 'true' },
  ],
  parseRow: async (r) => {
    const code = String(r.code || '').trim().toUpperCase();
    const errors = [];
    if (!/^[A-Z0-9][A-Z0-9._-]{1,19}$/.test(code)) errors.push({ column: 'code', code: 'invalid' });
    const amount = money.parse(r.default_amount);
    if (amount === null) errors.push({ column: 'default_amount', code: 'bad_amount' });
    if (errors.length) return { errors };
    return { value: { code, name: { en: r.name_en, th: r.name_th || '' }, kind: r.kind, defaultSatang: amount, active: r.active !== false } };
  },
  checkAll: async (rows) => {
    const seen = new Set();
    const out = [];
    for (const r of rows) {
      if (seen.has(r.value.code)) out.push({ line: r.line, column: 'code', code: 'duplicate' });
      seen.add(r.value.code);
    }
    return out;
  },
  commit: async (items, ctx) => {
    const x = feesOf(ctx);
    const tree = x.tree();
    const scope = x.scopeOf(ctx.user, ['fees.manage']);
    const home = scope === null ? tree.rootId : scope[0];
    let created = 0;
    let updated = 0;
    const errors = [];
    for (const it of items) {
      const v = it.value;
      const [had] = (await ctx.db.listFeeItems({ q: v.code, limit: 50 })).filter((i) => i.code.toLowerCase() === v.code.toLowerCase());
      try {
        if (had) {
          if (!x.rights.manages(ctx.user, had.unitId)) throw new HttpError(404, 'not_found');
          await x.saveItem(ctx.user, had.id, { ...v, version: had.version });
          updated += 1;
        } else {
          await x.saveItem(ctx.user, null, { ...v, unitId: home, idemKey: `imp${crypto.createHash('sha256').update(`${v.code}|${it.line}|${Date.now()}`).digest('hex').slice(0, 40)}` });
          created += 1;
        }
      } catch (err) {
        errors.push({ line: it.line, column: 'code', code: err.code || 'failed' });
      }
    }
    return { created, updated, errors };
  },
  exportRows: async (ctx) => {
    const x = feesOf(ctx);
    const list = await allPages((limit, offset) => ctx.db.listFeeItems({ ...scopeOf(x, ctx.user, ['fees.manage']), limit, offset }));
    return list.map((i) => ({ code: i.code, name_en: i.name.en, name_th: i.name.th, kind: i.kind, default_amount: money.plain(i.defaultSatang), active: i.active ? 'true' : 'false' }));
  },
});

registerType('fee-payments', {
  feature: 'fees',
  permission: 'fees.collect',
  exportPermissions: ['fees.view'],
  name: name('Bank payments', 'การชำระผ่านธนาคาร'),
  groupOf: () => 'batch',
  maxRows: MAX_BATCH,
  unitsOf: (v) => [v.unitId],
  scopeColumn: 'invoice_number',
  hiddenIds: ['invoice_number'],
  columns: [
    { key: 'invoice_number', type: 'text', required: true, max: 40, name: name('Invoice number', 'เลขที่ใบแจ้งหนี้'), example: 'IV2026-000001' },
    { key: 'student_number', type: 'text', required: true, max: 40, name: name('Student number', 'รหัสนักศึกษา'), example: '6500000001' },
    { key: 'amount', type: 'text', required: true, max: 20, name: name('Amount', 'จำนวนเงิน'), help: name('Plain number with at most two decimals, for example 12500.00', 'ตัวเลขทศนิยมไม่เกินสองตำแหน่ง เช่น 12500.00'), example: '12500.00' },
    { key: 'paid_on', type: 'date', required: true, name: name('Paid on', 'วันที่ชำระ'), example: '2026-08-01' },
    { key: 'channel', type: 'enum', required: true, enum: ['bank_file'], name: name('Channel', 'ช่องทาง'), example: 'bank_file' },
    { key: 'reference', type: 'text', required: true, max: 60, name: name('Bank reference', 'เลขอ้างอิงธนาคาร'), example: 'TX0001' },
  ],
  parseRow: async (r, ctx) => {
    const x = feesOf(ctx);
    const amount = money.parse(r.amount);
    if (amount === null || amount <= 0) return { errors: [{ column: 'amount', code: 'bad_amount' }] };
    const today = x.today();
    if (r.paid_on > today || r.paid_on < x.addDays(today, -366)) return { errors: [{ column: 'paid_on', code: 'bad_date' }] };
    const invoice = await ctx.db.getFeeInvoiceByNumber(String(r.invoice_number).trim());
    const student = invoice ? await ctx.db.findUserById(invoice.studentId) : null;
    if (student && !x.rights.collects(ctx.user, student)) return { errors: [{ column: 'invoice_number', code: 'out_of_scope' }] };
    if (!invoice || invoice.status !== 'issued') return { errors: [{ column: 'invoice_number', code: 'unknown_invoice', own: Boolean(student) }] };
    if (ctx.state) (ctx.state.feeInvoices = ctx.state.feeInvoices || new Map()).set(invoice.id, invoice);
    if (!student || String(student.studentId || '').toLowerCase() !== String(r.student_number).trim().toLowerCase()) return { errors: [{ column: 'student_number', code: 'student_mismatch' }] };
    if (student.id === ctx.user.id) return { errors: [{ column: 'invoice_number', code: 'own_request' }] };
    return { value: { invoiceId: invoice.id, studentId: student.id, unitId: student.orgUnitId || null, currency: invoice.currency, amountSatang: amount, paidOn: r.paid_on, reference: x.text(r.reference, 60) } };
  },
  checkAll: async (rows, ctx) => {
    const out = [];
    const refs = new Set();
    const used = new Map();
    for (const r of rows) {
      const v = r.value;
      if (!v.reference) out.push({ line: r.line, column: 'reference', code: 'required' });
      else if (refs.has(v.reference) || (await ctx.db.countFeePayments({ channel: 'bank_file', status: ['pending', 'confirmed'], reference: v.reference })) > 0) out.push({ line: r.line, column: 'reference', code: 'duplicate_reference' });
      refs.add(v.reference);
      const inv = (ctx.state && ctx.state.feeInvoices && ctx.state.feeInvoices.get(v.invoiceId)) || (await ctx.db.getFeeInvoice(v.invoiceId));
      const total = (used.get(v.invoiceId) || 0) + v.amountSatang;
      if (!inv || total > inv.outstandingSatang - inv.pendingSatang) out.push({ line: r.line, column: 'amount', code: 'over_outstanding' });
      else used.set(v.invoiceId, total);
    }
    return out;
  },
  commit: async (items, ctx) => {
    if (items.length > MAX_BATCH) throw new HttpError(400, 'too_many_rows');
    const x = feesOf(ctx);
    const sha = L.stableHash(items.map((i) => ({ line: i.line, value: i.value })));
    const out = await x.importBatch(ctx.user, items.map((i) => ({ ...i.value, line: i.line })), sha);
    return { created: out.payments.length, updated: 0, batchId: out.batch.id };
  },
  exportRows: async (ctx) => {
    const x = feesOf(ctx);
    const list = await allPages((limit, offset) => ctx.db.listFeePayments({ ...scopeOf(x, ctx.user, ['fees.collect', 'fees.view']), limit, offset }));
    const invoices = new Map();
    for (let i = 0; i < list.length; i += 500) {
      const ids = [...new Set(list.slice(i, i + 500).map((p) => p.invoiceId))];
      for (const inv of await ctx.db.listFeeInvoices({ ids, limit: 5000 })) invoices.set(inv.id, inv);
    }
    const names = await x.namesOf(list.map((p) => p.studentId));
    return list.map((p) => ({
      invoice_number: (invoices.get(p.invoiceId) || {}).number || '', student_number: (names.get(p.studentId) || {}).studentId || '', amount: money.plain(p.amountSatang), paid_on: p.paidOn,
      channel: p.channel, reference: p.reference,
    }));
  },
});

registerType('fee-invoices', {
  feature: 'fees',
  permission: 'fees.view',
  exportPermissions: ['fees.collect', 'fees.confirm', 'fees.manage'],
  name: name('Invoices', 'ใบแจ้งหนี้'),
  columns: [
    { key: 'number', type: 'text', name: name('Number', 'เลขที่') },
    { key: 'student_number', type: 'text', name: name('Student number', 'รหัสนักศึกษา') },
    { key: 'term', type: 'text', name: name('Term', 'ภาคเรียน') },
    { key: 'kind', type: 'text', name: name('Kind', 'ประเภท') },
    { key: 'issued_on', type: 'text', name: name('Issued on', 'วันที่ออก') },
    { key: 'due_on', type: 'text', name: name('Due on', 'ครบกำหนด') },
    { key: 'total', type: 'text', name: name('Total', 'ยอดรวม') },
    { key: 'paid', type: 'text', name: name('Paid', 'ชำระแล้ว') },
    { key: 'credit', type: 'text', name: name('Scholarship', 'ทุน') },
    { key: 'outstanding', type: 'text', name: name('Outstanding', 'ค้างชำระ') },
  ],
  parseRow: async () => ({ errors: [{ column: '', code: 'export_only' }] }),
  commit: async () => ({ created: 0, updated: 0 }),
  exportRows: async (ctx) => {
    const x = feesOf(ctx);
    const list = await allPages((limit, offset) => ctx.db.listFeeInvoices({ ...scopeOf(x, ctx.user, x.rights.RIGHTS), limit, offset }));
    const names = await x.namesOf(list.map((i) => i.studentId));
    return list.map((i) => ({
      number: i.number, student_number: (names.get(i.studentId) || {}).studentId || '', term: i.termId || '', kind: i.kind, issued_on: require('../bookings/rules').dayOf(Date.parse(i.issuedAt), x.timezone()), due_on: i.dueOn,
      total: money.plain(i.totalSatang), paid: money.plain(i.paidSatang), credit: money.plain(i.creditSatang), outstanding: money.plain(i.outstandingSatang),
    }));
  },
});

module.exports = { MAX_BATCH };
