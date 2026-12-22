import { h } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { t, pick, hasText } from '../../core/i18n.js';
import { formatDateTime } from '../../core/format.js';
import { errorText } from '../../core/errors.js';
import { featureOn } from '../../core/features.js';

function lazyDetails(title, id, load) {
  const body = h('div', { class: 'rec-lazy__body', 'aria-live': 'polite' });
  const box = h('details', { class: 'rec-lazy' }, h('summary', {}, title), body);
  let loaded = false;
  box.addEventListener('toggle', async () => {
    if (!box.open || loaded) return;
    loaded = true;
    body.replaceChildren(h('p', { class: 'rec-group__note' }, t('common.loading')));
    try {
      body.replaceChildren(await load());
    } catch (err) {
      loaded = false;
      body.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, errorText(err)));
    }
  });
  box.id = id;
  return box;
}

export function viewsSection() {
  return lazyDetails(t('recpage.viewsTitle'), 'rec-views', async () => {
    const { views } = await api('/records/me/views');
    const all = featureOn('accessLog') ? h('a', { class: 'rec-views__all', href: '/privacy#views' }, t('accesslog.seeAll')) : '';
    if (!views.length) return h('div', {}, h('p', { class: 'rec-group__note' }, t('recpage.viewsNone')), all);
    return h('div', {}, h('ul', { class: 'rec-log' }, views.map((v) => h('li', { class: 'rec-log__row' },
      h('span', { class: 'rec-log__what' }, t('recpage.viewedBy', { name: v.viewer.name || t('workflow.someone'), what: t(`recpage.viewed.${v.what}`) })),
      h('time', { class: 'rec-log__time', datetime: v.at }, formatDateTime(v.at))))), all);
  });
}

export function historySection(model, userId) {
  return lazyDetails(t('recpage.historyTitle'), 'rec-history', async () => {
    const { history } = await api(`/records/${encodeURIComponent(userId)}/history`);
    if (!history.length) return h('p', { class: 'rec-group__note' }, t('recpage.historyNone'));
    return h('ul', { class: 'rec-log' }, history.map((e) => h('li', { class: 'rec-log__row' },
      h('span', { class: 'rec-log__what' },
        h('strong', {}, hasText(`recpage.history.${e.action}`) ? t(`recpage.history.${e.action}`) : t('recpage.history.other')),
        ' · ',
        e.fields.map((k) => (model.byKey.has(k) ? pick(model.byKey.get(k).name) : k)).join(', '),
        e.by && e.by.name ? ` · ${e.by.name}` : ''),
      h('time', { class: 'rec-log__time', datetime: e.at }, formatDateTime(e.at)))));
  });
}
