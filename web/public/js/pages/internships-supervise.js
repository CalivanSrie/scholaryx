import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { enc, PAGE, inError, field, btn, pager, day, span, when, badge, resultBadge, facts, nameOf, safeLink, scoreForm, evaluationBlock } from './internships-common.js';
import { renderLogs } from './internships-logs.js';

const SYSTEM_NOTES = ['seats_full', 'registration_taken', 'company_inactive'];

const WAIVE = ['no_response', 'company_closed', 'other'];

function addressText(c) {
  const a = (c && c.address) || {};
  return [a.line1, a.line2, a.city, a.region, a.postalCode, c && c.country].filter(Boolean).join(', ');
}

function linkBox(i, say) {
  const out = h('div', { class: 'in-card' }, h('h4', { class: 'in-subtitle' }, t('internships.linkTitle')));
  if (i.status !== 'approved' || i.evaluations.mentor || i.evaluations.mentorWaived) return null;
  out.append(h('p', { class: 'in-hint' }, i.link.active ? t('internships.linkActive', { at: when(i.link.expiresAt) }) : t('internships.linkNone')),
    h('p', { class: 'in-hint' }, t('internships.linkFrom', { date: day(i.evaluateFrom) })));
  if (i.evaluationOpen === false) return out;
  const shown = h('div', { class: 'in-link', hidden: true });
  out.append(btn(t(i.link.active ? 'internships.linkReplace' : 'internships.linkCreate'), async () => {
    const res = await api(`/internships/${enc(i.id)}/link`, { method: 'POST', body: { version: i.version } });
    i.version = res.version;
    const url = h('input', { type: 'text', readonly: true, value: res.url, class: 'field__input', 'aria-label': t('internships.linkTitle') });
    const copy = btn(t('internships.copy'), async () => {
      await navigator.clipboard.writeText(res.url);
      copy.textContent = t('internships.copied');
    });
    shown.replaceChildren(h('p', { class: 'in-warn' }, t('internships.linkOnce', { at: when(res.expiresAt) })), url, h('div', { class: 'in-actions' }, copy));
    shown.hidden = false;
    url.select();
  }, 'btn--primary', say), shown);
  return out;
}

function supervisorForms(i, reload, say) {
  if (i.status !== 'approved') return [];
  if (i.evaluationOpen === false) return [h('p', { class: 'in-hint' }, t('internships.evaluationFrom', { date: day(i.evaluateFrom) }))];
  const out = [];
  const given = i.evaluations.supervisor ? i.evaluations.supervisor.scores : {};
  const scores = scoreForm(i.criteria, given);
  const error = h('p', { class: 'in-warn', role: 'alert', hidden: true });
  const evalForm = h('form', { class: 'in-form' }, h('h4', { class: 'in-subtitle' }, t('internships.supervisorEvaluation')), scores.node, error,
    h('div', { class: 'in-actions' }, h('button', { type: 'submit', class: 'btn btn--primary btn--sm' }, t('internships.saveEvaluation'))));
  evalForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const s = scores.read();
    if (!s) {
      error.textContent = t('internships.scoreAll');
      error.hidden = false;
      return;
    }
    try {
      await api(`/internships/${enc(i.id)}/evaluation`, { method: 'POST', body: { version: i.version, scores: s } });
      await reload();
    } catch (err) {
      error.textContent = inError(err);
      error.hidden = false;
    }
  });
  out.push(evalForm);
  const suggestion = i.evaluations.suggestion;
  if (i.evaluations.supervisor && (i.evaluations.mentor || i.evaluations.mentorWaived)) {
    const result = h('select', {}, ...['pass', 'fail'].map((r) => h('option', { value: r, selected: r === suggestion }, t(`internships.result.${r}`))));
    out.push(h('div', { class: 'in-card' }, h('h4', { class: 'in-subtitle' }, t('internships.resultTitle')),
      suggestion ? h('p', { class: 'in-note' }, t('internships.suggestion', { result: t(`internships.result.${suggestion}`), percent: i.evaluations.passPercent })) : null,
      field(t('internships.resultLabel'), result),
      h('div', { class: 'in-actions' }, btn(t('internships.setResult'), async () => {
        await api(`/internships/${enc(i.id)}/result`, { method: 'POST', body: { version: i.version, result: result.value } });
        await reload();
      }, 'btn--primary', say))));
  }
  return out;
}

function officeForms(i, reload, say) {
  const out = [];
  if (['pending', 'returned', 'approved'].includes(i.status)) {
    const q = h('input', { type: 'search', maxlength: '60' });
    const pickOne = h('select', {}, h('option', { value: '' }, t('internships.pickSupervisor')));
    q.addEventListener('change', async () => {
      try {
        const data = await api(`/internships/office/supervisors?q=${enc(q.value.trim())}`);
        pickOne.replaceChildren(h('option', { value: '' }, t('internships.pickSupervisor')), ...data.items.map((u) => h('option', { value: u.id }, u.name)));
      } catch (err) {
        say(inError(err));
      }
    });
    out.push(h('div', { class: 'in-card' }, h('h4', { class: 'in-subtitle' }, t('internships.supervisorTitle')),
      h('div', { class: 'in-grid-fields' }, field(t('internships.findPerson'), q), field(t('internships.supervisor'), pickOne)),
      h('div', { class: 'in-actions' }, btn(t('internships.assign'), async () => {
        await api(`/internships/office/${enc(i.id)}/supervisor`, { method: 'POST', body: { version: i.version, supervisorId: pickOne.value } });
        await reload();
      }, 'btn--primary', say))));
  }
  if (i.status === 'approved' && !i.evaluations.mentor && !i.evaluations.mentorWaived) {
    const reason = h('select', {}, ...WAIVE.map((r) => h('option', { value: r }, t(`internships.waive.${r}`))));
    out.push(h('div', { class: 'in-card' }, h('h4', { class: 'in-subtitle' }, t('internships.waiveTitle')), field(t('internships.reason'), reason),
      h('div', { class: 'in-actions' }, btn(t('internships.waiveMentor'), async () => {
        await api(`/internships/office/${enc(i.id)}/waive-mentor`, { method: 'POST', body: { version: i.version, reason: reason.value } });
        await reload();
      }, 'btn--outline', say))));
  }
  if (i.status === 'approved') {
    const reason = h('input', { type: 'text', maxlength: '300' });
    out.push(h('div', { class: 'in-card' }, h('h4', { class: 'in-subtitle' }, t('internships.cancelTitle')), field(t('internships.reason'), reason),
      h('div', { class: 'in-actions' }, btn(t('internships.cancelInternship'), async () => {
        await api(`/internships/office/${enc(i.id)}/cancel`, { method: 'POST', body: { version: i.version, reason: reason.value } });
        await reload();
      }, 'btn--outline', say))));
  }
  if (i.status === 'done') {
    const result = h('select', {}, ...['pass', 'fail'].map((r) => h('option', { value: r, selected: r !== i.result }, t(`internships.result.${r}`))));
    const reason = h('input', { type: 'text', maxlength: '300' });
    out.push(h('div', { class: 'in-card' }, h('h4', { class: 'in-subtitle' }, t('internships.correctTitle')), h('div', { class: 'in-grid-fields' }, field(t('internships.resultLabel'), result), field(t('internships.reason'), reason)),
      h('div', { class: 'in-actions' }, btn(t('internships.correctResult'), async () => {
        await api(`/internships/office/${enc(i.id)}/result`, { method: 'POST', body: { version: i.version, result: result.value, reason: reason.value } });
        await reload();
      }, 'btn--outline', say))));
  }
  if (i.caseId) out.push(h('a', { class: 'btn btn--outline btn--sm', href: `/inbox?view=mine&open=${enc(i.caseId)}` }, t('internships.openCase')));
  return out;
}

export async function staffDetail(box, url, { mode, say }) {
  const data = await api(url);
  const i = data.internship;
  const reload = () => staffDetail(box, url, { mode, say }).catch((err) => say(inError(err)));
  const c = i.company || {};
  const k = c.contact || {};
  const m = i.mentor || {};
  const site = c.website ? safeLink(c.website) : null;
  const title = h('h2', { class: 'in-title', tabindex: '-1' }, `${i.student.name} · ${nameOf(c)}`);
  const ev = data.evaluations;
  const logsBox = h('section', { class: 'in-logs' });
  const cur = { ...i, evaluations: ev };
  box.replaceChildren(
    title,
    h('div', { class: 'in-badges' }, badge(i.status), i.result ? resultBadge(i.result) : null),
    facts([
      [t('internships.student'), `${i.student.name} (${i.student.studentId})`],
      [t('internships.unit'), i.unit ? pick(i.unit) : '-'],
      [t('internships.term'), i.termId],
      [t('internships.kindLabel'), t(`internships.kind.${i.kind}`)],
      [t('internships.dates'), span(i.fromDate, i.toDate)],
      [t('internships.role'), i.role],
      i.placement ? [t('internships.placement'), `${pick(i.placement.title)} (${i.placement.taken}/${i.placement.seats})`] : null,
      [t('internships.company'), `${nameOf(c)}${c.status === 'proposed' ? ` · ${t('internships.proposed')}` : ''}`],
      [t('internships.address'), addressText(c)],
      c.registrationNo ? [t('internships.f.registrationNo'), c.registrationNo] : null,
      site ? [t('internships.website'), site] : null,
      [t('internships.companyContact'), [k.name, k.email, k.phone].filter(Boolean).join(' · ')],
      [t('internships.mentor'), [m.name, m.title, m.email, m.phone].filter(Boolean).join(' · ')],
      [t('internships.supervisor'), i.supervisor ? i.supervisor.name : t('internships.notYet')],
      i.note ? [t('internships.note'), SYSTEM_NOTES.includes(i.note) ? t(`internships.systemNote.${i.note}`) : i.note] : null,
    ]),
    h('h3', { class: 'in-subtitle' }, t('internships.evaluations')),
    ev.mentor ? evaluationBlock(ev.mentor, t('internships.mentorEvaluation')) : h('p', { class: 'in-hint' }, ev.mentorWaived ? t('internships.mentorWaivedBecause', { reason: t(`internships.waive.${ev.mentorWaived.reason}`) }) : t('internships.noMentorEvaluation')),
    evaluationBlock(ev.supervisor, t('internships.supervisorEvaluation')) || '',
    linkBox(cur, say) || '',
    ...(mode === 'supervisor' ? supervisorForms(cur, reload, say) : officeForms(cur, reload, say)),
    logsBox,
  );
  if (['approved', 'done', 'cancelled'].includes(i.status)) await renderLogs(logsBox, i, { supervisor: mode === 'supervisor', onError: (err) => say(inError(err)) }).catch(() => logsBox.replaceChildren());
  title.focus();
}

export async function supervisingView(box, say, f = { offset: 0, status: '', q: '', id: new URLSearchParams(location.search).get('id') || '' }) {
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(f.offset) });
  if (f.status) qs.set('status', f.status);
  if (f.q) qs.set('q', f.q);
  const data = await api(`/internships/supervising?${qs}`);
  const status = h('select', {}, h('option', { value: '' }, t('internships.allStatuses')), ...['approved', 'done'].map((s) => h('option', { value: s, selected: s === f.status }, t(`internships.status.${s}`))));
  const q = h('input', { type: 'search', maxlength: '60', value: f.q });
  const bar = h('form', { class: 'in-bar', role: 'search' }, field(t('internships.statusLabel'), status), field(t('internships.search'), q), h('button', { type: 'submit', class: 'btn btn--outline' }, t('internships.filter')));
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    supervisingView(box, say, { offset: 0, status: status.value, q: q.value.trim(), id: '' }).catch((err) => say(inError(err)));
  });
  const detail = h('section', { class: 'in-panel', hidden: true });
  const list = h('ul', { class: 'in-list' }, ...data.items.map((i) => {
    const b = h('button', { type: 'button', class: 'in-result' }, h('span', { class: 'in-result__name' }, `${i.student.name} (${i.student.studentId})`),
      h('span', { class: 'in-hint' }, `${i.company ? pick(i.company.name) : '-'} · ${span(i.fromDate, i.toDate)}`),
      h('span', { class: 'in-hint' }, t('internships.logCounts', { submitted: i.logs.submitted, reviewed: i.logs.reviewed })),
      h('span', { class: 'in-badges' }, badge(i.status), i.mentorDone ? h('span', { class: 'in-status in-status--approved' }, t('internships.mentorDone')) : null, i.result ? resultBadge(i.result) : null));
    b.addEventListener('click', () => {
      detail.hidden = false;
      staffDetail(detail, `/internships/supervising/${enc(i.id)}`, { mode: 'supervisor', say }).catch((err) => say(inError(err)));
    });
    return h('li', {}, b);
  }));
  box.replaceChildren(bar, data.items.length ? list : h('p', { class: 'in-hint' }, t('internships.noInterns')),
    pager(f.offset, data.total, (offset) => supervisingView(box, say, { ...f, offset, id: '' }).catch((err) => say(inError(err)))), detail);
  if (f.id && /^int_[0-9a-f-]{36}$/.test(f.id)) {
    detail.hidden = false;
    await staffDetail(detail, `/internships/supervising/${enc(f.id)}`, { mode: 'supervisor', say }).catch((err) => {
      detail.hidden = true;
      say(inError(err));
    });
  }
}
