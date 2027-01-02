// "Change my password" panel on the account page. Also shown, and required, after an admin
// creates the account or resets its password (the temporary password must be replaced first).
import { api } from '../core/api.js';
import { $ } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { withProof } from './proof-dialog.js';

const MIN = 10;

export function setUpPasswordForm({ required = false } = {}) {
  const panel = $('#password-panel');
  const form = $('#password-form');
  const error = $('#password-error');
  const current = $('#pw-current');
  const next = $('#pw-new');
  const again = $('#pw-again');
  panel.hidden = false;
  $('#password-required').hidden = !required;
  const openForm = () => {
    $('#password-more').open = true;
    panel.scrollIntoView({ block: 'start' });
    current.focus();
  };
  const asked = () => location.hash === '#password-panel';
  if (required || asked()) openForm();
  addEventListener('hashchange', () => { if (asked()) openForm(); });

  const show = (text, input = null) => {
    error.textContent = text;
    error.hidden = !text;
    for (const el of [current, next, again]) {
      if (el === input) el.setAttribute('aria-invalid', 'true');
      else el.removeAttribute('aria-invalid');
    }
    if (input) input.focus();
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    show('');
    if (!current.value || !next.value) return show(t('password.error.missing'), current.value ? next : current);
    if (next.value.length < MIN) return show(t('password.error.too_short', { n: MIN }), next);
    if (next.value !== again.value) return show(t('password.error.mismatch'), again);
    const button = form.querySelector('button[type="submit"]');
    button.setAttribute('aria-busy', 'true');
    try {
      await withProof((proof) => api('/me/password', { method: 'POST', body: { current: current.value, next: next.value, ...proof } }));
      form.reset();
      toast(t('password.changed'));
      if (required) location.replace(await api('/me').then((me) => me.home).catch(() => '/home'));
    } catch (err) {
      if (err.code === 'cancelled') return;
      if (err.code === 'wrong_password') show(t('password.error.wrong'), current);
      else if (err.code === 'weak_password') show(t(`password.error.${(err.data && err.data.detail) || 'too_short'}`, { n: MIN }), next);
      else show(errorText(err));
    } finally {
      button.removeAttribute('aria-busy');
    }
  });
}
