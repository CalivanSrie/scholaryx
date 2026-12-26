import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import * as money from '../core/money.js';
import { withProof } from '../components/proof-dialog.js';
import { addImportButton } from '../components/import-panel.js';
import { field, table } from './office-tabs.js';
import { feeError, formRunner, amount, day, when, termTitle, statusBadge, busyButton, pager, enc } from './fees-invoice.js';
import { warnBox, submitRow, opener } from './fees-office-payments.js';

const PAGE = 50;
const KINDS = ['tuition', 'registration', 'graduation', 'document', 'other'];
const STUDY = ['GD', 'SU', 'AU'];
const CHANNELS = ['cash', 'bank_transfer', 'promptpay', 'cheque'];
const PP_KINDS = ['phone', 'tax_id', 'ewallet'];

const unitName = (opts, id) => {
  const u = opts.units.find((x) => x.id === id) || opts.manageUnits.find((x) => x.id === id);
  return u ? pick(u.name) || u.id : id || '-';
};
const termName = (opts, id) => {
  const g = opts.terms.find((x) => x.id === id);
  return g ? termTitle({ termId: g.id, year: g.year, term: g.code }) : id || '-';
};
const termSelect = (opts, value, { any = false } = {}) => h('select', { required: !any },
  ...(any ? [h('option', { value: '' }, t('fees.noTerm'))] : []),
  ...opts.terms.map((g) => h('option', { value: g.id, selected: g.id === value }, termTitle({ termId: g.id, year: g.year, term: g.code }))));
const unitSelect = (units, value) => h('select', { required: true }, ...units.map((u) => h('option', { value: u.id, selected: u.id === value }, pick(u.name) || u.id)));
const check = (label, input) => h('label', { class: 'fee-check' }, input, label);

function itemForm(opts, cur, done) {
  const idemKey = crypto.randomUUID();
  const code = h('input', { type: 'text', maxlength: '20', required: true, value: cur ? cur.code : '', autocomplete: 'off' });
  const en = h('input', { type: 'text', maxlength: '120', required: true, value: cur ? cur.name.en : '' });
  const th = h('input', { type: 'text', maxlength: '120', value: cur ? cur.name.th || '' : '' });
  const kind = h('select', {}, ...KINDS.map((k) => h('option', { value: k, selected: cur ? cur.kind === k : false }, t(`fees.itemKind.${k}`))));
  const price = h('input', { type: 'text', inputmode: 'decimal', maxlength: '16', required: true, value: money.plain(cur ? cur.defaultSatang : 0) });
  const unit = unitSelect(opts.manageUnits, cur ? cur.unitId : '');
  const active = h('input', { type: 'checkbox', checked: cur ? cur.active : true });
  const error = warnBox();
  const form = h('form', { class: 'fee-form fee-inline', novalidate: true },
    h('div', { class: 'fee-fields' }, field(t('fees.code'), code), field(t('fees.nameEn'), en), field(t('fees.nameTh'), th)),
    h('div', { class: 'fee-fields' }, field(t('fees.kindLabel'), kind), field(t('fees.defaultAmount'), price), field(t('fees.unit'), unit), check(t('fees.active'), active)),
    error, submitRow(t('fees.save')));
  const run = formRunner(form, error, { code, 'name.en': en, 'name.th': th, kind, defaultSatang: price, unitId: unit });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    run(async () => {
      const satang = money.parse(price.value);
      if (satang === null) throw Object.assign(new Error('amount'), { code: 'bad_amount', at: 'defaultSatang' });
      const body = { code: code.value.trim(), name: { en: en.value.trim(), th: th.value.trim() }, kind: kind.value, defaultSatang: satang, unitId: unit.value, active: active.checked };
      if (cur) await api(`/fees/office/items/${enc(cur.id)}`, { method: 'PUT', body: { ...body, version: cur.version } });
      else await api('/fees/office/items', { method: 'POST', body: { ...body, idemKey } });
      await done(t('fees.saved'));
    });
  });
  return form;
}

async function itemsBlock(box, opts, say, offset = 0) {
  const data = await api(`/fees/office/items?limit=${PAGE}&offset=${offset}`);
  const editor = h('div', { class: 'fee-inline' });
  const done = async (text) => {
    say(text);
    await itemsBlock(box, opts, say, offset);
  };
  const tools = h('div', { class: 'fee-actions' });
  if (opts.manageUnits.length) tools.append(busyButton(t('fees.newItem'), opener(editor, () => itemForm(opts, null, done)), 'btn--primary'));
  await addImportButton({ type: 'fee-items', place: (b) => tools.append(b), onDone: () => done('') });
  const rows = data.items.map((x) => [x.code, pick(x.name), t(`fees.itemKind.${x.kind}`), h('span', { class: 'fee-num' }, amount(x.defaultSatang, opts.currency)), unitName(opts, x.unitId),
    x.active ? t('fees.yes') : t('fees.no'), x.editable ? busyButton(t('fees.edit'), opener(editor, () => itemForm(opts, x, done))) : '-']);
  box.replaceChildren(h('h3', { class: 'fee-subtitle' }, t('fees.itemsTitle')), tools, editor,
    rows.length ? table('fee', [t('fees.code'), t('fees.name'), t('fees.kindLabel'), t('fees.defaultAmount'), t('fees.unit'), t('fees.active'), ''], rows) : h('p', { class: 'empty' }, t('fees.noItems')),
    pager(offset, PAGE, data.total, (to) => itemsBlock(box, opts, say, to).catch((err) => say(feeError(err)))));
}

function ruleForm(opts, items, cur, done) {
  const idemKey = crypto.randomUUID();
  const term = termSelect(opts, cur ? cur.termId : '');
  const item = h('select', { required: true }, ...items.map((x) => h('option', { value: x.id, selected: cur ? cur.itemId === x.id : false }, `${x.code} · ${pick(x.name)}`)));
  const unit = unitSelect(opts.manageUnits, cur ? cur.unitId : '');
  const per = h('select', {}, ...['term', 'credit'].map((p) => h('option', { value: p, selected: cur ? cur.per === p : false }, t(`fees.per.${p}`))));
  const price = h('input', { type: 'text', inputmode: 'decimal', maxlength: '16', required: true, value: cur ? money.plain(cur.amountSatang) : '' });
  const types = STUDY.map((s) => h('input', { type: 'checkbox', value: s, checked: cur ? cur.studyTypes.includes(s) : s === 'GD' }));
  const years = h('input', { type: 'text', maxlength: '120', value: cur ? cur.admitYears.join(', ') : '', inputmode: 'numeric' });
  const due = h('input', { type: 'date', value: cur && cur.dueOn ? cur.dueOn : '' });
  const active = h('input', { type: 'checkbox', checked: cur ? cur.active : true });
  const error = warnBox();
  const form = h('form', { class: 'fee-form fee-inline', novalidate: true },
    h('div', { class: 'fee-fields' }, field(t('fees.term'), term), field(t('fees.item'), item), field(t('fees.unit'), unit)),
    h('div', { class: 'fee-fields' }, field(t('fees.perLabel'), per), field(t('fees.amount'), price), field(t('fees.admitYears'), years), field(t('fees.due'), due)),
    h('fieldset', { class: 'fee-fieldset' }, h('legend', {}, t('fees.studyTypes')), h('div', { class: 'fee-actions' }, ...types.map((x, i) => check(t(`fees.study.${STUDY[i]}`), x)))),
    check(t('fees.active'), active), h('p', { class: 'fee-hint' }, t('fees.ruleHint')), error, submitRow(t('fees.save')));
  const run = formRunner(form, error, { termId: term, itemId: item, unitId: unit, per, amountSatang: price, studyTypes: form.querySelector('fieldset'), admitYears: years, dueOn: due });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    run(async () => {
      const satang = money.parse(price.value);
      if (satang === null || satang <= 0) throw Object.assign(new Error('amount'), { code: 'bad_amount', at: 'amountSatang' });
      const admitYears = years.value.split(/[\s,]+/).filter(Boolean).map((y) => (/^\d{4}$/.test(y) ? Number(y) : NaN));
      if (admitYears.some((y) => Number.isNaN(y))) throw Object.assign(new Error('years'), { code: 'bad_years', at: 'admitYears' });
      const body = { termId: term.value, itemId: item.value, unitId: unit.value, per: per.value, amountSatang: satang, studyTypes: per.value === 'credit' ? types.filter((x) => x.checked).map((x) => x.value) : [],
        admitYears, dueOn: due.value || null, active: active.checked };
      if (cur) await api(`/fees/office/rules/${enc(cur.id)}`, { method: 'PUT', body: { ...body, version: cur.version } });
      else await api('/fees/office/rules', { method: 'POST', body: { ...body, idemKey } });
      await done(t('fees.saved'));
    });
  });
  return form;
}

async function rulesBlock(box, opts, say, offset = 0) {
  const [data, itemList] = await Promise.all([api(`/fees/office/rules?limit=${PAGE}&offset=${offset}`), api('/fees/office/items?active=true&limit=200')]);
  const items = itemList.items;
  const byId = new Map(items.map((x) => [x.id, x]));
  const editor = h('div', { class: 'fee-inline' });
  const done = async (text) => {
    say(text);
    await rulesBlock(box, opts, say, offset);
  };
  const tools = h('div', { class: 'fee-actions' });
  if (opts.manageUnits.length && items.length && opts.terms.length) tools.append(busyButton(t('fees.newRule'), opener(editor, () => ruleForm(opts, items, null, done)), 'btn--primary'));
  const rows = data.items.map((r) => [termName(opts, r.termId), byId.has(r.itemId) ? byId.get(r.itemId).code : '-', unitName(opts, r.unitId), t(`fees.per.${r.per}`),
    h('span', { class: 'fee-num' }, amount(r.amountSatang, opts.currency)), r.studyTypes.join(', ') || '-', r.admitYears.join(', ') || t('fees.allYears'), day(r.dueOn),
    r.active ? t('fees.yes') : t('fees.no'), busyButton(t('fees.edit'), opener(editor, () => ruleForm(opts, items, r, done)))]);
  box.replaceChildren(h('h3', { class: 'fee-subtitle' }, t('fees.rulesTitle')), tools, editor,
    rows.length ? table('fee', [t('fees.term'), t('fees.item'), t('fees.unit'), t('fees.perLabel'), t('fees.amount'), t('fees.studyTypes'), t('fees.admitYears'), t('fees.due'), t('fees.active'), ''], rows)
      : h('p', { class: 'empty' }, t('fees.noRules')),
    pager(offset, PAGE, data.total, (to) => rulesBlock(box, opts, say, to).catch((err) => say(feeError(err)))));
}

async function diffsBlock(box, run, opts, say, offset = 0) {
  const data = await api(`/fees/office/runs/${enc(run.id)}/diffs?limit=${PAGE}&offset=${offset}`);
  const rows = data.items.map((d) => [d.student ? `${d.student.studentId} · ${d.student.name}` : d.studentId, h('span', { class: 'fee-num' }, amount(d.invoicedSatang, opts.currency)),
    h('span', { class: 'fee-num' }, amount(d.ruleSatang, opts.currency)),
    d.ruleSatang > d.invoicedSatang ? busyButton(t('fees.supplement'), async () => {
      await api(`/fees/office/runs/${enc(run.id)}/diffs/${enc(d.studentId)}/supplement`, { method: 'POST', body: { idemKey: crypto.randomUUID() } });
      say(t('fees.supplemented'));
      await diffsBlock(box, run, opts, say, offset);
    }, 'btn--outline', (err) => say(feeError(err))) : t('fees.lowerAfterBilling')]);
  box.replaceChildren(h('h4', { class: 'fee-subtitle' }, t('fees.diffsTitle', { term: termName(opts, run.termId) })),
    rows.length ? table('fee', [t('fees.student'), t('fees.invoiced'), t('fees.byRules'), ''], rows) : h('p', { class: 'fee-hint' }, t('fees.noDiffs')),
    pager(offset, PAGE, data.total, (to) => diffsBlock(box, run, opts, say, to).catch((err) => say(feeError(err)))));
}

async function runsBlock(box, opts, say) {
  const data = await api('/fees/office/runs?limit=50');
  const detail = h('div', { class: 'fee-inline' });
  const term = termSelect(opts, opts.terms.length ? opts.terms[0].id : '');
  const unit = unitSelect(opts.manageUnits, opts.manageUnits.length ? opts.manageUnits[0].id : '');
  const error = warnBox();
  const form = h('form', { class: 'fee-form', novalidate: true }, h('div', { class: 'fee-fields' }, field(t('fees.term'), term), field(t('fees.unit'), unit)),
    h('p', { class: 'fee-hint' }, t('fees.runHint')), error, submitRow(t('fees.startRun')));
  const run = formRunner(form, error, { termId: term, unitId: unit });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    run(async () => {
      await api('/fees/office/runs', { method: 'POST', body: { termId: term.value, unitId: unit.value } });
      say(t('fees.runStarted'));
      await runsBlock(box, opts, say);
    });
  });
  const rows = data.items.map((r) => [when(r.at), termName(opts, r.termId), unitName(opts, r.unitId), statusBadge('run', r.status), String(r.issued), String(r.skipped), String(r.differing),
    r.differing ? busyButton(t('fees.showDiffs'), () => diffsBlock(detail, r, opts, say)) : '-']);
  box.replaceChildren(h('h3', { class: 'fee-subtitle' }, t('fees.runsTitle')), opts.terms.length && opts.manageUnits.length ? form : '',
    rows.length ? table('fee', [t('fees.startedAt'), t('fees.term'), t('fees.unit'), t('fees.statusLabel'), t('fees.issuedCount'), t('fees.skippedCount'), t('fees.differingCount'), ''], rows)
      : h('p', { class: 'empty' }, t('fees.noRuns')), detail);
}

export async function setupView(box, opts, { say }) {
  const items = h('section', { class: 'fee-panel' });
  const rules = h('section', { class: 'fee-panel' });
  const runs = h('section', { class: 'fee-panel' });
  box.replaceChildren(items, rules, runs);
  await Promise.all([itemsBlock(items, opts, say), rulesBlock(rules, opts, say), runsBlock(runs, opts, say)]);
}

export async function chainCheck(userId) {
  return api(`/fees/office/chain/${enc(userId)}`);
}

export async function settingsView(box, opts, { say }) {
  const [data, itemList] = await Promise.all([api('/fees/settings'), api('/fees/office/items?kind=graduation&limit=200')]);
  const s = data.settings;
  const input = (value, attrs = {}) => h('input', { type: 'text', value: value === null || value === undefined ? '' : String(value), ...attrs });
  const num = (value, min, max) => h('input', { type: 'number', step: '1', min: String(min), max: String(max), value: String(value), inputmode: 'numeric' });
  const box1 = (on) => h('input', { type: 'checkbox', checked: on });
  const f = {
    currency: h('select', {}, ...money.CURRENCIES.map((c) => h('option', { value: c, selected: c === s.currency }, c))),
    taxId: input(s.institution.taxId, { maxlength: '20' }), address: input(s.institution.address, { maxlength: '300' }),
    invoiceNumber: input(s.invoiceNumber, { maxlength: '40' }), receiptNumber: input(s.receiptNumber, { maxlength: '40' }),
    receiptLang: h('select', {}, ...opts.langs.map((l) => h('option', { value: l, selected: l === s.receiptLang }, l.toUpperCase()))),
    dueDays: num(s.dueDays, 1, 180), hold: box1(s.hold.registration), graceDays: num(s.hold.graceDays, 0, 90),
    channels: CHANNELS.map((c) => h('input', { type: 'checkbox', value: c, checked: s.channels.includes(c) })), slips: box1(s.slips),
    ppOn: box1(s.promptPay.enabled), ppKind: h('select', {}, ...PP_KINDS.map((k) => h('option', { value: k, selected: k === s.promptPay.kind }, t(`fees.ppKind.${k}`)))),
    ppId: input(s.promptPay.id, { maxlength: '20', autocomplete: 'off' }), ppName: input(s.promptPay.name, { maxlength: '60' }),
    instOn: box1(s.installments.enabled), maxParts: num(s.installments.maxParts, 2, 6), minPart: input(money.plain(s.installments.minPartSatang), { inputmode: 'decimal', maxlength: '16' }),
    lastDue: num(s.installments.lastDueDays, 30, 365),
    gradItem: h('select', {}, h('option', { value: '' }, t('fees.noGraduationItem')), ...itemList.items.map((x) => h('option', { value: x.id, selected: x.id === s.graduationItemId }, `${x.code} · ${pick(x.name)}`))),
  };
  const error = warnBox();
  const group = (title, ...kids) => h('fieldset', { class: 'fee-fieldset' }, h('legend', {}, title), ...kids);
  const form = h('form', { method: 'post', class: 'fee-form', novalidate: true },
    group(t('fees.setting.money'), h('div', { class: 'fee-fields' }, field(t('fees.setting.currency'), f.currency), field(t('fees.setting.dueDays'), f.dueDays), field(t('fees.setting.graduationItem'), f.gradItem))),
    group(t('fees.setting.institution'), h('div', { class: 'fee-fields' }, field(t('fees.setting.taxId'), f.taxId), field(t('fees.setting.address'), f.address))),
    group(t('fees.setting.numbers'), h('div', { class: 'fee-fields' }, field(t('fees.setting.invoiceNumber'), f.invoiceNumber), field(t('fees.setting.receiptNumber'), f.receiptNumber), field(t('fees.setting.receiptLang'), f.receiptLang)),
      h('p', { class: 'fee-hint' }, t('fees.setting.numberHint'))),
    group(t('fees.setting.hold'), check(t('fees.setting.holdRegistration'), f.hold), h('div', { class: 'fee-fields' }, field(t('fees.setting.graceDays'), f.graceDays))),
    group(t('fees.setting.channels'), h('div', { class: 'fee-actions' }, ...f.channels.map((x, i) => check(t(`fees.channel.${CHANNELS[i]}`), x))), check(t('fees.setting.slips'), f.slips)),
    group(t('fees.setting.promptPay'), check(t('fees.setting.promptPayOn'), f.ppOn), h('div', { class: 'fee-fields' }, field(t('fees.setting.ppKind'), f.ppKind), field(t('fees.setting.ppId'), f.ppId), field(t('fees.setting.ppName'), f.ppName)),
      h('p', { class: 'fee-hint' }, t('fees.setting.promptPayHint'))),
    group(t('fees.setting.installments'), check(t('fees.setting.installmentsOn'), f.instOn),
      h('div', { class: 'fee-fields' }, field(t('fees.setting.maxParts'), f.maxParts), field(t('fees.setting.minPart'), f.minPart), field(t('fees.setting.lastDueDays'), f.lastDue))),
    error, submitRow(t('fees.save')));
  const run = formRunner(form, error, {
    currency: f.currency, 'institution.taxId': f.taxId, 'institution.address': f.address, invoiceNumber: f.invoiceNumber, receiptNumber: f.receiptNumber, receiptLang: f.receiptLang, dueDays: f.dueDays,
    'hold.registration': f.hold, 'hold.graceDays': f.graceDays, channels: f.channels[0].closest('fieldset'), slips: f.slips, 'promptPay.enabled': f.ppOn, 'promptPay.kind': f.ppKind, 'promptPay.id': f.ppId, 'promptPay.name': f.ppName,
    'installments.enabled': f.instOn, 'installments.maxParts': f.maxParts, 'installments.minPartSatang': f.minPart, 'installments.lastDueDays': f.lastDue, graduationItemId: f.gradItem,
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    run(async () => {
      const minPart = money.parse(f.minPart.value);
      if (minPart === null) throw Object.assign(new Error('amount'), { code: 'bad_amount', at: 'installments.minPartSatang' });
      const body = {
        currency: f.currency.value, institution: { taxId: f.taxId.value.trim(), address: f.address.value.trim() }, invoiceNumber: f.invoiceNumber.value.trim(), receiptNumber: f.receiptNumber.value.trim(),
        receiptLang: f.receiptLang.value, dueDays: Number(f.dueDays.value), hold: { registration: f.hold.checked, graceDays: Number(f.graceDays.value) },
        channels: f.channels.filter((x) => x.checked).map((x) => x.value), slips: f.slips.checked,
        promptPay: { enabled: f.ppOn.checked, kind: f.ppKind.value, id: f.ppId.value.trim(), name: f.ppName.value.trim() },
        installments: { enabled: f.instOn.checked, maxParts: Number(f.maxParts.value), minPartSatang: minPart, lastDueDays: Number(f.lastDue.value) },
        graduationItemId: f.gradItem.value || null,
      };
      await withProof((proof) => api('/fees/settings', { method: 'POST', body: { ...body, ...proof } }));
      say(t('fees.saved'));
    });
  });
  box.replaceChildren(h('p', { class: 'fee-hint' }, t('fees.settingsNote')), form);
}
