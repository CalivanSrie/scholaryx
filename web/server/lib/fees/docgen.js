'use strict';

const docgen = require('../docgen');
const money = require('../money');
const { HttpError } = require('../http');

const FEATURE = 'fees';
const RIGHTS = ['fees.view', 'fees.collect', 'fees.confirm', 'fees.manage'];
const TH_DIGITS = ['', 'หนึ่ง', 'สอง', 'สาม', 'สี่', 'ห้า', 'หก', 'เจ็ด', 'แปด', 'เก้า'];
const TH_PLACES = ['', 'สิบ', 'ร้อย', 'พัน', 'หมื่น', 'แสน'];
const EN_ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const EN_GROUPS = ['', 'thousand', 'million', 'billion'];
const CHANNELS = {
  cash: { en: 'Cash', th: 'เงินสด' }, bank_transfer: { en: 'Bank transfer', th: 'โอนเงินผ่านธนาคาร' }, promptpay: { en: 'PromptPay', th: 'พร้อมเพย์' }, cheque: { en: 'Cheque', th: 'เช็ค' },
  bank_file: { en: 'Bank payment (imported)', th: 'ชำระผ่านธนาคาร (นำเข้าไฟล์)' }, slip: { en: 'Transfer with slip', th: 'โอนเงินพร้อมหลักฐาน' },
};

function thaiChunk(digits) {
  let out = '';
  const n = digits.length;
  for (let i = 0; i < n; i += 1) {
    const d = Number(digits[i]);
    const place = n - i - 1;
    if (!d) continue;
    if (place === 1 && d === 1) out += 'สิบ';
    else if (place === 1 && d === 2) out += 'ยี่สิบ';
    else if (place === 0 && d === 1 && n > 1 && /[1-9]/.test(digits.slice(0, -1))) out += 'เอ็ด';
    else out += TH_DIGITS[d] + TH_PLACES[place];
  }
  return out;
}

function thaiNumber(text) {
  const s = text.replace(/^0+/, '');
  if (!s) return 'ศูนย์';
  const groups = [];
  for (let end = s.length; end > 0; end -= 6) groups.unshift(s.slice(Math.max(0, end - 6), end));
  return groups.map((g, i) => thaiChunk(g) + (i < groups.length - 1 ? 'ล้าน' : '')).join('');
}

function englishHundreds(text) {
  const d = text.padStart(3, '0');
  const h = Number(d[0]);
  const t = Number(d[1]);
  const u = Number(d[2]);
  const parts = [];
  if (h) parts.push(`${EN_ONES[h]} hundred`);
  if (t >= 2) parts.push(EN_TENS[t] + (u ? `-${EN_ONES[u]}` : ''));
  else if (t || u) parts.push(EN_ONES[t * 10 + u]);
  return parts.join(' ');
}

function englishNumber(text) {
  const s = text.replace(/^0+/, '');
  if (!s) return 'zero';
  const groups = [];
  for (let end = s.length; end > 0; end -= 3) groups.unshift(s.slice(Math.max(0, end - 3), end));
  return groups.map((g, i) => (Number(g) ? `${englishHundreds(g)}${EN_GROUPS[groups.length - i - 1] ? ` ${EN_GROUPS[groups.length - i - 1]}` : ''}` : '')).filter(Boolean).join(' ');
}

function amountWords(satang, currency, lang) {
  const [whole, part] = money.plain(satang).split('.');
  if (lang === 'th' && currency === 'THB') return `${thaiNumber(whole)}บาท${part === '00' ? 'ถ้วน' : `${thaiNumber(part)}สตางค์`}`;
  const words = englishNumber(whole);
  const cap = words.charAt(0).toUpperCase() + words.slice(1);
  if (currency === 'THB') return `${cap} baht${part === '00' ? ' only' : ` and ${englishNumber(part)} satang`}`;
  return `${cap} ${currency} and ${part}/100`;
}

function mayRead(access, viewer, subject) {
  if (!viewer || viewer.active === false || !subject || !subject.id) return false;
  if (!access || (typeof access.isHeld === 'function' && access.isHeld(viewer))) return false;
  if (viewer.id === subject.id) return true;
  return typeof access.can === 'function' && RIGHTS.some((r) => access.can(viewer, r, { unitId: subject.orgUnitId || '' }));
}

docgen.registerReader(FEATURE, mayRead);

const fmt = (satang, currency, lang) => money.format(satang, currency, lang === 'th' ? 'th-TH' : 'en');
const pick = (v, lang) => docgen.pick(v, lang);

async function receiptOf(subject, opts) {
  if (!mayRead(opts.access, opts.viewer, subject)) throw new HttpError(403, 'docgen_fees_hidden');
  const id = opts.fields && typeof opts.fields.receipt_id === 'string' ? opts.fields.receipt_id : '';
  const r = /^rcp_[0-9a-f]{32}$/.test(id) && typeof opts.db.getFeeReceipt === 'function' ? await opts.db.getFeeReceipt(id) : null;
  if (!r || r.studentId !== subject.id) throw new HttpError(404, 'not_found');
  const [payment, invoice] = await Promise.all([opts.db.getFeePayment(r.paymentId), opts.db.getFeeInvoice(r.invoiceId)]);
  if (!payment || !invoice || payment.status !== 'confirmed' || r.status !== 'valid') throw new HttpError(404, 'not_found');
  return { r, payment, invoice };
}

async function invoiceOf(subject, opts) {
  if (!mayRead(opts.access, opts.viewer, subject)) throw new HttpError(403, 'docgen_fees_hidden');
  const id = opts.fields && typeof opts.fields.invoice_id === 'string' ? opts.fields.invoice_id : '';
  const i = /^inv_[0-9a-f-]{36}$/.test(id) && typeof opts.db.getFeeInvoice === 'function' ? await opts.db.getFeeInvoice(id) : null;
  if (!i || i.studentId !== subject.id) throw new HttpError(404, 'not_found');
  const [plan] = typeof opts.db.listFeePlans === 'function' ? await opts.db.listFeePlans({ invoiceId: i.id, status: ['pending', 'approved'], limit: 1 }) : [];
  return { ...i, plan: plan || null };
}

const SAMPLE = { number: 'RC2026-000001', amount: 150000 };
const text = (name, describe, resolve) => docgen.registerSource(name, { feature: FEATURE, describe, resolve });

text('fees.receipt_number', { en: 'Receipt number', th: 'เลขที่ใบเสร็จ' }, async (s, o) => (o.preview ? SAMPLE.number : (await receiptOf(s, o)).r.number));
text('fees.receipt_date', { en: 'Receipt date', th: 'วันที่ใบเสร็จ' }, async (s, o) => docgen.formatDate(`${o.preview ? new Date().toISOString().slice(0, 10) : (await receiptOf(s, o)).r.issuedOn}T00:00:00Z`, o.lang, 'UTC'));
text('fees.receipt_total', { en: 'Amount received', th: 'จำนวนเงินที่รับ' }, async (s, o) => {
  if (o.preview) return fmt(SAMPLE.amount, 'THB', o.lang);
  const { r } = await receiptOf(s, o);
  return fmt(r.amountSatang, r.currency, o.lang);
});
text('fees.receipt_total_words', { en: 'Amount received in words', th: 'จำนวนเงินที่รับเป็นตัวอักษร' }, async (s, o) => {
  if (o.preview) return amountWords(SAMPLE.amount, 'THB', o.lang);
  const { r } = await receiptOf(s, o);
  return amountWords(r.amountSatang, r.currency, o.lang);
});
text('fees.receipt_channel', { en: 'How it was paid', th: 'ช่องทางการชำระ' }, async (s, o) => pick(CHANNELS[o.preview ? 'bank_transfer' : (await receiptOf(s, o)).payment.channel] || CHANNELS.cash, o.lang));
text('fees.receipt_paid_on', { en: 'Payment date', th: 'วันที่ชำระ' }, async (s, o) => docgen.formatDate(`${o.preview ? new Date().toISOString().slice(0, 10) : (await receiptOf(s, o)).payment.paidOn}T00:00:00Z`, o.lang, 'UTC'));
text('fees.receipt_by', { en: 'Received by (the person who confirmed the payment)', th: 'ผู้รับเงิน (ผู้ยืนยันการชำระ)' }, async (s, o) => {
  if (o.preview) return o.lang === 'th' ? 'เจ้าหน้าที่การเงิน' : 'Finance officer';
  const { payment } = await receiptOf(s, o);
  const u = payment.decidedBy ? await o.db.findUserById(payment.decidedBy) : null;
  return u ? u.name || '' : '';
});
docgen.registerSource('fees.receipt_table', {
  feature: FEATURE,
  kind: 'table',
  describe: { en: 'What the receipt is for (code, name, amount)', th: 'รายการในใบเสร็จ (รหัส ชื่อ จำนวนเงิน)' },
  resolve: async (s, o) => {
    if (o.preview) return { rows: [['REG', o.lang === 'th' ? 'ค่าลงทะเบียนและค่าบำรุงการศึกษา' : 'Registration and tuition fee', fmt(SAMPLE.amount, 'THB', o.lang)]] };
    const { r, invoice } = await receiptOf(s, o);
    if (r.amountSatang === invoice.totalSatang) return { rows: invoice.lines.map((l) => [l.code, pick(l.name, o.lang), fmt(l.amountSatang, invoice.currency, o.lang)]) };
    return { rows: [[invoice.number, o.lang === 'th' ? `ชำระตามใบแจ้งหนี้ ${invoice.number}` : `Payment for invoice ${invoice.number}`, fmt(r.amountSatang, r.currency, o.lang)]] };
  },
});

text('fees.invoice_number', { en: 'Invoice number', th: 'เลขที่ใบแจ้งหนี้' }, async (s, o) => (o.preview ? 'IV2026-000001' : (await invoiceOf(s, o)).number));
text('fees.invoice_due', { en: 'Invoice due date', th: 'วันครบกำหนดชำระ' }, async (s, o) => docgen.formatDate(`${o.preview ? new Date().toISOString().slice(0, 10) : (await invoiceOf(s, o)).dueOn}T00:00:00Z`, o.lang, 'UTC'));
text('fees.invoice_total', { en: 'Invoice total', th: 'ยอดรวมใบแจ้งหนี้' }, async (s, o) => {
  if (o.preview) return fmt(SAMPLE.amount, 'THB', o.lang);
  const i = await invoiceOf(s, o);
  return fmt(i.totalSatang, i.currency, o.lang);
});
text('fees.invoice_paid', { en: 'Paid so far', th: 'ชำระแล้ว' }, async (s, o) => {
  if (o.preview) return fmt(0, 'THB', o.lang);
  const i = await invoiceOf(s, o);
  return fmt(i.paidSatang, i.currency, o.lang);
});
text('fees.invoice_credit', { en: 'Scholarship deducted', th: 'หักทุนการศึกษา' }, async (s, o) => {
  if (o.preview) return fmt(0, 'THB', o.lang);
  const i = await invoiceOf(s, o);
  return fmt(i.creditSatang, i.currency, o.lang);
});
text('fees.invoice_outstanding', { en: 'Outstanding', th: 'ยอดค้างชำระ' }, async (s, o) => {
  if (o.preview) return fmt(SAMPLE.amount, 'THB', o.lang);
  const i = await invoiceOf(s, o);
  return fmt(i.outstandingSatang, i.currency, o.lang);
});
docgen.registerSource('fees.invoice_table', {
  feature: FEATURE,
  kind: 'table',
  describe: { en: 'Invoice lines (code, name, quantity, amount)', th: 'รายการในใบแจ้งหนี้ (รหัส ชื่อ จำนวน จำนวนเงิน)' },
  resolve: async (s, o) => {
    if (o.preview) return { rows: [['REG', o.lang === 'th' ? 'ค่าลงทะเบียนและค่าบำรุงการศึกษา' : 'Registration and tuition fee', '1', fmt(SAMPLE.amount, 'THB', o.lang)]] };
    const i = await invoiceOf(s, o);
    return { rows: i.lines.map((l) => [l.code, pick(l.name, o.lang), String(l.quantity), fmt(l.amountSatang, i.currency, o.lang)]) };
  },
});
const HOW = {
  en: { promptPay: 'How to pay: pay at the finance office, transfer to the institution account, or scan the PromptPay code below.', plain: 'How to pay: pay at the finance office or transfer to the institution account.',
    slips: 'Then upload the slip on the fees page or wait for finance to confirm.', wait: 'Finance then confirms the payment.' },
  th: { promptPay: 'วิธีชำระ: ชำระที่งานการเงิน โอนเข้าบัญชีของสถาบัน หรือสแกนพร้อมเพย์ด้านล่าง', plain: 'วิธีชำระ: ชำระที่งานการเงิน หรือโอนเข้าบัญชีของสถาบัน',
    slips: 'แล้วอัปโหลดหลักฐานการโอนในหน้าค่าใช้จ่าย หรือรอการเงินยืนยัน', wait: 'แล้วรอการเงินยืนยัน' },
};
text('fees.invoice_how', { en: 'How to pay (names PromptPay only when it is on)', th: 'วิธีชำระ (กล่าวถึงพร้อมเพย์เฉพาะเมื่อเปิดใช้)' }, async (s, o) => {
  const words = HOW[o.lang] || HOW.en;
  if (o.preview) return `${words.promptPay} ${words.slips}`;
  const fees = require('../approvals').flowFor(o.db).fees;
  return `${fees.promptPayFor(await invoiceOf(s, o)) ? words.promptPay : words.plain} ${fees.slipsOn() ? words.slips : words.wait}`;
});
text('fees.qr_payee', { en: 'PromptPay payee name', th: 'ชื่อผู้รับเงินพร้อมเพย์' }, async (s, o) => {
  if (o.preview) return o.lang === 'th' ? 'มหาวิทยาลัยตัวอย่าง' : 'Example University';
  const pp = require('../approvals').flowFor(o.db).fees.promptPayFor(await invoiceOf(s, o));
  return pp ? pp.name : '';
});
text('fees.qr_amount', { en: 'Amount in the PromptPay code', th: 'จำนวนเงินใน QR พร้อมเพย์' }, async (s, o) => {
  if (o.preview) return fmt(SAMPLE.amount, 'THB', o.lang);
  const pp = require('../approvals').flowFor(o.db).fees.promptPayFor(await invoiceOf(s, o));
  return pp ? fmt(pp.amountSatang, 'THB', o.lang) : '';
});
text('fees.payee', { en: 'Institution name, tax id and address for fees', th: 'ชื่อ เลขประจำตัวผู้เสียภาษี และที่อยู่ของสถาบันสำหรับค่าธรรมเนียม' }, async (s, o) => {
  const cfg = require('../approvals').flowFor(o.db).fees.config();
  const parts = [];
  if (cfg.institution.taxId) parts.push(`${o.lang === 'th' ? 'เลขประจำตัวผู้เสียภาษี' : 'Tax ID'} ${cfg.institution.taxId}`);
  if (cfg.institution.address) parts.push(cfg.institution.address);
  return parts.join(' · ');
});

module.exports = { FEATURE, amountWords, thaiNumber, englishNumber, mayRead };
