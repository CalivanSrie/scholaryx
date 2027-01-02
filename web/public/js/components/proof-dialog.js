import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { api, ApiError } from '../core/api.js';
import { loadBranding } from '../core/brand.js';
import { inApp } from '../core/app-shell.js';
import { confirmBox } from './confirm.js';
import { proofForm } from './proof-form.js';

const PROOF_ERRORS = new Set(['wrong_password', 'wrong_code', 'two_factor_locked', 'too_many_attempts', 'proof_needed']);

export const ROLE_CHANGE = { intro: 'admin.proof.intro' };

async function showDemoPassword(form) {
  try {
    if ((await loadBranding()).siteMode !== 'demo') return;
    const { demoPassword } = await api('/me');
    if (demoPassword) form.prepend(h('p', { class: 'field__hint', id: 'proof-demo-hint' }, t('sitemode.try.password', { password: demoPassword })));
  } catch {
    return;
  }
}

async function confirmAtUniversity() {
  if (await confirmBox(t('proof.university'), { confirmLabel: t('proof.universityGo') })) {
    const { url } = await api('/auth/sso/confirm', { method: 'POST', body: { back: `${location.pathname}${location.search}` } });
    location.assign(url);
  }
  throw new ApiError(0, 'cancelled');
}

export async function withProof(send, { intro = '' } = {}) {
  try {
    return await send({});
  } catch (err) {
    if (err && err.code === 'sign_in_again' && !inApp && err.data && err.data.detail === 'university') return confirmAtUniversity();
    if (!err || err.code !== 'proof_needed') throw err;
    const how = (err.data && err.data.detail) === 'code' ? 'code' : 'password';
    return new Promise((resolve, reject) => {
      let done = false;
      const dialog = h('dialog', { class: 'sheet', 'aria-labelledby': 'proof-title' });
      const form = proofForm({
        how,
        label: how === 'password' ? t('password.current') : '',
        run: async (proof) => {
          let result;
          try {
            result = await send(proof);
          } catch (e) {
            if (PROOF_ERRORS.has(e && e.code)) throw e;
            done = true;
            dialog.close();
            reject(e);
            return;
          }
          done = true;
          dialog.close();
          resolve(result);
        },
        onCancel: () => dialog.close(),
        onCode: () => { if (text && !intro) text.hidden = true; },
      });
      const text = intro || how === 'password' ? h('p', { class: 'sheet__intro' }, t(intro || 'passkey.confirmPassword')) : null;
      dialog.append(h('div', { class: 'sheet__body' },
        h('h2', { class: 'sheet__title', id: 'proof-title' }, t('admin.proof.title')),
        text,
        form));
      if (how === 'password') showDemoPassword(form);
      dialog.addEventListener('close', () => {
        dialog.remove();
        if (!done) reject(new ApiError(0, 'cancelled'));
      });
      document.body.append(dialog);
      dialog.showModal();
    });
  }
}

export async function withProofToken(purpose, send) {
  const { token } = await withProof((proof) => api('/proof/token', { method: 'POST', body: { purpose, ...proof } }));
  return send({ 'X-Scholaryx-Proof-Token': token });
}
