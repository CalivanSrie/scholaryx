import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { formatDateTime } from '../core/format.js';
import { toast } from '../core/toast.js';
import { confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';
import { say, problemText, showSecret } from './integrations.js';
import { cardTable } from '../components/table-cards.js';

const enc = encodeURIComponent;
const state = { data: null, editing: null };

async function act(send) {
  say('');
  try {
    return await withProof(send);
  } catch (err) {
    if (err && err.code === 'cancelled') return null;
    say(problemText(err));
    return null;
  }
}

function openForm(hook = null) {
  state.editing = hook;
  const d = state.data;
  const form = $('#ig-hook-form');
  const events = d.events.map((e) => h('label', { class: 'ig-check' },
    h('input', { type: 'checkbox', name: 'events', value: e, checked: hook ? hook.events.includes(e) : false }),
    h('span', {}, h('code', { class: 'ig-code ig-code--inline' }, e), ' ', t(`integrations.event.${e}`))));
  form.replaceChildren(
    h('h3', { class: 'ig-subtitle' }, t(hook ? 'integrations.editWebhook' : 'integrations.newWebhook')),
    h('div', { class: 'ig-grid' },
      h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'ig-w-name' }, t('integrations.field.name')),
        h('input', { class: 'field__input', id: 'ig-w-name', name: 'name', maxlength: 60, required: true, autocomplete: 'off', value: hook ? hook.name : '' })),
      h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'ig-w-url' }, t('integrations.field.url')),
        h('input', { class: 'field__input', id: 'ig-w-url', name: 'url', type: 'url', maxlength: 300, required: true, autocomplete: 'off', spellcheck: 'false', value: hook ? hook.url : '', placeholder: 'https://' }),
        h('p', { class: 'field__hint' }, t('integrations.urlHint', { hosts: d.hosts.join(', ') })))),
    h('fieldset', { class: 'ig-fieldset' }, h('legend', { class: 'field__label' }, t('integrations.field.events')), ...events),
    h('div', { class: 'ig-actions' },
      h('button', { type: 'submit', class: 'btn btn--primary btn--sm' }, t(hook ? 'integrations.save' : 'integrations.createWebhook')),
      h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: closeForm }, t('integrations.cancel'))));
  form.hidden = false;
  $('#ig-w-name').focus();
}

function closeForm() {
  state.editing = null;
  const form = $('#ig-hook-form');
  form.replaceChildren();
  form.hidden = true;
}

async function saveHook(event) {
  event.preventDefault();
  const f = event.target.elements;
  const body = { name: f.name.value.trim(), url: f.url.value.trim(), events: [...event.target.querySelectorAll('input[name="events"]:checked')].map((x) => x.value) };
  const hook = state.editing;
  const out = hook
    ? await act((proof) => api(`/admin/integrations/webhooks/${enc(hook.id)}`, { method: 'PUT', body: { ...body, version: hook.version, ...proof } }))
    : await act((proof) => api('/admin/integrations/webhooks', { method: 'POST', body: { ...body, ...proof } }));
  if (!out) return;
  closeForm();
  if (out.secret) showSecret(out.secret, 'integrations.secretHookHint');
  else toast(t('integrations.saved'));
  await load();
}

async function setStatus(w, to) {
  if (to === 'pause' && !await confirmBox(t('integrations.pauseConfirm', { name: w.name }), { title: t('integrations.pause'), confirmLabel: t('integrations.pause') })) return;
  const out = await act((proof) => api(`/admin/integrations/webhooks/${enc(w.id)}/${to}`, { method: 'POST', body: { version: w.version, ...proof } }));
  if (!out) return;
  toast(t(to === 'pause' ? 'integrations.paused' : 'integrations.resumed'));
  await load();
}

async function ping(w) {
  const out = await act((proof) => api(`/admin/integrations/webhooks/${enc(w.id)}/ping`, { method: 'POST', body: { ...proof } }));
  if (!out) return;
  toast(t('integrations.pinged'));
  await showDeliveries(w);
}

async function resend(w, d) {
  const out = await act((proof) => api(`/admin/integrations/deliveries/${enc(d.id)}/resend`, { method: 'POST', body: { ...proof } }));
  if (!out) return;
  toast(t('integrations.resent'));
  await showDeliveries(w);
}

async function showDeliveries(w, status = '') {
  const box = $('#ig-hook-detail');
  const q = new URLSearchParams({ limit: '50' });
  if (status) q.set('status', status);
  let out;
  try {
    out = await api(`/admin/integrations/webhooks/${enc(w.id)}/deliveries?${q}`);
  } catch (err) {
    say(problemText(err));
    return;
  }
  const pickStatus = h('select', { class: 'field__input ig-inline-select', id: 'ig-d-status', onchange: (e) => showDeliveries(w, e.target.value) },
    h('option', { value: '' }, t('integrations.statusAll')),
    ...['pending', 'sent', 'failed', 'dead'].map((s) => h('option', { value: s, selected: s === status }, t(`integrations.deliveryStatus.${s}`))));
  const table = out.deliveries.length
    ? h('div', { class: 'ig-table-wrap', tabindex: '0', role: 'region', 'aria-label': t('integrations.deliveriesTitle', { name: w.name }) }, cardTable(h('table', { class: 'data-table ig-table' }, h('caption', { class: 'visually-hidden' }, t('integrations.deliveriesTitle', { name: w.name })),
      h('thead', {}, h('tr', {}, ...['integrations.col.when', 'integrations.col.event', 'integrations.col.status', 'integrations.col.attempts', 'integrations.col.answer', 'integrations.col.actions']
        .map((x) => h('th', { scope: 'col' }, t(x))))),
      h('tbody', {}, ...out.deliveries.map((d) => h('tr', {},
        h('td', {}, formatDateTime(d.createdAt)),
        h('th', { scope: 'row' }, h('code', { class: 'ig-code ig-code--inline' }, d.event), h('span', { class: 'ig-sub' }, Object.entries(d.data).map(([k, v]) => `${k}=${v}`).join(' '))),
        h('td', {}, h('span', { class: `ig-status ig-status--${d.status}` }, t(`integrations.deliveryStatus.${d.status}`)),
          d.nextAt && (d.status === 'pending' || d.status === 'failed') ? h('span', { class: 'ig-sub' }, t('integrations.nextTry', { at: formatDateTime(d.nextAt) })) : null),
        h('td', { class: 'ig-num' }, String(d.attempts)),
        h('td', {}, d.lastCode ? String(d.lastCode) : '', d.lastError ? h('span', { class: 'ig-sub' }, d.lastError) : null),
        h('td', {}, d.canResend ? h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: () => resend(w, d) }, t('integrations.resend')) : null)))))))
    : h('p', { class: 'ig-hint' }, t('integrations.noDeliveries'));
  box.replaceChildren(
    h('div', { class: 'ig-head' }, h('h3', { class: 'ig-subtitle' }, t('integrations.deliveriesTitle', { name: w.name })),
      h('div', { class: 'ig-head__tools' }, h('label', { class: 'field__label ig-inline', for: 'ig-d-status' }, t('integrations.showStatus')), pickStatus,
        h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: () => { box.hidden = true; } }, t('integrations.close')))),
    table);
  box.hidden = false;
}

function renderList() {
  const d = state.data;
  if (!d.webhooks.length) {
    $('#ig-hook-list').replaceChildren(h('p', { class: 'ig-hint' }, t('integrations.noWebhooks')));
    return;
  }
  const head = h('tr', {}, ...['integrations.col.name', 'integrations.col.url', 'integrations.col.events', 'integrations.col.status', 'integrations.col.actions'].map((k) => h('th', { scope: 'col' }, t(k))));
  const rows = d.webhooks.map((w) => {
    const actions = [
      h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: () => showDeliveries(w) }, t('integrations.deliveries')),
      h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: () => openForm(w) }, t('integrations.edit')),
    ];
    if (w.status === 'active') {
      actions.push(h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: () => ping(w) }, t('integrations.ping')));
      actions.push(h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: () => setStatus(w, 'pause') }, t('integrations.pause')));
    } else {
      actions.push(h('button', { type: 'button', class: 'btn btn--primary btn--sm', onclick: () => setStatus(w, 'resume') }, t('integrations.resume')));
    }
    return h('tr', {},
      h('th', { scope: 'row' }, w.name),
      h('td', {}, h('code', { class: 'ig-code ig-code--inline' }, w.url)),
      h('td', {}, h('ul', { class: 'ig-list' }, ...w.events.map((e) => h('li', {}, t(`integrations.event.${e}`))))),
      h('td', {}, h('span', { class: `ig-status ig-status--${w.status}` }, t(`integrations.hookStatus.${w.status}`)),
        w.failures ? h('span', { class: 'ig-sub' }, t('integrations.failuresInRow', { n: w.failures })) : null,
        w.disabledAt ? h('span', { class: 'ig-sub' }, t('integrations.disabledAt', { at: formatDateTime(w.disabledAt) })) : null),
      h('td', {}, h('div', { class: 'ig-row-actions' }, ...actions)));
  });
  $('#ig-hook-list').replaceChildren(cardTable(h('table', { class: 'data-table ig-table' }, h('caption', { class: 'visually-hidden' }, t('integrations.webhooksTitle')), h('thead', {}, head), h('tbody', {}, ...rows))));
}

async function load() {
  state.data = await api('/admin/integrations/webhooks');
  renderList();
}

let wired = false;

export async function startWebhooks({ on }) {
  if (!on) {
    $('#ig-hooks-hint').textContent = t('integrations.webhooksOff');
    return;
  }
  if (!wired) {
    wired = true;
    $('#ig-hooks-hint').textContent = t('integrations.webhooksHint');
    $('#ig-hook-tools').hidden = false;
    $('#ig-hook-new').addEventListener('click', () => openForm(null));
    $('#ig-hook-form').addEventListener('submit', saveHook);
  }
  await load();
}
