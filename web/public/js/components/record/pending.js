import { h } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { t, pick } from '../../core/i18n.js';
import { formatDateTime } from '../../core/format.js';
import { toast } from '../../core/toast.js';
import { errorText } from '../../core/errors.js';
import { confirmBox } from '../confirm.js';
import { caseTimeline } from '../case-timeline.js';
import { groupTitle } from './format.js';

const CLOSED = ['rejected', 'returned', 'stale', 'withdrawn'];
const SHOWN_CLOSED = 5;

const namesOf = (model, fields) => fields.map((k) => (model.byKey.has(k) ? pick(model.byKey.get(k).name) : k)).join(', ');

export const caseOf = (id) => api(`/workflow/cases/${encodeURIComponent(id)}`).then((r) => r.case).catch(() => null);

export const reasonOf = (c) => {
  const entry = c ? [...c.history].reverse().find((e) => (e.action === 'reject' || e.action === 'return') && e.note) : null;
  return entry ? entry.note : '';
};

function timeline(caseId) {
  const body = h('div', { class: 'rec-timeline__body' });
  const box = h('details', { class: 'rec-timeline' }, h('summary', {}, t('recpage.whereNow')), body);
  let loaded = false;
  box.addEventListener('toggle', async () => {
    if (!box.open || loaded) return;
    loaded = true;
    const c = await caseOf(caseId);
    if (c) body.replaceChildren(caseTimeline(c));
    else body.replaceChildren(h('p', { class: 'rec-group__note' }, t('recpage.noTimeline')));
  });
  return box;
}

function pendingCard(model, p, { own, onWithdrawn }) {
  const withdraw = own ? h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('recpage.withdraw')) : null;
  if (withdraw) {
    withdraw.addEventListener('click', async () => {
      if (!(await confirmBox(t('recpage.withdrawConfirm'), { confirmLabel: t('recpage.withdraw') }))) return;
      withdraw.setAttribute('aria-busy', 'true');
      try {
        await api(`/records/changes/${encodeURIComponent(p.id)}/withdraw`, { method: 'POST', body: {} });
        toast(t('recpage.withdrawn'));
        await onWithdrawn();
      } catch (err) {
        toast(errorText(err), { tone: 'error' });
      } finally {
        withdraw.removeAttribute('aria-busy');
      }
    });
  }
  return h('li', { class: 'rec-card' },
    h('div', { class: 'rec-card__head' },
      h('h3', { class: 'rec-card__title' }, groupTitle(p.group)),
      h('span', { class: 'status-tag rec-tag rec-tag--wait' }, t('recpage.waiting'))),
    h('p', { class: 'rec-card__fields' }, namesOf(model, p.fields)),
    p.awaiting === 'email' ? h('p', { class: 'rec-group__note rec-group__note--wait', role: 'note' }, t('recpage.awaitingEmail')) : null,
    p.caseId ? timeline(p.caseId) : null,
    withdraw);
}

export function pendingSection(model, data, { own, onWithdrawn }) {
  if (!data.pending.length) return null;
  return h('section', { class: 'rec-group', 'aria-labelledby': 'rec-pending-title' },
    h('h2', { class: 'rec-group__title', id: 'rec-pending-title' }, t('recpage.pendingTitle')),
    h('p', { class: 'rec-group__note' }, t('recpage.pendingNote')),
    h('ul', { class: 'rec-cards' }, data.pending.map((p) => pendingCard(model, p, { own, onWithdrawn }))));
}

export async function closedSection(model) {
  let list;
  try {
    list = (await api('/records/me/changes')).changes;
  } catch {
    return null;
  }
  const shown = list.filter((c) => CLOSED.includes(c.status)).slice(0, SHOWN_CLOSED);
  if (!shown.length) return null;
  const items = await Promise.all(shown.map(async (c) => {
    const reason = c.status === 'rejected' || c.status === 'returned' ? reasonOf(c.caseId ? await caseOf(c.caseId) : null) : '';
    return h('li', { class: 'rec-card' },
      h('div', { class: 'rec-card__head' },
        h('h3', { class: 'rec-card__title' }, groupTitle(c.group)),
        h('span', { class: `status-tag rec-tag rec-tag--${c.status === 'withdrawn' || c.status === 'stale' ? 'plain' : 'warn'}` }, t(`recpage.status.${c.status}`))),
      h('p', { class: 'rec-card__fields' }, namesOf(model, c.fields)),
      h('p', { class: 'rec-card__meta' }, formatDateTime(c.decidedAt || c.createdAt)),
      reason ? h('p', { class: 'rec-card__reason' }, h('strong', {}, t('recpage.reason')), ' ', reason) : null,
      c.status === 'stale' ? h('p', { class: 'rec-card__reason' }, t('recpage.staleNote')) : null);
  }));
  return h('section', { class: 'rec-group', 'aria-labelledby': 'rec-closed-title' },
    h('h2', { class: 'rec-group__title', id: 'rec-closed-title' }, t('recpage.closedTitle')),
    h('ul', { class: 'rec-cards' }, items));
}
