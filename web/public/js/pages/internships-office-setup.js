import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick, langLabel } from '../core/i18n.js';
import { withProof } from '../components/proof-dialog.js';
import { showRefusal } from '../core/field-errors.js';
import { enc, PAGE, inError, companyInputs, field, btn, pager, span, facts, nameOf, placeText } from './internships-common.js';
import { cardTable } from '../components/table-cards.js';

const KINDS = ['internship', 'coop'];
const NEXT = { draft: ['draft', 'open'], open: ['open', 'closed'], closed: ['closed'] };

function input(type, value = '', extra = {}) {
  return h('input', { type, value: value === null || value === undefined ? '' : String(value), ...extra });
}

function companyForm(c, done, say) {
  const a = c.address || {};
  const k = c.contact || {};
  const idemKey = crypto.randomUUID();
  const f = {
    nameEn: input('text', (c.name || {}).en, { maxlength: '160', required: true }), nameTh: input('text', (c.name || {}).th, { maxlength: '160' }),
    registrationNo: input('text', c.registrationNo, { maxlength: '40' }), country: input('text', c.country, { maxlength: '2', required: true }),
    region: input('text', a.region, { maxlength: '120' }), city: input('text', a.city, { maxlength: '120', required: true }), postalCode: input('text', a.postalCode, { maxlength: '20' }),
    line1: input('text', a.line1, { maxlength: '120' }), line2: input('text', a.line2, { maxlength: '120' }), website: input('url', c.website, { maxlength: '300', placeholder: 'https://' }),
    contactName: input('text', k.name, { maxlength: '120' }), contactEmail: input('email', k.email, { maxlength: '120' }), contactPhone: input('tel', k.phone, { maxlength: '20', placeholder: '+66…' }),
  };
  const status = h('select', {}, ...['active', 'inactive'].map((s) => h('option', { value: s, selected: (c.status || 'active') === s }, t(`internships.companyStatus.${s}`))));
  const error = h('p', { class: 'in-warn', role: 'alert', hidden: true });
  const form = h('form', { class: 'in-form' }, h('div', { class: 'in-grid-fields' },
    field(langLabel(t('internships.f.name'), 'en', { need: 'required' }), f.nameEn), field(langLabel(t('internships.f.name'), 'th'), f.nameTh), field(t('internships.f.registrationNo'), f.registrationNo),
    field(t('internships.f.country'), f.country, t('internships.f.countryHint')), field(t('internships.f.region'), f.region), field(t('internships.f.city'), f.city),
    field(t('internships.f.postalCode'), f.postalCode), field(t('internships.f.line1'), f.line1), field(t('internships.f.line2'), f.line2), field(t('internships.f.website'), f.website),
    field(t('internships.f.contactName'), f.contactName), field(t('internships.f.contactEmail'), f.contactEmail), field(t('internships.f.contactPhone'), f.contactPhone, t('internships.f.phoneHint')),
    field(t('internships.statusLabel'), status)), error, h('div', { class: 'in-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('internships.save'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const country = f.country.value.trim().toUpperCase();
    const body = {
      name: { en: f.nameEn.value, th: f.nameTh.value }, registrationNo: f.registrationNo.value, country,
      address: { country, region: f.region.value, city: f.city.value, postalCode: f.postalCode.value, line1: f.line1.value, line2: f.line2.value },
      website: f.website.value.trim() || null, contact: { name: f.contactName.value, email: f.contactEmail.value, phone: f.contactPhone.value }, status: status.value,
    };
    try {
      if (c.id) await api(`/internships/office/companies/${enc(c.id)}`, { method: 'PUT', body: { ...body, version: c.version } });
      else await api('/internships/office/companies', { method: 'POST', body: { ...body, idemKey } });
      say(t('internships.saved'));
      await done();
    } catch (err) {
      showRefusal({ inputs: { ...companyInputs(f), status }, err, box: error, text: inError });
    }
  });
  return form;
}

export async function companiesView(box, say, f = { offset: 0, q: '' }) {
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(f.offset) });
  if (f.q) qs.set('q', f.q);
  const data = await api(`/internships/office/companies?${qs}`);
  const reload = () => companiesView(box, say, f).catch((err) => say(inError(err)));
  const editor = h('div', { class: 'in-panel', hidden: true });
  const open = (c) => {
    editor.hidden = false;
    editor.replaceChildren(h('h2', { class: 'in-subtitle' }, c.id ? nameOf(c) : t('internships.newCompany')), companyForm(c, reload, say));
  };
  const q = input('search', f.q, { maxlength: '60' });
  const bar = h('form', { class: 'in-bar', role: 'search' }, field(t('internships.search'), q), h('button', { type: 'submit', class: 'btn btn--outline' }, t('internships.filter')),
    btn(t('internships.newCompany'), async () => open({}), 'btn--outline'));
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    companiesView(box, say, { offset: 0, q: q.value.trim() }).catch((err) => say(inError(err)));
  });
  const list = h('ul', { class: 'in-list' }, ...data.items.map((c) => {
    const b = h('button', { type: 'button', class: 'in-result' }, h('span', { class: 'in-result__name' }, nameOf(c)),
      h('span', { class: 'in-hint' }, [placeText(c), c.registrationNo, t(`internships.companyStatus.${c.status}`)].filter(Boolean).join(' · ')));
    b.addEventListener('click', () => open(c));
    return h('li', {}, b);
  }));
  box.replaceChildren(bar, h('p', { class: 'in-hint' }, t('internships.companiesNote')), data.items.length ? list : h('p', { class: 'empty' }, t('internships.noCompanies')),
    pager(f.offset, data.total, (offset) => companiesView(box, say, { ...f, offset }).catch((err) => say(inError(err)))), editor);
}

async function placementForm(p, units, done, say) {
  const idemKey = crypto.randomUUID();
  const companies = await api('/internships/office/companies?status=active&limit=200');
  const locked = Boolean(p.id) && p.status !== 'draft';
  const unit = h('select', { disabled: locked }, ...units.map((u) => h('option', { value: u.id, selected: u.id === p.unitId }, u.name)));
  const company = h('select', { disabled: locked }, ...companies.items.map((c) => h('option', { value: c.id, selected: c.id === p.companyId }, nameOf(c))));
  const term = input('text', p.termId, { maxlength: '40', required: true, readonly: locked });
  const kind = h('select', { disabled: locked }, ...KINDS.map((k) => h('option', { value: k, selected: k === p.kind }, t(`internships.kind.${k}`))));
  const titleEn = input('text', (p.title || {}).en, { maxlength: '160', required: true });
  const titleTh = input('text', (p.title || {}).th, { maxlength: '160' });
  const descEn = h('textarea', { rows: '3', maxlength: '4000' });
  descEn.value = (p.description || {}).en || '';
  const descTh = h('textarea', { rows: '3', maxlength: '4000' });
  descTh.value = (p.description || {}).th || '';
  const seats = input('number', p.seats || 1, { min: '1', max: '500', step: '1', inputmode: 'numeric' });
  const dates = Object.fromEntries(['fromDate', 'toDate', 'applyFrom', 'applyTo'].map((k) => [k, input('date', p[k], { required: true, readonly: locked && (k === 'fromDate' || k === 'toDate') })]));
  const eligible = h('select', { multiple: true, size: '4' }, ...units.map((u) => h('option', { value: u.id, selected: (p.unitIds || []).includes(u.id) }, u.name)));
  const status = h('select', {}, ...(p.id ? NEXT[p.status] : ['draft', 'open']).map((s) => h('option', { value: s, selected: s === (p.status || 'draft') }, t(`internships.placementStatus.${s}`))));
  const error = h('p', { class: 'in-warn', role: 'alert', hidden: true });
  const form = h('form', { class: 'in-form' }, h('div', { class: 'in-grid-fields' },
    field(t('internships.unit'), unit), field(t('internships.company'), company), field(t('internships.term'), term), field(t('internships.kindLabel'), kind),
    field(langLabel(t('internships.f.title'), 'en', { need: 'required' }), titleEn), field(langLabel(t('internships.f.title'), 'th'), titleTh), field(t('internships.seats'), seats),
    field(t('internships.fromDate'), dates.fromDate), field(t('internships.toDate'), dates.toDate), field(t('internships.applyFrom'), dates.applyFrom), field(t('internships.applyTo'), dates.applyTo),
    field(t('internships.eligibleUnits'), eligible, t('internships.eligibleHint')), field(t('internships.statusLabel'), status)),
  field(langLabel(t('internships.f.desc'), 'en'), descEn), field(langLabel(t('internships.f.desc'), 'th'), descTh), error,
  h('div', { class: 'in-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('internships.save'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const body = {
      unitId: unit.value, companyId: company.value, termId: term.value.trim(), kind: kind.value, title: { en: titleEn.value, th: titleTh.value }, description: { en: descEn.value, th: descTh.value },
      seats: Number(seats.value), fromDate: dates.fromDate.value, toDate: dates.toDate.value, applyFrom: dates.applyFrom.value, applyTo: dates.applyTo.value,
      unitIds: [...eligible.selectedOptions].map((o) => o.value), status: status.value,
    };
    try {
      if (p.id) await api(`/internships/office/placements/${enc(p.id)}`, { method: 'PUT', body: { ...body, version: p.version } });
      else await api('/internships/office/placements', { method: 'POST', body: { ...body, idemKey } });
      say(t('internships.saved'));
      await done();
    } catch (err) {
      showRefusal({ inputs: { unitId: unit, companyId: company, termId: term, kind, 'title.en': titleEn, 'title.th': titleTh, 'description.en': descEn, 'description.th': descTh, seats, ...dates, unitIds: eligible, status }, err, box: error, text: inError });
    }
  });
  return form;
}

export async function placementsView(box, say, f = { offset: 0, status: '', q: '' }) {
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(f.offset) });
  if (f.status) qs.set('status', f.status);
  if (f.q) qs.set('q', f.q);
  const data = await api(`/internships/office/placements?${qs}`);
  const units = (data.units || []).map((u) => ({ id: u.id, name: pick(u.name) || u.id }));
  const reload = () => placementsView(box, say, f).catch((err) => say(inError(err)));
  const editor = h('div', { class: 'in-panel', hidden: true });
  const open = async (p) => {
    editor.hidden = false;
    editor.replaceChildren(h('h2', { class: 'in-subtitle' }, p.id ? pick(p.title) : t('internships.newPlacement')), await placementForm(p, units, reload, say));
  };
  const status = h('select', {}, h('option', { value: '' }, t('internships.allStatuses')), ...['draft', 'open', 'closed'].map((s) => h('option', { value: s, selected: s === f.status }, t(`internships.placementStatus.${s}`))));
  const q = input('search', f.q, { maxlength: '60' });
  const bar = h('form', { class: 'in-bar', role: 'search' }, field(t('internships.statusLabel'), status), field(t('internships.search'), q),
    h('button', { type: 'submit', class: 'btn btn--outline' }, t('internships.filter')), btn(t('internships.newPlacement'), () => open({}), 'btn--outline', say));
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    placementsView(box, say, { offset: 0, status: status.value, q: q.value.trim() }).catch((err) => say(inError(err)));
  });
  const list = h('ul', { class: 'in-list' }, ...data.items.map((p) => {
    const b = h('button', { type: 'button', class: 'in-result' }, h('span', { class: 'in-result__name' }, pick(p.title)),
      h('span', { class: 'in-hint' }, [nameOf(p.company), p.termId, span(p.fromDate, p.toDate)].join(' · ')),
      h('span', { class: 'in-hint' }, `${t(`internships.placementStatus.${p.status}`)} · ${t('internships.seatsTaken', { taken: p.taken, seats: p.seats })}`));
    b.addEventListener('click', () => open(p).catch((err) => say(inError(err))));
    return h('li', {}, b);
  }));
  box.replaceChildren(bar, data.items.length ? list : h('p', { class: 'empty' }, t('internships.noPlacements')),
    pager(f.offset, data.total, (offset) => placementsView(box, say, { ...f, offset }).catch((err) => say(inError(err)))), editor);
}

export async function reportView(box) {
  const data = await api('/internships/office/report');
  const name = (r) => (r.unit ? pick(r.unit) : r.unitId);
  box.replaceChildren(h('h2', { class: 'in-subtitle' }, t('internships.reportTitle')), data.rows.length ? h('div', { class: 'table-scroll in-scroll', tabindex: '0' }, cardTable(h('table', { class: 'data-table in-table' },
    h('thead', {}, h('tr', {}, ...[t('internships.unit'), t('internships.statusLabel'), t('internships.resultLabel'), t('internships.count')].map((c) => h('th', { scope: 'col' }, c)))),
    h('tbody', {}, ...data.rows.map((r) => h('tr', {}, h('td', {}, name(r)), h('td', {}, t(`internships.status.${r.status}`)), h('td', {}, r.result ? t(`internships.result.${r.result}`) : '-'), h('td', {}, String(r.count))))))))
    : h('p', { class: 'empty' }, t('internships.noReport')));
}

export async function settingsView(box, say) {
  const data = await api('/internships/settings');
  const s = data.settings;
  const ints = { passPercent: [0, 100], logHoursMax: [1, 80], logEditDays: [0, 30], linkDays: [1, 90], evaluateFromDays: [0, 60] };
  const inputs = Object.fromEntries(Object.entries(ints).map(([k, [min, max]]) => [k, input('number', s[k], { min: String(min), max: String(max), step: '1', inputmode: 'numeric' })]));
  const logs = h('input', { type: 'checkbox', checked: s.logs });
  const advisorStep = h('input', { type: 'checkbox', checked: s.advisorStep });
  const rows = h('ol', { class: 'in-weeks' });
  const addRow = (c = { key: '', name: { en: '', th: '' }, max: 5 }) => {
    const key = input('text', c.key, { maxlength: '30', pattern: '[a-z][a-z0-9_]{1,29}' });
    const en = input('text', c.name.en, { maxlength: '80' });
    const th = input('text', c.name.th, { maxlength: '80' });
    const max = input('number', c.max, { min: '1', max: '10', step: '1', inputmode: 'numeric' });
    const li = h('li', { class: 'in-card' }, h('div', { class: 'in-grid-fields' }, field(t('internships.criterionKey'), key), field(langLabel(t('internships.f.name'), 'en', { need: 'required' }), en), field(langLabel(t('internships.f.name'), 'th'), th), field(t('internships.criterionMax'), max)));
    li.read = () => ({ key: key.value.trim(), name: { en: en.value, th: th.value }, max: Number(max.value) });
    li.append(h('div', { class: 'in-actions' }, btn(t('internships.remove'), async () => li.remove())));
    rows.append(li);
  };
  s.criteria.forEach(addRow);
  const error = h('p', { class: 'in-warn', role: 'alert', hidden: true });
  const form = h('form', { method: 'post', class: 'in-form' },
    h('div', { class: 'in-grid-fields' }, ...Object.keys(ints).map((k) => field(t(`internships.setting.${k}`), inputs[k]))),
    h('label', { class: 'in-check' }, logs, h('span', {}, t('internships.setting.logs'))), h('label', { class: 'in-check' }, advisorStep, h('span', {}, t('internships.setting.advisorStep'))),
    h('h2', { class: 'in-subtitle' }, t('internships.criteriaTitle')), h('p', { class: 'in-hint' }, t('internships.criteriaNote')), rows,
    h('div', { class: 'in-actions' }, btn(t('internships.addCriterion'), async () => addRow())), error,
    h('div', { class: 'in-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('internships.save'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const body = { ...Object.fromEntries(Object.keys(ints).map((k) => [k, Number(inputs[k].value)])), logs: logs.checked, advisorStep: advisorStep.checked, criteria: [...rows.children].map((li) => li.read()) };
    try {
      await withProof((proof) => api('/internships/settings', { method: 'POST', body: { ...body, ...proof } }));
      say(t('internships.saved'));
    } catch (err) {
      error.textContent = inError(err);
      error.hidden = false;
    }
  });
  box.replaceChildren(facts([[t('internships.settingsScope'), t('internships.settingsNote')]]), form);
}
