import { api } from '../core/api.js';
import { $, h, icon } from '../core/dom.js';
import { t, pick, langLabel, requiredLanguage, languageName } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { confirmBox } from '../components/confirm.js';
import { withProof, ROLE_CHANGE } from '../components/proof-dialog.js';
import { grantMessage } from '../components/grant-note.js';
import { sayGrant } from './grant-said.js';
import { loadOrg, unitName, unitTree, flatUnits, unitOption } from './admin-org-data.js';
import { addImportButton } from '../components/import-panel.js';

const ERRORS = {
  code_taken: 'admin.org.error.codeTaken',
  in_use: 'admin.org.error.inUse',
  unit_has_api_keys: 'admin.org.error.apiKeys',
  one_university: 'admin.org.error.oneUniversity',
  sign_in_again: 'proof.signInAgain',
};
const errorFor = (err) => (ERRORS[err.code] ? t(ERRORS[err.code]) : errorText(err));
const CHILD = { university: 'campus', campus: 'faculty', faculty: 'department', department: 'program' };

const state = { data: null, onChange: () => {} };

export async function setUpOrg({ onChange } = {}) {
  state.onChange = onChange || (() => {});
  const me = await api('/me');
  if (!(me.permissions || []).includes('admin.org')) {
    document.querySelectorAll('[data-view="org"]').forEach((el) => el.remove());
    $('#org').remove();
    return;
  }
  state.viewOnly = Boolean(me.demoReadOnly);
  await render(false);
  $('#org').hidden = false;
  if (!state.viewOnly) addImportButton({ type: 'org-units', place: (b) => $('#org-tree').before(b), onDone: () => render().then(() => state.onChange()) });
}

async function render(force = true) {
  state.data = await loadOrg(force);
  const byParent = unitTree(state.data.units);
  const branch = (parentId) => {
    const list = byParent.get(parentId) || [];
    if (!list.length) return null;
    return h('ul', { class: 'org-tree__list' }, list.map((u) => h('li', { class: 'org-tree__item' }, row(u), branch(u.id))));
  };
  const tree = branch('');
  $('#org-tree').replaceChildren(tree || h('p', { class: 'users__empty' }, t('admin.org.none')));
}

function row(u) {
  const site = u.siteCode ? state.data.sites.find((s) => s.code === u.siteCode) : null;
  const actions = [];
  const edit = h('button', { type: 'button', class: 'btn btn--soft btn--sm' }, icon('pen'), h('span', {}, t('admin.org.edit')));
  edit.addEventListener('click', () => openEditor({ unit: u }));
  actions.push(edit);
  if (CHILD[u.kind] && u.active !== false && !state.viewOnly) {
    const add = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t(`admin.org.add.${CHILD[u.kind]}`));
    add.addEventListener('click', () => openEditor({ parent: u }));
    actions.push(add);
  }
  if (u.parentId && !state.viewOnly) {
    const remove = h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm' }, t('admin.org.delete'));
    remove.addEventListener('click', () => removeUnit(u, remove));
    actions.push(remove);
  }
  const kindLabel = u.kind === 'faculty' && u.subtype && u.subtype !== 'faculty' ? t(`admin.org.subtype.${u.subtype}`) : t(`admin.org.kind.${u.kind}`);
  return h('div', { class: `org-row${u.active === false ? ' org-row--off' : ''}` },
    h('div', { class: 'org-row__main' },
      h('p', { class: 'org-row__name' }, unitName(u), ' ',
        h('span', { class: 'status-tag role-chip' }, kindLabel),
        u.active === false ? h('span', { class: 'status-tag role-chip role-chip--off' }, t('admin.org.off')) : null),
      h('p', { class: 'org-row__meta' }, u.code,
        site ? [' · ', `${t('admin.org.site')}: `, h('a', { class: 'link', href: site.path, target: '_blank', rel: 'noopener' }, site.path)] : null)),
    h('div', { class: 'user-row__actions' }, actions));
}

async function removeUnit(u, button) {
  if (!(await confirmBox(t('admin.org.deleteConfirm', { name: unitName(u) }), { danger: true, confirmLabel: t('admin.org.delete') }))) return;
  button.setAttribute('aria-busy', 'true');
  try {
    await withProof((proof) => api(`/admin/org-units/${encodeURIComponent(u.id)}`, { method: 'DELETE', body: { ...proof } }), ROLE_CHANGE);
    toast(t('admin.org.deleted'));
    await Promise.all([render(), state.onChange()]);
  } catch (err) {
    if (err.code !== 'cancelled') toast(errorFor(err), { tone: 'error' });
  } finally {
    button.removeAttribute('aria-busy');
  }
}

function field(id, labelKey, input, hintKey) {
  const lang = (/-(en|th)$/.exec(id) || [])[1];
  return h('div', { class: 'field', ...(lang ? { 'data-lang': lang } : {}) },
    h('label', { class: 'field__label', for: id }, lang ? langLabel(t(labelKey), lang, { need: 'required' }) : t(labelKey)),
    input,
    hintKey ? h('p', { class: 'field__hint' }, t(hintKey)) : null,
    h('p', { class: 'field__error', id: `${id}-error`, hidden: true }));
}

function openEditor({ unit = null, parent = null }) {
  const isNew = !unit;
  const kind = isNew ? CHILD[parent.kind] : unit.kind;
  const input = (id, value, attrs = {}) => h('input', { class: 'field__input', id, value: value || '', autocomplete: 'off', spellcheck: 'false', ...attrs });
  const nameEn = input('ou-name-en', unit && unit.name.en, { maxlength: 120 });
  const nameTh = input('ou-name-th', unit && unit.name.th, { maxlength: 120 });
  const code = input('ou-code', unit && unit.code, { maxlength: 30, pattern: '[a-z][a-z0-9-]{1,29}' });
  const parentKind = { campus: 'university', faculty: 'campus', department: 'faculty', program: 'department' }[kind];
  const parents = flatUnits(state.data.units).filter(({ unit: p }) => p.kind === parentKind);
  const parentSelect = h('select', { class: 'field__input', id: 'ou-parent' },
    parents.map((p) => h('option', { value: p.unit.id, selected: p.unit.id === (isNew ? parent.id : unit.parentId) }, unitOption(p))));
  const subtype = h('select', { class: 'field__input', id: 'ou-subtype' },
    state.data.subtypes.map((s) => h('option', { value: s, selected: (unit ? unit.subtype : 'faculty') === s }, t(`admin.org.subtype.${s}`))));
  const site = h('select', { class: 'field__input', id: 'ou-site' },
    h('option', { value: '' }, t('admin.org.noSite')),
    state.data.sites.map((s) => h('option', { value: s.code, selected: Boolean(unit) && unit.siteCode === s.code }, `${pick(s.name) || s.code} (${s.path})`)));
  const sort = input('ou-sort', unit ? String(unit.sort || 0) : '0', { type: 'number', inputmode: 'numeric', min: '0', max: '100000', step: '1' });
  const active = h('input', { type: 'checkbox', id: 'ou-active', checked: !unit || unit.active !== false });
  const isRoot = Boolean(unit) && !unit.parentId;

  const formError = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const save = h('button', { type: 'submit', class: 'btn btn--primary' }, t(isNew ? 'admin.org.create' : 'admin.org.save'));
  const cancel = h('button', { type: 'button', class: 'btn btn--outline' }, t('common.cancel'));
  const dialog = h('dialog', { class: 'sheet', 'aria-labelledby': 'ou-title' },
    h('form', { class: 'sheet__body', novalidate: true },
      h('h2', { class: 'sheet__title', id: 'ou-title' }, isNew ? t(`admin.org.add.${kind}`) : t('admin.org.editTitle', { name: unitName(unit) })),
      field('ou-name-en', 'langpolish.name', nameEn),
      field('ou-name-th', 'langpolish.name', nameTh),
      field('ou-code', 'admin.org.code', code, 'admin.org.codeHint'),
      isRoot ? null : field('ou-parent', 'admin.org.parent', parentSelect, isNew ? null : 'admin.org.moveHint'),
      kind === 'faculty' ? field('ou-subtype', 'admin.org.subtypeLabel', subtype) : null,
      kind === 'university' ? null : field('ou-site', 'admin.org.siteLabel', site),
      field('ou-sort', 'admin.org.sort', sort),
      isNew || isRoot ? null : h('label', { class: 'choice' }, active, h('span', {}, t('admin.org.activeLabel'))),
      formError,
      h('div', { class: 'sheet__actions' }, cancel, save)));

  const showFieldErrors = (fields = {}) => {
    for (const [key, id] of [['name', `ou-name-${requiredLanguage()}`], ['code', 'ou-code'], ['parentId', 'ou-parent'], ['siteCode', 'ou-site']]) {
      const el = dialog.querySelector(`#${id}-error`);
      if (!el) continue;
      el.hidden = !fields[key];
      el.textContent = fields[key] ? t(`admin.org.error.${key}`, { language: languageName(requiredLanguage()) }) : '';
      dialog.querySelector(`#${id}`).setAttribute('aria-invalid', String(Boolean(fields[key])));
    }
  };

  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  dialog.querySelector('form').addEventListener('submit', async (event) => {
    event.preventDefault();
    formError.hidden = true;
    showFieldErrors();
    const body = { name: { en: nameEn.value.trim(), th: nameTh.value.trim() }, code: code.value.trim().toLowerCase(), sort: Number(sort.value) || 0 };
    if (!isRoot) body.parentId = parentSelect.value;
    if (kind === 'faculty') body.subtype = subtype.value;
    if (kind !== 'university') body.siteCode = site.value;
    if (isNew) body.kind = kind;
    else if (!isRoot) body.active = active.checked;
    save.setAttribute('aria-busy', 'true');
    try {
      const res = isNew ? await withProof((proof) => api('/admin/org-units', { method: 'POST', body: { ...body, ...proof } }), ROLE_CHANGE)
        : await withProof((proof) => api(`/admin/org-units/${encodeURIComponent(unit.id)}`, { method: 'POST', body: { ...body, ...proof } }), ROLE_CHANGE);
      dialog.close();
      sayGrant(res, grantMessage(res, t('admin.org.saved')));
      await Promise.all([render(), state.onChange()]);
    } catch (err) {
      if (err.code === 'cancelled') return;
      if (err.code === 'invalid_fields') showFieldErrors(err.data && err.data.fields);
      else {
        formError.textContent = errorFor(err);
        formError.hidden = false;
      }
    } finally {
      save.removeAttribute('aria-busy');
    }
  });

  document.body.append(dialog);
  dialog.showModal();
  (requiredLanguage() === 'th' ? nameTh : nameEn).focus();
}
