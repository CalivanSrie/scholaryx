// The bell on every signed-in page: what changed for me (GET /api/notifications), newest first.
// Opening the list marks everything as read. The count refreshes every two minutes while the page is open.
import { api } from '../core/api.js';
import { h, icon } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { formatDate, formatDateTime } from '../core/format.js';
import { MENU_ITEMS } from '../core/menus.js';

const REFRESH_MS = 2 * 60 * 1000;

const ICON = {
  status: 'clock', message: 'message', signed: 'pen', to_sign: 'pen',
  student_message: 'message', new_request: 'docs', resubmitted: 'send', announcement: 'megaphone',
  case_task: 'check-square', case_overdue: 'alert', case_decided: 'check', case_stuck: 'alert', case_effect_stuck: 'alert',
  hold: 'alert', hold_source: 'alert', hold_source_paused: 'alert', case_step: 'check', case_delegated: 'users',
};

export const plainDates = (text, format = formatDate) => String(text).replace(/\b(\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))(?![\d-])/g, (day) => (format(`${day}T12:00:00`) || day).replaceAll(' ', '\u00a0'));

export function iconFor(n) {
  if (ICON[n.kind]) return ICON[n.kind];
  const page = String(n.href || '').split(/[?#]/)[0];
  const item = page && MENU_ITEMS.find((x) => x.href.split('#')[0] === page);
  return item ? item.icon : 'bell';
}

function words(n) {
  const title = n.title ? plainDates(pick(n.title)) : n.reference || '';
  switch (n.kind) {
    case 'status': return t('notice.status', { title, status: t(`status.step.${n.status}`) });
    case 'message': return t('notice.message', { who: n.who || t('msg.staff'), title });
    case 'signed': return t(n.decision === 'signed' ? 'notice.signed' : 'notice.declined', { who: n.who, title });
    case 'to_sign': return t('notice.toSign', { who: n.who, title });
    case 'student_message': return t('notice.studentMessage', { who: n.who, title });
    case 'new_request': return t('notice.newRequest', { who: n.who, title });
    case 'resubmitted': return t('notice.resubmitted', { who: n.who, title });
    case 'announcement': return t('notice.announcement', { title });
    case 'case_task': return t('workflow.notice.task', { title });
    case 'case_overdue': return t('workflow.notice.overdue', { title });
    case 'case_decided': return t('workflow.notice.decided', { who: n.who, title, decision: t(`workflow.decision.${n.decision}`) });
    case 'case_stuck': return t('workflow.notice.stuck', { title });
    case 'case_effect_stuck': return t('approvals.notice.effectStuck', { title });
    case 'hold': return t(n.who ? 'hold.notice.account' : 'hold.notice.system', { reason: t(`hold.reason.${n.reason}`), who: n.who, until: formatDateTime(n.until) });
    case 'hold_source': return t(n.paused ? 'hold.notice.sourcePaused' : 'hold.notice.source', { source: t(`hold.source.${n.source}`), who: n.who || t('hold.someone'), until: formatDateTime(n.until) });
    case 'hold_source_paused': return t('hold.notice.sourceYou', { source: t(`hold.source.${n.source}`), until: formatDateTime(n.until) });
    default: return title;
  }
}

function ago(iso) {
  const s = Math.round((Date.parse(iso) - Date.now()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(document.documentElement.lang || 'en', { numeric: 'auto' });
  const abs = Math.abs(s);
  if (abs < 60) return rtf.format(Math.round(s), 'second');
  if (abs < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  if (abs < 7 * 86400) return rtf.format(Math.round(s / 86400), 'day');
  return formatDateTime(iso);
}

/** @returns {HTMLElement} the bell button (it keeps itself up to date) */
export function createBell() {
  const badge = h('span', { class: 'badge', hidden: true });
  const label = h('span', { class: 'app-bell__label' }, t('notice.title'));
  const bell = h('button', { type: 'button', class: 'app-bell', 'aria-haspopup': 'dialog' }, icon('bell'), label, ' ', badge);
  let last = { items: [], unread: 0 };

  const paint = () => {
    badge.hidden = !last.unread;
    badge.textContent = last.unread > 9 ? '9+' : String(last.unread);
    bell.setAttribute('aria-label', last.unread ? t('notice.titleCount', { count: last.unread }) : t('notice.title'));
  };
  // `background`: the timed refresh is not someone using the page, so it does not keep the session alive.
  const refresh = async (background = true) => {
    try {
      last = await api('/notifications', { redirectOn401: false, background });
      paint();
    } catch { /* offline or signed out: keep what we have */ }
  };

  // A double click opens one list, not two on top of each other.
  let opening = false;
  bell.addEventListener('click', async () => {
    if (opening || document.querySelector('dialog.sheet--notices[open]')) return;
    opening = true;
    try {
      await refresh(false);
    } finally {
      opening = false;
    }
    open(last.items);
    if (last.unread) {
      api('/notifications/seen', { method: 'POST', body: {}, redirectOn401: false }).catch(() => {});
      last = { ...last, unread: 0, items: last.items.map((n) => ({ ...n, unread: false })) };
      paint();
    }
  });

  paint();
  refresh();
  setInterval(() => { if (!document.hidden) refresh(); }, REFRESH_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  return bell;
}

function open(items) {
  const close = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('common.close'));
  const dialog = h('dialog', { class: 'sheet sheet--notices', 'aria-labelledby': 'notices-title' },
    h('div', { class: 'sheet__body' },
      h('div', { class: 'notices__head' },
        h('h2', { class: 'sheet__title', id: 'notices-title' }, t('notice.title')),
        close),
      items.length
        ? h('ul', { class: 'notices' }, items.map((n) => h('li', {},
          h('a', { class: `notice${n.unread ? ' notice--unread' : ''}`, href: n.href || '#' },
            h('span', { class: `notice__icon notice__icon--${n.kind}` }, icon(iconFor(n))),
            h('span', { class: 'notice__body' },
              h('span', { class: 'notice__text' }, words(n)),
              n.text ? h('span', { class: 'notice__quote' }, n.text) : null,
              n.note ? h('span', { class: 'notice__quote' }, n.note) : null,
              h('time', { class: 'notice__time', datetime: n.at }, ago(n.at))),
            n.unread ? h('span', { class: 'notice__dot', 'aria-label': t('notice.new') }) : null))))
        : h('p', { class: 'notices__empty' }, t('notice.empty'))));
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  document.body.append(dialog);
  dialog.showModal();
}
