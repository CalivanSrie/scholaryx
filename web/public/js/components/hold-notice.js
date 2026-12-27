import { h, icon } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { formatDateTime } from '../core/format.js';
import { confirmBox } from './confirm.js';

const STYLES = '/css/components/hold-notice.css';

const flat = (v) => (Array.isArray(v) ? v.map((x) => String(x).trim().toLowerCase()).filter(Boolean).sort().join(',') : String(v ?? '').trim());

export const differs = (before, after, keys) => keys.some((k) => flat(before && before[k]) !== flat(after && after[k]));

export function confirmSourceHold() {
  return confirmBox(t('hold.sourceConfirm'), { title: t('hold.sourceTitle'), confirmLabel: t('hold.sourceSave') });
}

function holdBanner(me) {
  const hold = me && me.hold;
  if (!hold || !hold.until || Date.parse(hold.until) <= Date.now()) return null;
  const contact = hold.contact ? t('hold.bannerContact', { contact: hold.contact }) : t('hold.bannerContactOffice');
  return h('div', { class: 'hold-banner' },
    icon('alert'),
    h('div', { class: 'hold-banner__text' },
      h('p', { class: 'hold-banner__title', role: 'status' }, t('hold.bannerTitle', { until: formatDateTime(hold.until) })),
      h('p', { class: 'hold-banner__hint' }, t('hold.bannerBody'), ' ', contact),
    ),
  );
}

function stylesReady() {
  return new Promise((done) => {
    const link = h('link', { rel: 'stylesheet', href: STYLES });
    link.addEventListener('load', done, { once: true });
    link.addEventListener('error', done, { once: true });
    document.head.append(link);
  });
}

export async function showHold(me) {
  const banner = holdBanner(me);
  const cards = document.querySelector('.home__summary');
  const bar = document.querySelector('.app-main > .topbar');
  if (!banner || !(cards || bar)) return;
  await stylesReady();
  if (cards) cards.after(banner);
  else bar.after(h('div', { class: 'container' }, banner));
}
