import { api } from '../core/api.js';
import { h, icon } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import * as money from '../core/money.js';
import { table } from './office-tabs.js';
import { enc, schError, amountText, dayText, field } from './scholarships-apply.js';
import { pager as pagerBar } from '../components/pager.js';

const PAGE = 50;
const STATUSES = ['draft', 'open', 'closed', 'announced', 'cancelled'];

function check(label, input) {
  return h('label', { class: 'sch-check' }, input, label);
}

function committeePicker(unitSelect, chosen) {
  const list = h('ul', { class: 'sch-chips' });
  const found = h('ul', { class: 'sch-chips' });
  const q = h('input', { type: 'search', maxlength: '60', autocomplete: 'off' });
  const draw = () => {
    list.replaceChildren(...chosen.map((m) => {
      const x = h('button', { type: 'button', class: 'btn btn--ghost btn--sm', 'aria-label': t('scholarships.removeMember', { name: m.name }) }, icon('x'));
      x.addEventListener('click', () => {
        chosen.splice(chosen.indexOf(m), 1);
        draw();
      });
      return h('li', { class: 'sch-chip' }, m.name || m.id, x);
    }));
    if (!chosen.length) list.append(h('li', { class: 'sch-hint' }, t('scholarships.noMembers')));
  };
  const look = async () => {
    if (!unitSelect.value) return;
    const data = await api(`/scholarships/office/reviewers?unitId=${enc(unitSelect.value)}&q=${enc(q.value.trim())}`);
    found.replaceChildren(...data.items.filter((u) => !chosen.some((c) => c.id === u.id)).map((u) => {
      const b = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('scholarships.addMember', { name: u.name }));
      b.addEventListener('click', () => {
        if (chosen.length < 20) chosen.push(u);
        draw();
        look().catch(() => {});
      });
      return h('li', {}, b);
    }));
  };
  q.addEventListener('input', () => look().catch(() => {}));
  unitSelect.addEventListener('change', () => look().catch(() => {}));
  draw();
  look().catch(() => {});
  return h('fieldset', { class: 'sch-fieldset' }, h('legend', {}, t('scholarships.committee')), h('p', { class: 'sch-hint' }, t('scholarships.committeeHint')), list, field(t('scholarships.findMember'), q), found);
}

function documentsEditor(docs) {
  const box = h('div', { class: 'sch-docs' });
  const draw = () => {
    box.replaceChildren(...docs.map((d, i) => {
      const key = h('input', { type: 'text', maxlength: '30', value: d.key, pattern: '[a-z][a-z0-9_]{1,29}' });
      const en = h('input', { type: 'text', maxlength: '120', value: (d.name && d.name.en) || '' });
      const th = h('input', { type: 'text', maxlength: '120', value: (d.name && d.name.th) || '' });
      const required = h('input', { type: 'checkbox', checked: d.required });
      key.addEventListener('input', () => { d.key = key.value.trim(); });
      en.addEventListener('input', () => { d.name.en = en.value; });
      th.addEventListener('input', () => { d.name.th = th.value; });
      required.addEventListener('change', () => { d.required = required.checked; });
      const remove = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('scholarships.removeDocument'));
      remove.addEventListener('click', () => {
        docs.splice(i, 1);
        draw();
      });
      return h('div', { class: 'sch-grid-fields' }, field(t('scholarships.docKey'), key), field(t('scholarships.nameEn'), en), field(t('scholarships.nameTh'), th), check(t('scholarships.required'), required), remove);
    }));
    if (docs.length < 10) {
      const add = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('scholarships.addDocument'));
      add.addEventListener('click', () => {
        docs.push({ key: `doc_${docs.length + 1}`, name: { en: '', th: '' }, required: true });
        draw();
      });
      box.append(add);
    }
  };
  draw();
  return h('fieldset', { class: 'sch-fieldset' }, h('legend', {}, t('scholarships.documents')), box);
}

function editor(box, data, c, back, say) {
  const idemKey = crypto.randomUUID();
  const units = h('select', { required: true, disabled: Boolean(c) }, ...data.units.map((u) => h('option', { value: u.id, selected: c ? c.unitId === u.id : false }, pick(u.name) || u.id)));
  const code = h('input', { type: 'text', maxlength: '20', required: true, value: c ? c.code : '', autocapitalize: 'characters' });
  const nameEn = h('input', { type: 'text', maxlength: '160', value: c ? c.name.en || '' : '' });
  const nameTh = h('input', { type: 'text', maxlength: '160', value: c ? c.name.th || '' : '' });
  const descEn = h('textarea', { maxlength: '4000', rows: '4' });
  const descTh = h('textarea', { maxlength: '4000', rows: '4' });
  descEn.value = c ? c.description.en || '' : '';
  descTh.value = c ? c.description.th || '' : '';
  const sponsor = h('input', { type: 'text', maxlength: '160', value: c ? c.sponsor : '' });
  const kind = h('select', {}, ...['grant', 'tuition', 'other'].map((k) => h('option', { value: k, selected: c ? c.kind === k : k === 'grant' }, t(`scholarships.kind.${k}`))));
  const amount = h('input', { type: 'text', inputmode: 'decimal', maxlength: '20', value: c ? money.plain(c.amountSatang) : '', required: true });
  const awards = h('input', { type: 'number', min: '1', max: '10000', step: '1', value: c ? String(c.awards) : '1' });
  const opensOn = h('input', { type: 'date', value: c ? c.opensOn : '' });
  const closesOn = h('input', { type: 'date', value: c ? c.closesOn : '' });
  const term = h('select', {}, h('option', { value: '' }, t('scholarships.noTerm')), ...data.terms.map((x) => h('option', { value: x.id, selected: c ? c.termId === x.id : false }, pick(x.name) || x.id)));
  const e = c ? c.eligibility : { unitIds: [], admitYears: [], minGpax: null, showGpax: false };
  const eligUnits = h('select', { multiple: true, size: '4' }, ...data.units.map((u) => h('option', { value: u.id, selected: e.unitIds.includes(u.id) }, pick(u.name) || u.id)));
  const years = h('input', { type: 'text', maxlength: '120', value: e.admitYears.join(', '), inputmode: 'numeric' });
  const gpax = h('input', { type: 'text', inputmode: 'decimal', maxlength: '4', value: e.minGpax === null ? '' : String(e.minGpax) });
  const showGpax = h('input', { type: 'checkbox', checked: e.showGpax });
  const advisorStep = h('input', { type: 'checkbox', checked: c ? c.advisorStep : false });
  const minReviews = h('input', { type: 'number', min: '1', max: '20', step: '1', value: String(c ? c.minReviews : data.minReviews) });
  const docs = c ? c.documents.map((d) => ({ key: d.key, name: { en: d.name.en || '', th: d.name.th || '' }, required: d.required })) : [];
  const chosen = c ? c.committeeIds.map((id) => ({ id, name: (c.committee || {})[id] || id })) : [];
  const error = h('p', { class: 'sch-warn', role: 'alert', hidden: true });
  const save = h('button', { type: 'submit', class: 'btn btn--primary' }, t('scholarships.save'));
  const cancel = h('button', { type: 'button', class: 'btn btn--outline' }, t('scholarships.back'));
  cancel.addEventListener('click', back);
  const form = h('form', { class: 'sch-form', novalidate: true },
    h('h2', { class: 'sch-title' }, c ? t('scholarships.editCall', { code: c.code }) : t('scholarships.newCall')),
    h('div', { class: 'sch-grid-fields' }, field(t('scholarships.unit'), units), field(t('scholarships.code'), code), field(t('scholarships.kindLabel'), kind)),
    h('div', { class: 'sch-grid-fields' }, field(t('scholarships.nameEn'), nameEn), field(t('scholarships.nameTh'), nameTh), field(t('scholarships.sponsor'), sponsor)),
    h('div', { class: 'sch-grid-fields' }, field(t('scholarships.descEn'), descEn), field(t('scholarships.descTh'), descTh)),
    h('div', { class: 'sch-grid-fields' }, field(t('scholarships.amountIn', { currency: c ? c.currency : data.currency }), amount), field(t('scholarships.awards'), awards), field(t('scholarships.term'), term)),
    h('div', { class: 'sch-grid-fields' }, field(t('scholarships.opensOn'), opensOn), field(t('scholarships.closesOn'), closesOn)),
    h('fieldset', { class: 'sch-fieldset' }, h('legend', {}, t('scholarships.eligibility')),
      h('div', { class: 'sch-grid-fields' }, field(t('scholarships.eligUnits'), eligUnits, t('scholarships.eligUnitsHint')), field(t('scholarships.eligYears'), years, t('scholarships.eligYearsHint')),
        data.gpax ? field(t('scholarships.minGpax'), gpax, t('scholarships.minGpaxHint')) : null),
      check(t('scholarships.showGpax'), showGpax)),
    documentsEditor(docs),
    data.files ? null : h('p', { class: 'sch-hint' }, t('scholarships.noFilesHint')),
    committeePicker(units, chosen),
    h('div', { class: 'sch-grid-fields' }, field(t('scholarships.minReviews'), minReviews)),
    check(t('scholarships.advisorStep'), advisorStep),
    error,
    h('div', { class: 'sch-actions' }, save, cancel));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const satang = money.parse(amount.value);
    if (satang === null || satang <= 0) {
      error.textContent = t('scholarships.badAmount');
      error.hidden = false;
      return;
    }
    const gp = gpax.value.trim();
    const body = {
      code: code.value.trim().toUpperCase(), name: { en: nameEn.value, th: nameTh.value }, description: { en: descEn.value, th: descTh.value }, sponsor: sponsor.value, kind: kind.value,
      amountSatang: satang, awards: Number.parseInt(awards.value, 10), opensOn: opensOn.value, closesOn: closesOn.value, termId: term.value || null,
      eligibility: {
        unitIds: [...eligUnits.selectedOptions].map((o) => o.value),
        admitYears: years.value.split(/[\s,]+/).filter(Boolean).map((y) => Number.parseInt(y, 10)),
        ...(data.gpax && gp ? { minGpax: gp } : {}),
        showGpax: showGpax.checked,
      },
      documents: docs, committeeIds: chosen.map((m) => m.id), minReviews: Number.parseInt(minReviews.value, 10), advisorStep: advisorStep.checked,
    };
    if (c && c.eligibility.minGpax !== null && !data.gpax) body.eligibility.minGpax = c.eligibility.minGpax;
    save.setAttribute('aria-busy', 'true');
    try {
      if (c) await api(`/scholarships/office/calls/${enc(c.id)}`, { method: 'PUT', body: { version: c.version, ...body } });
      else await api('/scholarships/office/calls', { method: 'POST', body: { ...body, unitId: units.value, idemKey } });
      say(t('scholarships.saved'));
      await back();
    } catch (err) {
      error.textContent = schError(err);
      error.hidden = false;
    } finally {
      save.removeAttribute('aria-busy');
    }
  });
  box.replaceChildren(form);
}

function callActions(c, reload, say, openApps) {
  const out = [];
  const act = (label, path, kind = 'btn--outline') => {
    const b = h('button', { type: 'button', class: `btn ${kind} btn--sm` }, label);
    b.addEventListener('click', async () => {
      b.setAttribute('aria-busy', 'true');
      try {
        await api(`/scholarships/office/calls/${enc(c.id)}/${path}`, { method: 'POST', body: { version: c.version } });
        await reload();
      } catch (err) {
        say(schError(err));
      } finally {
        b.removeAttribute('aria-busy');
      }
    });
    out.push(b);
  };
  if (c.status === 'draft') act(t('scholarships.publish'), 'publish', 'btn--primary');
  if (['open', 'closed'].includes(c.status)) act(t('scholarships.announce'), 'announce');
  if (c.status !== 'cancelled' && c.status !== 'announced') act(t('scholarships.cancelCall'), 'cancel');
  if (c.status !== 'draft') {
    const view = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('scholarships.applications'));
    view.addEventListener('click', () => openApps(c.id));
    out.push(view);
  }
  return out;
}

export async function callsView(box, { say, openApps }, filters = { status: '', q: '', offset: 0 }) {
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(filters.offset) });
  if (filters.status) qs.set('status', filters.status);
  if (filters.q) qs.set('q', filters.q);
  const data = await api(`/scholarships/office/calls?${qs}`);
  const reload = () => callsView(box, { say, openApps }, filters);
  const status = h('select', {}, h('option', { value: '' }, t('scholarships.allStatuses')), ...STATUSES.map((s) => h('option', { value: s, selected: s === filters.status }, t(`scholarships.callStatus.${s}`))));
  const q = h('input', { type: 'search', maxlength: '60', value: filters.q });
  const bar = h('form', { class: 'sch-bar' }, field(t('scholarships.statusLabel'), status), field(t('scholarships.search'), q), h('button', { type: 'submit', class: 'btn btn--primary' }, t('scholarships.filter')));
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    callsView(box, { say, openApps }, { status: status.value, q: q.value.trim(), offset: 0 }).catch((err) => say(schError(err)));
  });
  const add = h('button', { type: 'button', class: 'btn btn--primary' }, t('scholarships.newCall'));
  add.addEventListener('click', () => editor(box, data, null, reload, say));
  const rows = data.items.map((c) => {
    const edit = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('scholarships.edit'));
    edit.addEventListener('click', () => editor(box, data, c, reload, say));
    return [
      c.code, pick(c.name), h('span', {}, h('span', { class: `status-tag sch-status sch-status--${c.status}` }, t(`scholarships.callStatus.${c.status}`))), amountText(c.amountSatang, c.currency), String(c.awards),
      `${dayText(c.opensOn)} – ${dayText(c.closesOn)}`, h('div', { class: 'sch-actions' }, ['announced', 'cancelled'].includes(c.status) ? null : edit, ...callActions(c, reload, say, openApps)),
    ];
  });
  const pages = pagerBar({ offset: filters.offset, size: PAGE, total: data.total, go: (offset) => callsView(box, { say, openApps }, { ...filters, offset }), keys: { prev: 'scholarships.prev', next: 'scholarships.next', of: 'scholarships.pageOf' } });
  box.replaceChildren(
    h('div', { class: 'sch-actions' }, add),
    bar,
    data.items.length ? table('scho', [t('scholarships.code'), t('scholarships.name'), t('scholarships.statusLabel'), t('scholarships.amount'), t('scholarships.awards'), t('scholarships.dates'), ''], rows)
      : h('p', { class: 'empty' }, t('scholarships.noCalls')),
    pages,
  );
}
