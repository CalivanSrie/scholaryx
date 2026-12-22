import { h, icon } from '../core/dom.js';
import { t, pick, hasText } from '../core/i18n.js';
import { formatDateTime } from '../core/format.js';

const STEP_ICON = { done: 'check', active: 'clock', waiting: 'clock', skipped: 'x', closed: 'minus' };
const DECISION_ICON = { approve: 'check', reject: 'x', return: 'refresh' };

const who = (ref) => (ref && ref.name) || t('workflow.someone');

function decisionLine(d) {
  return h('li', { class: `case-decision case-decision--${d.action}` },
    icon(DECISION_ICON[d.action] || 'info', 'icon--sm'),
    h('div', { class: 'case-decision__body' },
      h('p', {},
        h('strong', {}, who(d.by)),
        d.onBehalfOf ? ` ${t('workflow.onBehalf', { name: who(d.onBehalfOf) })}` : '',
        ` · ${t(`workflow.decision.${d.action}`)}`),
      d.note ? h('p', { class: 'case-decision__note' }, d.note) : null,
      h('time', { class: 'case-decision__time', datetime: d.at }, formatDateTime(d.at))));
}

function stepItem(s) {
  const badges = [
    s.status === 'active' && s.overdue ? h('span', { class: 'case-badge case-badge--warn' }, t('workflow.overdue')) : null,
    s.stuck ? h('span', { class: 'case-badge case-badge--warn' }, t(s.stuckReason === 'only_approver_decided_other_step' ? 'workflow.stuckDecided' : 'workflow.stuck')) : null,
    s.mode === 'all' ? h('span', { class: 'case-badge' }, t('workflow.modeAll')) : null,
    s.parallel ? h('span', { class: 'case-badge' }, t('workflow.parallel')) : null,
    s.requireProof ? h('span', { class: 'case-badge' }, t('workflow.proofStep')) : null,
  ].filter(Boolean);
  const people = s.assignees.length ? s.assignees.map(who).join(', ') : '';
  return h('li', { class: `case-step case-step--${s.status}` },
    h('span', { class: 'case-step__dot', 'aria-hidden': 'true' }, icon(STEP_ICON[s.status] || 'clock', 'icon--sm')),
    h('div', { class: 'case-step__body' },
      h('p', { class: 'case-step__name' }, pick(s.name), h('span', { class: 'case-step__state' }, t(`workflow.stepStatus.${s.status}`))),
      people && s.status !== 'skipped' ? h('p', { class: 'case-step__who' }, t('workflow.assignees', { names: people })) : null,
      s.status === 'active' && s.dueAt ? h('p', { class: 'case-step__due' }, t('workflow.due', { date: formatDateTime(s.dueAt) })) : null,
      badges.length ? h('p', { class: 'case-step__badges' }, badges) : null,
      s.decisions.length ? h('ul', { class: 'case-decisions' }, s.decisions.map(decisionLine)) : null));
}

function historyItem(e) {
  const parts = [hasText(`workflow.history.${e.action}`) ? t(`workflow.history.${e.action}`) : t(`approvals.history.${e.action}`)];
  if (e.by) parts.push(who(e.by));
  if (e.onBehalfOf) parts.push(t('workflow.onBehalf', { name: who(e.onBehalfOf) }));
  return h('li', { class: 'case-history__item' },
    h('time', { datetime: e.at }, formatDateTime(e.at)),
    h('span', {}, parts.join(' · ')),
    e.note ? h('span', { class: 'case-history__note' }, e.note) : null);
}

export function caseStatus(status) {
  return h('span', { class: `case-status case-status--${status}` }, t(`workflow.status.${status}`));
}

export function caseTimeline(view, { history = true } = {}) {
  const steps = h('ol', { class: 'case-steps', 'aria-label': t('workflow.steps') }, view.steps.map(stepItem));
  if (!history || !view.history.length) return h('div', { class: 'case-timeline' }, steps);
  return h('div', { class: 'case-timeline' },
    steps,
    h('details', { class: 'case-history' },
      h('summary', {}, t('workflow.historyTitle', { count: view.history.length })),
      h('ol', {}, [...view.history].reverse().map(historyItem))));
}
