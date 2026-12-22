import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick, formatDate } from '../core/i18n.js';
import { formatNumber } from '../core/format.js';
import { errorText } from '../core/errors.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const ready = (me) => Boolean(me && me.retention);

const dayText = (day) => (DAY.test(day || '') ? formatDate(`${day}T12:00:00Z`) : '');

function line(k) {
  const what = pick(k.name);
  const days = formatNumber(k.days);
  if (k.held) return t('retention.public.held', { what });
  const text = k.action === 'anonymise' ? t('retention.public.anonymise', { what, days }) : t('retention.public.delete', { what, days });
  return k.from ? `${text} ${t('retention.public.from', { date: dayText(k.from) })}` : text;
}

export async function render(box) {
  const list = h('div', { class: 'pv-results', 'aria-live': 'polite' }, h('p', { class: 'pv-hint' }, t('common.loading')));
  box.replaceChildren(
    h('div', { class: 'pv-panel' },
      h('h2', { class: 'pv-title' }, t('retention.public.title')),
      h('p', { class: 'pv-hint' }, t('retention.public.intro'))),
    list);
  let data;
  try {
    data = await api('/retention/kinds');
  } catch (err) {
    list.replaceChildren(h('p', { class: 'pv-warn', role: 'alert' }, errorText(err)));
    return;
  }
  if (!data.kinds.length) {
    list.replaceChildren(h('p', { class: 'pv-empty' }, t('retention.public.none')));
    return;
  }
  list.replaceChildren(h('ul', { class: 'pv-list' }, ...data.kinds.map((k) => h('li', {}, line(k)))),
    h('p', { class: 'pv-hint' }, t('retention.public.kept')));
}
