import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, hasText, langLabel } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { withProof } from '../components/proof-dialog.js';
import { field, say } from './office-tabs.js';

function problem(err) {
  const fields = err && err.data && err.data.fields;
  if (fields && typeof fields === 'object') {
    return Object.entries(fields).map(([k, v]) => `${k}: ${hasText(`feedback.fieldError.${v}`) ? t(`feedback.fieldError.${v}`) : v}`).join(' · ');
  }
  return err && err.code && hasText(`feedback.error.${err.code}`) ? t(`feedback.error.${err.code}`) : errorText(err);
}

function topicRow(topic, rows, list) {
  const key = h('input', { type: 'text', maxlength: '30', value: topic.key || '', 'aria-label': t('feedback.settings.topicKey'), ...(topic.key ? { readonly: true } : {}) });
  const en = h('input', { type: 'text', maxlength: '60', value: (topic.name && topic.name.en) || '', 'aria-label': langLabel(t('feedback.settings.topicName'), 'en', { need: 'required' }) });
  const th = h('input', { type: 'text', maxlength: '60', value: (topic.name && topic.name.th) || '', 'aria-label': langLabel(t('feedback.settings.topicName'), 'th', { need: 'required' }) });
  const active = h('input', { type: 'checkbox', checked: topic.active !== false });
  const remove = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('feedback.settings.removeTopic'));
  const row = h('div', { class: 'fbo-topic' }, key, en, th, h('label', { class: 'fbo-check' }, active, t('feedback.settings.topicActive')), remove);
  const entry = { read: () => ({ key: key.value.trim(), name: { en: en.value, th: th.value }, active: active.checked }) };
  remove.addEventListener('click', () => {
    rows.splice(rows.indexOf(entry), 1);
    row.remove();
  });
  rows.push(entry);
  list.append(row);
}

export async function settingsView(box, prefix) {
  const { settings } = await api('/feedback/settings');
  const anonymous = h('input', { type: 'checkbox', checked: settings.allowAnonymous });
  const limit = h('input', { type: 'number', min: '1', max: '20', step: '1', value: String(settings.dailyLimit) });
  const rows = [];
  const list = h('div', { class: 'fbo-topics' });
  settings.topics.forEach((x) => topicRow(x, rows, list));
  const add = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('feedback.settings.addTopic'));
  add.addEventListener('click', () => topicRow({ active: true }, rows, list));
  const error = h('p', { class: 'fbo-warn', role: 'alert', hidden: true });
  const form = h('form', { method: 'post', class: 'fbo-form' },
    h('label', { class: 'fbo-check' }, anonymous, t('feedback.settings.allowAnonymous')),
    field(t('feedback.settings.dailyLimit'), limit),
    h('h2', { class: 'fbo-subtitle' }, t('feedback.settings.topics')), list, h('div', { class: 'fbo-actions' }, add), error,
    h('div', { class: 'fbo-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('feedback.save'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    try {
      await withProof((proof) => api('/feedback/settings', { method: 'POST', body: { allowAnonymous: anonymous.checked, dailyLimit: Number(limit.value), topics: rows.map((r) => r.read()), ...proof } }));
      say(prefix, t('feedback.saved'));
    } catch (err) {
      if (err && err.code === 'cancelled') return;
      error.textContent = problem(err);
      error.hidden = false;
    }
  });
  box.replaceChildren(form);
}
