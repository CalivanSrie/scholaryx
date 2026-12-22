import { api } from '../core/api.js';
import { h, icon } from '../core/dom.js';
import { t } from '../core/i18n.js';
import * as money from '../core/money.js';
import { addImportButton } from '../components/import-panel.js';
import { field, table } from './office-tabs.js';
import { enc, feeError, amount, day, statusBadge, pager } from './fees-invoice.js';

const PAGE = 50;
const STATUSES = ['pending', 'confirmed', 'rejected', 'reversed'];
const REASONS = {
  reverse_payment: ['bounced', 'wrong_student', 'wrong_amount', 'duplicate'],
  reissue_receipt: ['wrong_details', 'language'],
  cancel_invoice: ['error', 'duplicate', 'waived'],
};

export const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function formRunner(form, error) {
  const submit = form.querySelector('button[type="submit"]');
  return async (work) => {
    if (submit.getAttribute('aria-busy') === 'true') return;
    submit.setAttribute('aria-busy', 'true');
    error.hidden = true;
    try {
      await work();
    } catch (err) {
      error.textContent = feeError(err);
      error.hidden = false;
    } finally {
      submit.removeAttribute('aria-busy');
    }
  };
}

export const warnBox = () => h('p', { class: 'fee-warn', role: 'alert', hidden: true });
export const submitRow = (label) => h('div', { class: 'fee-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, label));

export function paymentForm(invoice, opts, { say, done }) {
  const idemKey = crypto.randomUUID();
  const amountIn = h('input', { type: 'text', inputmode: 'decimal', maxlength: '16', required: true, value: money.plain(Math.max(0, invoice.outstandingSatang - (invoice.pendingSatang || 0))) });
  const channel = h('select', { required: true }, ...opts.channels.map((c) => h('option', { value: c }, t(`fees.channel.${c}`))));
  const paidOn = h('input', { type: 'date', required: true, value: todayIso(), max: todayIso() });
  const reference = h('input', { type: 'text', maxlength: '60', autocomplete: 'off' });
  const error = warnBox();
  const form = h('form', { class: 'fee-form fee-inline', novalidate: true },
    h('h4', { class: 'fee-subtitle' }, t('fees.recordFor', { number: invoice.number })),
    h('div', { class: 'fee-fields' }, field(t('fees.amount'), amountIn), field(t('fees.channelLabel'), channel), field(t('fees.paidOn'), paidOn), field(t('fees.reference'), reference)),
    h('p', { class: 'fee-hint' }, t('fees.recordHint')), error, submitRow(t('fees.recordSend')));
  const run = formRunner(form, error);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    run(async () => {
      const satang = money.parse(amountIn.value);
      if (satang === null || satang <= 0) throw Object.assign(new Error('amount'), { code: 'bad_amount' });
      await api('/fees/office/payments', { method: 'POST', body: { invoiceId: invoice.id, amountSatang: satang, channel: channel.value, paidOn: paidOn.value, reference: reference.value.trim(), idemKey } });
      say(t('fees.recordSent'));
      await done();
    });
  });
  return form;
}

export function correctionForm(kind, target, { say, done, langs = [] }) {
  const idemKey = crypto.randomUUID();
  const reason = h('select', { required: true }, ...REASONS[kind].map((r) => h('option', { value: r }, t(`fees.correctionReason.${r}`))));
  const same = h('input', { type: 'checkbox' });
  const lang = h('select', {}, h('option', { value: '' }, t('fees.sameLanguage')), ...langs.map((l) => h('option', { value: l }, l.toUpperCase())));
  const error = warnBox();
  const extra = [];
  if (kind === 'cancel_invoice' && Array.isArray(target.lines)) extra.push(h('label', { class: 'fee-check' }, same, t('fees.reissueSame')));
  if (kind === 'reissue_receipt' && langs.length > 1) extra.push(field(t('fees.receiptLang'), lang));
  const form = h('form', { class: 'fee-form fee-inline', novalidate: true },
    h('h4', { class: 'fee-subtitle' }, t(`fees.correction.${kind}`, { number: target.number || '' })),
    h('div', { class: 'fee-fields' }, field(t('fees.reasonLabel'), reason), ...extra),
    h('p', { class: 'fee-hint' }, t('fees.correctionHint')), error, submitRow(t('fees.correctionSend')));
  const run = formRunner(form, error);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    run(async () => {
      const body = { kind, targetId: target.id, reason: reason.value, idemKey };
      if (kind === 'cancel_invoice' && same.checked) body.replacement = { lines: target.lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity })) };
      if (kind === 'reissue_receipt' && lang.value) body.lang = lang.value;
      await api('/fees/office/corrections', { method: 'POST', body });
      say(t('fees.correctionSent'));
      await done();
    });
  });
  return form;
}

export function opener(box, make) {
  return () => {
    box.replaceChildren(make());
    const first = box.querySelector('input, select');
    if (first) first.focus();
  };
}

export async function paymentsView(box, opts, { say, filters = {} } = {}) {
  const params = new URLSearchParams(location.search);
  const f = { status: params.get('case') ? '' : 'pending', channel: '', from: '', to: '', offset: 0, caseId: params.get('case') || '', ...filters };
  const go = (next) => paymentsView(box, opts, { say, filters: { ...f, ...next } }).catch((err) => say(feeError(err)));
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(f.offset) });
  for (const k of ['status', 'channel', 'from', 'to']) if (f[k]) qs.set(k, f[k]);
  if (f.caseId) qs.set('case', f.caseId);
  const data = await api(`/fees/office/payments?${qs}`);
  const status = h('select', {}, h('option', { value: '' }, t('fees.allStatuses')), ...STATUSES.map((s) => h('option', { value: s, selected: s === f.status }, t(`fees.paymentStatus.${s}`))));
  const channel = h('select', {}, h('option', { value: '' }, t('fees.allChannels')), ...[...opts.channels, 'slip', 'bank_file'].map((c) => h('option', { value: c, selected: c === f.channel }, t(`fees.channel.${c}`))));
  const from = h('input', { type: 'date', value: f.from });
  const to = h('input', { type: 'date', value: f.to });
  const bar = h('form', { class: 'fee-bar' }, field(t('fees.statusLabel'), status), field(t('fees.channelLabel'), channel), field(t('fees.fromDate'), from), field(t('fees.toDate'), to),
    h('button', { type: 'submit', class: 'btn btn--primary' }, t('fees.filter')));
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    go({ status: status.value, channel: channel.value, from: from.value, to: to.value, offset: 0, caseId: '' });
  });
  const tools = h('div', { class: 'fee-actions' });
  if (opts.collect && !f.caseId) await addImportButton({ type: 'fee-payments', place: (b) => tools.append(h('span', { class: 'fee-hint' }, t('fees.bankFile')), b), onDone: () => go({}) });
  const rows = data.items.map((p) => [
    day(p.paidOn), p.student ? `${p.student.studentId} · ${p.student.name}` : '-', h('span', { class: 'fee-num' }, amount(p.amountSatang, p.currency)), t(`fees.channel.${p.channel}`),
    p.reference || '-', p.recorder || '-', statusBadge('payment', p.status),
    h('div', { class: 'fee-actions' },
      p.slip ? h('a', { class: 'btn btn--outline btn--sm', href: `/api/fees/office/payments/${enc(p.id)}/slip`, download: '' }, icon('download'), h('span', {}, t('fees.slipDownload'))) : '',
      p.status === 'pending' && p.caseId ? h('a', { class: 'btn btn--primary btn--sm', href: `/inbox?open=${enc(p.caseId)}` }, t('fees.decide')) : ''),
  ]);
  box.replaceChildren(
    f.caseId ? h('p', { class: 'fee-note' }, t('fees.caseView'), ' ', h('a', { href: `/inbox?open=${enc(f.caseId)}` }, t('fees.openCase'))) : '',
    bar, tools,
    data.items.length ? table('fee', [t('fees.paidOn'), t('fees.student'), t('fees.amount'), t('fees.channelLabel'), t('fees.reference'), t('fees.recorder'), t('fees.statusLabel'), ''], rows)
      : h('p', { class: 'empty' }, t('fees.noPayments')),
    pager(f.offset, PAGE, data.total, (offset) => go({ offset })));
}

export async function receiptsView(box, opts, { say, filters = {} } = {}) {
  const f = { status: '', q: '', offset: 0, ...filters };
  const go = (next) => receiptsView(box, opts, { say, filters: { ...f, ...next } }).catch((err) => say(feeError(err)));
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(f.offset) });
  if (f.status) qs.set('status', f.status);
  if (f.q) qs.set('q', f.q);
  const data = await api(`/fees/office/receipts?${qs}`);
  const status = h('select', {}, h('option', { value: '' }, t('fees.allStatuses')), ...['valid', 'cancelled'].map((s) => h('option', { value: s, selected: s === f.status }, t(`fees.receiptStatus.${s}`))));
  const q = h('input', { type: 'search', maxlength: '40', value: f.q, autocomplete: 'off' });
  const bar = h('form', { class: 'fee-bar' }, field(t('fees.statusLabel'), status), field(t('fees.searchNumber'), q), h('button', { type: 'submit', class: 'btn btn--primary' }, t('fees.filter')));
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    go({ status: status.value, q: q.value.trim(), offset: 0 });
  });
  const rows = data.items.map((r) => [
    r.number, day(r.issuedOn), r.student ? `${r.student.studentId} · ${r.student.name}` : '-', h('span', { class: 'fee-num' }, amount(r.amountSatang, r.currency)), statusBadge('receipt', r.status),
    r.status === 'valid' && r.ready ? h('a', { href: `/api/fees/office/receipts/${enc(r.id)}/pdf`, download: '' }, t('fees.receiptPdf')) : '-',
  ]);
  box.replaceChildren(bar,
    data.items.length ? table('fee', [t('fees.receipt'), t('fees.date'), t('fees.student'), t('fees.amount'), t('fees.statusLabel'), ''], rows) : h('p', { class: 'empty' }, t('fees.noReceipts')),
    pager(f.offset, PAGE, data.total, (offset) => go({ offset })));
}
