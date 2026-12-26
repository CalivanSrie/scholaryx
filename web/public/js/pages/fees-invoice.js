import { api } from '../core/api.js';
import { h, icon } from '../core/dom.js';
import { t, hasText, pick, formatDate, getLang } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { formSender } from '../core/form-send.js';
import { showRefusal, clearRefusal } from '../core/field-errors.js';
import * as money from '../core/money.js';
import { qrSvg } from '../core/qr.js';
import { slipForm, planForm } from './fees-pay.js';
import { pager as pagerBar } from '../components/pager.js';
import { cardTable } from '../components/table-cards.js';

export const enc = encodeURIComponent;
export const newKey = () => crypto.randomUUID();

export function feeError(err) {
  const code = err && err.code;
  if (code && hasText(`fees.error.${code}`)) return t(`fees.error.${code}`);
  return errorText(err);
}

export function formRunner(form, error, inputs = {}) {
  const send = formSender(form, (err) => showRefusal({ inputs, err, box: error, text: feeError }));
  return (work) => send(async () => {
    clearRefusal(inputs, error);
    await work();
  });
}

export function amount(satang, currency) {
  if (!Number.isSafeInteger(satang)) return '-';
  try {
    return money.format(satang, currency, getLang());
  } catch {
    return money.plain(satang);
  }
}

export const day = (d) => (d ? formatDate(`${d}T12:00:00`, { month: 'short' }) : '-');
export const when = (iso) => (iso ? formatDate(iso, { month: 'short' }) : '-');

export function termTitle(g) {
  if (!g || !g.termId) return t('fees.noTerm');
  return t('fees.termTitle', { year: g.year === null || g.year === undefined ? '' : String(g.year), term: g.term || '' });
}

export function overdueText(on) {
  return on ? h('span', { class: 'fee-status fee-status--overdue' }, icon('alert'), t('fees.overdue')) : '';
}

export function statusBadge(kind, status) {
  const good = ['confirmed', 'valid', 'approved', 'done', 'paid'].includes(status);
  const bad = ['rejected', 'cancelled', 'reversed', 'failed'].includes(status);
  return h('span', { class: `fee-status ${good ? 'fee-status--good' : bad ? 'fee-status--bad' : 'fee-status--wait'}` }, t(`fees.${kind}Status.${status}`));
}

export const invoiceBadge = (inv) => statusBadge('invoice', inv.status === 'issued' && inv.outstandingSatang <= 0 ? 'paid' : inv.status);

export function busyButton(label, onClick, kind = 'btn--outline', onError = () => {}) {
  const b = h('button', { type: 'button', class: `btn ${kind} btn--sm` }, label);
  b.addEventListener('click', async () => {
    if (b.getAttribute('aria-busy') === 'true') return;
    b.setAttribute('aria-busy', 'true');
    try {
      await onClick();
    } catch (err) {
      onError(err);
    } finally {
      b.removeAttribute('aria-busy');
    }
  });
  return b;
}

export function pager(offset, size, total, go) {
  return pagerBar({ offset, size, total, go, keys: { prev: 'fees.prev', next: 'fees.next', of: 'fees.pageOf' } });
}

export function linesTable(lines, currency) {
  return h('div', { class: 'table-scroll fee-scroll', tabindex: '0' }, cardTable(h('table', { class: 'data-table fee-table' },
    h('thead', {}, h('tr', {}, ...[t('fees.code'), t('fees.name'), t('fees.quantity'), t('fees.amount')].map((c, i) => h('th', { scope: 'col', class: i > 1 ? 'fee-num' : null }, c)))),
    h('tbody', {}, ...lines.map((l) => h('tr', {}, h('td', {}, l.code), h('td', {}, pick(l.name) || l.code), h('td', { class: 'fee-num' }, String(l.quantity)), h('td', { class: 'fee-num' }, amount(l.amountSatang, currency))))))));
}

export function planText(plan) {
  if (!plan || !Array.isArray(plan.parts)) return '-';
  return plan.parts.map((p) => `${p.n}. ${day(p.dueOn)}`).join(' · ');
}

export function sumRows(rows, currency) {
  return h('dl', { class: 'fee-sums' }, ...rows.flatMap(([label, value, strong]) => [h('dt', {}, label), h('dd', { class: strong ? 'fee-strong' : '' }, amount(value, currency))]));
}

function facts(pairs) {
  return h('dl', { class: 'fee-facts' }, ...pairs.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
}

function promptPayBox(pp, currency) {
  const steps = h('ol', { class: 'fee-steps' }, ...['1', '2', '3', '4'].map((n) => h('li', {}, t(`fees.payStep${n}`))));
  return h('div', { class: 'fee-pp' },
    h('div', { class: 'fee-pp__qr' }, qrSvg(pp.payload, { label: t('fees.qrLabel') })),
    h('div', { class: 'fee-pp__text' },
      h('p', { class: 'fee-strong' }, t('fees.promptPayTitle')),
      facts([[t('fees.payee'), pp.name || '-'], [t('fees.amount'), amount(pp.amountSatang, currency)]]),
      steps));
}

export async function invoicePanel(box, id, { say, back, me }) {
  const data = await api(`/fees/me/invoices/${enc(id)}`);
  const inv = data.invoice;
  const reload = () => invoicePanel(box, id, { say, back, me });
  const cur = inv.currency;
  const parts = [
    h('div', { class: 'fee-head' }, h('h2', { class: 'fee-title' }, t('fees.invoiceTitle', { number: inv.number })), back ? busyButton(t('fees.back'), back) : ''),
    facts([
      [t('fees.issued'), when(inv.issuedAt)], [t('fees.due'), day(inv.dueOn)], [t('fees.kindLabel'), t(`fees.kind.${inv.kind}`)],
      [t('fees.statusLabel'), h('span', { class: 'fee-badges' }, invoiceBadge(inv), overdueText(inv.overdue))],
    ]),
    linesTable(inv.lines, cur),
    sumRows([[t('fees.total'), inv.chargedSatang], [t('fees.paid'), inv.paidSatang], [t('fees.scholarship'), inv.creditSatang], [t('fees.pending'), inv.pendingSatang], [t('fees.outstanding'), inv.outstandingSatang, true]], cur),
  ];
  if (inv.status === 'issued') {
    parts.push(h('div', { class: 'fee-actions' }, h('a', { class: 'btn btn--primary btn--sm', href: `/api/fees/me/invoices/${enc(inv.id)}/pdf?lang=${enc(getLang())}`, download: '' }, icon('print'), h('span', {}, t('fees.printSlip')))));
  }
  if (data.promptPay) parts.push(promptPayBox(data.promptPay, cur));
  if (data.payments.length) {
    parts.push(h('h3', { class: 'fee-subtitle' }, t('fees.paymentsTitle')), h('ul', { class: 'fee-list' }, ...data.payments.map((p) => h('li', { class: 'fee-card' },
      h('div', { class: 'fee-card__head' }, h('span', {}, `${day(p.paidOn)} · ${t(`fees.channel.${p.channel}`)}`), statusBadge('payment', p.status)),
      h('span', { class: 'fee-num' }, amount(p.amountSatang, cur)),
      p.note ? h('p', { class: 'fee-warn' }, h('span', {}, t('fees.refusedBecause', { note: p.note }))) : '',
      p.mine && p.status === 'pending' ? h('div', { class: 'fee-actions' }, busyButton(t('fees.withdraw'), async () => {
        await api(`/fees/payments/${enc(p.id)}/withdraw`, { method: 'POST', body: { version: p.version } });
        say(t('fees.withdrawn'));
        await reload();
      }, 'btn--outline', (err) => say(feeError(err)))) : ''))));
  }
  if (data.receipts.length) {
    parts.push(h('h3', { class: 'fee-subtitle' }, t('fees.receiptsTitle')), h('ul', { class: 'fee-list' }, ...data.receipts.map((r) => h('li', { class: 'fee-card' },
      h('div', { class: 'fee-card__head' }, h('span', {}, `${r.number} · ${day(r.issuedOn)}`), statusBadge('receipt', r.status)),
      r.ready && r.status === 'valid' ? h('a', { href: `/api/fees/me/receipts/${enc(r.id)}/pdf`, download: '' }, t('fees.receiptPdf')) : h('span', { class: 'fee-hint' }, r.status === 'valid' ? t('fees.receiptPreparing') : '')))));
  }
  if (data.plan) {
    const p = data.plan;
    parts.push(h('h3', { class: 'fee-subtitle' }, t('fees.planTitle')), h('div', { class: 'fee-card' },
      h('div', { class: 'fee-card__head' }, h('span', {}, t(`fees.planReason.${p.reason}`)), statusBadge('plan', p.status)),
      h('ol', { class: 'fee-steps' }, ...p.parts.map((x) => h('li', {}, `${day(x.dueOn)} · ${amount(x.amountSatang, cur)}`))),
      p.status === 'pending' ? h('div', { class: 'fee-actions' }, busyButton(t('fees.cancelPlan'), async () => {
        await api(`/fees/plans/${enc(p.id)}/cancel`, { method: 'POST', body: { version: p.version } });
        say(t('fees.planCancelled'));
        await reload();
      }, 'btn--outline', (err) => say(feeError(err)))) : ''));
  }
  if (inv.status === 'issued' && data.slips && data.slipAmountSatang > 0 && !data.payments.some((p) => p.status === 'pending')) {
    parts.push(slipForm({ invoice: inv, amountSatang: data.slipAmountSatang, say, done: reload }));
  }
  if (inv.status === 'issued' && !data.plan && me && me.installments && inv.outstandingSatang >= 2 * me.installments.minPartSatang) {
    parts.push(planForm({ invoice: inv, rules: me.installments, say, done: reload }));
  }
  box.replaceChildren(...parts);
  box.hidden = false;
}
