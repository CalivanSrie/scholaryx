import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h, debounce } from '../core/dom.js';
import { facultyLine } from '../core/faculty.js';
import { t, pick, enabledLanguages } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { withProof } from '../components/proof-dialog.js';
import { docRow, downloadPdf, docgenError } from '../components/doc-list.js';

const PAGE = 50;
const state = { templates: [], langs: [], student: null, offset: 0, seq: 0 };

start(async () => {
  await boot({ page: 'certificates', titleKey: 'docgen.page.title' });
  const data = await api('/docgen/templates');
  state.templates = data.templates;
  state.langs = data.langs;
  $('#issue-template').replaceChildren(...state.templates.map((tp) => h('option', { value: tp.key }, pick(tp.name))));
  $('#issue-template').addEventListener('change', showTemplate);
  showTemplate();
  $('#student-q').addEventListener('input', debounce(search, 250));
  $('#student-change').addEventListener('click', () => choose(null));
  $('#issue-form').addEventListener('submit', issue);
  $('#doc-more').addEventListener('click', () => loadList(true));
  await loadList(false);
});

const current = () => state.templates.find((tp) => tp.key === $('#issue-template').value) || state.templates[0];

function langName(code) {
  const l = enabledLanguages().find((x) => x.code === code);
  return l ? l.native || l.label || code : code;
}

function showTemplate() {
  const tp = current();
  const langs = tp ? state.langs.filter((l) => tp.langs.includes(l)) : [];
  const select = $('#issue-lang');
  const wanted = langs.includes(select.value) ? select.value : langs.length > 1 ? '' : langs[0];
  select.replaceChildren(...(langs.length > 1 ? [h('option', { value: '', selected: !wanted }, t('docgen.issue.ownLang'))] : []), ...langs.map((l) => h('option', { value: l, selected: l === wanted, lang: l }, langName(l))));
  $('#issue-lang-field').hidden = langs.length < 2;
  $('#issue-fields').replaceChildren(...(tp ? tp.fields : []).map(fieldInput));
  $('#issue-submit').textContent = t(tp && tp.approval === 'registrar' ? 'approvals.cert.submit' : 'docgen.issue.submit');
}

function fieldInput(f) {
  const id = `issue-field-${f.key}`;
  const type = f.type === 'date' ? 'date' : 'text';
  return h('div', { class: 'field' },
    h('label', { class: 'field__label', for: id }, pick(f.name)),
    h('input', {
      class: 'field__input', id, name: f.key, type, maxlength: 300, required: f.required || null,
      inputmode: f.type === 'number' ? 'decimal' : null, 'aria-describedby': `${id}-error`,
    }),
    h('p', { class: 'field__error', id: `${id}-error`, hidden: true }));
}

async function search() {
  const q = $('#student-q').value.trim();
  const list = $('#student-found');
  const seq = ++state.seq;
  if (q.length < 2) {
    list.replaceChildren();
    return;
  }
  try {
    const { students } = await api(`/docgen/students?q=${encodeURIComponent(q)}`);
    if (seq !== state.seq) return;
    list.replaceChildren(...(students.length
      ? students.map((s) => h('li', {},
        h('button', { type: 'button', class: 'certs__student', onclick: () => choose(s) },
          h('span', { class: 'certs__student-name' }, s.name),
          h('span', { class: 'certs__student-meta' }, ...facultyLine([s.studentId], s)))))
      : [h('li', { class: 'certs__none' }, t('docgen.issue.noStudents'))]));
  } catch (err) {
    if (seq === state.seq) list.replaceChildren(h('li', { class: 'certs__none' }, docgenError(err)));
  }
}

function choose(student) {
  state.student = student;
  $('#student-pick').hidden = Boolean(student);
  $('#student-chosen').hidden = !student;
  $('#student-chosen-name').textContent = student ? `${student.name} · ${student.studentId}` : '';
  $('#student-found').replaceChildren();
  if (!student) {
    $('#student-q').value = '';
    $('#student-q').focus();
  } else {
    $('#issue-error').hidden = true;
    $('#student-change').focus();
  }
}

function clearFieldErrors() {
  document.querySelectorAll('#issue-fields .field__error').forEach((p) => { p.hidden = true; p.textContent = ''; });
  document.querySelectorAll('#issue-fields [aria-invalid]').forEach((el) => el.removeAttribute('aria-invalid'));
}

function showFieldErrors(fields) {
  let first = null;
  for (const [path, code] of Object.entries(fields || {})) {
    const key = path.replace(/^fields\./, '');
    const input = document.getElementById(`issue-field-${key}`);
    if (!input) continue;
    input.setAttribute('aria-invalid', 'true');
    const p = document.getElementById(`issue-field-${key}-error`);
    p.textContent = t(code === 'required' ? 'docgen.issue.required' : 'docgen.issue.invalid');
    p.hidden = false;
    first = first || input;
  }
  if (first) first.focus();
  return Boolean(first);
}

async function issue(event) {
  event.preventDefault();
  const error = $('#issue-error');
  error.hidden = true;
  clearFieldErrors();
  const tp = current();
  if (!state.student) {
    error.textContent = t('docgen.issue.pickStudent');
    error.hidden = false;
    $('#student-q').focus();
    return;
  }
  const fields = {};
  const missing = {};
  for (const f of tp.fields) {
    const value = document.getElementById(`issue-field-${f.key}`).value.trim();
    fields[f.key] = value;
    if (f.required && !value) missing[`fields.${f.key}`] = 'required';
  }
  if (showFieldErrors(missing)) return;
  const button = $('#issue-submit');
  button.setAttribute('aria-busy', 'true');
  try {
    const body = { templateKey: tp.key, subjectUserId: state.student.id, lang: $('#issue-lang').value, fields };
    const out = await withProof((proof) => api('/docgen/issue', { method: 'POST', body: { ...body, ...proof } }));
    if (out.pending) {
      toast(t('approvals.cert.sent', { reference: out.pending.reference }));
      $('#issue-fields').querySelectorAll('input').forEach((input) => { input.value = ''; });
      return;
    }
    const doc = out.document;
    toast(t('docgen.issue.done', { code: doc.code }));
    downloadPdf(doc);
    $('#issue-fields').querySelectorAll('input').forEach((input) => { input.value = ''; });
    await loadList(false);
  } catch (err) {
    if (err.code === 'cancelled') return;
    if (err.code === 'invalid_fields' && err.data && showFieldErrors(err.data.fields)) return;
    error.textContent = docgenError(err);
    error.hidden = false;
  } finally {
    button.removeAttribute('aria-busy');
  }
}

async function loadList(more) {
  const list = $('#doc-list');
  state.offset = more ? state.offset + PAGE : 0;
  try {
    const { documents } = await api(`/docgen/documents?limit=${PAGE}&offset=${state.offset}`);
    const rows = documents.map((d) => docRow(d, { staff: true, onChange: () => loadList(false) }));
    if (more) list.append(...rows);
    else list.replaceChildren(...(rows.length ? rows : [h('li', { class: 'doc-list__empty' }, t('docgen.list.empty'))]));
    $('#doc-more').hidden = documents.length < PAGE;
  } catch (err) {
    if (!more) list.replaceChildren(h('li', { class: 'doc-list__empty' }, docgenError(err)));
    toast(docgenError(err), { tone: 'error' });
  }
}
