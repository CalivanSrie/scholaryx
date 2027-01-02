// Account screen: details, fingerprint/face sign-in, language, feedback by email, sign out
import { boot, start } from '../core/boot.js';
import { api, uploadFile } from '../core/api.js';
import { $, h, icon, mailHref } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { formatDate, formatDateTime } from '../core/format.js';
import { toast } from '../core/toast.js';
import { renderLangSwitch } from '../components/lang-switch.js';
import { addPasskey, passkeySupported, passkeyErrorKey } from '../core/passkey.js';
import { renderAvatar } from '../components/avatar.js';
import { uploadErrorText, sizeText } from '../components/file-dialog.js';
import { inApp, stopPhoneNotices } from '../core/app-shell.js';
import { loadPhoneNotices, offerPhoneNotices, stopNoticesOf } from './profile-notices.js';
import { UPLOAD_RULES } from '../core/upload-rules.js';
import { setUpPasswordForm } from '../components/password-form.js';
import { renderTimetable } from '../components/timetable-panel.js';
import { featureOn } from '../core/features.js';
import { renderTwoFactor } from '../components/two-factor-panel.js';
import { errorText, lockedText, attemptsText } from '../core/errors.js';
import { confirmBox } from '../components/confirm.js';
import { proofForm } from '../components/proof-form.js';
import { withProof } from '../components/proof-dialog.js';
import { setUpDelegations } from './profile-delegations.js';
import { setUpUniversityLink, setUpUniversityUnlink } from './profile-university-link.js';
import { renderMyDocuments } from '../components/my-documents.js';
import { showFaculty } from '../core/faculty.js';
import { signedOut } from '../core/session-end.js';

start(async () => {
  const { branding } = await boot({ page: 'profile', titleKey: 'profile.pageTitle' });
  const langPanel = $('#lang-switch').closest('.panel');
  langPanel.hidden = !renderLangSwitch($('#lang-switch'), { onPick: (code) => api('/me/language', { method: 'POST', body: { lang: code } }) });

  const feedback = $('#feedback');
  if (branding.supportEmail) feedback.href = mailHref(branding.supportEmail);
  else feedback.closest('li').hidden = true;

  if (inApp) {
    import('../core/app-cache.js').then((m) => m.offerCacheClear({
      row: $('#app-cache-row'),
      button: $('#app-cache-clear'),
      size: $('#app-cache-size'),
      sizeText,
      onCleared: () => toast(t('profile.appCacheCleared')),
      onFailed: () => toast(t('profile.appCacheFailed'), { tone: 'error' }),
    })).catch((err) => console.error(err));
  }

  $('#sign-out').addEventListener('click', async (event) => {
    event.currentTarget.setAttribute('aria-busy', 'true');
    // Offline: still go to the sign-in page, without an uncaught error.
    await stopPhoneNotices();
    await api('/auth/logout', { method: 'POST', body: {}, redirectOn401: false }).catch(() => {});
    signedOut();
  });

  const { user, canSetAvatar, canChangePassword, permissions, staffFaculties, needsTwoFactorSetup, siteOn, demoAccount, canTryPasskeys, canLinkSso, canUnlinkSso, records, calendarFeeds } = await api('/me');
  renderAvatar($('#avatar'), user);
  const mustChange = user.mustChangePassword === true;
  if (canSetAvatar && !mustChange) setUpAvatar(user);
  if (canChangePassword || mustChange) setUpPasswordForm({ required: mustChange });
  $('#name').textContent = user.name;
  $('#sub').textContent = t(`role.${user.role}`);
  $('#student-id').textContent = user.studentId;
  $('#email').textContent = user.email;
  showFaculty($('#faculty'), user, '–');
  // Links shown by permission (the server checks again on every page and call).
  const ownRecord = Boolean(records && records.own);
  const findRecords = !ownRecord && featureOn('studentRecords') && (permissions.includes('records.view') || permissions.includes('records.income') || Boolean(records && records.advisor));
  $('#record-row').hidden = mustChange || !(featureOn('studentRecords') && (ownRecord || findRecords));
  $('#record-link-text').textContent = t(ownRecord ? 'records.nav' : 'recpage.navFind');
  $('#admin-row').hidden = mustChange || !permissions.includes('admin.settings');
  $('#site-row').hidden = mustChange || !permissions.includes('site.edit') || !siteOn;
  $('#staff-row').hidden = mustChange || !(permissions.includes('staff.requests') || permissions.includes('staff.content'));
  $('#sign-row').hidden = mustChange || !permissions.includes('sign.requests');
  if (staffFaculties !== undefined) {
    $('#scope-row').hidden = false;
    $('#scope').textContent = Array.isArray(staffFaculties) ? staffFaculties.join(', ') || '–' : t('staff.scope.allShort');
  }
  $('#sso-link-row').hidden = mustChange || canLinkSso !== true;
  $('#sso-unlink-row').hidden = mustChange || demoAccount === true || canUnlinkSso !== true;
  if (mustChange) return; // nothing else works until the temporary password is replaced
  // Admins and staff: nothing else works until two-step sign-in is on.
  if (demoAccount) $('#sign-out-others').closest('li').remove();
  if (!demoAccount) renderTwoFactor($('#twofactor-panel'), { mustSetUp: Boolean(needsTwoFactorSetup) });
  if (needsTwoFactorSetup) {
    $('#admin-row').hidden = true;
    $('#staff-row').hidden = true;
    $('#sign-row').hidden = true;
    $('#record-row').hidden = true;
    $('#sso-link-row').hidden = true;
    $('#sso-unlink-row').hidden = true;
    return;
  }
  setUpUniversityLink($('#sso-link'));
  setUpUniversityUnlink($('#sso-unlink'));
  setUpDelegations($('#delegations-panel'));
  $('#sign-out-others')?.addEventListener('click', async () => {
    if (!(await confirmBox(t('profile.signOutOthersConfirm')))) return;
    const button = $('#sign-out-others');
    const endOthers = async (proof) => {
      await api('/me/sessions/end-others', { method: 'POST', body: proof });
      toast(t('profile.signedOutOthers'));
    };
    try {
      await endOthers({});
    } catch (err) {
      if (err.code === 'proof_needed') {
        const form = proofForm({
          how: err.data && err.data.detail,
          onCancel: () => {
            form.remove();
            button.hidden = false;
          },
          run: async (proof) => {
            await endOthers(proof);
            form.remove();
            button.hidden = false;
            await renderDevices();
          },
        });
        button.hidden = true;
        button.before(form);
        return;
      }
      toast(err.code === 'sign_in_again' ? t('proof.signInAgain') : errorText(err), { tone: 'error' });
    }
    await renderDevices();
  });
  if (!demoAccount) await renderDevices();
  if (inApp && featureOn('notifications')) {
    offerPhoneNotices({
      row: $('#phone-notices-row'),
      button: $('#phone-notices'),
      state: $('#phone-notices-state'),
      words: (key) => t(`profile.phoneNotices.${key}`),
      onText: (key) => toast(t(`profile.phoneNotices.${key}`), key === 'blocked' ? { tone: 'error' } : {}),
      onError: (err) => toast(errorText(err), { tone: 'error' }),
      onChanged: () => { if (!demoAccount) renderDevices(); },
    }).catch((err) => console.error(err));
  }
  if (featureOn('timetable')) renderTimetable($('#timetable-panel'), { calendar: Boolean(calendarFeeds && calendarFeeds.use) });
  renderMyDocuments($('#mydocs-panel'), user.id);

  if ((!demoAccount || canTryPasskeys) && branding.auth && branding.auth.passkey) await setUpPasskeys();
});

/** Change or remove the profile picture. The photo becomes a small square WebP before it is sent. */
function setUpAvatar(user) {
  const tools = $('#avatar-tools');
  const input = $('#avatar-input');
  const change = $('#avatar-change');
  const remove = $('#avatar-remove');
  input.accept = UPLOAD_RULES.avatar.accept;
  tools.hidden = false;
  remove.hidden = !user.avatar;

  const busy = (on) => {
    for (const b of [change, remove]) {
      if (on) b.setAttribute('aria-busy', 'true');
      else b.removeAttribute('aria-busy');
    }
  };

  change.addEventListener('click', () => input.click());
  input.addEventListener('change', async () => {
    const chosen = input.files[0];
    input.value = ''; // let go of the original photo
    if (!chosen) return;
    busy(true);
    try {
      const { avatar } = await uploadFile('/me/avatar', chosen, 'avatar');
      user.avatar = avatar;
      renderAvatar($('#avatar'), user);
      remove.hidden = false;
      toast(t('avatar.saved'));
    } catch (err) {
      toast(uploadErrorText(err), { tone: 'error' });
    } finally {
      busy(false);
    }
  });

  remove.addEventListener('click', async () => {
    if (!(await confirmBox(t('avatar.removeConfirm'), { danger: true }))) return;
    busy(true);
    try {
      await api('/me/avatar/delete', { method: 'POST', body: {} });
      user.avatar = null;
      renderAvatar($('#avatar'), user);
      remove.hidden = true;
      toast(t('avatar.removed'));
    } catch (err) {
      toast(errorText(err), { tone: 'error' });
    } finally {
      busy(false);
    }
  });
}

// How this account proves it is them before a passkey is added: 'password', 'code' or 'signin' (a recent sign-in).
let confirmWith = 'password';

const proofError = (err) => ({
  wrong_password: () => t('password.error.wrong'),
  wrong_code: () => t('twofactor.error.wrong'),
  two_factor_locked: () => lockedText(err),
  too_many_attempts: () => attemptsText(err),
  sign_in_again: () => t('passkey.signInAgain'),
}[err && err.code] || (() => t(passkeyErrorKey(err))))();

async function setUpPasskeys() {
  $('#passkeys').hidden = false;
  const addBtn = $('#passkey-add');
  const note = $('#passkey-note');

  if (!passkeySupported()) {
    addBtn.disabled = true;
    note.textContent = t('passkey.unsupported');
    note.hidden = false;
  }

  /** The device scan, after the password or code was given. Throws on failure. */
  async function scan(proof) {
    const label = addBtn.lastElementChild;
    addBtn.setAttribute('aria-busy', 'true');
    label.textContent = t('passkey.waiting');
    try {
      await addPasskey(proof);
      toast(t('passkey.added'));
      await renderList();
    } finally {
      addBtn.removeAttribute('aria-busy');
      label.textContent = t('passkey.add');
    }
  }

  addBtn.addEventListener('click', async () => {
    if (confirmWith !== 'signin') {
      askProof(addBtn, scan);
      return;
    }
    try {
      await scan({});
    } catch (err) {
      toast(proofError(err), { tone: 'error' });
    }
  });

  await renderList();
}

/** Asks for the current password (or a two-step code) in place of the add button, then runs the scan. */
function askProof(addBtn, scan) {
  const isCode = confirmWith === 'code';
  const input = h('input', isCode
    ? { class: 'field__input code-input', id: 'passkey-proof', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 40, spellcheck: 'false', autocapitalize: 'off' }
    : { class: 'field__input', id: 'passkey-proof', type: 'password', autocomplete: 'current-password', maxlength: 256 });
  const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const go = h('button', { type: 'submit', class: 'btn btn--primary' }, t('passkey.continue'));
  const cancel = h('button', { type: 'button', class: 'btn btn--outline' }, t('common.cancel'));
  const form = h('form', { class: 'passkeys__confirm', novalidate: true },
    h('div', { class: 'field' },
      h('label', { class: 'field__label', for: 'passkey-proof' }, t(isCode ? 'passkey.confirmCode' : 'passkey.confirmPassword')),
      input),
    error,
    h('div', { class: 'passkeys__buttons' }, cancel, go));
  const close = () => {
    form.remove();
    addBtn.hidden = false;
    addBtn.focus();
  };
  cancel.addEventListener('click', close);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const value = isCode ? input.value.trim() : input.value;
    if (!value.trim()) {
      input.focus();
      return;
    }
    go.setAttribute('aria-busy', 'true');
    try {
      await scan(isCode ? { code: value } : { password: value });
      close();
    } catch (err) {
      error.textContent = proofError(err);
      error.hidden = false;
      input.select();
    } finally {
      go.removeAttribute('aria-busy');
    }
  });
  addBtn.hidden = true;
  addBtn.before(form);
  input.focus();
}

async function renderList() {
  const list = $('#passkey-list');
  const { passkeys, confirmWith: how } = await api('/passkeys');
  if (how) confirmWith = how;
  list.replaceChildren(
    ...passkeys.map((p) => {
      const remove = h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm' }, t('passkey.remove'));
      remove.addEventListener('click', async () => {
        if (!(await confirmBox(t('passkey.removeConfirm', { label: p.label }), { danger: true }))) return;
        try {
          await withProof((proof) => api(`/passkeys/${encodeURIComponent(p.id)}/delete`, { method: 'POST', body: { ...proof } }));
          toast(t('passkey.removed'));
          await renderList();
        } catch (err) {
          if (err && err.code === 'cancelled') return;
          toast(err && err.code === 'sign_in_again' ? t('proof.signInAgain') : errorText(err), { tone: 'error' });
        }
      });
      const used = p.lastUsedAt ? t('passkey.lastUsed', { date: formatDate(p.lastUsedAt) }) : t('passkey.neverUsed');
      return h('li', { class: 'passkey' },
        icon('fingerprint'),
        h('div', {},
          h('p', { class: 'passkey__label' }, p.label),
          h('p', { class: 'passkey__meta' }, `${t('passkey.addedOn', { date: formatDate(p.createdAt) })} · ${used}`),
        ),
        remove,
      );
    }),
  );
  const note = $('#passkey-note');
  if (passkeySupported()) {
    note.textContent = passkeys.length ? '' : t('passkey.none');
    note.hidden = passkeys.length > 0;
  }
}

function phoneRow(phone) {
  const stop = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('profile.phoneNotices.stop'));
  stop.addEventListener('click', async () => {
    stop.setAttribute('aria-busy', 'true');
    try {
      await stopNoticesOf(phone.id);
      toast(t('profile.phoneNotices.turnedOff'));
    } catch (err) {
      toast(errorText(err), { tone: 'error' });
    }
    await renderDevices();
  });
  return h('li', { class: 'device' },
    h('span', { class: 'device__icon' }, icon('bell')),
    h('span', { class: 'device__body' },
      h('strong', {}, t('profile.phoneNotices.device', { device: phone.device || t('devices.unknown') })),
      h('small', {}, [t('devices.since', { at: formatDateTime(phone.createdAt) }), phone.lastUsedAt ? t('devices.lastUsed', { at: formatDateTime(phone.lastUsedAt) }) : ''].filter(Boolean).join(' · '))),
    stop);
}

/** Where this account is signed in: a short device label, when it started, last used; sign out one of them. */
async function renderDevices() {
  const panel = $('#devices-panel');
  let sessions;
  try {
    ({ sessions } = await api('/me/sessions'));
  } catch {
    return;
  }
  const { devices: phones } = featureOn('notifications') ? await loadPhoneNotices() : { devices: [] };
  panel.hidden = false;
  $('#devices-history').hidden = !featureOn('signInStats');
  $('#devices-list').replaceChildren(...phones.filter((p) => !p.here).map(phoneRow), ...sessions.map((s) => {
    const end = s.current ? null : h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('devices.end'));
    if (end) {
      end.addEventListener('click', async () => {
        if (!(await confirmBox(t('devices.endConfirm', { device: s.device || t('devices.unknown') }), { confirmLabel: t('devices.end') }))) return;
        end.setAttribute('aria-busy', 'true');
        try {
          await withProof((proof) => api(`/me/sessions/${encodeURIComponent(s.id)}/end`, { method: 'POST', body: { ...proof } }));
          toast(t('devices.ended'));
        } catch (err) {
          if (!err || err.code !== 'cancelled') toast(err && err.code === 'sign_in_again' ? t('proof.signInAgain') : errorText(err), { tone: 'error' });
        }
        await renderDevices();
      });
    }
    return h('li', { class: 'device' },
      h('span', { class: 'device__icon' }, icon(/iPhone|Android|iPad/.test(s.device) ? 'phone' : 'grid')),
      h('span', { class: 'device__body' },
        h('strong', {}, s.device || t('devices.unknown'), s.current ? h('span', { class: 'status-tag badge-soft badge-soft--mine device__here' }, t('devices.this')) : null),
        h('small', {}, [s.createdAt ? t('devices.since', { at: formatDateTime(new Date(s.createdAt).toISOString()) }) : '', s.lastSeen ? t('devices.lastUsed', { at: formatDateTime(new Date(s.lastSeen).toISOString()) }) : ''].filter(Boolean).join(' · '))),
      end);
  }));
}
