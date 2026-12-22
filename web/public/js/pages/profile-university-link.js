// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { api } from '../core/api.js';
import { t } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { withProof } from '../components/proof-dialog.js';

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
