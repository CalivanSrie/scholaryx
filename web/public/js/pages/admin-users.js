// Admin back office → Accounts: add, edit, turn off/on, reset password, remove fingerprint/face sign-in.
// The server checks every rule again (server/api/users.js); this only makes them visible.
import { api } from '../core/api.js';
import { $, h, icon, debounce } from '../core/dom.js';
import { t, langLabel } from '../core/i18n.js';
import { facultyLine, facultyNode } from '../core/faculty.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { choiceBox, confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';
import { openAssignments, rolesText, assignmentsReady } from './admin-user-roles.js';
import { grantNote, grantMessage } from '../components/grant-note.js';
import { setInviteReady, inviteChoice, inviteChip, inviteActions, invitedNotice, inviteErrorText } from './admin-invites.js';
import { addImportButton } from '../components/import-panel.js';
import { setUpSecondAdmin } from './admin-second.js';

const ERRORS = {
  admin_roles_only: 'admin.assign.error.adminRolesOnly',
  sign_in_again: 'proof.signInAgain',
  email_taken: 'admin.users.error.emailTaken',
  student_id_taken: 'admin.users.error.idTaken',
  last_admin: 'admin.users.error.lastAdmin',
  cannot_change_self: 'admin.users.error.self',
  similar_name: 'admin.users.error.similar',
};
const IDENTITY_CHECKS = ['in_person', 'video_call', 'call_back'];
const errorFor = (err) => (ERRORS[err.code] ? t(ERRORS[err.code]) : inviteErrorText(err));
// u.passkeys is there only while fingerprint/face sign-in is on; resets remove the person's passkeys.
const withPasskeys = (u, text) => (u.passkeys === undefined ? text : `${text} ${t('admin.users.passkeysGoToo')}`);
const withHold = (text) => `${text} ${t('hold.confirm')}`;

const state = { q: '', role: '', state: '', me: null, faculties: [], adminCanHandleRequests: false, assignments: null, onChange: () => {} };

/** Turns on the Accounts section. `onChange` runs after each change (to refresh the history). */
export async function setUpUsers({ onChange } = {}) {
  state.onChange = onChange || (() => {});
  const session = await api('/me');
  state.me = session.user;
  try {
    await load();
  } catch (err) {
    if (err.code === 'not_available') return; // this database cannot manage accounts
    throw err;
  }
  $('#users').hidden = false;
  $('#user-add').addEventListener('click', () => openEditor(null));
  setUpSecondAdmin({ before: $('#users .users__filters'), onChange: () => state.onChange() });
  if (!session.demoReadOnly) addImportButton({ type: 'accounts', place: (b) => $('#user-add').before(b), onDone: () => { reload(); state.onChange(); } });
  $('#user-search').addEventListener('input', debounce((e) => {
    state.q = e.target.value.trim();
    reload();
  }));
  $('#user-role').addEventListener('change', (e) => { state.role = e.target.value; reload(); });
  $('#user-state').addEventListener('change', (e) => { state.state = e.target.value; reload(); });
}

/** Search and filters: a failed call says so, instead of leaving the old list as if it matched. */
function reload() {
  load().catch((err) => toast(errorText(err), { tone: 'error' }));
}

let loads = 0;

async function load() {
  const params = new URLSearchParams({ q: state.q, role: state.role, state: state.state });
  // Typing fast sends several searches; only the newest answer is shown, even when an older one arrives last.
  const mine = ++loads;
  const [data, assignments] = await Promise.all([api(`/admin/users?${params}`), assignmentsReady()]);
  if (mine !== loads) return;
  state.assignments = assignments;
  state.faculties = data.faculties;
  state.adminCanHandleRequests = data.adminCanHandleRequests;
  setInviteReady(data.canInvite);
  const list = $('#user-list');
  if (!data.users.length) {
    list.replaceChildren(h('li', { class: 'users__empty' }, t('admin.users.none')));
    return;
  }
  list.replaceChildren(...data.users.map(row));
}

const handlesRequests = (role) => role === 'staff' || (role === 'admin' && state.adminCanHandleRequests);

const nameKey = (v) => String(v || '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

function facultyList(list) {
  const units = state.assignments && state.assignments.org ? state.assignments.org.units : [];
  return list.map((name) => {
    const unit = units.find((x) => x.kind === 'faculty' && x.name && [x.name.th, x.name.en].some((n) => n && nameKey(n) === nameKey(name)));
    return facultyNode({ faculty: name, facultyName: unit ? unit.name : null }) || name;
  }).flatMap((node, i) => (i ? [', ', node] : [node]));
}

function withList(key, parts) {
  const [before, after = ''] = t(key, { list: '\u0000' }).split('\u0000');
  return [before, ...parts, after].filter((x) => x !== '');
}

function scopeText(u) {
  if (u.role === 'teacher' && u.teaching) {
    const faculties = facultyList(u.teaching.faculties);
    return withList('admin.users.teaches', [...faculties, ...(faculties.length && u.teaching.department ? [' · '] : []), u.teaching.department || '']);
  }
  if (!handlesRequests(u.role)) return [];
  return Array.isArray(u.staffFaculties) ? withList('admin.users.scopeSome', facultyList(u.staffFaculties)) : [t('admin.users.scopeAll')];
}

function row(u) {
  const self = u.id === state.me.id;
  const chips = [
    h('span', { class: `status-tag role-chip role-chip--${u.role}` }, t(`role.${u.role}`)),
    u.active ? null : h('span', { class: 'status-tag role-chip role-chip--off' }, t('admin.users.off')),
    u.mustChangePassword ? h('span', { class: 'status-tag role-chip role-chip--note' }, t('admin.users.mustChange')) : null,
    inviteChip(u),
    u.twoFactor ? h('span', { class: 'status-tag role-chip role-chip--staff' }, t('admin.users.twoFactorOn'))
      : u.active && u.twoFactorRequired ? h('span', { class: 'status-tag role-chip role-chip--note' }, t('admin.users.twoFactorMissing')) : null,
    u.passkeys ? h('span', { class: 'status-tag role-chip role-chip--staff' }, t('admin.users.passkeys', { count: u.passkeys })) : null,
    self ? h('span', { class: 'status-tag role-chip role-chip--note' }, t('admin.users.you')) : null,
    Array.isArray(u.withheld) && u.withheld.length ? h('span', { class: 'status-tag role-chip role-chip--note' }, t('grant.chip')) : null,
  ];
  const edit = h('button', { type: 'button', class: 'btn btn--soft btn--sm' }, icon('pen'), h('span', {}, t('admin.users.edit')));
  edit.addEventListener('click', () => openEditor(u));

  const actions = [edit];
  const rolesLine = h('p', { class: 'user-row__scope' }, rolesText(u, state.assignments));
  if (!self) {
    const assign = h('button', { type: 'button', class: 'btn btn--soft btn--sm' }, t('admin.assign.button'));
    assign.addEventListener('click', () => openAssignments(u, { onDone: () => Promise.all([load(), state.onChange()]) }));
    actions.push(assign);
  }
  if (!self && u.hasPassword !== undefined) {
    const reset = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('admin.users.resetPassword'));
    reset.addEventListener('click', () => resetPassword(u, reset));
    if (u.twoFactor) {
      const reset2fa = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('admin.users.reset2fa'));
      reset2fa.addEventListener('click', async () => {
        const identityCheck = await choiceBox(withHold(withPasskeys(u, t('admin.users.reset2faConfirm', { name: u.name }))), {
          label: t('admin.users.identity'),
          choices: IDENTITY_CHECKS.map((value) => ({ value, text: t(`admin.users.identity.${value}`) })),
        });
        if (!identityCheck) return;
        try {
          await withProof((proof) => api(`/admin/users/${encodeURIComponent(u.id)}/2fa/reset`, { method: 'POST', body: { identityCheck, ...proof } }));
          toast(t('admin.users.reset2faDone'));
          await Promise.all([load(), state.onChange()]);
        } catch (err) {
          if (err.code !== 'cancelled') toast(errorFor(err), { tone: 'error' });
        }
      });
      actions.push(reset2fa);
    }
    if (u.passkeys) {
      const removeKeys = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('admin.users.removePasskeys'));
      removeKeys.addEventListener('click', () => removePasskeys(u, removeKeys));
      actions.push(removeKeys);
    }
    if (u.universityAccount) {
      const unlink = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('admin.users.unlinkSso'));
      unlink.addEventListener('click', () => unlinkUniversity(u, unlink));
      actions.push(unlink);
    }
    const endAll = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('admin.users.endSessions'));
    endAll.addEventListener('click', () => endSessions(u, endAll));
    actions.push(endAll);
    const toggle = h('button', { type: 'button', class: `btn btn--sm ${u.active ? 'btn--danger-soft' : 'btn--outline'}` },
      t(u.active ? 'admin.users.turnOff' : 'admin.users.turnOn'));
    toggle.addEventListener('click', () => setActive(u, !u.active, toggle));
    actions.push(...inviteActions(u, () => Promise.all([load(), state.onChange()])), reset, toggle);
  }

  return h('li', { class: `user-row ${u.active ? '' : 'user-row--off'}` },
    h('div', { class: 'user-row__main' },
      h('p', { class: 'user-row__name' }, u.name, ' ', ...chips.filter(Boolean)),
      h('p', { class: 'user-row__meta' }, ...facultyLine([u.studentId, u.email], u)),
      scopeText(u).length ? h('p', { class: 'user-row__scope' }, ...scopeText(u)) : null,
      rolesLine,
    ),
    h('div', { class: 'user-row__actions' }, u.demoAccount ? [] : actions),
  );
}

async function setActive(u, active, button) {
  if (!active && !(await confirmBox(t('admin.users.turnOffConfirm', { name: u.name }), { danger: true, confirmLabel: t('admin.users.turnOff') }))) return;
  if (active && !(await confirmBox(withHold(t('hold.turnOnConfirm', { name: u.name })), { confirmLabel: t('admin.users.turnOn') }))) return;
  button.setAttribute('aria-busy', 'true');
  try {
    await withProof((proof) => api(`/admin/users/${encodeURIComponent(u.id)}`, { method: 'POST', body: { active, ...proof } }));
    toast(t(active ? 'admin.users.turnedOn' : 'admin.users.turnedOff'));
    await Promise.all([load(), state.onChange()]);
  } catch (err) {
    if (err.code !== 'cancelled') toast(errorFor(err), { tone: 'error' });
  } finally {
    button.removeAttribute('aria-busy');
  }
}

async function removePasskeys(u, button) {
  if (!(await confirmBox(withHold(t('admin.users.removePasskeysConfirm', { name: u.name })), { danger: true, confirmLabel: t('admin.users.removePasskeys') }))) return;
  button.setAttribute('aria-busy', 'true');
  try {
    await withProof((proof) => api(`/admin/users/${encodeURIComponent(u.id)}`, { method: 'POST', body: { removePasskeys: true, ...proof } }));
    toast(t('admin.users.passkeysRemoved'));
    await Promise.all([load(), state.onChange()]);
  } catch (err) {
    if (err.code !== 'cancelled') toast(errorFor(err), { tone: 'error' });
  } finally {
    button.removeAttribute('aria-busy');
  }
}

async function unlinkUniversity(u, button) {
  const text = `${t('admin.users.unlinkSsoConfirm', { name: u.name })}${u.hasPassword ? '' : ` ${t('admin.users.unlinkSsoNoPassword')}`}`;
  if (!(await confirmBox(withHold(text), { danger: true, confirmLabel: t('admin.users.unlinkSso') }))) return;
  button.setAttribute('aria-busy', 'true');
  try {
    await withProof((proof) => api(`/admin/users/${encodeURIComponent(u.id)}/sso/unlink`, { method: 'POST', body: { ...proof } }));
    toast(t('admin.users.unlinkSsoDone'));
    await Promise.all([load(), state.onChange()]);
  } catch (err) {
    if (err.code !== 'cancelled') toast(errorFor(err), { tone: 'error' });
  } finally {
    button.removeAttribute('aria-busy');
  }
}

async function endSessions(u, button) {
  if (!(await confirmBox(t('admin.users.endSessionsConfirm', { name: u.name }), { confirmLabel: t('admin.users.endSessions') }))) return;
  button.setAttribute('aria-busy', 'true');
  try {
    await withProof((proof) => api(`/admin/users/${encodeURIComponent(u.id)}/sessions/end`, { method: 'POST', body: { ...proof } }));
    toast(t('admin.users.endSessionsDone'));
    await Promise.all([load(), state.onChange()]);
  } catch (err) {
    if (err.code !== 'cancelled') toast(errorFor(err), { tone: 'error' });
  } finally {
    button.removeAttribute('aria-busy');
  }
}

async function resetPassword(u, button) {
  const text = u.resetByLink ? t('admin.users.resetLinkConfirm', { name: u.name, email: u.email }) : t('admin.users.resetConfirm', { name: u.name });
  if (!(await confirmBox(withHold(withPasskeys(u, text))))) return;
  button.setAttribute('aria-busy', 'true');
  try {
    const { sent, temporaryPassword } = await withProof((proof) => api(`/admin/users/${encodeURIComponent(u.id)}/password`, { method: 'POST', body: { ...proof } }));
    if (sent) toast(t('admin.users.resetLinkSent', { email: sent.email }));
    else showPassword(u.name, temporaryPassword);
    await Promise.all([load(), state.onChange()]);
  } catch (err) {
    if (err.code !== 'cancelled') toast(errorFor(err), { tone: 'error' });
  } finally {
    button.removeAttribute('aria-busy');
  }
}

/** Shows a temporary password once, with a copy button. */
function showPassword(name, password) {
  const copy = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('admin.copy'));
  const close = h('button', { type: 'button', class: 'btn btn--primary' }, t('admin.users.done'));
  const dialog = h('dialog', { class: 'sheet', 'aria-labelledby': 'pw-title' },
    h('div', { class: 'sheet__body' },
      h('h2', { class: 'sheet__title', id: 'pw-title' }, t('admin.users.passwordFor', { name })),
      h('div', { class: 'temp-password' }, h('code', { id: 'temp-password' }, password), copy),
      h('p', { class: 'sheet__intro' }, t('admin.users.passwordNote')),
      h('div', { class: 'sheet__actions' }, close),
    ),
  );
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(password);
      toast(t('admin.copied'));
    } catch {
      window.getSelection().selectAllChildren(dialog.querySelector('code'));
    }
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}

function field(id, labelKey, input, hintKey, label = '') {
  return h('div', { class: 'field' },
    h('label', { class: 'field__label', for: id }, label || t(labelKey)),
    input,
    hintKey ? h('p', { class: 'field__hint' }, t(hintKey)) : null,
    h('p', { class: 'field__error', id: `${id}-error`, hidden: true }),
  );
}

/** Add (u = null) or edit an account. */
function openEditor(u) {
  const isNew = !u;
  const self = u && u.id === state.me.id;
  const input = (id, value, attrs = {}) => h('input', { class: 'field__input', id, value: value || '', autocomplete: 'off', spellcheck: 'false', ...attrs });

  const studentId = input('u-id', u && u.studentId, { maxlength: 32, disabled: !isNew });
  const name = input('u-name', u && u.name, { maxlength: 120 });
  const email = input('u-email', u && u.email, { maxlength: 254, type: 'email', inputmode: 'email' });
  const faculty = input('u-faculty', u && u.faculty, { maxlength: 120, list: 'u-faculties' });
  const facultyEn = input('u-faculty-en', u && u.facultyEn, { maxlength: 120, lang: 'en' });
  const facultyList = h('datalist', { id: 'u-faculties' }, state.faculties.map((f) => h('option', { value: f })));
  const LEGACY = ['student', 'teacher', 'staff', 'admin'];
  const otherRole = Boolean(u) && !LEGACY.includes(u.role);
  const role = h('select', { class: 'field__input', id: 'u-role', disabled: self || otherRole },
    [...LEGACY, ...(otherRole ? [u.role] : [])].map((r) => h('option', { value: r, selected: (u ? u.role : 'student') === r }, t(`role.${r}`))));

  // Which faculties a staff account handles.
  const scope = u && Array.isArray(u.staffFaculties) ? u.staffFaculties : null;
  const allRadio = h('input', { type: 'radio', name: 'u-scope', value: 'all', checked: isNew ? false : scope === null });
  const someRadio = h('input', { type: 'radio', name: 'u-scope', value: 'some', checked: isNew ? true : scope !== null });
  const known = [...new Set([...state.faculties, ...(scope || [])])];
  const boxes = h('div', { class: 'scope-boxes' }, known.map((f) =>
    h('label', { class: 'scope-box' }, h('input', { type: 'checkbox', value: f, checked: Boolean(scope && scope.includes(f)) }), h('span', {}, f))));
  const scopeError = h('p', { class: 'field__error', hidden: true });
  const scopeSet = h('fieldset', { class: 'field scope' },
    h('legend', { class: 'field__label' }, t('admin.users.scope')),
    h('div', { class: 'choice-row' },
      h('label', { class: 'choice' }, allRadio, h('span', {}, t('admin.users.scopeAllChoice'))),
      h('label', { class: 'choice' }, someRadio, h('span', {}, t('admin.users.scopeSomeChoice'))),
    ),
    boxes,
    h('p', { class: 'field__hint' }, t('admin.users.scopeHint')),
    scopeError,
  );
  // A teacher: the faculties they teach in and their department (courses come from the timetable).
  const teaching = (u && u.teaching) || { faculties: [], department: '' };
  const teachKnown = [...new Set([...state.faculties, ...teaching.faculties])];
  const teachBoxes = h('div', { class: 'scope-boxes' }, teachKnown.map((f) =>
    h('label', { class: 'scope-box' }, h('input', { type: 'checkbox', value: f, checked: teaching.faculties.includes(f) }), h('span', {}, f))));
  const department = h('input', { class: 'field__input', id: 'u-dept', value: teaching.department || '', maxlength: 120, autocomplete: 'off' });
  const teachError = h('p', { class: 'field__error', hidden: true });
  const teachSet = h('fieldset', { class: 'field scope' },
    h('legend', { class: 'field__label' }, t('admin.users.teachFaculties')),
    teachBoxes,
    h('p', { class: 'field__hint' }, t('admin.users.teachHint')),
    teachError,
    field('u-dept', 'admin.users.department', department),
  );
  const syncScope = () => {
    scopeSet.hidden = !handlesRequests(role.value);
    boxes.hidden = !someRadio.checked;
    teachSet.hidden = role.value !== 'teacher';
  };
  role.addEventListener('change', syncScope);
  allRadio.addEventListener('change', syncScope);
  someRadio.addEventListener('change', syncScope);
  const note = grantNote();
  const preview = () => {
    if (self || otherRole) return;
    note.update({
      ...(isNew ? {} : { userId: u.id }), role: role.value, faculty: faculty.value.trim(), allFaculties: allRadio.checked,
      staffFaculties: [...boxes.querySelectorAll('input:checked')].map((b) => b.value),
    });
  };
  [role, faculty, allRadio, someRadio, boxes].forEach((el) => el.addEventListener('change', preview));
  // Picking a faculty for the person also offers it in the staff list.
  faculty.addEventListener('change', () => {
    const f = faculty.value.trim();
    if (f && ![...boxes.querySelectorAll('input')].some((b) => b.value === f)) {
      boxes.append(h('label', { class: 'scope-box' }, h('input', { type: 'checkbox', value: f }), h('span', {}, f)));
    }
    if (f && ![...teachBoxes.querySelectorAll('input')].some((b) => b.value === f)) {
      teachBoxes.append(h('label', { class: 'scope-box' }, h('input', { type: 'checkbox', value: f, checked: true }), h('span', {}, f)));
    }
  });

  const intro = isNew ? h('p', { class: 'sheet__intro' }, t('admin.users.addIntro')) : null;
  const invite = isNew ? inviteChoice(intro) : null;
  const formError = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const save = h('button', { type: 'submit', class: 'btn btn--primary' }, t(isNew ? 'admin.users.create' : 'admin.users.save'));
  const cancel = h('button', { type: 'button', class: 'btn btn--outline' }, t('files.cancel'));
  const dialog = h('dialog', { class: 'sheet', 'aria-labelledby': 'u-title' },
    h('form', { class: 'sheet__body', novalidate: true },
      h('h2', { class: 'sheet__title', id: 'u-title' }, t(isNew ? 'admin.users.addTitle' : 'admin.users.editTitle')),
      intro,
      field('u-id', 'admin.users.studentId', studentId, isNew ? 'admin.users.studentIdHint' : null),
      field('u-name', 'admin.users.name', name),
      field('u-email', 'admin.users.email', email),
      field('u-faculty', 'admin.users.faculty', faculty),
      facultyList,
      field('u-faculty-en', 'admin.users.faculty', facultyEn, null, langLabel(t('admin.users.faculty'), 'en', { need: 'optional' })),
      field('u-role', 'admin.users.role', role, self ? 'admin.users.error.self' : otherRole ? 'admin.assign.useRoles' : null),
      scopeSet,
      teachSet,
      invite ? invite.el : null,
      note.el,
      formError,
      h('div', { class: 'sheet__actions' }, cancel, save),
    ),
  );
  syncScope();

  const showFieldErrors = (fields = {}) => {
    for (const key of ['studentId', 'name', 'email']) {
      const id = { studentId: 'u-id', name: 'u-name', email: 'u-email' }[key];
      const el = dialog.querySelector(`#${id}-error`);
      el.hidden = !fields[key];
      el.textContent = fields[key] ? t(`admin.users.error.${key}`) : '';
      dialog.querySelector(`#${id}`).setAttribute('aria-invalid', String(Boolean(fields[key])));
    }
    scopeError.hidden = !fields.staffFaculties;
    scopeError.textContent = fields.staffFaculties ? t('admin.users.error.scope') : '';
    teachError.hidden = !fields.teachingFaculties;
    teachError.textContent = fields.teachingFaculties ? t('admin.users.error.teachFaculties') : '';
  };

  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  dialog.querySelector('form').addEventListener('submit', async (event) => {
    event.preventDefault();
    formError.hidden = true;
    showFieldErrors();
    const body = {
      name: name.value.trim(),
      email: email.value.trim(),
      faculty: faculty.value.trim(),
      facultyEn: facultyEn.value.trim(),
      ...(self || otherRole ? {} : { role: role.value }),
    };
    if (handlesRequests(role.value)) {
      body.allFaculties = allRadio.checked;
      body.staffFaculties = [...boxes.querySelectorAll('input:checked')].map((b) => b.value);
      if (!allRadio.checked && !body.staffFaculties.length) return showFieldErrors({ staffFaculties: 'required' });
    }
    if (role.value === 'teacher') {
      body.teaching = { faculties: [...teachBoxes.querySelectorAll('input:checked')].map((b) => b.value), department: department.value.trim() };
    }
    if (isNew) body.studentId = studentId.value.trim();
    if (!isNew && !self && body.email.toLowerCase() !== String(u.email || '').toLowerCase()
      && !(await confirmBox(withHold(t('hold.emailConfirm', { name: u.name }))))) return;
    if (invite) Object.assign(body, invite.body());
    save.setAttribute('aria-busy', 'true');
    const send = (proof = {}) => api(isNew ? '/admin/users' : `/admin/users/${encodeURIComponent(u.id)}`, { method: 'POST', body: { ...body, ...proof } });
    try {
      let res;
      try {
        res = await withProof(send);
      } catch (err) {
        // Another teacher already has this name: make sure it is a different person, not a second account.
        if (err.code !== 'similar_name' || !(await confirmBox(t('admin.users.similarName', { other: (err.data && err.data.detail) || '' })))) throw err;
        body.confirmSameName = true;
        res = await withProof(send);
      }
      dialog.close();
      if (isNew && res.invited) invitedNotice(res.user);
      else if (isNew) showPassword(res.user.name, res.temporaryPassword);
      else (await import('./grant-said.js')).sayGrant(res, grantMessage(res, t('admin.users.saved')));
      if (isNew && res.grant && (res.grant.waiting || res.grant.first.length)) (await import('./grant-said.js')).sayGrant(res, grantMessage(res, ''));
      await Promise.all([load(), state.onChange()]);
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
  (isNew ? studentId : name).focus();
}
