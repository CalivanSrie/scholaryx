import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h, icon } from '../core/dom.js';
import { t, pick, getLang } from '../core/i18n.js';
import { setUpTabs, field, say as sayIn } from './office-tabs.js';
import { cardTable } from '../components/table-cards.js';
import { printHead } from './print-head.js';
import { enc, feeError, amount, day, when, termTitle, overdueText, statusBadge, invoiceBadge, planText, sumRows, pager, invoicePanel } from './fees-invoice.js';

const P = 'fee';
const PAGE = 50;
const say = (text) => sayIn(P, text);

function invoiceRows(inv, currency) {
  const n = Math.max(1, inv.lines.length);
  const receipts = inv.receipts.length ? inv.receipts.map((r) => `${r.number} · ${day(r.issuedOn)}`).join('\n') : '-';
  const note = h('span', { class: 'fee-badges' }, t(`fees.kind.${inv.kind}`), overdueText(inv.overdue), inv.status === 'cancelled' || inv.outstandingSatang <= 0 ? invoiceBadge(inv) : '');
  const shared = (content, cls = '') => h('td', { rowspan: String(n), class: cls }, content);
  return inv.lines.map((l, i) => h('tr', { class: i === 0 ? 'fee-row--first' : '' },
    i === 0 ? shared(h('span', {}, when(inv.issuedAt), h('br'), h('a', { href: `/fees?invoice=${enc(inv.id)}` }, inv.number))) : '',
    h('td', {}, l.code), h('td', {}, pick(l.name) || l.code), h('td', { class: 'fee-num' }, amount(l.amountSatang, currency)),
    i === 0 ? shared(amount(inv.outstandingSatang, currency), 'fee-num') : '',
    i === 0 ? shared(h('span', { class: 'fee-pre' }, receipts)) : '',
    i === 0 ? shared(planText(inv.plan)) : '',
    i === 0 ? shared(note) : ''));
}

function termBlock(g, currency, { open = true } = {}) {
  const head = [t('fees.time'), t('fees.code'), t('fees.col.item'), t('fees.amount'), t('fees.outstanding'), t('fees.receipt'), t('fees.installments'), t('fees.kindLabel')];
  const rows = g.invoices.flatMap((inv) => invoiceRows(inv, currency));
  const live = g.invoices.filter((i) => i.status === 'issued' || i.paidSatang || i.creditSatang);
  const sum = (k) => live.reduce((n, i) => n + i[k], 0);
  const slips = g.invoices.filter((i) => i.status === 'issued' && i.outstandingSatang > 0);
  return h('details', { class: 'fee-term', open },
    h('summary', { class: 'fee-term__head' }, termTitle(g)),
    h('div', { class: 'table-scroll fee-scroll', tabindex: '0' }, cardTable(h('table', { class: 'data-table fee-table' },
      h('thead', {}, h('tr', {}, ...head.map((c, i) => h('th', { scope: 'col', class: i === 3 || i === 4 ? 'fee-num' : null }, c)))),
      h('tbody', {}, ...rows)))),
    sumRows([[t('fees.total'), sum('totalSatang')], [t('fees.paid'), sum('paidSatang')], [t('fees.scholarship'), sum('creditSatang')], [t('fees.outstanding'), sum('outstandingSatang'), true]], currency),
    slips.length ? h('div', { class: 'fee-actions' }, ...slips.map((i) => h('a', { class: 'btn btn--outline btn--sm', href: `/api/fees/me/invoices/${enc(i.id)}/pdf?lang=${enc(getLang())}`, download: '' },
      icon('print'), h('span', {}, t('fees.printSlipFor', { number: i.number }))))) : '');
}

function totalsBox(data) {
  const s = data.totals;
  return h('div', { class: 'fee-panel' }, h('h2', { class: 'fee-title' }, t('fees.totalsAll')),
    sumRows([[t('fees.total'), s.chargedSatang], [t('fees.paid'), s.paidSatang], [t('fees.scholarship'), s.creditSatang], [t('fees.outstanding'), s.outstandingSatang, true], ...(s.overdueSatang > 0 ? [[t('fees.overdueTotal'), s.overdueSatang]] : [])], data.currency),
    s.overdueSatang > 0 ? h('p', { class: 'fee-warn' }, icon('alert'), t('fees.overdueNote')) : '');
}

function creditsBox(data) {
  if (!data.credits.length) return '';
  return h('div', { class: 'fee-panel' }, h('h3', { class: 'fee-subtitle' }, t('fees.creditsTitle')), h('ul', { class: 'fee-list' }, ...data.credits.map((c) => h('li', { class: 'fee-card' },
    h('div', { class: 'fee-card__head' }, h('span', {}, pick(c.label)), statusBadge('credit', c.status)),
    h('span', { class: 'fee-num' }, `${amount(c.appliedSatang, data.currency)} / ${amount(c.amountSatang, data.currency)}`)))));
}

async function termsView(box, termId = '') {
  const [all, data] = await Promise.all([api('/fees/me?view=terms'), termId ? api(`/fees/me?view=terms&termId=${enc(termId)}`) : null]);
  const shown = data || all;
  const picker = h('select', {}, h('option', { value: '' }, t('fees.allTerms')), ...all.terms.filter((g) => g.termId).map((g) => h('option', { value: g.termId, selected: g.termId === termId }, termTitle(g))));
  picker.addEventListener('change', () => termsView(box, picker.value).catch((err) => say(feeError(err))));
  box.replaceChildren(
    h('div', { class: 'fee-bar' }, field(t('fees.termPick'), picker)),
    totalsBox(shown), creditsBox(shown),
    shown.terms.length ? h('div', { class: 'fee-terms' }, ...shown.terms.map((g, i) => termBlock(g, shown.currency, { open: i < 2 || Boolean(termId) }))) : h('p', { class: 'empty' }, t('fees.noInvoices')));
}

async function outstandingView(box) {
  const data = await api('/fees/me?view=outstanding');
  box.replaceChildren(
    totalsBox(data),
    data.terms.length ? h('div', { class: 'fee-terms' }, ...data.terms.map((g) => termBlock(g, data.currency))) : h('p', { class: 'empty' }, t('fees.nothingOutstanding')));
}

async function receiptsView(box, offset = 0) {
  const data = await api(`/fees/me/receipts?limit=${PAGE}&offset=${offset}`);
  const rows = data.items.map((r) => h('tr', {},
    h('td', {}, r.number), h('td', {}, day(r.issuedOn)), h('td', { class: 'fee-num' }, amount(r.amountSatang, r.currency)), h('td', {}, statusBadge('receipt', r.status)),
    h('td', {}, r.status === 'valid' && r.ready ? h('a', { href: `/api/fees/me/receipts/${enc(r.id)}/pdf`, download: '' }, icon('download'), h('span', {}, t('fees.receiptPdf'))) : r.status === 'valid' ? t('fees.receiptPreparing') : '-')));
  box.replaceChildren(
    data.items.length ? h('div', { class: 'table-scroll fee-scroll', tabindex: '0' }, cardTable(h('table', { class: 'data-table fee-table' },
      h('thead', {}, h('tr', {}, ...[t('fees.receipt'), t('fees.date'), t('fees.amount'), t('fees.statusLabel'), ''].map((c, i) => h('th', { scope: 'col', class: i === 2 ? 'fee-num' : null }, c)))),
      h('tbody', {}, ...rows)))) : h('p', { class: 'empty' }, t('fees.noReceipts')),
    pager(offset, PAGE, data.total, (to) => receiptsView(box, to).catch((err) => say(feeError(err)))));
}

async function graduationView(box) {
  const data = await api('/fees/me?view=terms');
  const list = data.terms.flatMap((g) => g.invoices).filter((i) => i.kind === 'graduation');
  box.replaceChildren(
    h('p', { class: 'fee-hint' }, t('fees.graduationHint')),
    list.length ? h('ul', { class: 'fee-list' }, ...list.map((i) => h('li', { class: 'fee-card' },
      h('div', { class: 'fee-card__head' }, h('a', { href: `/fees?invoice=${enc(i.id)}` }, i.number), h('span', { class: 'fee-badges' }, invoiceBadge(i), overdueText(i.overdue))),
      h('span', {}, `${t('fees.due')}: ${day(i.dueOn)}`),
      h('span', { class: 'fee-num' }, `${t('fees.outstanding')}: ${amount(i.outstandingSatang, data.currency)}`)))) : h('p', { class: 'empty' }, t('fees.noGraduation')));
}

start(async () => {
  const { me } = await boot({ page: 'fees', titleKey: 'fees.pageTitle' });
  printHead(me, { title: t('fees.pageTitle') });
  const mine = (me && me.fees) || {};
  const panel = $('#fee-invoice');
  const tabs = $('#fee-tabs');
  const show = setUpTabs(P, 'fees', ['outstanding', 'terms', 'receipts', mine.graduation ? 'graduation' : ''], {
    outstanding: (box) => outstandingView(box),
    terms: (box) => termsView(box),
    receipts: (box) => receiptsView(box),
    graduation: (box) => graduationView(box),
  });
  const invoiceId = new URLSearchParams(location.search).get('invoice');
  if (invoiceId) {
    tabs.hidden = true;
    document.querySelectorAll('.fee-view').forEach((v) => { v.hidden = true; });
    try {
      const info = await api('/fees/me?view=outstanding');
      await invoicePanel(panel, invoiceId, {
        say, me: info,
        back: async () => {
          history.replaceState(null, '', '/fees#outstanding');
          panel.hidden = true;
          tabs.hidden = false;
          await show();
        },
      });
    } catch (err) {
      tabs.hidden = false;
      await show();
      say(feeError(err));
    }
  } else {
    await show();
  }
  window.addEventListener('hashchange', () => {
    panel.hidden = true;
    tabs.hidden = false;
    show();
  });
});
