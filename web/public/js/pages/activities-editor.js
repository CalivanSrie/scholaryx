import { api } from '../core/api.js';
import { h, debounce } from '../core/dom.js';
import { t, pick, langLabel } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { enc, newKey, fieldNote, field, check, selectOf } from './activities-common.js';

const LOCKED_WHEN_OPEN = ['unit', 'category', 'audience', 'signUp', 'signUpFrom', 'units'];

const clock = (v) => (/^\d{2}:\d{2}$/.test(v || '') ? Number(v.slice(0, 2)) * 60 + Number(v.slice(3)) : NaN);

function sessionRow(s, onRemove, canRemove) {
  const date = h('input', { type: 'date', value: s.date || '', required: true });
  const start = h('input', { type: 'time', value: s.start || '', required: true, step: '300' });
  const end = h('input', { type: 'time', value: s.end || '', required: true, step: '300' });
  const minutes = h('input', { type: 'number', min: '15', max: '720', step: '5', inputmode: 'numeric', value: String(s.minutes || '') });
  const follow = () => {
    const span = clock(end.value) - clock(start.value);
    if (span >= 15 && span <= 720 && !minutes.dataset.edited) minutes.value = String(span);
  };
  minutes.addEventListener('input', () => { minutes.dataset.edited = '1'; });
  start.addEventListener('change', follow);
  end.addEventListener('change', follow);
  if (s.minutes) minutes.dataset.edited = '1';
  const remove = h('button', { type: 'button', class: 'btn btn--outline btn--sm', disabled: !canRemove }, t('activities.editor.removeSession'));
  remove.addEventListener('click', onRemove);
  const row = h('div', { class: 'ac-session' },
    field(t('activities.editor.date'), date), field(t('activities.editor.start'), start), field(t('activities.editor.end'), end), field(t('activities.editor.minutes'), minutes), remove);
  row.read = () => ({ id: s.id, date: date.value, start: start.value, end: end.value, minutes: Number(minutes.value) });
  row.locks = [date, start, end, minutes, remove];
  row.started = s.started === true;
  return row;
}

function staffPicker(unitSelect, chosen, lockedOff) {
  const list = h('ul', { class: 'ac-chips', 'aria-live': 'polite' });
  const found = h('ul', { class: 'ac-found' });
  const q = h('input', { type: 'search', maxlength: '60', autocomplete: 'off' });
  const draw = () => {
    list.replaceChildren(...chosen.map((m) => {
      const remove = h('button', { type: 'button', class: 'btn btn--outline btn--sm', 'aria-label': t('activities.editor.removeStaff', { name: m.name || t('activities.editor.staffUnknown') }) }, '×');
      remove.addEventListener('click', () => {
        chosen.splice(chosen.indexOf(m), 1);
        draw();
      });
      return h('li', { class: 'ac-chip' }, h('span', {}, m.name || t('activities.editor.staffUnknown')), remove);
    }));
    if (!chosen.length) list.append(h('li', { class: 'ac-hint' }, t('activities.editor.noStaff')));
  };
  const look = debounce(async () => {
    found.replaceChildren();
    if (!unitSelect.value) return;
    try {
      const data = await api(`/activities/office/staff?unitId=${enc(unitSelect.value)}&q=${enc(q.value.trim())}`);
      found.replaceChildren(...data.items.filter((m) => !chosen.some((c) => c.id === m.id)).map((m) => {
        const add = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('activities.editor.addStaff', { name: m.name }));
        add.addEventListener('click', () => {
          if (chosen.length < 30) chosen.push(m);
          draw();
          look();
        });
        return h('li', {}, add);
      }));
    } catch {
      found.replaceChildren();
    }
  }, 300);
  q.addEventListener('input', look);
  unitSelect.addEventListener('change', look);
  draw();
  const nameKnown = async () => {
    if (!unitSelect.value || !chosen.some((c) => !c.name)) return;
    try {
      const data = await api(`/activities/office/staff?unitId=${enc(unitSelect.value)}`);
      for (const c of chosen) {
        const m = data.items.find((x) => x.id === c.id);
        if (m) c.name = m.name;
      }
      draw();
    } catch {
      draw();
    }
  };
  nameKnown();
  look();
  const node = h('div', { class: 'ac-inline' }, list, field(t('activities.editor.findStaff'), q), found);
  node.redraw = draw;
  return node;
}

export function editorView(box, { activity, categories, units, campuses, close, say }) {
  const a = activity;
  const isOpen = Boolean(a) && a.status === 'open';
  const now = Date.now();
  const unit = selectOf(units.map((u) => ({ value: u.id, label: pick(u.name) || u.id })), a ? a.unitId : '', { empty: a ? '' : t('activities.editor.chooseUnit') });
  const category = selectOf(categories.filter((c) => c.active || (a && a.category === c.key)).map((c) => ({ value: c.key, label: pick(c.name) || c.key })), a ? a.category : '');
  const nameEn = h('input', { type: 'text', maxlength: '160', required: true, value: a ? a.name.en : '' });
  const nameTh = h('input', { type: 'text', maxlength: '160', value: a ? a.name.th : '' });
  const descEn = h('textarea', { maxlength: '4000', rows: '3' }, a ? a.description.en : '');
  const descTh = h('textarea', { maxlength: '4000', rows: '3' }, a ? a.description.th : '');
  const campus = selectOf(campuses.map((c) => ({ value: c.id, label: pick(c.name) || c.id })), a ? a.campusId || '' : '', { empty: t('activities.editor.noCampus') });
  const place = h('input', { type: 'text', maxlength: '200', value: a ? a.place : '' });
  const link = h('input', { type: 'url', maxlength: '300', value: a && a.link ? a.link : '', placeholder: 'https://' });
  const audience = selectOf(['students', 'all'].map((v) => ({ value: v, label: t(`activities.audience.${v}`) })), a ? a.audience : 'students');
  const signUp = selectOf(['required', 'open'].map((v) => ({ value: v, label: t(`activities.signUp.${v}`) })), a ? a.signUp : 'required');
  const signUpFrom = h('input', { type: 'date', value: a && a.signUpFrom ? a.signUpFrom : '' });
  const signUpTo = h('input', { type: 'date', value: a && a.signUpTo ? a.signUpTo : '' });
  const capacity = h('input', { type: 'number', min: '1', max: '20000', step: '1', inputmode: 'numeric', value: a && a.capacity ? String(a.capacity) : '' });
  const waitlist = h('input', { type: 'checkbox', checked: Boolean(a && a.waitlist) });
  const eligible = h('select', { multiple: true, size: '5' }, ...units.map((u) => h('option', { value: u.id, selected: Boolean(a && a.unitIds.includes(u.id)) }, pick(u.name) || u.id)));
  const rows = h('div', { class: 'ac-sessions' });
  const sessionRows = [];
  const addRow = (s) => {
    const row = sessionRow(s, () => {
      sessionRows.splice(sessionRows.indexOf(row), 1);
      row.remove();
    }, true);
    sessionRows.push(row);
    rows.append(row);
    if (isOpen && s.started) row.locks.forEach((x) => { x.disabled = true; });
  };
  const used = new Set((a ? a.sessions : []).map((s) => s.id));
  const nextId = () => {
    for (let i = 1; i < 100; i += 1) if (!used.has(`s${i}`)) {
      used.add(`s${i}`);
      return `s${i}`;
    }
    return 's99';
  };
  const startOf = (s) => Date.parse(s.startsAt);
  for (const s of a ? a.sessions : [{ id: 's1' }]) {
    used.add(s.id);
    addRow({ ...s, started: isOpen && startOf(s) <= now });
  }
  const more = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('activities.editor.addSession'));
  more.addEventListener('click', () => {
    if (sessionRows.length < 30) addRow({ id: nextId() });
  });
  const staff = (a ? a.staffIds : []).map((id) => ({ id, name: '' }));
  const picker = staffPicker(unit, staff);
  const error = h('p', { class: 'ac-warn', role: 'alert', hidden: true });
  const key = newKey();
  const lockMap = { unit: [unit], category: [category], audience: [audience], signUp: [signUp], signUpFrom: [signUpFrom], units: [eligible] };
  if (isOpen) for (const name of LOCKED_WHEN_OPEN) lockMap[name].forEach((x) => { x.disabled = true; });
  if (isOpen && a.waitlist) waitlist.disabled = true;
  if (isOpen && a.capacity) capacity.min = String(a.capacity);

  const form = h('form', { class: 'ac-form', novalidate: true },
    h('h3', { class: 'ac-subtitle' }, a ? t('activities.editor.editTitle', { ref: a.ref }) : t('activities.editor.newTitle')),
    h('div', { class: 'ac-fields' }, field(t('activities.editor.unit'), unit), field(t('activities.category'), category)),
    h('div', { class: 'ac-fields' }, field(langLabel(t('activities.editor.name'), 'en', { need: 'required' }), nameEn), field(langLabel(t('activities.editor.name'), 'th'), nameTh)),
    h('div', { class: 'ac-fields' }, field(langLabel(t('activities.editor.description'), 'en'), descEn), field(langLabel(t('activities.editor.description'), 'th'), descTh)),
    h('div', { class: 'ac-fields' }, field(t('activities.editor.campus'), campus), field(t('activities.place'), place), field(t('activities.link'), link)),
    h('fieldset', { class: 'ac-fieldset' }, h('legend', {}, t('activities.sessions')), rows, h('div', { class: 'ac-actions' }, more)),
    h('div', { class: 'ac-fields' }, field(t('activities.audience'), audience), field(t('activities.mode'), signUp),
      field(t('activities.editor.signUpFrom'), signUpFrom), field(t('activities.editor.signUpTo'), signUpTo)),
    h('div', { class: 'ac-fields' }, field(t('activities.editor.capacity'), capacity, t('activities.editor.capacityHint')), check(t('activities.editor.waitlist'), waitlist)),
    field(t('activities.editor.eligible'), eligible, t('activities.editor.eligibleHint')),
    h('fieldset', { class: 'ac-fieldset' }, h('legend', {}, t('activities.editor.staff')), picker),
    error,
    h('div', { class: 'ac-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('activities.editor.save')),
      (() => {
        const cancel = h('button', { type: 'button', class: 'btn btn--outline' }, t('common.cancel'));
        cancel.addEventListener('click', () => close(false));
        return cancel;
      })()));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const submit = form.querySelector('button[type="submit"]');
    submit.setAttribute('aria-busy', 'true');
    try {
      const body = {
        unitId: unit.value, category: category.value, name: { en: nameEn.value, th: nameTh.value }, description: { en: descEn.value, th: descTh.value }, campusId: campus.value || null, place: place.value,
        link: link.value.trim() || null, sessions: sessionRows.map((r) => r.read()), audience: audience.value, unitIds: [...eligible.selectedOptions].map((o) => o.value), capacity: capacity.value ? Number(capacity.value) : null,
        waitlist: waitlist.checked, signUp: signUp.value, signUpFrom: signUpFrom.value || null, signUpTo: signUpTo.value || null, staffIds: staff.map((m) => m.id),
      };
      const out = a ? await api(`/activities/office/${enc(a.id)}`, { method: 'PUT', body: { ...body, version: a.version } }) : await api('/activities/office', { method: 'POST', body: { ...body, idemKey: key } });
      toast(t('activities.editor.saved'));
      say('');
      close(true, out.activity);
    } catch (err) {
      error.textContent = fieldNote(err);
      error.hidden = false;
    } finally {
      submit.removeAttribute('aria-busy');
    }
  });
  box.replaceChildren(form);
  nameEn.focus();
}
