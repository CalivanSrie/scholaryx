import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick, langLabel } from '../core/i18n.js';
import { withProof } from '../components/proof-dialog.js';
import { table, field, say } from './office-tabs.js';
import { enc, evalError, btn } from './evaluation-results.js';

const P = 'evo';
const SETTINGS = ['minResponses', 'remindDaysBefore'];

function questionRow(q, rows) {
  const key = h('input', { type: 'text', maxlength: '20', value: q.key || '', 'aria-label': t('evaluation.questionKey') });
  const kind = h('select', { 'aria-label': t('evaluation.questionKind') }, ...['scale', 'comment'].map((k) => h('option', { value: k, selected: q.kind === k }, t(`evaluation.kind.${k}`))));
  const en = h('input', { type: 'text', maxlength: '300', value: (q.text && q.text.en) || '', 'aria-label': langLabel(t('evaluation.questionText'), 'en', { need: 'required' }) });
  const th = h('input', { type: 'text', maxlength: '300', value: (q.text && q.text.th) || '', 'aria-label': langLabel(t('evaluation.questionText'), 'th', { need: 'required' }) });
  const required = h('input', { type: 'checkbox', checked: q.required !== false && q.kind !== 'comment' });
  const row = h('div', { class: 'evo-question' }, key, kind, en, th, h('label', { class: 'evo-check' }, required, t('evaluation.required')));
  const remove = btn(P, t('evaluation.remove'), () => {
    rows.splice(rows.indexOf(item), 1);
    row.remove();
  });
  row.append(remove);
  const item = { row, read: () => ({ key: key.value.trim(), kind: kind.value, text: { en: en.value, th: th.value }, required: kind.value === 'comment' ? false : required.checked }) };
  rows.push(item);
  return row;
}

function editor(box, form, reload) {
  const key = h('input', { type: 'text', maxlength: '30', value: form ? form.key : '', required: true, ...(form ? { readonly: true } : {}) });
  const en = h('input', { type: 'text', maxlength: '160', value: form ? form.name.en : '', required: true });
  const th = h('input', { type: 'text', maxlength: '160', value: form ? form.name.th : '' });
  const active = h('input', { type: 'checkbox', checked: form ? form.active : true });
  const rows = [];
  const list = h('div', { class: 'evo-view' }, ...(form ? form.questions : [{ key: 'overall', kind: 'scale', text: { en: '', th: '' }, required: true }]).map((q) => questionRow(q, rows)));
  const error = h('p', { class: 'evl-warn', role: 'alert', hidden: true });
  const el = h('form', { class: 'evo-form evo-panel' },
    h('h2', { class: 'evl-subtitle' }, form ? pick(form.name) || form.key : t('evaluation.newForm')),
    h('div', { class: 'evo-grid' }, field(t('evaluation.formKey'), key), field(langLabel(t('evaluation.name'), 'en', { need: 'required' }), en), field(langLabel(t('evaluation.name'), 'th', { need: 'required' }), th)),
    h('label', { class: 'evo-check' }, active, t('evaluation.active')),
    h('p', { class: 'evo-hint' }, t('evaluation.formRules')),
    list,
    h('div', { class: 'evo-actions' }, btn(P, t('evaluation.addQuestion'), () => list.append(questionRow({ kind: 'scale', text: {}, required: true }, rows)))),
    error,
    h('div', { class: 'evo-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('evaluation.save')), btn(P, t('evaluation.back'), reload)));
  el.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const body = { version: form ? form.version : 0, name: { en: en.value, th: th.value }, active: active.checked, questions: rows.map((r) => r.read()) };
    try {
      await withProof((proof) => api(`/evaluation/forms/${enc(key.value.trim())}`, { method: 'POST', body: { ...body, ...proof } }));
      say(P, t('evaluation.saved'));
      await reload();
    } catch (err) {
      error.textContent = evalError(err);
      error.hidden = false;
    }
  });
  box.replaceChildren(el);
}

export async function formsView(box) {
  const reload = () => formsView(box);
  const data = await api('/evaluation/forms');
  const rows = data.items.map((f) => [f.key, pick(f.name) || f.key, String(f.questions.length), f.active ? t('evaluation.active') : t('evaluation.inactive'),
    data.canEdit ? btn(P, t('evaluation.edit'), () => editor(box, f, reload)) : '-']);
  box.replaceChildren(
    data.canEdit ? h('div', { class: 'evo-actions' }, btn(P, t('evaluation.newForm'), () => editor(box, null, reload), 'btn--primary')) : '',
    h('p', { class: 'evo-hint' }, t('evaluation.formsNote')),
    table(P, [t('evaluation.formKey'), t('evaluation.form'), t('evaluation.questions'), t('evaluation.col.state'), ''], rows),
  );
}

export async function settingsView(box) {
  const data = await api('/evaluation/settings');
  const inputs = Object.fromEntries(SETTINGS.map((k) => [k, h('input', { type: 'number', step: '1', min: '0', value: String(data.settings[k]) })]));
  const comments = h('input', { type: 'checkbox', checked: data.settings.allowComments });
  const error = h('p', { class: 'evl-warn', role: 'alert', hidden: true });
  const form = h('form', { method: 'post', class: 'evo-form' }, ...SETTINGS.map((k) => field(t(`evaluation.setting.${k}`), inputs[k])),
    h('label', { class: 'evo-check' }, comments, t('evaluation.setting.allowComments')), error,
    h('div', { class: 'evo-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('evaluation.save'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    try {
      await withProof((proof) => api('/evaluation/settings', { method: 'POST', body: { ...Object.fromEntries(SETTINGS.map((k) => [k, Number(inputs[k].value)])), allowComments: comments.checked, ...proof } }));
      say(P, t('evaluation.saved'));
    } catch (err) {
      error.textContent = evalError(err);
      error.hidden = false;
    }
  });
  box.replaceChildren(form);
}
