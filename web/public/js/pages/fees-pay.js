import { api, uploadFile } from '../core/api.js';
import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import * as money from '../core/money.js';
import { field } from './office-tabs.js';
import { feeError, amount } from './fees-invoice.js';

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const addDaysIso = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

function sending(form, error) {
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

export function slipForm({ invoice, amountSatang, say, done }) {
  let idemKey = crypto.randomUUID();
  let sent = null;
  const file = h('input', { type: 'file', accept: 'application/pdf,image/webp,image/jpeg,image/png', required: true });
  const paidOn = h('input', { type: 'date', value: todayIso(), max: todayIso(), required: true });
  const error = h('p', { class: 'fee-warn', role: 'alert', hidden: true });
  const form = h('form', { class: 'fee-form', novalidate: true },
    h('h3', { class: 'fee-subtitle' }, t('fees.slipTitle')),
    h('p', { class: 'fee-hint' }, t('fees.slipHint', { amount: amount(amountSatang, invoice.currency) })),
    h('div', { class: 'fee-fields' }, field(t('fees.slipFile'), file), field(t('fees.paidOn'), paidOn)),
    error,
    h('div', { class: 'fee-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('fees.slipSend'))));
  const run = sending(form, error);
  const fresh = () => {
    idemKey = crypto.randomUUID();
  };
  file.addEventListener('change', fresh);
  paidOn.addEventListener('change', fresh);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    run(async () => {
      if (!file.files || !file.files[0]) throw Object.assign(new Error('file'), { code: 'slip_required' });
      if (!paidOn.value) throw Object.assign(new Error('date'), { code: 'date_required' });
      const chosen = file.files[0];
      if (!sent || sent.file !== chosen) sent = { file: chosen, id: (await uploadFile('/fees/me/uploads', chosen, 'student')).file.id };
      await api('/fees/me/slips', { method: 'POST', body: { invoiceId: invoice.id, amountSatang, paidOn: paidOn.value, fileId: sent.id, idemKey } });
      say(t('fees.slipSent'));
      await done();
    });
  });
  return form;
}

export function planForm({ invoice, rules, say, done }) {
  const idemKey = crypto.randomUUID();
  const outstanding = invoice.outstandingSatang;
  const count = h('select', {}, ...Array.from({ length: Math.max(0, rules.maxParts - 1) }, (_, i) => h('option', { value: String(i + 2) }, String(i + 2))));
  const reason = h('select', { required: true }, ...['income', 'family', 'other'].map((r) => h('option', { value: r }, t(`fees.planReason.${r}`))));
  const rows = h('div', { class: 'fee-parts' });
  const error = h('p', { class: 'fee-warn', role: 'alert', hidden: true });
  let inputs = [];
  const fill = () => {
    const n = Number(count.value);
    const base = (outstanding - (outstanding % n)) / n;
    const start = todayIso();
    const end = addDaysIso(invoice.dueOn, rules.lastDueDays);
    const span = Math.max(n, Math.floor((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 864e5));
    const step = Math.max(1, Math.floor(span / n));
    inputs = Array.from({ length: n }, (_, i) => ({
      dueOn: h('input', { type: 'date', required: true, value: addDaysIso(start, step * (i + 1)), min: start, max: end }),
      amount: h('input', { type: 'text', inputmode: 'decimal', required: true, maxlength: '16', value: money.plain(i === n - 1 ? outstanding - base * (n - 1) : base) }),
    }));
    rows.replaceChildren(...inputs.map((x, i) => h('div', { class: 'fee-fields' }, field(t('fees.partDue', { n: String(i + 1) }), x.dueOn), field(t('fees.partAmount', { n: String(i + 1) }), x.amount))));
  };
  count.addEventListener('change', fill);
  fill();
  const form = h('form', { class: 'fee-form', novalidate: true },
    h('h3', { class: 'fee-subtitle' }, t('fees.planAsk')),
    h('p', { class: 'fee-hint' }, t('fees.planHint', { min: amount(rules.minPartSatang, invoice.currency), parts: String(rules.maxParts), days: String(rules.lastDueDays) })),
    h('div', { class: 'fee-fields' }, field(t('fees.planParts'), count), field(t('fees.planReasonLabel'), reason)),
    rows, error,
    h('div', { class: 'fee-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('fees.planSend'))));
  const run = sending(form, error);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    run(async () => {
      const parts = inputs.map((x) => ({ dueOn: x.dueOn.value, amountSatang: money.parse(x.amount.value) }));
      if (parts.some((p) => p.amountSatang === null || !p.dueOn)) throw Object.assign(new Error('amount'), { code: 'plan_invalid' });
      if (money.sum(parts.map((p) => p.amountSatang)) !== outstanding) throw Object.assign(new Error('sum'), { code: 'plan_sum' });
      await api('/fees/me/plans', { method: 'POST', body: { invoiceId: invoice.id, parts, reason: reason.value, idemKey } });
      say(t('fees.planSent'));
      await done();
    });
  });
  return form;
}
