// Admin back office → Class timetable: import the registration system's CSV files, choose the term.
// A file with any wrong line imports nothing; the lines to fix are listed here.
import { api, ApiError } from '../core/api.js';
import { appHeaders } from '../core/app-shell.js';
import { $, h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { withProofToken } from '../components/proof-dialog.js';
import { grantMessage } from '../components/grant-note.js';

const TERM = /^\d{4}\/[1-3]$/;
let onChange = () => {};

export async function setUpTimetable({ onChange: changed } = {}) {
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

/** Sends one CSV file (as raw bytes, like any upload) and shows the result. */
async function importFile(kind, input) {
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  const term = $('#tt-term').value.trim();
  const result = $('#tt-result');
  if (kind !== 'advisors' && !TERM.test(term)) {
    result.replaceChildren(h('p', { class: 'form-error' }, t('timetable.termNeeded')));
    $('#tt-term').focus();
    return;
  }
  result.replaceChildren(h('p', {}, t('timetable.importing')));
  const send = async (proofHeaders) => {
    let res;
    try {
      res = await fetch(`/api/admin/timetable/import/${kind}${kind === 'advisors' ? '' : `?term=${encodeURIComponent(term)}`}`, {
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
  };
  let data = null;
  try {
    data = await withProofToken('timetable_import', send);
  } catch (err) {
    if (err.code === 'cancelled') {
      result.replaceChildren();
      return;
    }
    if (err.code === 'offline') {
      result.replaceChildren(h('p', { class: 'form-error' }, t('common.offline')));
      return;
    }
    const code = err.code;
    data = err.data;
    if (code === 'import_has_errors') {
      const errors = JSON.parse(data.detail || '[]');
      result.replaceChildren(
        h('p', { class: 'form-error' }, t('timetable.hasErrors', { count: errors.length })),
        h('ul', { class: 'tt-errors' }, errors.map((e) => h('li', {},
          t('timetable.line', { line: e.line }), ' ', t(`timetable.err.${e.code.split(':')[0]}`), e.value ? ` (${e.value})` : '',
          e.code.includes(':') ? ` ${e.code.split(':')[1]}` : ''))),
      );
    } else {
      const key = { import_sections_first: 'timetable.sectionsFirst', bad_term: 'timetable.termNeeded', file_type_not_allowed: 'timetable.notCsv' }[code];
      result.replaceChildren(h('p', { class: 'form-error' }, key ? t(key) : errorText(err)));
    }
    return;
  }
  const c = data.counts;
  result.replaceChildren(...[
    h('p', { class: 'tt-ok' }, t(`timetable.done.${kind}`, c)),
    data.grant ? h('p', { class: 'grant-note', role: 'status' }, grantMessage(data, '').text) : null,
    data.warnings.length ? h('p', { class: 'field__hint' }, t('timetable.warnings', { count: data.warnings.length })) : null,
    data.warnings.length ? h('ul', { class: 'tt-errors tt-errors--warn' }, data.warnings.map((w) => h('li', {}, `${t(`timetable.warn.${w.code}`)}: ${w.value}`))) : null,
  ].filter(Boolean));
  render(await api('/admin/timetable'));
  onChange();
}
