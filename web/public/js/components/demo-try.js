import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { errorText, attemptsText } from '../core/errors.js';

const ROLES = ['student', 'teacher', 'staff', 'admin'];

export function renderDemoTry(branding, { onError, onDone, onTwoFactor = null }) {
  const box = $('#demo-try');
  if (!box) return false;
  const roles = branding && branding.siteMode === 'demo' && Array.isArray(branding.demoTry) ? ROLES.filter((r) => branding.demoTry.includes(r)) : [];
  if (!roles.length) {
    box.remove();
    return false;
  }
  const buttons = roles.map((who) => h('button', {
    type: 'button',
    class: 'btn btn--outline',
    onclick: async (event) => {
      const button = event.currentTarget;
      button.setAttribute('aria-busy', 'true');
      try {
        const res = await api(`/auth/demo/${who}`, { method: 'POST', body: {}, redirectOn401: false });
        if (res.twoFactor && onTwoFactor) onTwoFactor(res);
        else onDone(res.home);
      } catch (err) {
        onError(err.code === 'too_many_attempts' ? attemptsText(err) : errorText(err));
      } finally {
        button.removeAttribute('aria-busy');
      }
    },
  }, t(`sitemode.try.${who}`)));
  $('#demo-try-buttons').replaceChildren(...buttons);
  box.hidden = false;
  return true;
}
