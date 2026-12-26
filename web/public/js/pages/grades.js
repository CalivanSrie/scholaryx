import { boot, start } from '../core/boot.js';
import { api, ApiError } from '../core/api.js';
import { appHeaders } from '../core/app-shell.js';
import { $, h } from '../core/dom.js';
import { t, pick, formatDate, getLang, enabledLanguages } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { tell } from '../core/page-message.js';
import { featureOn } from '../core/features.js';
import { toast } from '../core/toast.js';
import { withProof } from '../components/proof-dialog.js';
import { docRow } from '../components/doc-list.js';
import { renderTerms, decimalsOf, sumValue, sumLabel, SUM_KEYS } from './grades-terms.js';
import { renderTrend } from './grades-trend.js';
import { setUpWhatIf } from './grades-whatif.js';
import { setUpTarget } from './grades-target.js';
import { printHead } from './print-head.js';

const ERRORS = {
  no_grades: 'gradepage.error.noGrades',
  grades_locked: 'gradepage.error.gradesLocked',
  transcript_pending: 'gradepage.error.pending',
  appeal_window_closed: 'gradepage.error.appealClosed',
  appeal_open: 'gradepage.error.appealOpen',
  docgen_grades_hidden: 'gradepage.error.hidden',
};
const MAX_SCORE_TERMS = 3;
const VIEW_KEYS = { transcript: 'gradepage.views.transcript', graduation: 'gradepage.view.graduation', standing: 'gradepage.view.standing', transfer: 'gradepage.view.transfer', advising: 'gradepage.view.advising', scholarship: 'gradepage.view.scholarship' };

const messageOf = (err) => (err && ERRORS[err.code] ? t(ERRORS[err.code]) : errorText(err));

const say = (text) => tell($('#gp-message'), text);

const allRows = (data) => (data.terms || []).flatMap((term) => term.rows || []);
const anyLocked = (data) => allRows(data).some((r) => r.locked);

function drawLock(data) {
  const box = $('#gp-lock');
  box.hidden = !anyLocked(data);
  const link = $('#gp-lock-link');
  const href = data.lockLink && typeof data.lockLink.href === 'string' && /^\/(?!\/)[\w\-./?=&#]*$/.test(data.lockLink.href) ? data.lockLink.href : '';
  link.hidden = !href;
  if (href) {
    link.href = href;
    link.textContent = pick(data.lockLink.label) || t('gradepage.lock.go');
  }
}

function drawOverview(data) {
  const d = decimalsOf(data);
  const overall = data.overall || {};
  const tile = (key, main) => h('div', { class: `gp-tile${main ? ' gp-tile--main' : ''}` },
    h('dt', { class: 'gp-tile__label' }, main ? t('gradepage.overview.gpax') : sumLabel(key), h('span', { class: 'gp-tile__hint' }, t(`gradepage.sum.${key}`))),
    h('dd', { class: 'gp-tile__value' }, sumValue(overall, key, d)));
  $('#gp-tiles').replaceChildren(tile('gpa', true), ...SUM_KEYS.filter((k) => k !== 'gpa').map((k) => tile(k, false)));
  const asOf = $('#gp-asof');
  asOf.textContent = data.asOf ? t('gradepage.overview.asOf', { date: formatDate(data.asOf) }) : '';
  asOf.hidden = !data.asOf;
  $('#gp-overview').hidden = false;
}

function askAppealReason(row) {
  return new Promise((resolve) => {
    const input = h('textarea', { class: 'field__input field__input--area', id: 'gp-appeal-reason', maxlength: 500, rows: 4, required: true });
    const error = h('p', { class: 'form-error', role: 'alert', hidden: true }, t('gradepage.appeal.needReason'));
    const cancel = h('button', { type: 'button', class: 'btn btn--outline' }, t('gradepage.appeal.cancel'));
    const ok = h('button', { type: 'submit', class: 'btn btn--primary' }, t('gradepage.appeal.send'));
    let answer = null;
    const form = h('form', { method: 'dialog', class: 'sheet__body' },
      h('h2', { class: 'sheet__title', id: 'gp-appeal-title' }, t('gradepage.appeal.title', { course: row.courseCode || '' })),
      h('p', { class: 'sheet__intro' }, t('gradepage.appeal.intro')),
      h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'gp-appeal-reason' }, t('gradepage.appeal.reason')), input),
      error,
      h('div', { class: 'sheet__actions' }, cancel, ok));
    const dialog = h('dialog', { class: 'sheet', 'aria-labelledby': 'gp-appeal-title' }, form);
    form.addEventListener('submit', (e) => {
      const reason = input.value.trim();
      if (!reason) {
        e.preventDefault();
        error.hidden = false;
        input.focus();
        return;
      }
      answer = reason;
    });
    cancel.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => { dialog.remove(); resolve(answer); });
    document.body.append(dialog);
    dialog.showModal();
    input.focus();
  });
}

async function appeal(row) {
  const reason = await askAppealReason(row);
  if (!reason) return;
  try {
    await api('/grades/me/appeals', { method: 'POST', body: { gradeId: row.gradeId, reason } });
    toast(t('gradepage.appeal.sent'));
    await load();
  } catch (err) {
    toast(messageOf(err), { tone: 'error' });
  }
}

async function drawScores(plan) {
  const section = $('#gp-scores');
  const termIds = [...new Set(((plan && plan.ungraded) || []).map((u) => u.termId))].slice(0, MAX_SCORE_TERMS);
  let got;
  try {
    got = await Promise.all(termIds.map((termId) => api(`/grades/me/scores?termId=${encodeURIComponent(termId)}`, { background: true })));
  } catch {
    return;
  }
  const sections = got.flatMap((g) => g.sections || []);
  const named = new Map(((plan && plan.ungraded) || []).map((u) => [u.sectionId, u]));
  const cards = sections.filter((s) => (s.components || []).length).map((s) => h('article', { class: 'gp-score' },
    h('h3', { class: 'gp-score__title' }, [s.courseCode, named.has(s.sectionId) ? pick(named.get(s.sectionId).name) : ''].filter(Boolean).join(' ')),
    h('table', { class: 'gp-courses gp-courses--scores' },
      h('caption', { class: 'visually-hidden' }, s.courseCode || ''),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, t('gradepage.scores.part')), h('th', { scope: 'col' }, t('gradepage.scores.weight')), h('th', { scope: 'col' }, t('gradepage.scores.score')))),
      h('tbody', {}, s.components.map((c) => h('tr', { class: 'gp-row' },
        h('td', { 'data-label': t('gradepage.scores.part') }, pick(c.name) || c.id),
        h('td', { 'data-label': t('gradepage.scores.weight') }, `${Number(c.weight)}%`),
        h('td', { 'data-label': t('gradepage.scores.score') }, Number.isFinite(c.score) ? `${c.score} / ${c.max}` : `– / ${c.max}`)))))));
  $('#gp-scores-list').replaceChildren(...cards);
  section.hidden = !cards.length;
}

async function downloadUnofficial(button) {
  const lang = $('#gp-transcript-lang').value || getLang();
  button.setAttribute('aria-busy', 'true');
  try {
    const res = await fetch(`/api/grades/me/transcript.pdf?lang=${encodeURIComponent(lang)}`, { credentials: 'same-origin', headers: appHeaders() });
    if (!res.ok) {
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      throw new ApiError(res.status, (data && data.error) || 'request_failed', data, Number(res.headers.get('Retry-After')) || 0);
    }
    const url = URL.createObjectURL(await res.blob());
    const a = h('a', { href: url, download: t('gradepage.transcript.fileName'), hidden: true });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  } catch (err) {
    toast(messageOf(err), { tone: 'error' });
  } finally {
    button.removeAttribute('aria-busy');
  }
}

async function requestOfficial(button) {
  const lang = $('#gp-transcript-lang').value || getLang();
  button.setAttribute('aria-busy', 'true');
  try {
    const got = await withProof((proof) => api('/grades/me/transcript/request', { method: 'POST', body: { lang, ...proof } }));
    const sent = $('#gp-official-sent');
    sent.textContent = t('gradepage.transcript.sent', { reference: got.pending.reference });
    sent.hidden = false;
    button.disabled = true;
  } catch (err) {
    if (err && err.code === 'cancelled') return;
    toast(messageOf(err), { tone: 'error' });
  } finally {
    button.removeAttribute('aria-busy');
  }
}

async function drawTranscriptDocs(me) {
  const list = $('#gp-transcript-docs');
  const userId = me && me.user && me.user.id;
  if (!userId) return;
  try {
    const { documents } = await api(`/docgen/documents?subjectUserId=${encodeURIComponent(userId)}&limit=100`, { background: true });
    const mine = documents.filter((doc) => doc.templateKey === 'transcript_official');
    list.replaceChildren(...mine.map((doc) => docRow(doc)));
    list.hidden = !mine.length;
  } catch {
    list.hidden = true;
  }
}

function setUpTranscript(data, me) {
  const section = $('#gp-transcript');
  if (!featureOn('docgen') || !allRows(data).length) {
    section.hidden = true;
    return;
  }
  const langs = enabledLanguages();
  const select = $('#gp-transcript-lang');
  select.replaceChildren(...langs.map((l) => h('option', { value: l.code, selected: l.code === getLang() }, l.native)));
  $('#gp-transcript-lang-box').hidden = langs.length < 2;
  const locked = anyLocked(data);
  const official = $('#gp-official');
  official.disabled = locked;
  $('#gp-official-locked').hidden = !locked;
  $('#gp-unofficial').onclick = (e) => downloadUnofficial(e.currentTarget);
  official.onclick = (e) => requestOfficial(e.currentTarget);
  section.hidden = false;
  drawTranscriptDocs(me);
}

function setUpViews() {
  const box = $('#gp-views');
  box.hidden = false;
  let loaded = false;
  box.addEventListener('toggle', async () => {
    if (!box.open || loaded) return;
    loaded = true;
    const list = $('#gp-views-list');
    try {
      const { items } = await api('/grades/me/views');
      list.replaceChildren(...(items.length ? items.map((v) => h('li', { class: 'gp-views__item' },
        h('span', { class: 'gp-views__who' }, [v.viewer && v.viewer.name, v.viewer && v.viewer.role ? pick(v.viewer.role) : ''].filter(Boolean).join(' · ')),
        h('span', { class: 'gp-views__when' }, `${formatDate(v.at, { withTime: true })} · ${t(VIEW_KEYS[v.what] || 'gradepage.views.grades')}`)))
        : [h('li', { class: 'gp-note' }, t('gradepage.views.none'))]));
      if (me && me.accessLog && me.accessLog.own) list.after(h('a', { class: 'gp-views__all', href: '/privacy#views' }, t('accesslog.seeAll')));
    } catch (err) {
      loaded = false;
      list.replaceChildren(h('li', { class: 'form-error' }, messageOf(err)));
    }
  });
}

let me = null;
let ready = false;

async function load() {
  say(t('common.loading'));
  const planned = api('/grades/me/plan').catch(() => null);
  let data;
  try {
    data = await api('/grades/me');
  } catch (err) {
    say(err && err.status === 403 ? t('gradepage.notStudent') : messageOf(err));
    return;
  }
  const plan = await planned;
  printHead(me, { title: t('gradepage.pageTitle') });
  const overall = data.overall || {};
  const counted = Boolean(allRows(data).length || Number(overall.register) || Number(overall.earn));
  say(allRows(data).length ? '' : t('gradepage.empty'));
  $('#gp-message').classList.toggle('empty', !counted);
  drawLock(data);
  drawOverview(data);
  $('#gp-overview').hidden = !counted;
  renderTrend($('#gp-trend'), data);
  const terms = $('#gp-terms');
  renderTerms($('#gp-terms-list'), data, { onAppeal: appeal });
  terms.hidden = !(data.terms || []).length;
  if (!ready) {
    setUpWhatIf($('#gp-whatif'), data, plan);
    setUpTarget($('#gp-target'), data, plan);
    setUpViews();
    ready = true;
  }
  setUpTranscript(data, me);
  drawScores(plan);
}

start(async () => {
  ({ me } = await boot({ page: 'grades', titleKey: 'gradepage.pageTitle' }));
  await load();
});
