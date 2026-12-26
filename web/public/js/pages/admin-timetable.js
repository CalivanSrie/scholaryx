// Admin back office → Class timetable: import the registration system's CSV files, choose the term.
// A file with any wrong line imports nothing; the lines to fix are listed here.
import { api, ApiError } from '../core/api.js';
import { appHeaders } from '../core/app-shell.js';
import { $, h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { bringIntoSight } from '../core/field-errors.js';
import { withProofToken } from '../components/proof-dialog.js';
import { grantMessage } from '../components/grant-note.js';
import { viewOnlyNote } from './view-only.js';
import { grantDetail } from './grant-said.js';
import { detailOf, usesText } from './section-uses.js';

const TERM = /^\d{4}\/[1-3]$/;
const WORDS = { import_sections_first: 'timetable.sectionsFirst', bad_term: 'timetable.termNeeded', file_type_not_allowed: 'timetable.notCsv', offline: 'common.offline' };
const COUNTS = { enrollments: ['added', 'removed', 'changed', 'kept'], sections: ['added', 'removed', 'students', 'kept'] };
const ONLY_WHEN_ANY = new Set(['changed', 'students']);
let onChange = () => {};

export async function setUpTimetable({ onChange: changed, viewOnly = false } = {}) {
  onChange = changed || (() => {});
  let data;
  try {
    data = await api('/admin/timetable');
  } catch (err) {
    if (err.code === 'not_available') return;
    throw err;
  }
  $('#timetable').hidden = false;
  render(data);
  if (viewOnly) {
    const imports = $('.tt-imports');
    imports.before(viewOnlyNote());
    imports.hidden = true;
    $('#tt-term').disabled = true;
    $('#tt-current').disabled = true;
    return;
  }
  $('#tt-current').addEventListener('change', async (e) => {
    try {
      const res = await api('/admin/timetable/current', { method: 'POST', body: { term: e.target.value } });
      toast(t('timetable.currentSet', { term: res.currentTerm || '–' }));
      render(await api('/admin/timetable'));
      onChange();
    } catch (err) {
      toast(errorText(err), { tone: 'error' });
    }
  });
  for (const kind of ['sections', 'enrollments', 'advisors']) {
    const input = $(`#tt-file-${kind}`);
    input.addEventListener('change', () => importFile(kind, input));
  }
}

function render(data) {
  const select = $('#tt-current');
  select.replaceChildren(
    h('option', { value: '', selected: !data.chosenTerm }, t('timetable.latest')),
    ...data.terms.map((x) => h('option', { value: x.term, selected: data.chosenTerm === x.term }, x.term)),
  );
  $('#tt-terms').replaceChildren(...(data.terms.length
    ? data.terms.map((x) => h('li', {},
      h('strong', {}, x.term), x.term === data.currentTerm ? h('span', { class: 'status-tag role-chip role-chip--staff' }, t('timetable.current')) : null,
      h('span', {}, t('timetable.counts', { courses: x.courses, sections: x.sections, enrollments: x.enrollments }))))
    : [h('li', { class: 'users__empty' }, t('timetable.none'))]));
}

const place = (x) => `${x.courseCode} ${t('academics.sections.sectionNo', { no: x.section })}`;

function show(nodes) {
  const result = $('#tt-result');
  result.replaceChildren(...nodes.filter(Boolean));
  bringIntoSight(result);
}

async function sendFile(kind, file, params, proofHeaders = {}) {
  const query = new URLSearchParams(params).toString();
  let res;
  try {
    res = await fetch(`/api/admin/timetable/import/${kind}${query ? `?${query}` : ''}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': encodeURIComponent(file.name),
        ...proofHeaders, ...appHeaders(),
      },
      body: file,
    });
  } catch {
    throw new ApiError(0, 'offline');
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, (body && body.error) || 'request_failed', body, Number(res.headers.get('Retry-After')) || 0);
  return body;
}

function refusal(err) {
  const detail = detailOf(err);
  if (err.code === 'import_has_errors') {
    const errors = detail || [];
    return [
      h('p', { class: 'form-error' }, t('timetable.hasErrors', { count: errors.length })),
      h('ul', { class: 'tt-errors' }, errors.map((e) => h('li', {},
        t('timetable.line', { line: e.line }), ' ', t(`timetable.err.${e.code.split(':')[0]}`), e.value ? ` (${e.value})` : '',
        e.code.includes(':') ? ` ${e.code.split(':')[1]}` : ''))),
    ];
  }
  if (err.code === 'sections_have_records' && detail) {
    return [
      h('p', { class: 'form-error' }, t('timetable.sectionsHaveData', { count: detail.sections.length + detail.more })),
      h('ul', { class: 'tt-errors' }, detail.sections.map((s) => {
        const [, courseCode, section] = s.sectionId.split('|');
        return h('li', {}, `${place({ courseCode, section })}: ${usesText(s.uses)}`);
      })),
      detail.more ? h('p', { class: 'field__hint' }, t('timetable.plan.more', { count: detail.more })) : null,
    ];
  }
  return [h('p', { class: 'form-error' }, WORDS[err.code] ? t(WORDS[err.code]) : errorText(err))];
}

const warningNodes = (warnings, title) => (warnings.length ? [
  h('p', { class: 'field__hint' }, t(title, { count: warnings.length })),
  h('ul', { class: 'tt-errors tt-errors--warn' }, warnings.map((w) => h('li', {}, `${t(`timetable.warn.${w.code}`)}: ${w.value}`))),
] : []);

function planNodes(kind, term, plan) {
  const replaces = h('p', {}, t(`timetable.plan.replaces.${kind}`, { term }));
  if (!plan) return [replaces];
  const shown = COUNTS[kind].filter((k) => plan[k] || !ONLY_WHEN_ANY.has(k));
  const lost = (k) => k !== 'kept' && k !== 'added' && plan[k];
  const left = plan.removed - plan.names.length;
  return [
    replaces,
    h('ul', { class: 'tt-plan' }, shown.map((k) => h('li', { class: `tt-plan__item${lost(k) ? ' tt-plan__item--lost' : ''}` },
      h('strong', {}, String(plan[k])), h('span', {}, t(`timetable.plan.${kind}.${k}`))))),
    ...(plan.names.length ? [
      h('p', { class: 'field__hint' }, t('timetable.plan.names')),
      h('ul', { class: 'tt-errors' }, plan.names.map((x) => h('li', {}, x.studentId ? `${x.studentId} ${x.name} · ${place(x)}` : place(x)))),
      left > 0 ? h('p', { class: 'field__hint' }, t('timetable.plan.more', { count: left })) : null,
    ] : []),
  ];
}

async function save(job, plan) {
  let data;
  try {
    data = await withProofToken('timetable_import', (headers) => sendFile(job.kind, job.file, { ...job.params, ...(plan ? { confirm: plan.stamp } : {}) }, headers));
  } catch (err) {
    if (err.code === 'cancelled') {
      if (job.kind === 'advisors') show([]);
      return;
    }
    const now = err.code === 'import_confirm_needed' ? detailOf(err) : null;
    if (now) askFirst(job, now, { moved: true });
    else show(refusal(err));
    return;
  }
  show([
    h('p', { class: 'tt-ok' }, t(`timetable.done.${job.kind}`, data.counts)),
    data.changes ? h('p', {}, t(`timetable.done.changes.${job.kind}`, data.changes)) : null,
    data.grant ? h('div', { class: 'grant-note', role: 'status' }, h('p', {}, grantMessage(data, '').text), grantDetail(data)) : null,
    ...warningNodes(data.warnings, 'timetable.warnings'),
  ]);
  render(await api('/admin/timetable'));
  onChange();
}

function askFirst(job, plan, { moved = false, warnings = [] } = {}) {
  const loses = Boolean(plan && (plan.removed || plan.changed));
  const label = plan && plan.removed ? t('timetable.plan.saveRemoving', { count: plan.removed }) : t('timetable.plan.save');
  const yes = h('button', { type: 'button', class: `btn btn--sm ${loses ? 'btn--danger' : 'btn--primary'}` }, label);
  const no = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('common.cancel'));
  let sending = false;
  yes.addEventListener('click', async () => {
    if (sending) return;
    sending = true;
    yes.setAttribute('aria-busy', 'true');
    await save(job, plan);
    sending = false;
    yes.removeAttribute('aria-busy');
  });
  no.addEventListener('click', () => show([]));
  show([
    h('h3', { class: 'tt-plan__title' }, t('timetable.plan.title')),
    moved ? h('p', { class: 'form-error', role: 'alert' }, t('timetable.plan.moved')) : null,
    ...planNodes(job.kind, job.params.term, plan),
    ...warningNodes(warnings, 'timetable.plan.warnings'),
    h('div', { class: 'tt-imports' }, yes, no),
  ]);
}

async function importFile(kind, input) {
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  const term = $('#tt-term').value.trim();
  if (kind !== 'advisors' && !TERM.test(term)) {
    $('#tt-result').replaceChildren(h('p', { class: 'form-error' }, t('timetable.termNeeded')));
    $('#tt-term').focus();
    return;
  }
  const job = { kind, file, params: kind === 'advisors' ? {} : { term } };
  show([h('p', {}, t(kind === 'advisors' ? 'timetable.importing' : 'imports.checking'))]);
  if (kind === 'advisors') {
    await save(job, null);
    return;
  }
  try {
    const data = await sendFile(kind, file, { ...job.params, preview: '1' });
    askFirst(job, data.plan, { warnings: data.warnings });
  } catch (err) {
    show(refusal(err));
  }
}
