import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';

const ERRORS = {
  already_has_password: 'admin.users.error.hasPassword',
  uses_university_account: 'admin.users.error.usesUniversity',
  sign_in_again: 'proof.signInAgain',
  account_off: 'admin.users.error.inviteOff',
  too_many_invites: 'admin.users.error.tooManyInvites',
  admin_roles_only: 'admin.assign.error.adminRolesOnly',
};

let ready = false;

export const inviteErrorText = (err) => (ERRORS[err.code] ? t(ERRORS[err.code]) : errorText(err));

export function setInviteReady(on) {
  ready = on === true;
}

const pending = (u) => ready && Boolean(u.invitedAt) && u.hasPassword === false;

export function inviteChoice(intro) {
  if (!ready) return null;
  const box = h('input', { type: 'checkbox', id: 'u-invite', checked: true });
  const el = h('label', { class: 'switch switch--row invite-choice' },
    box,
    h('span', { class: 'switch__track', 'aria-hidden': 'true' }),
    h('span', {}, h('span', {}, t('admin.users.invite')), h('small', {}, t('admin.users.inviteHint'))),
  );
  const sync = () => {
    if (intro) intro.textContent = t(box.checked ? 'admin.users.addIntroInvite' : 'admin.users.addIntro');
  };
  box.addEventListener('change', sync);
  sync();
  return { el, body: () => (box.checked ? { invite: true } : {}) };
}

export function invitedNotice(u) {
  toast(t('admin.users.inviteSent', { email: u.email }));
}

export function inviteChip(u) {
  return pending(u) ? h('span', { class: 'status-tag role-chip role-chip--note' }, t('admin.users.invited')) : null;
}

export function inviteActions(u, after) {
  if (!pending(u) || !u.active) return [];
  const button = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('admin.users.resendInvite'));
  button.addEventListener('click', async () => {
    if (!(await confirmBox(`${t('admin.users.resendConfirm', { name: u.name })} ${t('hold.confirm')}`, { confirmLabel: t('admin.users.resendInvite') }))) return;
    button.setAttribute('aria-busy', 'true');
    try {
      await withProof((proof) => api(`/admin/users/${encodeURIComponent(u.id)}/invite`, { method: 'POST', body: { ...proof } }));
      invitedNotice(u);
      await after();
    } catch (err) {
      if (err && err.code === 'cancelled') return;
      toast(inviteErrorText(err), { tone: 'error' });
    } finally {
      button.removeAttribute('aria-busy');
    }
  });
  return [button];
}
