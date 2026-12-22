import { api } from '../core/api.js';
import { appHeaders } from '../core/app-shell.js';
import { $, h, icon } from '../core/dom.js';
import { t, pick, formatDate, enabledLanguages, getLang, langLabel as fieldLabel } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { withProof } from '../components/proof-dialog.js';
import { docgenError } from '../components/doc-list.js';

const LANGS = ['en', 'th'];
const KEY = /^[a-z][a-z0-9_.-]{1,39}$/;
const FIELD_KEY = /^[a-z][a-z0-9_]{0,29}$/;
const ALIGNS = ['left', 'center', 'right'];
const NEW_BLOCK = {
  heading: () => ({ type: 'heading', text: '', level: 1, align: 'center' }),
  paragraph: () => ({ type: 'paragraph', text: '', align: 'left' }),
  fields: () => ({ type: 'fields', rows: [{ label: '', value: '' }] }),
  table: () => ({ type: 'table', columns: [{ label: '', width: 1, align: 'left' }], rows: [['']] }),
  signature: () => ({ type: 'signature', name: '', title: '', align: 'right' }),
  qr: () => ({ type: 'qr', text: '{{issue.verifyUrl}}', size: 24, align: 'left' }),
  spacer: () => ({ type: 'spacer', size: 6 }),
  image: () => ({ type: 'image', source: 'logo', width: 25, align: 'center' }),
};

const state = { meta: null, draft: null, isNew: false, lastText: null, urls: [], onChange: () => {}, seq: 0 };
const uid = (name) => `tpl-${name}-${++state.seq}`;
const copy = (v) => JSON.parse(JSON.stringify(v));

export async function setUpDocTemplates({ onChange } = {}) {
  const section = $('#templates');
  if (!section) return;
  state.onChange = onChange || (() => {});
  try {
    state.meta = await api('/admin/docgen/templates');
  } catch (err) {
    if (err.status === 403 || err.status === 404) {
      document.querySelectorAll('#admin-tabs [data-view="templates"], .admin > [data-group="templates"]').forEach((el) => el.remove());
      return;
    }
    throw err;
  }
  $('#tpl-new').addEventListener('click', () => openEditor(null));
  renderList();
  section.hidden = false;
}

function langLabel(code) {
  const l = enabledLanguages().find((x) => x.code === code);
  return l ? l.native : code;
}

function renderList() {
  const list = $('#tpl-list');
  list.replaceChildren(...state.meta.templates.map((tp) => h('li', { class: 'tpl-item' },
    h('div', { class: 'tpl-item__text' },
      h('p', { class: 'tpl-item__name' }, pick(tp.name)),
      h('p', { class: 'tpl-item__meta' },
        [tp.key, t(`docgen.kind.${tp.kind}`), t('docgen.templates.langs', { list: tp.langs.filter((code) => enabledLanguages().some((l) => l.code === code)).map(langLabel).join(', ') || '–' }),
          tp.fields.length ? t('docgen.templates.fieldCount', { n: tp.fields.length }) : ''].filter(Boolean).join(' · ')),
      h('p', { class: 'tpl-item__meta', 'data-approval': tp.approval }, t(tp.approval === 'none' ? 's4.tplIssuesAtOnce' : 's4.tplNeedsApproval')),
      tp.updatedAt ? h('p', { class: 'tpl-item__meta' }, t('docgen.templates.changed', { date: formatDate(tp.updatedAt), name: tp.updatedBy || '–' })) : null,
      tp.builtIn ? h('span', { class: 'tpl-item__badge' }, t('docgen.templates.builtIn')) : null),
    h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: () => openEditor(tp.key) }, icon('pen'), h('span', {}, t('docgen.templates.edit'))))));
}

async function openEditor(key) {
  if (key) {
    const { template } = await api(`/admin/docgen/templates/${encodeURIComponent(key)}`);
    state.draft = copy({ key: template.key, name: template.name, kind: template.kind, approval: template.approval === 'none' ? 'none' : 'registrar', page: template.page, fields: template.fields, body: template.body });
    state.isNew = false;
  } else {
    state.draft = {
      key: '', name: { en: '', th: '' }, kind: 'certificate', approval: 'registrar',
      page: { size: 'A4', orientation: 'portrait', margins: { top: 20, right: 20, bottom: 20, left: 20 } },
      fields: [], body: { en: [], th: [] },
    };
    state.isNew = true;
  }
  for (const l of LANGS) state.draft.body[l] = state.draft.body[l] || [];
  state.draft.name = { en: '', th: '', ...state.draft.name };
  clearPreview();
  renderEditor();
  $('#tpl-list-wrap').hidden = true;
  $('#tpl-editor').hidden = false;
  $('#tpl-editor').scrollIntoView({ block: 'start' });
  const first = $('#tpl-editor input');
  if (first) first.focus();
}

function closeEditor() {
  clearPreview();
  state.draft = null;
  $('#tpl-editor').hidden = true;
  $('#tpl-editor').replaceChildren();
  $('#tpl-list-wrap').hidden = false;
  $('#tpl-new').focus();
}

function track(input) {
  input.addEventListener('focus', () => { state.lastText = input; });
  return input;
}

function textField({ label, value, onInput, area = false, max = 300, lang = '', insert = true, hint = '' }) {
  const id = uid('f');
  const input = h(area ? 'textarea' : 'input', {
    class: `field__input${area ? ' field__input--area tpl-area' : ''}`, id, maxlength: max, rows: area ? 3 : null,
    lang: lang || null, 'aria-describedby': hint ? `${id}-hint` : null,
  });
  input.value = value || '';
  input.addEventListener('input', () => onInput(input.value));
  if (insert) track(input);
  return h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, label), input,
    hint ? h('p', { class: 'field__hint', id: `${id}-hint` }, hint) : null);
}

function numberField({ label, value, min, max, step = 1, onInput }) {
  const id = uid('n');
  const input = h('input', { class: 'field__input', id, type: 'number', min, max, step, inputmode: 'decimal' });
  input.value = value;
  input.addEventListener('input', () => onInput(input.value === '' ? min : Number(input.value)));
  return h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, label), input);
}

function selectField({ label, value, options, onChange, hint = '' }) {
  const id = uid('s');
  const select = h('select', { class: 'field__input', id, 'aria-describedby': hint ? `${id}-hint` : null }, options.map(([v, text]) => h('option', { value: v, selected: v === value }, text)));
  select.addEventListener('change', () => onChange(select.value));
  return h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, label), select,
    hint ? h('p', { class: 'field__hint', id: `${id}-hint` }, hint) : null);
}

const alignField = (b, fallback) => selectField({
  label: t('docgen.block.align'), value: b.align || fallback, options: ALIGNS.map((a) => [a, t(`docgen.align.${a}`)]), onChange: (v) => { b.align = v; },
});

function iconButton(name, label, onclick, extra = '') {
  return h('button', { type: 'button', class: `btn btn--outline btn--sm tpl-icon ${extra}`.trim(), 'aria-label': label, title: label, onclick }, icon(name));
}

function renderEditor() {
  const d = state.draft;
  const editor = $('#tpl-editor');
  const keyField = state.isNew
    ? textField({ label: t('docgen.editor.key'), value: d.key, max: 40, insert: false, hint: t('docgen.editor.keyHint'), onInput: (v) => { d.key = v.trim(); } })
    : null;
  const general = h('div', { class: 'tpl-grid' },
    keyField,
    h('div', { 'data-lang': 'en' }, textField({ label: fieldLabel(t('langpolish.name'), 'en', { need: 'required' }), value: d.name.en, max: 120, lang: 'en', insert: false, onInput: (v) => { d.name.en = v; } })),
    h('div', { 'data-lang': 'th' }, textField({ label: fieldLabel(t('langpolish.name'), 'th', { need: 'required' }), value: d.name.th, max: 120, lang: 'th', insert: false, onInput: (v) => { d.name.th = v; } })),
    selectField({ label: t('docgen.editor.kind'), value: d.kind, options: state.meta.kinds.map((k) => [k, t(`docgen.kind.${k}`)]), onChange: (v) => { d.kind = v; } }),
    selectField({
      label: t('approvals.cert.approval'), value: d.approval,
      options: [['registrar', t('approvals.cert.approvalRegistrar')], ['none', t('approvals.cert.approvalNone')]], onChange: (v) => { d.approval = v; },
      hint: t('s4.tplApprovalHint'),
    }),
    selectField({
      label: t('docgen.editor.orientation'), value: d.page.orientation,
      options: [['portrait', t('docgen.orientation.portrait')], ['landscape', t('docgen.orientation.landscape')]], onChange: (v) => { d.page.orientation = v; },
    }));
  const margins = h('fieldset', { class: 'field tpl-margins' },
    h('legend', { class: 'field__label' }, t('docgen.editor.margins')),
    h('div', { class: 'tpl-grid tpl-grid--small' }, ['top', 'right', 'bottom', 'left'].map((side) => numberField({
      label: t(`docgen.margin.${side}`), value: d.page.margins[side], min: 5, max: 60, onInput: (v) => { d.page.margins[side] = v; },
    }))));
  const error = h('p', { class: 'form-error', id: 'tpl-error', role: 'alert', hidden: true });
  const save = h('button', { type: 'button', class: 'btn btn--primary', id: 'tpl-save', onclick: saveTemplate }, t('docgen.editor.save'));
  const close = h('button', { type: 'button', class: 'btn btn--outline', onclick: closeEditor }, t('docgen.editor.close'));
  editor.replaceChildren(
    h('div', { class: 'card__head' },
      h('h3', { class: 'tpl-editor__title', id: 'tpl-editor-title' }, state.isNew ? t('docgen.editor.titleNew') : t('docgen.editor.titleEdit', { name: pick(d.name) })),
      close),
    general,
    margins,
    renderFieldsEditor(),
    h('div', { class: 'tpl-values', id: 'tpl-values' }),
    ...LANGS.map(renderBody),
    renderPreviewBar(),
    h('div', { class: 'save-bar tpl-save' }, error, h('div', { class: 'tpl-save__row' }, save)));
  renderValues();
}

function renderFieldsEditor() {
  const d = state.draft;
  const list = h('ul', { class: 'tpl-fields' }, d.fields.map((f, i) => h('li', { class: 'tpl-field' },
    h('div', { class: 'tpl-grid' },
      textField({ label: t('docgen.field.key'), value: f.key, max: 30, insert: false, onInput: (v) => { f.key = v.trim(); renderValues(); } }),
      h('div', { 'data-lang': 'en' }, textField({ label: fieldLabel(t('langpolish.fieldLabel'), 'en', { need: 'required' }), value: f.name.en, max: 120, lang: 'en', insert: false, onInput: (v) => { f.name.en = v; renderValues(); } })),
      h('div', { 'data-lang': 'th' }, textField({ label: fieldLabel(t('langpolish.fieldLabel'), 'th', { need: 'required' }), value: f.name.th, max: 120, lang: 'th', insert: false, onInput: (v) => { f.name.th = v; renderValues(); } })),
      selectField({ label: t('docgen.field.type'), value: f.type, options: state.meta.fieldTypes.map((x) => [x, t(`docgen.type.${x}`)]), onChange: (v) => { f.type = v; } })),
    h('div', { class: 'tpl-field__foot' },
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: f.required, onchange: (e) => { f.required = e.target.checked; } }), h('span', {}, t('docgen.field.required'))),
      h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm', onclick: () => { d.fields.splice(i, 1); rerender(); } }, t('docgen.field.remove'))))));
  const add = h('button', {
    type: 'button', class: 'btn btn--outline btn--sm', disabled: d.fields.length >= state.meta.limits.fields,
    onclick: () => { d.fields.push({ key: `value${d.fields.length + 1}`, name: { en: '', th: '' }, type: 'text', required: false }); rerender(); },
  }, t('docgen.field.add'));
  return h('fieldset', { class: 'field tpl-section' },
    h('legend', { class: 'tpl-section__title' }, t('docgen.editor.fields')),
    h('p', { class: 'field__hint' }, t('docgen.editor.fieldsHint')),
    list, h('div', {}, add));
}

function renderValues() {
  const box = $('#tpl-values');
  if (!box) return;
  const d = state.draft;
  const values = [
    ...state.meta.placeholders.map((p) => [p, t(`docgen.value.${p}`)]),
    ...d.fields.filter((f) => FIELD_KEY.test(f.key)).map((f) => [`field.${f.key}`, t('docgen.value.field', { name: pick(f.name) || f.key })]),
    ...state.meta.sources.filter((s) => s.kind === 'text').map((s) => [s.name, pick(s.describe)]),
  ];
  box.replaceChildren(
    h('p', { class: 'tpl-section__title' }, t('docgen.editor.values')),
    h('p', { class: 'field__hint' }, t('docgen.editor.valuesHint')),
    h('ul', { class: 'tpl-values__list' }, values.map(([name, label]) => h('li', {},
      h('button', { type: 'button', class: 'tpl-value', onmousedown: (e) => e.preventDefault(), onclick: () => insert(`{{${name}}}`) },
        h('code', {}, `{{${name}}}`), h('span', {}, label))))));
}

function insert(text) {
  const input = state.lastText;
  if (!input || !input.isConnected) return;
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? start;
  input.value = `${input.value.slice(0, start)}${text}${input.value.slice(end)}`;
  input.dispatchEvent(new Event('input'));
  input.focus();
  input.setSelectionRange(start + text.length, start + text.length);
}

function rerender() {
  const y = window.scrollY;
  renderEditor();
  window.scrollTo({ top: y });
}

function renderBody(lang) {
  const blocks = state.draft.body[lang];
  const typeSelect = h('select', { class: 'field__input', id: `tpl-add-${lang}` }, state.meta.blockTypes.map((type) => h('option', { value: type }, t(`docgen.block.${type}`))));
  const add = h('button', {
    type: 'button', class: 'btn btn--outline', disabled: blocks.length >= state.meta.limits.blocks,
    onclick: () => { blocks.push(NEW_BLOCK[typeSelect.value]()); rerender(); },
  }, t('docgen.editor.addBlock'));
  return h('fieldset', { class: 'field tpl-section tpl-body', 'data-lang': lang, lang },
    h('legend', { class: 'tpl-section__title' }, fieldLabel(t('langpolish.templateText'), lang, { need: 'required' })),
    blocks.length
      ? h('ol', { class: 'tpl-blocks' }, blocks.map((b, i) => renderBlock(blocks, b, i, lang)))
      : h('p', { class: 'field__hint' }, t('docgen.editor.bodyEmpty')),
    h('div', { class: 'tpl-add' },
      h('div', { class: 'field' }, h('label', { class: 'field__label', for: `tpl-add-${lang}` }, t('docgen.editor.blockType')), typeSelect),
      add));
}

function move(list, i, by) {
  const j = i + by;
  if (j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  rerender();
}

function renderBlock(blocks, b, i, lang) {
  const title = t('docgen.block.number', { n: i + 1, type: t(`docgen.block.${b.type}`) });
  return h('li', { class: 'tpl-block' },
    h('div', { class: 'tpl-block__head' },
      h('p', { class: 'tpl-block__title' }, title),
      h('div', { class: 'tpl-block__tools' },
        iconButton('chevron-down', t('docgen.block.up'), () => move(blocks, i, -1), 'tpl-icon--up'),
        iconButton('chevron-down', t('docgen.block.down'), () => move(blocks, i, 1)),
        iconButton('trash', t('docgen.block.remove'), () => { blocks.splice(i, 1); rerender(); }))),
    h('div', { class: 'tpl-block__body' }, blockFields(b, lang)));
}

function blockFields(b, lang) {
  switch (b.type) {
    case 'heading':
      return h('div', { class: 'tpl-grid' },
        h('div', { class: 'tpl-wide' }, textField({ label: t('docgen.block.text'), value: b.text, lang, onInput: (v) => { b.text = v; } })),
        selectField({ label: t('docgen.block.level'), value: String(b.level), options: [['1', t('docgen.block.level1')], ['2', t('docgen.block.level2')]], onChange: (v) => { b.level = Number(v); } }),
        alignField(b, 'center'));
    case 'paragraph':
      return h('div', { class: 'tpl-grid' },
        h('div', { class: 'tpl-wide' }, textField({ label: t('docgen.block.text'), value: b.text, area: true, max: 4000, lang, onInput: (v) => { b.text = v; } })),
        alignField(b, 'left'));
    case 'fields':
      return rowsEditor(b, lang);
    case 'table':
      return tableEditor(b, lang);
    case 'signature':
      return h('div', { class: 'tpl-grid' },
        textField({ label: t('docgen.block.name'), value: b.name, max: 200, lang, onInput: (v) => { b.name = v; } }),
        textField({ label: t('docgen.block.title'), value: b.title, lang, onInput: (v) => { b.title = v; } }),
        alignField(b, 'right'));
    case 'qr':
      return h('div', { class: 'tpl-grid' },
        h('div', { class: 'tpl-wide' }, textField({ label: t('docgen.block.text'), value: b.text, area: true, max: 500, lang, hint: t('docgen.block.qrHint'), onInput: (v) => { b.text = v; } })),
        numberField({ label: t('docgen.block.size'), value: b.size, min: 14, max: 50, onInput: (v) => { b.size = v; } }),
        alignField(b, 'left'));
    case 'spacer':
      return h('div', { class: 'tpl-grid' }, numberField({ label: t('docgen.block.size'), value: b.size, min: 0, max: 80, onInput: (v) => { b.size = v; } }));
    case 'image':
      return h('div', { class: 'tpl-grid' },
        numberField({ label: t('docgen.block.width'), value: b.width, min: 5, max: 120, onInput: (v) => { b.width = v; } }),
        alignField(b, 'center'),
        h('p', { class: 'field__hint tpl-wide' }, t('docgen.block.logoHint')));
    default:
      return null;
  }
}

function rowsEditor(b, lang) {
  return h('div', { class: 'tpl-rows' },
    b.rows.map((r, i) => h('div', { class: 'tpl-row' },
      h('div', { class: 'tpl-grid' },
        textField({ label: t('docgen.block.label'), value: r.label, max: 200, lang, onInput: (v) => { r.label = v; } }),
        textField({ label: t('docgen.block.value'), value: r.value, max: 1000, lang, onInput: (v) => { r.value = v; } })),
      iconButton('trash', t('docgen.block.removeRow'), () => { b.rows.splice(i, 1); rerender(); }))),
    h('div', {}, h('button', { type: 'button', class: 'btn btn--outline btn--sm', disabled: b.rows.length >= 40, onclick: () => { b.rows.push({ label: '', value: '' }); rerender(); } }, t('docgen.block.addRow'))));
}

function tableEditor(b, lang) {
  const tables = state.meta.sources.filter((s) => s.kind === 'table');
  const source = tables.length
    ? selectField({
      label: t('docgen.block.source'), value: b.source || '',
      options: [['', t('docgen.block.sourceNone')], ...tables.map((s) => [s.name, pick(s.describe)])],
      onChange: (v) => { if (v) b.source = v; else delete b.source; rerender(); },
    })
    : null;
  const columns = h('fieldset', { class: 'field tpl-sub' },
    h('legend', { class: 'field__label' }, t('docgen.block.columns')),
    b.columns.map((c, i) => h('div', { class: 'tpl-row' },
      h('div', { class: 'tpl-grid' },
        textField({ label: t('docgen.block.column'), value: c.label, max: 200, lang, onInput: (v) => { c.label = v; } }),
        numberField({ label: t('docgen.block.width'), value: c.width, min: 0.2, max: 10, step: 0.1, onInput: (v) => { c.width = v; } }),
        selectField({ label: t('docgen.block.align'), value: c.align, options: ALIGNS.map((a) => [a, t(`docgen.align.${a}`)]), onChange: (v) => { c.align = v; } })),
      iconButton('trash', t('docgen.block.removeColumn'), () => {
        if (b.columns.length < 2) return;
        b.columns.splice(i, 1);
        b.rows.forEach((r) => r.splice(i, 1));
        rerender();
      }))),
    h('div', {}, h('button', {
      type: 'button', class: 'btn btn--outline btn--sm', disabled: b.columns.length >= 12,
      onclick: () => { b.columns.push({ label: '', width: 1, align: 'left' }); b.rows.forEach((r) => r.push('')); rerender(); },
    }, t('docgen.block.addColumn'))));
  const rows = b.source ? null : h('fieldset', { class: 'field tpl-sub' },
    h('legend', { class: 'field__label' }, t('docgen.block.rows')),
    b.rows.map((r, ri) => h('div', { class: 'tpl-row' },
      h('div', { class: 'tpl-grid' }, b.columns.map((_, ci) => textField({
        label: t('docgen.block.cell', { row: ri + 1, col: ci + 1 }), value: r[ci] || '', max: 500, lang, onInput: (v) => { r[ci] = v; },
      }))),
      iconButton('trash', t('docgen.block.removeRow'), () => { b.rows.splice(ri, 1); rerender(); }))),
    h('div', {}, h('button', {
      type: 'button', class: 'btn btn--outline btn--sm', disabled: b.rows.length >= 200,
      onclick: () => { b.rows.push(b.columns.map(() => '')); rerender(); },
    }, t('docgen.block.addRow'))));
  return h('div', { class: 'tpl-rows' }, source, columns, rows);
}

function renderPreviewBar() {
  const langs = state.meta.langs.filter((l) => LANGS.includes(l));
  const wanted = langs.includes(getLang()) ? getLang() : langs[0];
  const select = h('select', { class: 'field__input', id: 'tpl-preview-lang' }, langs.map((l) => h('option', { value: l, selected: l === wanted, lang: l }, langLabel(l))));
  return h('section', { class: 'tpl-section tpl-preview', 'aria-labelledby': 'tpl-preview-title' },
    h('h4', { class: 'tpl-section__title', id: 'tpl-preview-title' }, t('docgen.editor.preview')),
    h('div', { class: 'tpl-preview__bar' },
      langs.length > 1 ? h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'tpl-preview-lang' }, t('docgen.editor.previewLang')), select) : null,
      h('button', { type: 'button', class: 'btn btn--soft', id: 'tpl-preview-run', onclick: () => preview(select.value || wanted) }, icon('eye'), h('span', {}, t('docgen.editor.preview'))),
      h('button', { type: 'button', class: 'btn btn--outline', id: 'tpl-preview-pdf', onclick: () => previewPdf(select.value || wanted) }, icon('download'), h('span', {}, t('docgen.editor.previewPdf')))),
    h('p', { class: 'field__hint', id: 'tpl-preview-note', hidden: true }),
    h('div', { class: 'tpl-preview__pages', id: 'tpl-preview-pages' }));
}

function clearPreview() {
  state.urls.forEach((u) => URL.revokeObjectURL(u));
  state.urls = [];
}

const previewKey = () => (KEY.test(state.draft.key) ? state.draft.key : 'preview');

function showError(err) {
  const box = $('#tpl-error');
  if (!box) return;
  if (!err) {
    box.hidden = true;
    return;
  }
  if (err.code === 'unknown_placeholder') box.textContent = t('docgen.editor.unknown', { list: (err.data && err.data.detail) || '' });
  else if (err.code === 'invalid_fields' && err.data && err.data.fields) box.textContent = t('docgen.editor.invalid', { list: Object.keys(err.data.fields).join(', ') });
  else box.textContent = docgenError(err);
  box.hidden = false;
}

async function preview(lang) {
  const button = $('#tpl-preview-run');
  button.setAttribute('aria-busy', 'true');
  showError(null);
  try {
    const r = await api(`/admin/docgen/templates/${encodeURIComponent(previewKey())}/preview`, { method: 'POST', body: { template: state.draft, lang, format: 'svg' } });
    clearPreview();
    const pages = r.svg.map((svg, i) => {
      const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      state.urls.push(url);
      return h('img', { class: 'tpl-preview__page', src: url, alt: t('docgen.editor.previewAlt', { n: i + 1 }), width: 595, height: 842, loading: 'lazy' });
    });
    $('#tpl-preview-pages').replaceChildren(...pages);
    const note = $('#tpl-preview-note');
    note.textContent = t('docgen.editor.previewNote', { shown: r.svg.length, pages: r.pages });
    note.hidden = false;
  } catch (err) {
    showError(err);
  } finally {
    button.removeAttribute('aria-busy');
  }
}

async function previewPdf(lang) {
  const button = $('#tpl-preview-pdf');
  button.setAttribute('aria-busy', 'true');
  showError(null);
  try {
    const res = await fetch(`/api/admin/docgen/templates/${encodeURIComponent(previewKey())}/preview`, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...appHeaders() }, body: JSON.stringify({ template: state.draft, lang }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      const err = new Error((data && data.error) || 'request_failed');
      err.code = (data && data.error) || 'request_failed';
      err.status = res.status;
      err.data = data;
      throw err;
    }
    const url = URL.createObjectURL(await res.blob());
    const a = h('a', { href: url, download: `${previewKey()}-preview.pdf`, hidden: true });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (err) {
    showError(err.status ? err : { code: 'offline' });
  } finally {
    button.removeAttribute('aria-busy');
  }
}

async function saveTemplate() {
  const d = state.draft;
  showError(null);
  if (state.isNew && !KEY.test(d.key)) {
    $('#tpl-error').textContent = t('docgen.error.keyInvalid');
    $('#tpl-error').hidden = false;
    return;
  }
  if (state.isNew && state.meta.templates.some((tp) => tp.key === d.key)) {
    $('#tpl-error').textContent = t('docgen.error.keyTaken');
    $('#tpl-error').hidden = false;
    return;
  }
  const button = $('#tpl-save');
  button.setAttribute('aria-busy', 'true');
  try {
    await withProof((proof) => api(`/admin/docgen/templates/${encodeURIComponent(d.key)}`, { method: 'POST', body: { template: d, ...proof } }));
    toast(t('docgen.editor.saved'));
    state.meta = await api('/admin/docgen/templates');
    renderList();
    closeEditor();
    await state.onChange();
  } catch (err) {
    if (err.code === 'cancelled') return;
    showError(err);
  } finally {
    if (button.isConnected) button.removeAttribute('aria-busy');
  }
}
