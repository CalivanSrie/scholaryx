// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, formatDate } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';

const state = { box: null, onChange: () => {} };

export async function setUpSecondAdmin({ before, onChange = () => {} }) {
  state.box = h('div', { id: 'second-admin', hidden: true });
  state.onChange = onChange;
  before.before(state.box);
  await showWaiting();
}

export async function showWaiting() {
  if (!state.box) return;
  try {
    show((await api('/admin/confirmations')).items);
  } catch {
    show([]);
  }
}

function show(items) {
  state.box.hidden = !items.length;
  state.box.replaceChildren(...(items.length ? [
    h('h3', { class: 'card__title', id: 'second-admin-title' }, t('admin.second.title')),
    h('p', { class: 'field__hint' }, t('admin.second.intro')),
    h('ul', { class: 'users__list', 'aria-labelledby': 'second-admin-title' }, ...items.map(row)),
  ] : []));
}

function row(item) {
  const button = (decision, style) => {
    const el = h('button', { type: 'button', class: `btn btn--sm ${style}` }, t(`admin.second.${decision}`));
    el.addEventListener('click', () => decide(item, decision, el));
    return el;
  };
  return h('li', { class: 'user-row' },
    h('div', { class: 'user-row__main' },
      h('p', { class: 'user-row__name' }, t(`admin.second.what.${item.kind}`)),
      h('p', { class: 'user-row__scope' }, [item.subject, ...item.details].join(' · ')),
      h('p', { class: 'user-row__meta' }, t('admin.second.by', { name: item.byName, until: formatDate(item.until, { withTime: true }) }))),
    h('div', { class: 'user-row__actions' }, item.canDecide ? [button('confirm', 'btn--primary'), button('refuse', 'btn--outline')] : []));
}

async function decide(item, decision, button) {
  const text = t(decision === 'confirm' ? 'admin.second.confirmAsk' : 'admin.second.refuseAsk', { name: item.byName, what: t(`admin.second.what.${item.kind}`), subject: item.subject });
  if (!(await confirmBox(text, { confirmLabel: t(`admin.second.${decision}`), danger: decision === 'refuse' }))) return;
  button.setAttribute('aria-busy', 'true');
  try {
    const { items } = await withProof((proof) => api(`/admin/confirmations/${encodeURIComponent(item.id)}`, { method: 'POST', body: { decision, ...proof } }));
    show(items);
    toast(t(decision === 'confirm' ? 'admin.second.confirmed' : 'admin.second.refused'));
    state.onChange();
  } catch (err) {
    if (err.code === 'cancelled') return;
    toast(errorText(err), { tone: 'error' });
    if (err.status === 404) await showWaiting();
  } finally {
    button.removeAttribute('aria-busy');
  }
}
