import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { withProof } from '../components/proof-dialog.js';
import { field, say } from './office-tabs.js';
import { P, issError, nameOf } from './issues-common.js';

const SCALARS = ['autoCloseDays', 'reopenDays', 'rateDays', 'dailyLimit'];
const SLA = ['low', 'normal', 'high', 'urgent'];
const KEY = /^[a-z][a-z0-9_]{1,29}$/;

function categoryRow(c, units, rows, redraw) {
  const key = h('input', { type: 'text', value: c.key, maxlength: '30', pattern: '[a-z][a-z0-9_]{1,29}', required: true, readonly: Boolean(c.saved) });
  const en = h('input', { type: 'text', value: c.name.en, maxlength: '60', required: true });
  const th = h('input', { type: 'text', value: c.name.th, maxlength: '60' });
  const unit = h('select', {}, ...units.map((u) => h('option', { value: u.id, selected: u.id === c.unitId }, nameOf(u.name))));
  const sla = Object.fromEntries(SLA.map((p) => [p, h('input', { type: 'number', min: '1', max: '2160', step: '1', value: String(c.slaHours[p]), required: true })]));
  const active = h('input', { type: 'checkbox', checked: c.active });
  const remove = h('button', { type: 'button', class: 'btn btn--ghost btn--sm' }, t('issues.settings.remove'));
  const box = h('fieldset', { class: 'iss-category' }, h('legend', { class: 'iss-subtitle' }, c.key || t('issues.settings.newCategory')),
    field(t('issues.settings.key'), key), field(t('issues.settings.nameEn'), en), field(t('issues.settings.nameTh'), th), field(t('issues.settings.unit'), unit),
    h('div', { class: 'iss-sla' }, ...SLA.map((p) => field(t('issues.settings.sla', { priority: t(`issues.priority.${p}`) }), sla[p]))),
    h('label', { class: 'iss-check' }, active, ' ', t('issues.settings.active')), remove);
  remove.addEventListener('click', () => {
    rows.splice(rows.indexOf(entry), 1);
    redraw();
  });
  const entry = {
    box,
    read: () => ({ key: key.value.trim(), name: { en: en.value, th: th.value }, unitId: unit.value, slaHours: Object.fromEntries(SLA.map((p) => [p, Number(sla[p].value)])), active: active.checked }),
  };
  return entry;
}

export async function settingsView(box, ctx) {
  const data = await api('/issues/settings');
  const rows = [];
  const list = h('div', { class: 'iss-categories' });
  const redraw = () => list.replaceChildren(...rows.map((r) => r.box));
  for (const c of data.settings.categories) rows.push(categoryRow({ ...c, saved: true }, ctx.units, rows, redraw));
  redraw();
  const inputs = Object.fromEntries(SCALARS.map((k) => [k, h('input', { type: 'number', step: '1', min: '1', value: String(data.settings[k]), required: true })]));
  const error = h('p', { class: 'iss-message', role: 'alert', hidden: true });
  const add = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('issues.settings.add'));
  add.addEventListener('click', () => {
    rows.push(categoryRow({ key: '', name: { en: '', th: '' }, unitId: (ctx.units[0] || {}).id, slaHours: { low: 168, normal: 72, high: 24, urgent: 4 }, active: true, saved: false }, ctx.units, rows, redraw));
    redraw();
  });
  const form = h('form', { method: 'post', class: 'iss-form' }, h('h2', { class: 'iss-title' }, t('issues.settings.categories')), h('p', { class: 'iss-hint' }, t('issues.settings.hint')), list,
    h('div', { class: 'iss-actions' }, add), ...SCALARS.map((k) => field(t(`issues.settings.${k}`), inputs[k])), error,
    h('div', { class: 'iss-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('issues.settings.save'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const categories = rows.map((r) => r.read());
    if (categories.some((c) => !KEY.test(c.key))) {
      error.textContent = t('issues.settings.badKey');
      error.hidden = false;
      return;
    }
    try {
      await withProof((proof) => api('/issues/settings', { method: 'POST', body: { categories, ...Object.fromEntries(SCALARS.map((k) => [k, Number(inputs[k].value)])), ...proof } }));
      say(P, t('issues.settings.saved'));
    } catch (err) {
      const fields = err && err.data && err.data.fields ? Object.entries(err.data.fields).map(([k, v]) => `${k}: ${v}`).join(', ') : '';
      error.textContent = fields ? t('issues.settings.invalid', { fields }) : issError(err);
      error.hidden = false;
    }
  });
  box.replaceChildren(form);
}
