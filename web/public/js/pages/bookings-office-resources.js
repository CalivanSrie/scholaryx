import { api } from '../core/api.js';
import { h, debounce } from '../core/dom.js';
import { t, pick, langLabel } from '../core/i18n.js';
import { table, field } from './office-tabs.js';
import { enc, bkError, resourceName, pager } from './bookings-calendar.js';

const P = 'bko';
const DAYS = [1, 2, 3, 4, 5, 6, 7];
const RULE_NUMBERS = ['minMinutes', 'maxMinutes', 'maxDays', 'leadDays', 'noticeHours'];

function check(label, input) {
  return h('label', { class: 'bk-check' }, input, label);
}

function managersPicker(unitSelect, chosen) {
  const list = h('ul', { class: 'bk-chips', 'aria-live': 'polite' });
  const found = h('ul', { class: 'bk-found' });
  const q = h('input', { type: 'search', maxlength: '60', autocomplete: 'off' });
  const draw = () => {
    list.replaceChildren(...chosen.map((m) => {
      const remove = h('button', { type: 'button', class: 'btn btn--outline btn--sm', 'aria-label': t('bookings.removeManager', { name: m.name }) }, '×');
      remove.addEventListener('click', () => {
        chosen.splice(chosen.indexOf(m), 1);
        draw();
      });
      return h('li', { class: 'bk-chip' }, h('span', {}, m.name || m.id), remove);
    }));
    if (!chosen.length) list.append(h('li', { class: 'bk-hint' }, t('bookings.noManagers')));
  };
  const look = debounce(async () => {
    found.replaceChildren();
    if (!unitSelect.value) return;
    try {
      const data = await api(`/bookings/managers?unitId=${enc(unitSelect.value)}&q=${enc(q.value.trim())}`);
      found.replaceChildren(...data.items.filter((m) => !chosen.some((c) => c.id === m.id)).map((m) => {
        const add = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('bookings.addManager', { name: m.name }));
        add.addEventListener('click', () => {
          if (chosen.length < 20) chosen.push(m);
          draw();
          look();
        });
        return h('li', {}, add);
      }));
    } catch (err) {
      found.replaceChildren(h('li', { class: 'bk-warn' }, bkError(err)));
    }
  }, 300);
  q.addEventListener('input', look);
  unitSelect.addEventListener('change', look);
  draw();
  return h('fieldset', { class: 'bk-fieldset' }, h('legend', {}, t('bookings.managers')), h('p', { class: 'bk-hint' }, t('bookings.managersHint')), list,
    field(t('bookings.findManager'), q), found);
}

function editor(box, data, r, reload, say) {
  const units = h('select', { required: true, disabled: Boolean(r) }, ...data.units.map((u) => h('option', { value: u.id, selected: r ? r.unitId === u.id : false }, pick(u.name) || u.id)));
  const kind = h('select', { disabled: Boolean(r) }, ...['room', 'equipment'].map((k) => h('option', { value: k, selected: r ? r.kind === k : k === 'room' }, t(`bookings.kind.${k}`))));
  const code = h('input', { type: 'text', maxlength: '30', pattern: '[A-Za-z0-9._-]{1,30}', required: true, value: r ? r.code : '' });
  const nameEn = h('input', { type: 'text', maxlength: '120', required: true, value: r ? r.name.en || '' : '' });
  const nameTh = h('input', { type: 'text', maxlength: '120', value: r ? r.name.th || '' : '' });
  const descEn = h('textarea', { maxlength: '1000', rows: '2' }, r ? r.description.en || '' : '');
  const descTh = h('textarea', { maxlength: '1000', rows: '2' }, r ? r.description.th || '' : '');
  const campus = h('select', {}, h('option', { value: '' }, t('bookings.noCampus')), ...data.campuses.map((c) => h('option', { value: c.id, selected: r ? r.campusId === c.id : false }, pick(c.name) || c.id)));
  const building = h('input', { type: 'text', maxlength: '40', value: r ? r.building : '' });
  const room = h('input', { type: 'text', maxlength: '40', value: r ? r.room : '' });
  const timetable = h('input', { type: 'checkbox', checked: r ? r.timetableRoom : false });
  const capacity = h('input', { type: 'number', min: '1', max: '2000', step: '1', value: r && r.capacity ? String(r.capacity) : '', inputmode: 'numeric' });
  const audience = h('select', {}, ...['all', 'staff'].map((a) => h('option', { value: a, selected: r ? r.audience === a : a === 'all' }, t(`bookings.audience.${a}`))));
  const unitOnly = h('input', { type: 'checkbox', checked: r ? r.unitOnly : false });
  const approval = h('input', { type: 'checkbox', checked: r ? r.requiresApproval : false });
  const active = h('input', { type: 'checkbox', checked: r ? r.active : true });
  const rules = (r && r.rules) || { days: [1, 2, 3, 4, 5], opensAt: '08:00', closesAt: '18:00', minMinutes: 30, maxMinutes: 240, maxDays: Math.min(7, data.maxLoanDays || 7), leadDays: 30, noticeHours: 0 };
  const days = DAYS.map((d) => h('input', { type: 'checkbox', checked: (rules.days || []).includes(d), value: String(d) }));
  const opensAt = h('input', { type: 'time', step: '900', value: rules.opensAt });
  const closesAt = h('input', { type: 'time', step: '900', value: rules.closesAt });
  const numbers = Object.fromEntries(RULE_NUMBERS.map((k) => [k, h('input', { type: 'number', step: k.endsWith('Minutes') ? '15' : '1', min: '0', value: String(rules[k]), inputmode: 'numeric' })]));
  const chosen = r ? (r.managers || []).map((m) => ({ ...m })) : [];
  const roomOnly = h('div', { class: 'bk-grid-fields' }, field(t('bookings.capacity'), capacity), check(t('bookings.timetableRoom'), timetable));
  const roomRules = h('div', { class: 'bk-grid-fields' }, field(t('bookings.opensAt'), opensAt), field(t('bookings.closesAt'), closesAt), field(t('bookings.rule.minMinutes'), numbers.minMinutes),
    field(t('bookings.rule.maxMinutes'), numbers.maxMinutes));
  const kitRules = h('div', { class: 'bk-grid-fields' }, field(t('bookings.rule.maxDays', { n: data.maxLoanDays }), numbers.maxDays));
  const syncKind = () => {
    roomOnly.hidden = kind.value !== 'room';
    roomRules.hidden = kind.value !== 'room';
    kitRules.hidden = kind.value === 'room';
  };
  kind.addEventListener('change', syncKind);
  syncKind();
  const error = h('p', { class: 'bk-warn', role: 'alert', hidden: true });
  const form = h('form', { class: 'bk-form bk-panel' },
    h('h2', { class: 'bk-title' }, r ? resourceName(r) : t('bookings.newResource')),
    h('div', { class: 'bk-grid-fields' }, field(t('bookings.unit'), units), field(t('bookings.kind'), kind), field(t('bookings.code'), code)),
    h('div', { class: 'bk-grid-fields' }, field(langLabel(t('bookings.name'), 'en', { need: 'required' }), nameEn), field(langLabel(t('bookings.name'), 'th'), nameTh)),
    h('div', { class: 'bk-grid-fields' }, field(langLabel(t('bookings.description'), 'en'), descEn), field(langLabel(t('bookings.description'), 'th'), descTh)),
    h('div', { class: 'bk-grid-fields' }, field(t('bookings.campus'), campus), field(t('bookings.building'), building), field(t('bookings.room'), room)),
    roomOnly,
    h('div', { class: 'bk-grid-fields' }, field(t('bookings.audienceLabel'), audience), check(t('bookings.unitOnly'), unitOnly), check(t('bookings.requiresApproval'), approval), check(t('bookings.active'), active)),
    h('fieldset', { class: 'bk-fieldset' }, h('legend', {}, t('bookings.openDays')), h('div', { class: 'bk-days' }, ...days.map((c, i) => check(t(`bookings.weekday.${DAYS[i]}`), c)))),
    roomRules, kitRules,
    h('div', { class: 'bk-grid-fields' }, field(t('bookings.rule.leadDays'), numbers.leadDays), field(t('bookings.rule.noticeHours'), numbers.noticeHours)),
    managersPicker(units, chosen),
    error,
    h('div', { class: 'bk-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('bookings.save')),
      (() => { const back = h('button', { type: 'button', class: 'btn btn--outline' }, t('bookings.back')); back.addEventListener('click', reload); return back; })()));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const body = {
      code: code.value.trim(), name: { en: nameEn.value, th: nameTh.value }, description: { en: descEn.value, th: descTh.value }, campusId: campus.value || null, building: building.value,
      room: room.value, audience: audience.value, unitOnly: unitOnly.checked, requiresApproval: approval.checked, active: active.checked, managerIds: chosen.map((m) => m.id),
      rules: {
        days: days.filter((c) => c.checked).map((c) => Number(c.value)), opensAt: opensAt.value, closesAt: closesAt.value,
        ...Object.fromEntries(RULE_NUMBERS.filter((k) => k !== 'maxDays' || kind.value !== 'room').map((k) => [k, Number(numbers[k].value)])),
      },
    };
    if (kind.value === 'room') Object.assign(body, { capacity: capacity.value ? Number(capacity.value) : null, timetableRoom: timetable.checked });
    try {
      if (r) await api(`/bookings/office/resources/${enc(r.id)}`, { method: 'PUT', body: { ...body, version: r.version } });
      else await api('/bookings/office/resources', { method: 'POST', body: { ...body, unitId: units.value, kind: kind.value } });
      say(t('bookings.saved'));
      await reload();
    } catch (err) {
      const fields = err && err.data && err.data.fields ? Object.keys(err.data.fields).join(', ') : '';
      error.textContent = fields ? `${bkError(err)} (${fields})` : bkError(err);
      error.hidden = false;
    }
  });
  box.replaceChildren(form);
  code.focus();
}

const PAGE = 50;

export async function resourcesView(box, { say }, filters = { q: '', offset: 0 }) {
  const reload = () => resourcesView(box, { say }, filters);
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(filters.offset) });
  if (filters.q) qs.set('q', filters.q);
  const data = await api(`/bookings/office/resources?${qs}`);
  const q = h('input', { type: 'search', maxlength: '60', value: filters.q });
  const bar = h('form', { class: 'bk-bar' }, field(t('bookings.search'), q), h('button', { type: 'submit', class: 'btn btn--outline' }, t('bookings.searchButton')));
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    resourcesView(box, { say }, { q: q.value.trim(), offset: 0 }).catch((err) => say(bkError(err)));
  });
  const add = h('button', { type: 'button', class: 'btn btn--primary' }, t('bookings.newResource'));
  add.addEventListener('click', () => editor(box, data, null, reload, say));
  const unitName = (id) => {
    const u = data.units.find((x) => x.id === id);
    return u ? pick(u.name) || id : id;
  };
  const rows = data.items.map((r) => {
    const edit = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('bookings.edit'));
    edit.addEventListener('click', () => editor(box, data, r, reload, say));
    return [r.code, pick(r.name) || r.code, t(`bookings.kind.${r.kind}`), unitName(r.unitId), r.requiresApproval ? (r.managers || []).map((m) => m.name).join(', ') || '-' : t('bookings.instant'),
      r.active ? t('bookings.active') : t('bookings.inactive'), h('div', { class: 'bk-actions' }, edit)];
  });
  box.replaceChildren(
    h('div', { class: 'bk-actions' }, add),
    bar,
    data.items.length ? table(P, [t('bookings.code'), t('bookings.name'), t('bookings.kind'), t('bookings.unit'), t('bookings.approval'), t('bookings.statusLabel'), ''], rows)
      : h('p', { class: 'empty' }, t('bookings.noResources')),
    h('p', { class: 'bk-hint' }, t('bookings.total', { n: data.total })),
    pager(filters.offset, PAGE, data.total, (offset) => resourcesView(box, { say }, { ...filters, offset }).catch((err) => say(bkError(err)))),
  );
}
