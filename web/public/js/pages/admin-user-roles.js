import { api } from '../core/api.js';
import { h, icon } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { withProof, ROLE_CHANGE } from '../components/proof-dialog.js';
import { grantNote, waitingList, grantMessage } from '../components/grant-note.js';
import { loadOrg, loadRoles, unitName, roleName, flatUnits, unitOption } from './admin-org-data.js';

const ERRORS = {
  last_admin: 'admin.users.error.lastAdmin',
  cannot_change_self: 'admin.users.error.self',
  admin_roles_only: 'admin.assign.error.adminRolesOnly',
  sign_in_again: 'proof.signInAgain',
};
const errorFor = (err) => (ERRORS[err.code] ? t(ERRORS[err.code]) : errorText(err));
const NO_SCOPE = '';

export function assignmentsReady() {
  return Promise.all([loadOrg(), loadRoles()]).then(([org, roles]) => ({ org, roles })).catch(() => null);
}

export function rolesText(u, data) {
  if (!data || !Array.isArray(u.roles) || !u.roles.length) return '';
  const units = new Map(data.org.units.map((x) => [x.id, x]));
  const roles = new Map(data.roles.roles.map((x) => [x.id, x]));
  const list = u.roles.map((a) => `${roleName(roles.get(a.roleId)) || a.roleId} @ ${a.scopeUnitId === null ? t('admin.assign.noScope') : unitName(units.get(a.scopeUnitId)) || '–'}`);
  return t('admin.assign.summary', { list: list.join(', ') });
}

export async function openAssignments(u, { onDone = () => {} } = {}) {
  const data = await assignmentsReady();
  if (!data) return;
  const flat = flatUnits(data.org.units);
  const unitSelect = (id, value, { allowNone = false } = {}) => h('select', { class: 'field__input', id },
    allowNone ? h('option', { value: NO_SCOPE, selected: value === null }, t('admin.assign.noScope')) : null,
    flat.map((f) => h('option', { value: f.unit.id, selected: f.unit.id === value }, unitOption(f))));

  const home = unitSelect('ua-home', u.orgUnitId || data.org.rootId);
  const rows = h('ul', { class: 'assign-list' });
  let n = 0;
  const addRow = (a) => {
    n += 1;
    const role = h('select', { class: 'field__input', id: `ua-role-${n}`, 'aria-label': t('admin.assign.role') },
      data.roles.roles.map((r) => h('option', { value: r.id, selected: r.id === a.roleId }, roleName(r))));
    const scope = unitSelect(`ua-scope-${n}`, a.scopeUnitId === undefined ? data.org.rootId : a.scopeUnitId, { allowNone: true });
    scope.setAttribute('aria-label', t('admin.assign.scope'));
    const remove = h('button', { type: 'button', class: 'btn btn--outline btn--sm', 'aria-label': t('admin.assign.remove') }, icon('x'));
    const li = h('li', { class: 'assign-row' }, role, scope, remove);
    remove.addEventListener('click', () => li.remove());
    rows.append(li);
  };
  (Array.isArray(u.roles) ? u.roles : []).forEach(addRow);
  const add = h('button', { type: 'button', class: 'btn btn--soft btn--sm' }, t('admin.assign.add'));
  add.addEventListener('click', () => addRow({ roleId: 'student', scopeUnitId: home.value }));
  const note = grantNote();
  const chosen = () => [...rows.querySelectorAll('.assign-row')].map((li) => {
    const [role, scope] = li.querySelectorAll('select');
    return { roleId: role.value, scopeUnitId: scope.value === NO_SCOPE ? null : scope.value };
  });
  const preview = () => note.update({ userId: u.id, roles: chosen() });
  rows.addEventListener('change', preview);
  rows.addEventListener('click', (e) => { if (e.target.closest('button')) preview(); });
  add.addEventListener('click', preview);
  const waiting = await waitingList(Array.isArray(u.withheld) && u.withheld.length ? (await api(`/admin/users/${encodeURIComponent(u.id)}/waiting`).catch(() => ({ waiting: [] }))).waiting : []);

  const formError = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const save = h('button', { type: 'submit', class: 'btn btn--primary' }, t('admin.assign.save'));
  const cancel = h('button', { type: 'button', class: 'btn btn--outline' }, t('common.cancel'));
  const dialog = h('dialog', { class: 'sheet', 'aria-labelledby': 'ua-title' },
    h('form', { class: 'sheet__body', novalidate: true },
      h('h2', { class: 'sheet__title', id: 'ua-title' }, t('admin.assign.title', { name: u.name })),
      h('p', { class: 'sheet__intro' }, t('admin.assign.intro')),
      h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'ua-home' }, t('admin.assign.home')), home),
      h('fieldset', { class: 'field' }, h('legend', { class: 'field__label' }, t('admin.assign.roles')), rows, add,
        h('p', { class: 'field__hint' }, t('admin.assign.scopeHint'))),
      waiting,
      note.el,
      formError,
      h('div', { class: 'sheet__actions' }, cancel, save)));

  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  dialog.querySelector('form').addEventListener('submit', async (event) => {
    event.preventDefault();
    formError.hidden = true;
    const roles = chosen();
    save.setAttribute('aria-busy', 'true');
    try {
      const res = await withProof((proof) => api(`/admin/users/${encodeURIComponent(u.id)}/roles`, { method: 'POST', body: { orgUnitId: home.value, roles, ...proof } }), ROLE_CHANGE);
      dialog.close();
      const said = grantMessage(res, t('admin.assign.saved'));
      toast(said.text, { tone: said.tone, persist: true });
      await onDone();
    } catch (err) {
      if (err.code === 'cancelled') return;
      formError.textContent = errorFor(err);
      formError.hidden = false;
    } finally {
      save.removeAttribute('aria-busy');
    }
  });

  document.body.append(dialog);
  dialog.showModal();
  home.focus();
}
