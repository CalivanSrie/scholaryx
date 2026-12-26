import { api } from '../core/api.js';
import { withProof } from '../components/proof-dialog.js';
import { h } from '../core/dom.js';
import { t, pick, hasText, languageName, langLabel } from '../core/i18n.js';

const enc = encodeURIComponent;
const ANY = '';

const dimName = (d) => (hasText(`dashboard.dim.${d}`) ? t(`dashboard.dim.${d}`) : d);
const valueName = (d, v) => {
  if (d === 'after') return t('dashboard.afterYears', { n: v });
  const key = `dashboard.value.${d}.${v}`;
  return /^[a-zA-Z0-9_.+-]{1,60}$/.test(String(v)) && hasText(key) ? t(key) : String(v);
};

let current = null;

function field(label, control, extra = {}) {
  const id = control.id;
  return h('div', { class: `field ${extra.class || ''}`.trim() }, h('label', { class: 'field__label', for: id }, label), control);
}

const input = (id, value, props = {}) => h('input', { class: 'field__input', id, value: value === undefined || value === null ? '' : String(value), ...props });
const select = (id, options, chosen, props = {}) => h('select', { class: 'field__input', id, ...props }, ...options.map(([v, label]) => h('option', { value: v, selected: String(v) === String(chosen) }, label)));

function blankColumn(catalogue) {
  const m = catalogue[0];
  return { key: '', header: { en: '', th: '' }, metric: m ? m.key : '', filter: {}, value: 'value' };
}

function filterControls(col, i, def) {
  if (!def) return [];
  const out = [];
  for (const [d, values] of Object.entries(def.filters || {})) {
    const fixed = def.fixed.includes(d);
    const id = `sx-c${i}-f-${d}`;
    const chosen = col.filter[d] === undefined ? ANY : col.filter[d];
    let control;
    if (Array.isArray(values)) {
      const opts = [...(fixed ? [] : [[ANY, t('stats.editor.any')]]), ...values.map((v) => [v, valueName(d, v)])];
      control = select(id, opts, chosen, { onchange: (e) => setFilter(col, d, e.target.value, values) });
      if (fixed && col.filter[d] === undefined && values.length) col.filter[d] = values[0];
    } else {
      control = input(id, chosen, { maxlength: 60, placeholder: t('stats.editor.any'), oninput: (e) => setFilter(col, d, e.target.value.trim(), null) });
    }
    out.push(field(dimName(d), control, { class: 'sx-field-sm' }));
  }
  return out;
}

function setFilter(col, d, raw, values) {
  if (raw === ANY) {
    delete col.filter[d];
    return;
  }
  const numeric = Array.isArray(values) && values.length && typeof values[0] === 'number';
  col.filter[d] = numeric ? Number(raw) : raw;
}

function columnRow(col, i, state) {
  const { catalogue } = state;
  const def = catalogue.find((m) => m.key === col.metric);
  const valueOpts = (def ? def.values : ['value']).map((v) => [v, t(`stats.valueKind.${v}`)]);
  if (def && !def.values.includes(col.value)) col.value = def.values[0];
  const move = (by) => {
    const j = i + by;
    if (j < 0 || j >= state.columns.length) return;
    [state.columns[i], state.columns[j]] = [state.columns[j], state.columns[i]];
    renderColumns(state);
  };
  return h('li', { class: 'sx-col' },
    h('div', { class: 'sx-col__grid' },
      field(t('stats.editor.key'), input(`sx-c${i}-key`, col.key, { maxlength: 30, pattern: '[a-z][a-z0-9_]{1,29}', required: true, oninput: (e) => { col.key = e.target.value.trim(); } }), { class: 'sx-field-sm' }),
      field(langLabel(t('stats.editor.header'), 'en', { need: 'required' }), input(`sx-c${i}-en`, col.header.en, { maxlength: 80, required: true, lang: 'en', oninput: (e) => { col.header.en = e.target.value; } })),
      field(langLabel(t('stats.editor.header'), 'th'), input(`sx-c${i}-th`, col.header.th, { maxlength: 80, lang: 'th', oninput: (e) => { col.header.th = e.target.value; } })),
      field(t('stats.editor.metric'), select(`sx-c${i}-metric`, catalogue.map((m) => [m.key, pick(m.name)]), col.metric, {
        onchange: (e) => {
          col.metric = e.target.value;
          col.filter = {};
          renderColumns(state);
        },
      })),
      field(t('stats.editor.value'), select(`sx-c${i}-value`, valueOpts, col.value, { onchange: (e) => { col.value = e.target.value; } }), { class: 'sx-field-sm' }),
      ...filterControls(col, i, def)),
    def && def.extraRights.length ? h('p', { class: 'sx-hint' }, t('stats.editor.extraRights', { rights: def.extraRights.join(', ') })) : null,
    h('div', { class: 'sx-row-actions' },
      h('button', { type: 'button', class: 'btn btn--outline btn--sm', disabled: i === 0, onclick: () => move(-1) }, t('stats.editor.up')),
      h('button', { type: 'button', class: 'btn btn--outline btn--sm', disabled: i === state.columns.length - 1, onclick: () => move(1) }, t('stats.editor.down')),
      h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: () => { state.columns.splice(i, 1); renderColumns(state); } }, t('stats.editor.remove'))));
}

function renderColumns(state) {
  state.list.replaceChildren(...state.columns.map((c, i) => columnRow(c, i, state)));
  state.add.disabled = state.columns.length >= state.max;
}

function valueOf(root, id) {
  const el = root.querySelector(`#${id}`);
  return el ? el.value : '';
}

function collect(root, state) {
  const rowsBy = valueOf(root, 'sx-e-rows');
  const params = [...root.querySelectorAll('input[name="sx-e-param"]:checked')].map((x) => x.value);
  return {
    code: valueOf(root, 'sx-e-code').trim(),
    name: { en: valueOf(root, 'sx-e-name-en'), th: valueOf(root, 'sx-e-name-th') },
    agency: valueOf(root, 'sx-e-agency'),
    description: { en: valueOf(root, 'sx-e-desc-en'), th: valueOf(root, 'sx-e-desc-th') },
    rows: rowsBy === 'unit' ? { by: 'unit', unitKind: valueOf(root, 'sx-e-kind') } : { by: rowsBy },
    columns: state.columns.map((c) => ({ key: c.key, header: { en: c.header.en, th: c.header.th }, metric: c.metric, filter: { ...c.filter }, value: c.value })),
    params,
    headerLang: valueOf(root, 'sx-e-lang'),
    format: valueOf(root, 'sx-e-format'),
    ...(state.template ? { status: valueOf(root, 'sx-e-status') } : {}),
  };
}

export function closeEditor(root) {
  current = null;
  root.replaceChildren();
  root.hidden = true;
}

export function openEditor(root, { data, template, say, onDone }) {
  const tpl = template || { code: '', name: { en: '', th: '' }, agency: '', description: { en: '', th: '' }, rows: { by: 'unit', unitKind: 'program' }, columns: [], params: [], headerLang: 'user', format: 'xlsx', status: 'active' };
  const state = {
    template, catalogue: data.catalogue || [], max: data.maxColumns || 60,
    columns: tpl.columns.length ? tpl.columns.map((c) => ({ key: c.key, header: { en: c.header.en || '', th: c.header.th || '' }, metric: c.metric, filter: { ...c.filter }, value: c.value })) : [blankColumn(data.catalogue || [])],
  };
  current = state;
  state.list = h('ol', { class: 'sx-cols' });
  state.add = h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: () => { state.columns.push(blankColumn(state.catalogue)); renderColumns(state); } }, t('stats.editor.addColumn'));
  const kindField = field(t('stats.editor.unitKind'), select('sx-e-kind', data.unitKinds.map((k) => [k, t(`stats.unitKind.${k}`)]), tpl.rows.unitKind || 'program'));
  kindField.hidden = tpl.rows.by !== 'unit';
  const rowsSelect = select('sx-e-rows', data.rowBy.map((k) => [k, t(`stats.rowBy.${k}`)]), tpl.rows.by, { onchange: (e) => { kindField.hidden = e.target.value !== 'unit'; } });
  const params = h('fieldset', { class: 'sx-fieldset' }, h('legend', { class: 'field__label' }, t('stats.editor.params')),
    ...data.params.map((p) => h('label', { class: 'sx-check' }, h('input', { type: 'checkbox', name: 'sx-e-param', value: p, checked: tpl.params.includes(p) }), t(`stats.param.${p}`))));
  const form = h('form', { class: 'sx-editor', novalidate: true },
    h('div', { class: 'sx-editor__grid' },
      field(t('stats.editor.code'), input('sx-e-code', tpl.code, { maxlength: 30, required: true, pattern: '[A-Z0-9][A-Z0-9._\\-]{1,29}', autocapitalize: 'characters' })),
      field(langLabel(t('stats.editor.name'), 'en', { need: 'required' }), input('sx-e-name-en', tpl.name.en, { maxlength: 160, required: true, lang: 'en' })),
      field(langLabel(t('stats.editor.name'), 'th'), input('sx-e-name-th', tpl.name.th, { maxlength: 160, lang: 'th' })),
      field(t('stats.editor.agency'), input('sx-e-agency', tpl.agency, { maxlength: 160 })),
      field(langLabel(t('stats.editor.desc'), 'en'), h('textarea', { class: 'field__input field__input--area', id: 'sx-e-desc-en', maxlength: 2000, rows: 3, lang: 'en' }, tpl.description.en || '')),
      field(langLabel(t('stats.editor.desc'), 'th'), h('textarea', { class: 'field__input field__input--area', id: 'sx-e-desc-th', maxlength: 2000, rows: 3, lang: 'th' }, tpl.description.th || '')),
      field(t('stats.editor.rows'), rowsSelect),
      kindField,
      field(t('stats.editor.headerLang'), select('sx-e-lang', [['user', t('stats.editor.headerLangUser')], ...data.languages.map((l) => [l, languageName(l)])], tpl.headerLang)),
      field(t('stats.editor.format'), select('sx-e-format', data.formats.map((f) => [f, f.toUpperCase()]), tpl.format)),
      template ? field(t('stats.editor.status'), select('sx-e-status', [['active', t('stats.status.active')], ['retired', t('stats.status.retired')]], tpl.status)) : null),
    params,
    h('h3', { class: 'sx-subtitle' }, t('stats.editor.columns')),
    h('p', { class: 'sx-hint' }, t('stats.editor.columnsHint')),
    state.list,
    state.add,
    h('div', { class: 'sx-actions' },
      h('button', { type: 'submit', class: 'btn btn--primary btn--sm' }, t('stats.editor.save')),
      h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: () => onDone(false) }, t('stats.editor.cancel'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (current !== state) return;
    const button = form.querySelector('button[type="submit"]');
    button.setAttribute('aria-busy', 'true');
    say(null);
    try {
      const body = { template: collect(form, state) };
      if (template) await withProof((proof) => api(`/stats/templates/${enc(template.id)}`, { method: 'PUT', body: { ...body, version: template.version, ...proof } }));
      else await withProof((proof) => api('/stats/templates', { method: 'POST', body: { ...body, ...proof } }));
      await onDone(true);
    } catch (err) {
      say(err);
    } finally {
      button.removeAttribute('aria-busy');
    }
  });
  root.replaceChildren(h('h2', { class: 'sx-title', id: 'sx-editor-title' }, template ? t('stats.editor.editTitle', { code: template.code }) : t('stats.editor.newTitle')), form);
  root.hidden = false;
  renderColumns(state);
  root.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
