import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { withProof } from '../components/proof-dialog.js';
import { setUpTabs, table, field, say as sayIn } from './office-tabs.js';
import { enc, schError, amountText, momentText } from './scholarships-apply.js';
import { callsView } from './scholarships-office-calls.js';
import { applicationsView, applicationView, reviewView } from './scholarships-office-review.js';
import { pager as pagerBar } from '../components/pager.js';

const P = 'scho';
const PAGE = 50;
const REASONS = ['ineligible', 'left', 'error'];
const REPORT_STATUSES = ['submitted', 'returned', 'awarded', 'not_awarded', 'withdrawn'];
const say = (text, how = {}) => {
  sayIn(P, text, how);
  $(`#${P}-message`).classList.toggle('sch-warn', Boolean(text && how.bad));
};

function showIn(name, fill) {
  document.querySelectorAll(`.${P}-view`).forEach((v) => { v.hidden = v.id !== `${P}-view-${name}`; });
  const box = $(`#${P}-view-${name}`);
  box.hidden = false;
  return fill(box).catch((err) => say(schError(err), { bad: true }));
}

function openApps(callId, back) {
  return showIn('calls', (box) => applicationsView(box, callId, { say, back }));
}

async function caseView(caseId, back) {
  const { case: c } = await api(`/workflow/cases/${enc(caseId)}`);
  const row = (c.details || []).find((d) => d.key === 'applicationId');
  if (!row || !row.value) {
    say(t('scholarships.caseMissing'));
    return;
  }
  await showIn('case', (box) => applicationView(box, row.value, { say, back }));
}

async function awardsView(box, filters = { status: 'active', offset: 0 }) {
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(filters.offset) });
  if (filters.status) qs.set('status', filters.status);
  const data = await api(`/scholarships/office/awards?${qs}`);
  const reload = () => awardsView(box, filters);
  const status = h('select', {}, h('option', { value: '' }, t('scholarships.allStatuses')), ...['active', 'withdrawn', 'declined'].map((s) => h('option', { value: s, selected: s === filters.status }, t(`scholarships.awardState.${s}`))));
  const bar = h('form', { class: 'sch-bar' }, field(t('scholarships.statusLabel'), status), h('button', { type: 'submit', class: 'btn btn--outline' }, t('scholarships.filter')));
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    awardsView(box, { status: status.value, offset: 0 }).catch((err) => say(schError(err), { bad: true }));
  });
  const rows = data.items.map((w) => {
    let action = '-';
    if (w.status === 'active') {
      const reason = h('select', {}, ...REASONS.map((r) => h('option', { value: r }, t(`scholarships.endReason.${r}`))));
      const b = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('scholarships.withdrawAward'));
      b.addEventListener('click', async () => {
        b.setAttribute('aria-busy', 'true');
        try {
          await withProof((proof) => api(`/scholarships/office/awards/${enc(w.id)}/withdraw`, { method: 'POST', body: { version: w.version, reason: reason.value, ...proof } }));
          await reload();
        } catch (err) {
          say(schError(err), { bad: true });
        } finally {
          b.removeAttribute('aria-busy');
        }
      });
      action = h('div', { class: 'sch-actions sch-actions--stack' }, field(t('scholarships.reason'), reason), b);
    }
    return [
      w.call ? `${w.call.code} ${pick(w.call.name)}` : '-', w.student ? `${w.student.studentId} ${w.student.name}` : '-', amountText(w.amountSatang, w.currency), w.termId || '-',
      t(`scholarships.payout.${w.payout}`), w.creditStatus ? t(`scholarships.credit.${w.creditStatus}`) : '-', t(`scholarships.awardState.${w.status}`), momentText(w.at), action,
    ];
  });
  box.replaceChildren(
    bar,
    data.items.length
      ? table(P, [t('scholarships.call'), t('scholarships.student'), t('scholarships.amount'), t('scholarships.term'), t('scholarships.payoutLabel'), t('scholarships.creditLabel'), t('scholarships.statusLabel'), t('scholarships.when'), ''], rows)
      : h('p', { class: 'empty' }, t('scholarships.noAwards')),
    pager(filters.offset, data.total, (offset) => awardsView(box, { ...filters, offset })),
  );
}

function pager(offset, total, go) {
  if (total <= PAGE) return '';
  return pagerBar({ offset, size: PAGE, total, go, keys: { prev: 'scholarships.prev', next: 'scholarships.next', of: 'scholarships.pageOf' } });
}

async function reportView(box, filters = { offset: 0 }) {
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(filters.offset) });
  const data = await api(`/scholarships/office/report?${qs}`);
  const split = (r) => REPORT_STATUSES.filter((s) => r.statuses[s]).map((s) => `${t(`scholarships.status.${s}`)} ${r.statuses[s]}`).join(' · ');
  const rows = data.rows.map((r) => [`${r.code || r.callId} ${pick(r.name)}`.trim(), String(r.count), split(r), String(r.awards), amountText(r.awardedSatang, r.currency)]);
  box.replaceChildren(
    rows.length
      ? table(P, [t('scholarships.call'), t('scholarships.count'), t('scholarships.statusLabel'), t('scholarships.awardsMade'), t('scholarships.awardedTotal')], rows)
      : h('p', { class: 'empty' }, t('scholarships.noReport')),
    pager(filters.offset, data.total, (offset) => reportView(box, { offset })),
  );
}

async function settingsView(box) {
  const data = await api('/scholarships/settings');
  const ints = ['maxOpen', 'minReviews', 'declineDays'];
  const inputs = Object.fromEntries(ints.map((k) => [k, h('input', { type: 'number', step: '1', min: '0', value: String(data.settings[k]), inputmode: 'numeric' })]));
  const statement = h('input', { type: 'checkbox', checked: data.settings.statement });
  const error = h('p', { class: 'sch-warn', role: 'alert', hidden: true });
  const form = h('form', { method: 'post', class: 'sch-form' }, ...ints.map((k) => field(t(`scholarships.setting.${k}`), inputs[k])),
    h('label', { class: 'sch-check' }, statement, t('scholarships.setting.statement')), error,
    h('div', { class: 'sch-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('scholarships.save'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    try {
      await withProof((proof) => api('/scholarships/settings', { method: 'POST', body: { ...Object.fromEntries(ints.map((k) => [k, Number.parseInt(inputs[k].value, 10)])), statement: statement.checked, ...proof } }));
      say(t('scholarships.saved'));
    } catch (err) {
      error.textContent = schError(err);
      error.hidden = false;
    }
  });
  box.replaceChildren(form);
}

start(async () => {
  const { me } = await boot({ page: 'scholarships-office', titleKey: 'scholarships.officeTitle' });
  const s = (me && me.scholarships) || {};
  let show = null;
  const back = () => {
    $(`#${P}-view-case`).hidden = true;
    return show();
  };
  document.querySelectorAll(`#${P}-tabs [role="tab"]`).forEach((tab) => tab.addEventListener('click', () => { $(`#${P}-view-case`).hidden = true; }));
  show = setUpTabs(P, 'scholarships-office', [s.office ? 'calls' : '', s.office || s.reviewing ? 'review' : '', s.award ? 'awards' : '', s.office ? 'report' : '', s.root ? 'settings' : ''], {
    calls: (box) => callsView(box, { say, openApps: (id) => openApps(id, back) }),
    review: (box) => reviewView(box, { say, openApps: (id) => openApps(id, back) }),
    awards: (box) => awardsView(box),
    report: (box) => reportView(box),
    settings: (box) => settingsView(box),
  });
  const params = new URLSearchParams(location.search);
  const caseId = params.get('case');
  const callId = params.get('call');
  if (caseId) await caseView(caseId, back).catch((err) => say(schError(err), { bad: true }));
  else if (callId && s.office) await openApps(callId, back);
  else await show();
  window.addEventListener('hashchange', show);
});
