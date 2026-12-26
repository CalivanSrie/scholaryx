import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { h, icon } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import * as money from '../core/money.js';
import { addImportButton } from '../components/import-panel.js';
import { setUpTabs, field, table, say as sayIn } from './office-tabs.js';
import { enc, feeError, formRunner, amount, day, when, termTitle, overdueText, statusBadge, invoiceBadge, busyButton, pager, linesTable, planText, sumRows } from './fees-invoice.js';
import { paymentsView, receiptsView, paymentForm, correctionForm, warnBox, submitRow, opener } from './fees-office-payments.js';
import { setupView, settingsView, chainCheck } from './fees-office-setup.js';

const P = 'feo';
const PAGE = 50;
const say = (text) => sayIn(P, text);

function invoiceForm(student, opts, items, { done }) {
  const idemKey = crypto.randomUUID();
  const rows = h('div', { class: 'fee-parts' });
  const lines = [];
  const inputs = {};
  const addLine = () => {
    if (lines.length >= 30) return;
    const item = h('select', { required: true }, ...items.map((x) => h('option', { value: x.id }, `${x.code} · ${pick(x.name)} · ${amount(x.defaultSatang, opts.currency)}`)));
    const quantity = h('input', { type: 'number', min: '1', max: '999', step: '1', value: '1', inputmode: 'numeric' });
    const price = h('input', { type: 'text', inputmode: 'decimal', maxlength: '16', placeholder: t('fees.itemDefault') });
    const line = { item, quantity, price };
    Object.assign(inputs, { [`lines.${lines.length}.itemId`]: item, [`lines.${lines.length}.quantity`]: quantity, [`lines.${lines.length}.unitSatang`]: price });
    lines.push(line);
    rows.append(h('div', { class: 'fee-fields' }, field(t('fees.item'), item), field(t('fees.quantity'), quantity), ...(opts.manage ? [field(t('fees.otherAmount'), price)] : [])));
  };
  addLine();
  const term = h('select', {}, h('option', { value: '' }, t('fees.noTerm')), ...opts.terms.map((g) => h('option', { value: g.id }, termTitle({ termId: g.id, year: g.year, term: g.code }))));
  const due = h('input', { type: 'date' });
  const error = warnBox();
  const more = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('fees.addLine'));
  more.addEventListener('click', addLine);
  const form = h('form', { class: 'fee-form fee-inline', novalidate: true },
    h('h4', { class: 'fee-subtitle' }, t('fees.newInvoice')), rows, h('div', { class: 'fee-actions' }, more),
    h('div', { class: 'fee-fields' }, field(t('fees.term'), term), field(t('fees.due'), due)), error, submitRow(t('fees.issueInvoice')));
  Object.assign(inputs, { termId: term, dueOn: due });
  const run = formRunner(form, error, inputs);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    run(async () => {
      const body = { studentId: student.id, idemKey, lines: lines.map((l, i) => {
        const out = { itemId: l.item.value, quantity: Number(l.quantity.value) };
        if (l.price.value.trim()) {
          const satang = money.parse(l.price.value);
          if (satang === null) throw Object.assign(new Error('amount'), { code: 'bad_amount', at: `lines.${i}.unitSatang` });
          out.unitSatang = satang;
        }
        return out;
      }) };
      if (term.value) body.termId = term.value;
      if (due.value) body.dueOn = due.value;
      await api('/fees/office/invoices', { method: 'POST', body });
      await done(t('fees.invoiceIssued'));
    });
  });
  return form;
}

async function ledgerView(box, userId, opts, back) {
  const data = await api(`/fees/office/students/${enc(userId)}`);
  const cur = data.currency;
  const editor = h('div', { class: 'fee-inline', 'aria-live': 'polite' });
  const reload = async (text) => {
    if (text) say(text);
    await ledgerView(box, userId, opts, back);
  };
  const receiptsOf = new Map();
  for (const g of data.terms) for (const i of g.invoices) receiptsOf.set(i.id, i.receipts);
  const tools = h('div', { class: 'fee-actions' }, busyButton(t('fees.back'), back));
  if (data.collect) {
    const items = (await api('/fees/office/items?active=true&limit=200')).items.filter((x) => x.defaultSatang > 0 || opts.manage);
    if (items.length) tools.append(busyButton(t('fees.newInvoice'), opener(editor, () => invoiceForm(data.student, opts, items, { done: reload })), 'btn--primary'));
  }
  if (data.manage) {
    tools.append(busyButton(t('fees.checkChain'), async () => {
      const out = await chainCheck(data.student.id);
      say(out.ok ? t('fees.chainOk', { n: String(out.entries) }) : t('fees.chainBroken', { seq: String(out.brokenAt) }));
    }, 'btn--outline', (err) => say(feeError(err))));
  }
  const invoiceCard = (inv) => {
    const acts = h('div', { class: 'fee-actions' });
    if (data.collect && inv.status === 'issued' && inv.outstandingSatang - inv.pendingSatang > 0) acts.append(busyButton(t('fees.recordPayment'), opener(editor, () => paymentForm(inv, opts, { say, done: () => reload() }))));
    if (data.collect && inv.status === 'issued') acts.append(busyButton(t('fees.cancelInvoice'), opener(editor, () => correctionForm('cancel_invoice', inv, { say, done: () => reload() }))));
    for (const r of receiptsOf.get(inv.id) || []) {
      acts.append(h('a', { class: 'btn btn--outline btn--sm', href: `/api/fees/office/receipts/${enc(r.id)}/pdf`, download: '' }, icon('download'), h('span', {}, r.number)));
      if (data.collect) acts.append(busyButton(t('fees.reissueReceipt', { number: r.number }), opener(editor, () => correctionForm('reissue_receipt', r, { say, done: () => reload(), langs: opts.langs }))));
    }
    return h('li', { class: 'fee-card' },
      h('div', { class: 'fee-card__head' }, h('strong', {}, inv.number), h('span', { class: 'fee-badges' }, t(`fees.kind.${inv.kind}`), invoiceBadge(inv), overdueText(inv.overdue))),
      h('span', { class: 'fee-hint' }, `${t('fees.issued')}: ${when(inv.issuedAt)} · ${t('fees.due')}: ${day(inv.dueOn)}${inv.plan ? ` · ${t('fees.installments')}: ${planText(inv.plan)}` : ''}`),
      linesTable(inv.lines, cur),
      sumRows([[t('fees.total'), inv.chargedSatang], [t('fees.paid'), inv.paidSatang], [t('fees.scholarship'), inv.creditSatang], [t('fees.pending'), inv.pendingSatang], [t('fees.outstanding'), inv.outstandingSatang, true]], cur),
      acts);
  };
  const payRows = data.payments.map((p) => [day(p.paidOn), h('span', { class: 'fee-num' }, amount(p.amountSatang, p.currency)), t(`fees.channel.${p.channel}`), p.reference || '-', p.recorder || '-',
    p.decider || '-', statusBadge('payment', p.status),
    h('div', { class: 'fee-actions' },
      p.slip ? h('a', { class: 'btn btn--outline btn--sm', href: `/api/fees/office/payments/${enc(p.id)}/slip`, download: '' }, t('fees.slipDownload')) : '',
      data.collect && p.status === 'confirmed' ? busyButton(t('fees.reversePayment'), opener(editor, () => correctionForm('reverse_payment', { id: p.id, number: p.reference || day(p.paidOn) }, { say, done: () => reload() }))) : '')]);
  const entryRows = data.entries.map((e) => [String(e.seq), when(e.at), t(`fees.entry.${e.kind}`), h('span', { class: 'fee-num' }, amount(e.amountSatang, cur))]);
  box.replaceChildren(
    h('div', { class: 'fee-head' }, h('h2', { class: 'fee-title' }, `${data.student.studentId} · ${data.student.name}`)), tools, editor,
    h('div', { class: 'fee-panel' }, sumRows([[t('fees.total'), data.totals.chargedSatang], [t('fees.paid'), data.totals.paidSatang], [t('fees.scholarship'), data.totals.creditSatang],
      [t('fees.outstanding'), data.totals.outstandingSatang, true], [t('fees.overdueTotal'), data.totals.overdueSatang]], cur)),
    h('h3', { class: 'fee-subtitle' }, t('fees.invoicesTitle')),
    data.invoices.length ? h('ul', { class: 'fee-list fee-list--wide' }, ...data.invoices.map(invoiceCard)) : h('p', { class: 'empty' }, t('fees.noInvoices')),
    h('h3', { class: 'fee-subtitle' }, t('fees.paymentsTitle')),
    payRows.length ? table('fee', [t('fees.paidOn'), t('fees.amount'), t('fees.channelLabel'), t('fees.reference'), t('fees.recorder'), t('fees.decider'), t('fees.statusLabel'), ''], payRows) : h('p', { class: 'fee-hint' }, t('fees.noPayments')),
    h('details', { class: 'fee-term' }, h('summary', { class: 'fee-term__head' }, t('fees.entriesTitle')),
      entryRows.length ? table('fee', [t('fees.seq'), t('fees.time'), t('fees.entryKind'), t('fees.amount')], entryRows) : h('p', { class: 'fee-hint' }, t('fees.noEntries'))));
}

async function studentsView(box, opts, filters = {}) {
  const f = { q: '', unitId: '', outstanding: false, overdue: false, offset: 0, ...filters };
  const go = (next) => studentsView(box, opts, { ...f, ...next }).catch((err) => say(feeError(err)));
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(f.offset) });
  if (f.q) qs.set('q', f.q);
  if (f.unitId) qs.set('unitId', f.unitId);
  if (f.outstanding) qs.set('outstanding', 'true');
  if (f.overdue) qs.set('overdue', 'true');
  const data = await api(`/fees/office/students?${qs}`);
  const q = h('input', { type: 'search', maxlength: '60', value: f.q, autocomplete: 'off' });
  const unit = h('select', {}, h('option', { value: '' }, t('fees.allUnits')), ...opts.units.map((u) => h('option', { value: u.id, selected: u.id === f.unitId }, pick(u.name) || u.id)));
  const outstanding = h('input', { type: 'checkbox', checked: f.outstanding });
  const overdue = h('input', { type: 'checkbox', checked: f.overdue });
  const bar = h('form', { class: 'fee-bar', role: 'search' }, field(t('fees.searchStudent'), q), field(t('fees.unit'), unit),
    h('label', { class: 'fee-check' }, outstanding, t('fees.onlyOutstanding')), h('label', { class: 'fee-check' }, overdue, t('fees.onlyOverdue')),
    h('button', { type: 'submit', class: 'btn btn--outline' }, t('fees.filter')));
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    go({ q: q.value.trim(), unitId: unit.value, outstanding: outstanding.checked, overdue: overdue.checked, offset: 0 });
  });
  const open = (s) => async () => {
    await ledgerView(box, s.userId, opts, () => studentsView(box, opts, f));
  };
  const rows = data.items.map((s) => [s.studentId, s.name, s.unit ? pick(s.unit.name) : '-', h('span', { class: 'fee-num' }, amount(s.outstandingSatang, data.currency)), s.overdue ? overdueText(true) : '-',
    busyButton(t('fees.open'), open(s), 'btn--outline', (err) => say(feeError(err)))]);
  const c = data.counts;
  box.replaceChildren(bar,
    h('p', { class: 'fee-hint' }, t('fees.countsLine', { invoices: String(c.invoices), overdue: String(c.overdue), pending: String(c.pendingPayments) })),
    rows.length ? table('fee', [t('fees.studentNumber'), t('fees.name'), t('fees.unit'), t('fees.outstanding'), t('fees.overdue'), ''], rows) : h('p', { class: 'empty' }, t('fees.noStudents')),
    pager(f.offset, PAGE, data.total, (offset) => go({ offset })));
}

async function invoicesView(box, opts, filters = {}) {
  const f = { termId: '', kind: '', status: '', q: '', outstanding: false, overdue: false, offset: 0, ...filters };
  const go = (next) => invoicesView(box, opts, { ...f, ...next }).catch((err) => say(feeError(err)));
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(f.offset) });
  for (const k of ['termId', 'kind', 'status', 'q']) if (f[k]) qs.set(k, f[k]);
  if (f.outstanding) qs.set('outstanding', 'true');
  if (f.overdue) qs.set('overdue', 'true');
  const data = await api(`/fees/office/invoices?${qs}`);
  const term = h('select', {}, h('option', { value: '' }, t('fees.allTerms')), ...opts.terms.map((g) => h('option', { value: g.id, selected: g.id === f.termId }, termTitle({ termId: g.id, year: g.year, term: g.code }))));
  const kind = h('select', {}, h('option', { value: '' }, t('fees.allKinds')), ...['term', 'graduation', 'other'].map((k) => h('option', { value: k, selected: k === f.kind }, t(`fees.kind.${k}`))));
  const status = h('select', {}, h('option', { value: '' }, t('fees.allStatuses')), ...['issued', 'cancelled'].map((s) => h('option', { value: s, selected: s === f.status }, t(`fees.invoiceStatus.${s}`))));
  const q = h('input', { type: 'search', maxlength: '40', value: f.q, autocomplete: 'off' });
  const outstanding = h('input', { type: 'checkbox', checked: f.outstanding });
  const overdue = h('input', { type: 'checkbox', checked: f.overdue });
  const bar = h('form', { class: 'fee-bar' }, field(t('fees.term'), term), field(t('fees.kindLabel'), kind), field(t('fees.statusLabel'), status), field(t('fees.searchNumber'), q),
    h('label', { class: 'fee-check' }, outstanding, t('fees.onlyOutstanding')), h('label', { class: 'fee-check' }, overdue, t('fees.onlyOverdue')),
    h('button', { type: 'submit', class: 'btn btn--outline' }, t('fees.filter')));
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    go({ termId: term.value, kind: kind.value, status: status.value, q: q.value.trim(), outstanding: outstanding.checked, overdue: overdue.checked, offset: 0 });
  });
  const tools = h('div', { class: 'fee-actions' });
  await addImportButton({ type: 'fee-invoices', place: (b) => tools.append(b) });
  const rows = data.items.map((i) => [i.number, i.student ? `${i.student.studentId} · ${i.student.name}` : '-', t(`fees.kind.${i.kind}`), day(i.dueOn),
    h('span', { class: 'fee-num' }, amount(i.chargedSatang, i.currency)), h('span', { class: 'fee-num' }, amount(i.outstandingSatang, i.currency)),
    h('span', { class: 'fee-badges' }, invoiceBadge(i), overdueText(i.overdue))]);
  box.replaceChildren(bar, tools,
    rows.length ? table('fee', [t('fees.number'), t('fees.student'), t('fees.kindLabel'), t('fees.due'), t('fees.total'), t('fees.outstanding'), t('fees.statusLabel')], rows) : h('p', { class: 'empty' }, t('fees.noInvoices')),
    pager(f.offset, PAGE, data.total, (offset) => go({ offset })));
}

async function reportView(box, opts, filters = {}) {
  const f = { termId: '', unitId: '', ...filters };
  const qs = new URLSearchParams();
  if (f.termId) qs.set('termId', f.termId);
  if (f.unitId) qs.set('unitId', f.unitId);
  const data = await api(`/fees/office/report?${qs}`);
  const term = h('select', {}, h('option', { value: '' }, t('fees.allTerms')), ...opts.terms.map((g) => h('option', { value: g.id, selected: g.id === f.termId }, termTitle({ termId: g.id, year: g.year, term: g.code }))));
  const unit = h('select', {}, h('option', { value: '' }, t('fees.allUnits')), ...opts.units.map((u) => h('option', { value: u.id, selected: u.id === f.unitId }, pick(u.name) || u.id)));
  const bar = h('form', { class: 'fee-bar' }, field(t('fees.term'), term), field(t('fees.unit'), unit), h('button', { type: 'submit', class: 'btn btn--outline' }, t('fees.filter')));
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    reportView(box, opts, { termId: term.value, unitId: unit.value }).catch((err) => say(feeError(err)));
  });
  const c = data.counts;
  box.replaceChildren(bar, h('div', { class: 'fee-panel' },
    sumRows([[t('fees.total'), c.chargedSatang], [t('fees.paid'), c.paidSatang], [t('fees.scholarship'), c.creditSatang], [t('fees.outstanding'), c.outstandingSatang, true]], data.currency),
    h('p', { class: 'fee-hint' }, t('fees.countsLine', { invoices: String(c.invoices), overdue: String(c.overdue), pending: String(c.pendingPayments) }))));
}

start(async () => {
  const { me } = await boot({ page: 'fees-office', titleKey: 'fees.officeTitle' });
  const s = (me && me.fees) || {};
  const opts = s.office ? await api('/fees/office/options') : null;
  const params = new URLSearchParams(location.search);
  const caseId = params.get('case');
  const invoiceNo = (params.get('invoice') || '').slice(0, 40);
  const receiptNo = (params.get('receipt') || '').slice(0, 40);
  if (caseId && location.hash !== '#payments') history.replaceState(null, '', `/fees-office?case=${encodeURIComponent(caseId)}#payments`);
  else if (!caseId && invoiceNo && location.hash !== '#invoices') history.replaceState(null, '', `/fees-office?invoice=${encodeURIComponent(invoiceNo)}#invoices`);
  else if (!caseId && !invoiceNo && receiptNo && location.hash !== '#receipts') history.replaceState(null, '', `/fees-office?receipt=${encodeURIComponent(receiptNo)}#receipts`);
  const show = setUpTabs(P, 'fees-office', [s.office ? 'students' : '', s.office ? 'payments' : '', s.office ? 'invoices' : '', s.office ? 'receipts' : '', s.manage ? 'setup' : '', s.office ? 'report' : '', s.root ? 'settings' : ''], {
    students: (box) => studentsView(box, opts),
    payments: (box) => paymentsView(box, opts, { say }),
    invoices: (box) => invoicesView(box, opts, invoiceNo ? { q: invoiceNo } : {}),
    receipts: (box) => receiptsView(box, opts, { say, filters: receiptNo ? { q: receiptNo } : {} }),
    setup: (box) => setupView(box, opts, { say }),
    report: (box) => reportView(box, opts),
    settings: (box) => settingsView(box, opts, { say }),
  });
  await show();
  window.addEventListener('hashchange', show);
});
