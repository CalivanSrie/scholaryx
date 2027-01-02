// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { api } from '../core/api.js';
import { t } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';

export function setUpUniversityUnlink(button) {
  button.addEventListener('click', async () => {
    if (button.hasAttribute('aria-busy')) return;
    if (!(await confirmBox(t('profile.unlinkSsoConfirm'), { danger: true, confirmLabel: t('profile.unlinkSso') }))) return;
    button.setAttribute('aria-busy', 'true');
    try {
      await withProof((proof) => api('/auth/sso/unlink', { method: 'POST', body: { ...proof } }));
      toast(t('profile.unlinkSsoDone'));
      button.closest('li').hidden = true;
    } catch (err) {
      if (err && err.code === 'cancelled') return;
      toast(err && err.code === 'sign_in_again' ? t('proof.signInAgain') : errorText(err), { tone: 'error' });
    } finally {
      button.removeAttribute('aria-busy');
    }
  });
}

export function setUpUniversityLink(link) {
  link.addEventListener('click', async (event) => {
    event.preventDefault();
    if (link.hasAttribute('aria-busy')) return;
    link.setAttribute('aria-busy', 'true');
    try {
      const { url } = await withProof((proof) => api('/auth/sso/link', { method: 'POST', body: { ...proof } }));
      location.assign(url);
    } catch (err) {
      if (err && err.code === 'cancelled') return;
      toast(err && err.code === 'sign_in_again' ? t('proof.signInAgain') : errorText(err), { tone: 'error' });
    } finally {
      link.removeAttribute('aria-busy');
    }
  });
}
