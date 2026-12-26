import { api, ApiError } from '../core/api.js';
import { appHeaders } from '../core/app-shell.js';
import { h, icon } from '../core/dom.js';
import { t, getLang, hasText, pick, enabledLanguages } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { formatNumber } from '../core/format.js';
import { withProof } from './proof-dialog.js';
import { uploadErrorText } from './file-dialog.js';

const FILE_ERRORS = {
  file_too_large: 'imports.error.tooBig',
  file_type_not_allowed: 'imports.error.badType',
  too_many_rows: 'imports.error.tooManyRows',
  too_many_columns: 'imports.error.tooManyColumns',
  unclosed_quote: 'imports.error.unclosedQuote',
  import_empty: 'imports.error.empty',
  import_not_found: 'imports.error.notFound',
  import_expired: 'imports.error.expired',
  import_has_errors: 'imports.error.hasErrors',
};
const ACCEPT = '.csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SHOWN_ERRORS = 200;
const SHOWN_CHANGES = 20;

let typesLoad = null;

function loadTypes() {
  if (!typesLoad) {
    typesLoad = api(`/imports/types?lang=${encodeURIComponent(getLang())}`, { background: true })
      .then((data) => data.types)
      .catch(() => []);
  }
  return typesLoad;
}

export async function addImportButton({ type, place, onDone = () => {} }) {
  const def = (await loadTypes()).find((x) => x.key === type);
  if (!def) return null;
  const button = h('button', { type: 'button', class: 'btn btn--outline btn--sm import-open' }, icon(def.exportOnly ? 'download' : 'send'), h('span', {}, t(def.exportOnly ? 'imports.export' : 'imports.open')));
  button.addEventListener('click', () => openImportPanel(def, { onDone }));
  place(button);
  return button;
}

const errorFor = (err) => {
  const key = err && FILE_ERRORS[err.code];
  if (key) return t(key, { line: (err.data && err.data.detail) || '' });
  return uploadErrorText(err);
};

const reasonText = (code) => {
  const base = String(code || '').split(':')[0];
  if (hasText(`imports.reason.${base}`)) return t(`imports.reason.${base}`);
  return hasText(`guardplus.reason.${base}`) ? t(`guardplus.reason.${base}`) : t('imports.reason.other', { code: base });
};

function columnLabel(def, key) {
  const col = def.columns.find((c) => c.key === key);
  return col ? `${pick(col.name)} (${key})` : key || '–';
}

const whyOf = (def, e) => {
  const col = e.code === 'not_allowed' ? def.columns.find((c) => c.key === e.column) : null;
  return col && col.enum && col.enum.length ? t('imports.reason.allowedOnly', { values: col.enum.join(', ') }) : reasonText(e.code);
};

function errorItems(def, errors) {
  return errors.slice(0, SHOWN_ERRORS).map((e) => h('li', { class: 'imp-errors__item' },
    h('strong', {}, e.line ? t('imports.line', { line: e.line }) : t('imports.wholeFile')),
    h('span', {}, columnLabel(def, e.column)),
    h('span', {}, whyOf(def, e))));
}

function errorBlock(def, errors, total) {
  if (!errors.length) return null;
  return h('div', { class: 'imp-block' },
    h('h3', { class: 'imp-block__title' }, t('imports.errorsTitle', { count: total || errors.length })),
    h('ul', { class: 'imp-errors' }, errorItems(def, errors)),
    errors.length > SHOWN_ERRORS || (total && total > errors.length) ? h('p', { class: 'field__hint' }, t('imports.errorsMore', { shown: Math.min(errors.length, SHOWN_ERRORS) })) : null);
}

function sampleTable(def, data) {
  if (!data.sample || !data.sample.length) return null;
  const keys = data.columns || def.columns.map((c) => c.key);
  const status = (s) => h('span', { class: `imp-status imp-status--${s.status}` }, t(`imports.status.${s.status === 'ok' && s.mode ? s.mode : s.status}`));
  return h('div', { class: 'imp-block' },
    h('h3', { class: 'imp-block__title' }, t('imports.sampleTitle', { count: data.sample.length })),
    h('div', { class: 'imp-table', tabindex: '0', role: 'region', 'aria-label': t('imports.sampleTitle', { count: data.sample.length }) },
      h('table', {},
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, t('imports.lineHead')), h('th', { scope: 'col' }, t('imports.statusHead')), keys.map((k) => h('th', { scope: 'col' }, columnLabel(def, k))))),
        h('tbody', {}, data.sample.map((s) => h('tr', { class: s.status === 'error' ? 'imp-row--error' : null },
          h('td', {}, String(s.line)), h('td', {}, status(s)), keys.map((k) => h('td', {}, s.cells[k] || ''))))))));
}

function changesBlock(def, data) {
  const rows = (data.changes || []).filter((c) => c.items.length);
  if (!rows.length) return null;
  const blank = t('imports.changes.blank');
  const line = (c) => h('li', {}, h('strong', {}, [t('imports.line', { line: c.line }), c.label].filter(Boolean).join(' · ')),
    c.items.map((x) => h('small', {}, t('imports.changes.fromTo', { column: columnLabel(def, x.column), from: x.from || blank, to: x.to || blank }))));
  const more = rows.slice(SHOWN_CHANGES);
  return h('div', { class: 'imp-block' },
    h('h3', { class: 'imp-block__title' }, t('imports.changesTitle', { count: data.update })),
    h('ul', { class: 'imp-guide__list' }, rows.slice(0, SHOWN_CHANGES).map(line)),
    more.length ? h('details', { class: 'imp-guide' }, h('summary', {}, t('imports.changes.rest', { count: more.length })), h('ul', { class: 'imp-guide__list' }, more.map(line))) : null,
    data.update > data.changes.length ? h('p', { class: 'field__hint' }, t('imports.changesMore', { shown: data.changes.length })) : null);
}

function warningsBlock(data) {
  const list = data.warnings || [];
  if (!list.length) return null;
  return h('div', { class: 'imp-block', role: 'note' },
    h('h3', { class: 'imp-block__title' }, t('imports.warningsTitle', { count: data.warningCount || list.length })),
    h('ul', { class: 'imp-guide__list' }, list.map((w) => h('li', {}, h('strong', {}, t('imports.line', { line: w.line })), ' ', t(`imports.warn.${w.code}`, { value: w.value })))));
}

const readyOf = (data) => (Number.isFinite(data.ready) ? data.ready : (data.valid || 0) - (data.unchanged || 0));

export function previewNotice(data) {
  if (!data || data.token) return null;
  const errors = (data.errors || []).length;
  const header = typeof data.headerErrors === 'boolean' ? data.headerErrors : errors > 0 && !data.total;
  if (header) return { key: 'imports.fixHeader', error: true };
  if (!data.total) return { key: 'imports.noRows', error: false };
  const invalid = Number.isFinite(data.invalid) ? data.invalid : errors;
  if (invalid > 0 && (data.unchanged || 0) > 0) return { key: 'imports.onlyUnchangedAndErrors', error: true };
  if (invalid > 0) return { key: 'imports.nothingValid', error: true };
  return { key: 'imports.nothingNew', error: false };
}

function counts(data) {
  const items = [
    ['total', data.total],
    ...(Number.isInteger(data.create) && Number.isInteger(data.update) ? [['create', data.create], ['update', data.update]] : [['valid', readyOf(data)]]),
    ['unchanged', data.unchanged || 0],
    ['invalid', data.invalid || 0],
  ];
  return h('ul', { class: 'imp-counts' }, items.map(([k, n]) => h('li', { class: `imp-counts__item imp-counts__item--${k}` }, h('strong', {}, String(n)), h('span', {}, t(`imports.count.${k}`)))));
}

function passwordsBlock(list) {
  if (!list || !list.length) return null;
  const copy = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('imports.copyPasswords'));
  const text = list.map((p) => `${p.studentId}\t${p.name}\t${p.temporaryPassword}`).join('\n');
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast(t('admin.copied'));
    } catch {
      window.getSelection().selectAllChildren(copy.closest('.imp-block').querySelector('.imp-table'));
    }
  });
  return h('div', { class: 'imp-block' },
    h('div', { class: 'imp-block__head' }, h('h3', { class: 'imp-block__title' }, t('imports.passwordsTitle', { count: list.length })), copy),
    h('p', { class: 'field__hint' }, t('imports.passwordsNote')),
    h('div', { class: 'imp-table', tabindex: '0', role: 'region', 'aria-label': t('imports.passwordsTitle', { count: list.length }) },
      h('table', {},
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'student_id'), h('th', { scope: 'col' }, t('imports.nameHead')), h('th', { scope: 'col' }, t('imports.passwordHead')))),
        h('tbody', {}, list.map((p) => h('tr', {}, h('td', {}, p.studentId), h('td', {}, p.name), h('td', {}, h('code', {}, p.temporaryPassword))))))));
}

async function sendFile(type, file) {
  let res;
  try {
    res = await fetch(`/api/imports/${encodeURIComponent(type)}/preview`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': encodeURIComponent(file.name), ...appHeaders() },
      body: file,
    });
  } catch {
    throw new ApiError(0, 'offline');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, (data && data.error) || 'request_failed', data, Number(res.headers.get('Retry-After')) || 0);
  return data;
}

export function openImportPanel(def, { onDone = () => {} } = {}) {
  const base = `/api/imports/${encodeURIComponent(def.key)}`;
  const format = h('select', { class: 'field__input', id: 'imp-format' },
    h('option', { value: 'xlsx' }, 'Excel (.xlsx)'), h('option', { value: 'csv' }, 'CSV (UTF-8)'));
  const langs = enabledLanguages();
  const language = h('select', { class: 'field__input', id: 'imp-lang' },
    langs.map((l) => h('option', { value: l.code, lang: l.code, selected: l.code === getLang() }, l.label)));
  const template = h('a', { class: 'btn btn--soft btn--sm', download: '' }, icon('download'), h('span', {}, t('imports.template')));
  const exporter = h('a', { class: 'btn btn--outline btn--sm', download: '' }, icon('download'), h('span', {}, t('imports.export')));
  const links = () => {
    template.href = `${base}/template?format=${format.value}&lang=${language.value}`;
    exporter.href = `${base}/export?format=${format.value}`;
  };
  format.addEventListener('change', links);
  language.addEventListener('change', links);
  links();

  const input = h('input', { type: 'file', class: 'file-pick__input', id: 'imp-file', accept: ACCEPT });
  const chosen = h('p', { class: 'imp-file', 'aria-live': 'polite' });
  const check = h('button', { type: 'button', class: 'btn btn--primary btn--sm', disabled: true }, t('imports.check'));
  const result = h('div', { class: 'imp-result', 'aria-live': 'polite' });
  const close = h('button', { type: 'button', class: 'btn btn--outline' }, t('imports.close'));
  const busy = (el, on) => {
    if (on) el.setAttribute('aria-busy', 'true');
    else el.removeAttribute('aria-busy');
  };

  const dialog = h('dialog', { class: 'sheet sheet--import', 'aria-labelledby': 'imp-title' },
    h('div', { class: 'sheet__body' },
      h('h2', { class: 'sheet__title', id: 'imp-title' }, def.exportOnly ? pick(def.name) : t('imports.title', { name: pick(def.name) })),
      h('p', { class: 'sheet__intro' }, def.exportOnly ? t('imports.exportOnly') : t('imports.intro', { rows: formatNumber(def.maxRows) })),
      h('section', { class: 'imp-step' },
        def.exportOnly ? null : h('h3', { class: 'imp-step__title' }, h('span', { class: 'imp-step__no' }, '1'), t('imports.step.template')),
        h('div', { class: 'imp-pickers' },
          h('label', { class: 'field' }, h('span', { class: 'field__label' }, t('imports.format')), format),
          h('label', { class: 'field', hidden: langs.length < 2 }, h('span', { class: 'field__label' }, t('imports.language')), language)),
        h('div', { class: 'imp-actions' }, template, exporter),
        h('details', { class: 'imp-guide' },
          h('summary', {}, t('imports.columns')),
          h('ul', { class: 'imp-guide__list' }, def.columns.map((c) => h('li', {},
            h('code', {}, c.key), ' ', h('strong', {}, pick(c.name)), c.required ? h('span', { class: 'imp-required' }, ` · ${t('imports.required')}`) : null,
            c.help ? h('small', {}, pick(c.help)) : null))))),
      def.exportOnly ? null : h('section', { class: 'imp-step' },
        h('h3', { class: 'imp-step__title' }, h('span', { class: 'imp-step__no' }, '2'), t('imports.step.file')),
        h('label', { class: 'file-pick', for: 'imp-file' },
          icon('folder', 'icon--lg'),
          h('span', {}, h('strong', {}, t('imports.choose')), h('small', {}, t('imports.fileRules')))),
        input,
        chosen,
        h('div', { class: 'imp-actions' }, check)),
      result,
      h('div', { class: 'sheet__actions' }, close)));

  let state = null;

  const showError = (message) => result.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, message));

  const reveal = () => {
    if (!result.hasChildNodes()) return;
    const at = document.activeElement;
    if (!at || at === document.body || !at.isConnected) {
      result.setAttribute('tabindex', '-1');
      result.focus({ preventScroll: true });
    }
    result.scrollIntoView({ block: 'start' });
  };

  function showPreview(data) {
    state = data;
    const parts = [counts(data)];
    if (data.summary && def.key === 'accounts') parts.push(h('p', { class: 'field__hint' }, t('imports.summary.accounts', data.summary)));
    if (data.summary && def.key === 'org-units') parts.push(h('p', { class: 'field__hint' }, t('imports.summary.units', data.summary)));
    parts.push(errorBlock(def, data.errors, data.errors.length));
    parts.push(warningsBlock(data));
    parts.push(changesBlock(def, data));
    parts.push(sampleTable(def, data));
    const notice = previewNotice(data);
    if (notice) {
      parts.push(h('p', { class: notice.error ? 'form-error' : 'imp-note' }, t(notice.key, { count: data.invalid || 0, same: data.unchanged || 0 })));
    } else {
      const save = h('button', { type: 'button', class: 'btn btn--primary' }, t(data.invalid ? 'imports.saveValid' : 'imports.save', { count: readyOf(data) }));
      save.addEventListener('click', () => commit(save, data.invalid > 0));
      parts.push(h('div', { class: 'imp-block imp-commit' },
        data.invalid ? h('p', { class: 'field__hint' }, t('imports.skipNote', { count: data.invalid })) : null,
        h('div', { class: 'imp-actions' }, save)));
    }
    result.replaceChildren(...parts.filter(Boolean));
  }

  function showDone(out) {
    const parts = [
      h('p', { class: 'imp-done' }, icon('check'), h('span', {}, t('imports.done', { created: out.created, updated: out.updated, unchanged: out.unchanged, skipped: out.skipped }))),
    ];
    if (out.invited) parts.push(h('p', { class: 'field__hint' }, t('imports.invited', { count: out.invited })));
    if (out.notInvited && out.notInvited.length) {
      parts.push(h('div', { class: 'imp-block' },
        h('h3', { class: 'imp-block__title' }, t('imports.notInvitedTitle', { count: out.notInvited.length })),
        h('ul', { class: 'imp-errors' }, out.notInvited.slice(0, SHOWN_ERRORS).map((x) => h('li', { class: 'imp-errors__item' },
          h('strong', {}, t('imports.line', { line: x.line })), h('span', {}, x.studentId), h('span', {}, reasonText(x.code)))))));
    }
    parts.push(errorBlock(def, out.errors || [], (out.errors || []).length));
    parts.push(passwordsBlock(out.passwords));
    result.replaceChildren(...parts.filter(Boolean));
  }

  async function commit(button, skipInvalid) {
    if (!state || !state.token) return;
    busy(button, true);
    try {
      const out = await withProof((proof) => api(`/imports/${encodeURIComponent(def.key)}/commit`, { method: 'POST', body: { token: state.token, skipInvalid, ...proof } }));
      state = null;
      showDone(out);
      reveal();
      onDone(out);
    } catch (err) {
      if (err && err.code === 'cancelled') return;
      if (err && err.code === 'import_has_errors') {
        let list = [];
        try {
          list = JSON.parse((err.data && err.data.detail) || '[]');
        } catch {
          list = [];
        }
        result.replaceChildren(...[h('p', { class: 'form-error', role: 'alert' }, t('imports.error.changed')), errorBlock(def, list, list.length)].filter(Boolean));
        state = null;
        reveal();
        return;
      }
      if (err && (err.code === 'import_not_found' || err.code === 'import_expired')) {
        state = null;
        showError(errorFor(err));
        reveal();
        return;
      }
      toast(errorFor(err) || errorText(err), { tone: 'error' });
    } finally {
      busy(button, false);
    }
  }

  input.addEventListener('change', () => {
    const file = input.files[0];
    chosen.replaceChildren(...(file ? [icon('docs'), h('span', {}, file.name)] : []));
    check.disabled = !file;
    result.replaceChildren();
    state = null;
  });
  check.addEventListener('click', async () => {
    const file = input.files[0];
    if (!file) return;
    busy(check, true);
    result.replaceChildren(h('p', { class: 'imp-note' }, t('imports.checking')));
    try {
      showPreview(await sendFile(def.key, file));
    } catch (err) {
      showError(errorFor(err));
    } finally {
      busy(check, false);
    }
    reveal();
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    input.value = '';
    dialog.remove();
  });
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}
