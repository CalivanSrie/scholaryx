import { h, icon } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { formatDateTime } from '../core/format.js';
import { confirmBox } from './confirm.js';

const flat = (v) => (Array.isArray(v) ? v.map((x) => String(x).trim().toLowerCase()).filter(Boolean).sort().join(',') : String(v ?? '').trim());

export const differs = (before, after, keys) => keys.some((k) => flat(before && before[k]) !== flat(after && after[k]));

export function confirmSourceHold() {
  return confirmBox(t('hold.sourceConfirm'), { title: t('hold.sourceTitle'), confirmLabel: t('hold.sourceSave') });
}

export function holdBanner(me) {
  const hold = me && me.hold;
  if (!hold || !hold.until || Date.parse(hold.until) <= Date.now()) return null;
  const contact = hold.contact ? t('hold.bannerContact', { contact: hold.contact }) : t('hold.bannerContactOffice');
  return h('div', { class: 'hold-banner', role: 'status' },
    icon('alert'),
    h('p', { class: 'hold-banner__text' },
      h('strong', {}, t('hold.bannerTitle', { until: formatDateTime(hold.until) })),
      ' ',
      t('hold.bannerBody'),
      ' ',
      contact,
    ),
  );
}
