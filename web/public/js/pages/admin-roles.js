import { api } from '../core/api.js';
import { $, h, icon } from '../core/dom.js';
import { t, pick, langLabel, requiredLanguage, languageName } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { confirmBox } from '../components/confirm.js';
import { withProof, ROLE_CHANGE } from '../components/proof-dialog.js';
import { grantNote, grantMessage } from '../components/grant-note.js';
import { loadRoles, roleName } from './admin-org-data.js';

const ERRORS = {
  role_taken: 'admin.roles.error.taken',
  in_use: 'admin.roles.error.inUse',
  built_in: 'admin.roles.error.builtIn',
  role_locked: 'admin.roles.error.locked',
  sign_in_again: 'proof.signInAgain',
};
const errorFor = (err) => (ERRORS[err.code] ? t(ERRORS[err.code]) : errorText(err));
const state = { data: null, onChange: () => {} };

export async function setUpRoles({ onChange } = {}) {
  state.onChange = onChange || (() => {});
  const me = await api('/me');
  if (!(me.permissions || []).includes('admin.roles')) {
    document.querySelectorAll('[data-view="roles"]').forEach((el) => el.remove());
    $('#roles').remove();
    return;
  }
  await render(false);
  $('#roles').hidden = false;
  $('#role-add').addEventListener('click', () => openEditor(null));
}

async function render(force = true) {
  state.data = await loadRoles(force);
  $('#role-list').replaceChildren(...state.data.roles.map(row));
}

const permissionName = (key) => {
  const p = [...state.data.permissions, ...(state.data.fixedPermissions || [])].find((x) => x.key === key);
  return p ? pick(p.name) : key;
};

function row(r) {
  const chips = [
    r.builtIn ? h('span', { class: 'status-tag role-chip' }, t('admin.roles.builtIn')) : h('span', { class: 'status-tag role-chip role-chip--staff' }, t('admin.roles.custom')),
    r.requireTwoFactor ? h('span', { class: 'status-tag role-chip role-chip--note' }, t('admin.roles.twoFactorChip')) : null,
    r.idleMinutes ? h('span', { class: 'status-tag role-chip role-chip--note' }, t('admin.roles.idleChip', { minutes: r.idleMinutes })) : null,
  ];
  const edit = h('button', { type: 'button', class: 'btn btn--soft btn--sm' }, icon('pen'), h('span', {}, t('admin.roles.edit')));
  edit.addEventListener('click', () => openEditor(r));
  const actions = [edit];
  if (!r.builtIn) {
    const remove = h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm' }, t('admin.roles.delete'));
    remove.addEventListener('click', () => removeRole(r, remove));
    actions.push(remove);
  }
  return h('li', { class: 'user-row' },
    h('div', { class: 'user-row__main' },
      h('p', { class: 'user-row__name' }, roleName(r), ' ', h('code', { class: 'role-id' }, r.id), ...chips.filter(Boolean)),
      h('p', { class: 'user-row__meta' }, r.permissions.length ? r.permissions.map(permissionName).join(' · ') : t('admin.roles.noPermissions'))),
    h('div', { class: 'user-row__actions' }, actions));
}

async function removeRole(r, button) {
  if (!(await confirmBox(t('admin.roles.deleteConfirm', { name: roleName(r) }), { danger: true, confirmLabel: t('admin.roles.delete') }))) return;
  button.setAttribute('aria-busy', 'true');
  try {
    await withProof((proof) => api(`/admin/roles/${encodeURIComponent(r.id)}`, { method: 'DELETE', body: { ...proof } }), ROLE_CHANGE);
    toast(t('admin.roles.deleted'));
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

function openEditor(r) {
  const isNew = !r;
  const locked = Boolean(r) && r.locked;
  const input = (id, value, attrs = {}) => h('input', { class: 'field__input', id, value: value || '', autocomplete: 'off', spellcheck: 'false', ...attrs });
  const id = input('ro-id', r && r.id, { maxlength: 40, disabled: !isNew, pattern: '[a-z][a-z0-9_]{1,39}' });
  const nameEn = input('ro-name-en', r && r.name.en, { maxlength: 120 });
  const nameTh = input('ro-name-th', r && r.name.th, { maxlength: 120 });
  const held = new Set(r ? r.permissions : ['requests.own']);
  const groups = state.data.groups.map((g) => h('fieldset', { class: 'field scope perm-group' },
    h('legend', { class: 'field__label' }, t(`admin.roles.group.${g}`)),
    h('div', { class: 'scope-boxes perm-boxes' }, state.data.permissions.filter((p) => p.group === g).map((p) => h('label', { class: 'scope-box' },
      h('input', { type: 'checkbox', value: p.key, checked: held.has(p.key), disabled: locked }),
      h('span', {}, pick(p.name), p.rootOnly ? h('small', { class: 'perm-note' }, ` ${t('admin.roles.rootOnly')}`) : null))))));
  const twoFactor = h('input', { type: 'checkbox', id: 'ro-2fa', checked: Boolean(r && r.requireTwoFactor) });
  const idle = input('ro-idle', r ? String(r.idleMinutes || 0) : '0', { type: 'number', inputmode: 'numeric', min: '0', max: '1440', step: '1' });

  const note = grantNote();
  const formError = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const save = h('button', { type: 'submit', class: 'btn btn--primary' }, t(isNew ? 'admin.roles.create' : 'admin.roles.save'));
  const cancel = h('button', { type: 'button', class: 'btn btn--outline' }, t('common.cancel'));
  const dialog = h('dialog', { class: 'sheet', 'aria-labelledby': 'ro-title' },
    h('form', { class: 'sheet__body', novalidate: true },
      h('h2', { class: 'sheet__title', id: 'ro-title' }, isNew ? t('admin.roles.addTitle') : t('admin.roles.editTitle', { name: roleName(r) })),
      field('ro-id', 'admin.roles.id', id, isNew ? 'admin.roles.idHint' : null),
      field('ro-name-en', 'langpolish.name', nameEn),
      field('ro-name-th', 'langpolish.name', nameTh),
      locked ? h('p', { class: 'field__hint' }, t('admin.roles.lockedHint')) : null,
      ...groups,
      h('label', { class: 'choice' }, twoFactor, h('span', {}, t('admin.roles.twoFactor'))),
      field('ro-idle', 'admin.roles.idle', idle, 'admin.roles.idleHint'),
      h('p', { class: 'field__hint' }, t('admin.roles.proofHint')),
      note.el,
      formError,
      h('div', { class: 'sheet__actions' }, cancel, save)));

  const showFieldErrors = (fields = {}) => {
    for (const [key, fid] of [['id', 'ro-id'], ['name', `ro-name-${requiredLanguage()}`], ['idleMinutes', 'ro-idle']]) {
      const el = dialog.querySelector(`#${fid}-error`);
      el.hidden = !fields[key];
      el.textContent = fields[key] ? t(`admin.roles.error.${key}`, { language: languageName(requiredLanguage()) }) : '';
      dialog.querySelector(`#${fid}`).setAttribute('aria-invalid', String(Boolean(fields[key])));
    }
  };

  if (!isNew && !locked) {
    dialog.addEventListener('change', (e) => {
      if (e.target.closest('.perm-boxes')) note.update({ roleId: r.id, permissions: [...dialog.querySelectorAll('.perm-boxes input:checked')].map((b) => b.value) });
    });
  }
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  dialog.querySelector('form').addEventListener('submit', async (event) => {
    event.preventDefault();
    formError.hidden = true;
    showFieldErrors();
    const body = {
      name: { en: nameEn.value.trim(), th: nameTh.value.trim() },
      requireTwoFactor: twoFactor.checked,
      idleMinutes: Number(idle.value) || 0,
    };
    if (!locked) body.permissions = [...dialog.querySelectorAll('.perm-boxes input:checked')].map((b) => b.value);
    if (isNew) body.id = id.value.trim().toLowerCase();
    save.setAttribute('aria-busy', 'true');
    try {
      const res = await withProof((proof) => api(isNew ? '/admin/roles' : `/admin/roles/${encodeURIComponent(r.id)}`, { method: 'POST', body: { ...body, ...proof } }), ROLE_CHANGE);
      dialog.close();
      const said = grantMessage(res, t('admin.roles.saved'));
      toast(said.text, { tone: said.tone, persist: true });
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
  (isNew ? id : requiredLanguage() === 'th' ? nameTh : nameEn).focus();
}
