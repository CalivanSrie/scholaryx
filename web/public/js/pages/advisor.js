import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { h, icon, mailHref } from '../core/dom.js';
import { t, hasText } from '../core/i18n.js';
import { formatDate } from '../core/format.js';
import { errorText } from '../core/errors.js';
import { confirmBox } from '../components/confirm.js';
import { field, say } from './office-tabs.js';

const P = 'adv';
const STATUS_ICON = { open: 'clock', booked: 'check', held: 'check', missed: 'x', cancelled: 'x' };

const advError = (err) => (err && err.code && hasText(`advisors.error.${err.code}`) ? t(`advisors.error.${err.code}`) : errorText(err));

function weekOf(date) {
  const d = new Date(`${date}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - back * 864e5).toISOString().slice(0, 10);
}

function whenText(a) {
  return t('advisors.when', { date: formatDate(a.date), start: a.start, end: a.end });
}

function placeText(a) {
  const mode = t(`advisors.mode.${a.mode}`);
  return a.place ? `${mode} · ${a.place}` : mode;
}

function statusBadge(status) {
  return h('span', { class: `adv-status adv-status--${status}` }, icon(STATUS_ICON[status] || 'info'), t(`advisors.status.${status}`));
}

function openTimes(data, reload) {
  if (!data.open.length) return h('p', { class: 'adv-hint' }, t('advisors.noOpen'));
  const weeks = new Map();
  for (const a of data.open) {
    const w = weekOf(a.date);
    if (!weeks.has(w)) weeks.set(w, []);
    weeks.get(w).push(a);
  }
  return h('div', { class: 'adv-section' }, ...[...weeks.entries()].map(([w, list]) => h('div', { class: 'adv-week' },
    h('h3', { class: 'adv-week__title' }, t('advisors.weekOf', { date: formatDate(w) })),
    h('ul', { class: 'adv-rows' }, ...list.map((a) => {
      const topic = h('input', { type: 'text', maxlength: '200', autocomplete: 'off' });
      const form = h('form', { class: 'adv-row__form' }, field(t('advisors.topicOptional'), topic), h('button', { type: 'submit', class: 'btn btn--primary btn--sm' }, t('advisors.book')));
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const submit = form.querySelector('button[type="submit"]');
        submit.setAttribute('aria-busy', 'true');
        try {
          await api(`/advisors/me/appointments/${encodeURIComponent(a.id)}/book`, { method: 'POST', body: { topic: topic.value.trim() } });
          say(P, t('advisors.booked'));
          await reload();
        } catch (err) {
          say(P, advError(err));
        } finally {
          submit.removeAttribute('aria-busy');
        }
      });
      return h('li', { class: 'adv-row' }, h('div', { class: 'adv-row__main' }, h('span', { class: 'adv-row__when' }, whenText(a)), h('span', {}, placeText(a))), form);
    })))));
}

function myAppointments(data, reload) {
  if (!data.appointments.length) return h('p', { class: 'adv-hint' }, t('advisors.noAppointments'));
  const now = Date.now();
  return h('ul', { class: 'adv-rows' }, ...data.appointments.map((a) => {
    const parts = [h('span', { class: 'adv-row__when' }, whenText(a)), h('span', {}, placeText(a))];
    if (a.link) parts.push(h('a', { href: a.link, target: '_blank', rel: 'noopener noreferrer' }, t('advisors.joinOnline')));
    if (a.topic) parts.push(h('span', {}, t('advisors.topicIs', { topic: a.topic })));
    const side = [statusBadge(a.status)];
    if (a.cancellable && Date.parse(a.startsAt) > now) {
      const cancel = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('advisors.cancel'));
      cancel.addEventListener('click', async () => {
        if (!(await confirmBox(t('advisors.cancelConfirm', { when: whenText(a) }), { danger: true, confirmLabel: t('advisors.cancel') }))) return;
        try {
          await api(`/advisors/me/appointments/${encodeURIComponent(a.id)}/cancel`, { method: 'POST', body: { version: a.version } });
          say(P, t('advisors.cancelled'));
          await reload();
        } catch (err) {
          say(P, advError(err));
        }
      });
      side.push(cancel);
    }
    return h('li', { class: 'adv-row' }, h('div', { class: 'adv-row__main' }, ...parts), h('div', { class: 'adv-actions' }, ...side));
  }));
}

function sharedNotes(data) {
  if (!data.notes.length) return h('p', { class: 'adv-hint' }, t('advisors.noSharedNotes'));
  return h('div', { class: 'adv-section' }, ...data.notes.map((n) => h('article', { class: 'adv-note' },
    h('p', { class: 'adv-note__meta' }, `${formatDate(n.on)} · ${t(`advisors.kind.${n.kind}`)}${n.by && n.by.name ? ` · ${n.by.name}` : ''}`),
    h('p', { class: 'adv-note__text' }, n.text))));
}

async function mine(box, session) {
  const data = await api('/advisors/me');
  const reload = () => mine(box, session);
  if (!data.advisor) {
    box.replaceChildren(h('p', { class: 'adv-hint' }, t('advisors.noAdvisor')));
    return;
  }
  const card = h('div', { class: 'adv-card' }, h('div', { class: 'adv-who' }, icon('user'), h('span', { class: 'adv-who__name' }, data.advisor.name)));
  if (data.confirmed && data.advisor.email) card.append(h('a', { href: mailHref(data.advisor.email) }, data.advisor.email));
  if (!data.confirmed) {
    box.replaceChildren(card);
    return;
  }
  const parts = [card,
    h('section', { class: 'adv-section' }, h('h2', { class: 'adv-title' }, t('advisors.openTimes')), h('p', { class: 'adv-hint' }, t('advisors.bookLimit', { n: String(data.maxBooked) })), openTimes(data, reload)),
    h('section', { class: 'adv-section' }, h('h2', { class: 'adv-title' }, t('advisors.myAppointments')), myAppointments(data, reload)),
  ];
  if (session.notes) parts.push(h('section', { class: 'adv-section' }, h('h2', { class: 'adv-title' }, t('advisors.sharedNotes')), sharedNotes(data)));
  box.replaceChildren(...parts);
}

start(async () => {
  const { me } = await boot({ page: 'advisor', titleKey: 'advisors.myTitle' });
  const session = (me && me.advisors) || {};
  const box = document.getElementById('adv-view-mine');
  try {
    await mine(box, session);
  } catch (err) {
    say(P, advError(err));
  }
});
