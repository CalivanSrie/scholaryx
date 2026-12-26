import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { errorText, attemptsText } from '../core/errors.js';

const ROLES = ['student', 'teacher', 'staff', 'approver', 'admin'];

export function demoTry(branding, { onDone, onTwoFactor = null }) {
  const roles = branding && branding.siteMode === 'demo' && Array.isArray(branding.demoTry) ? ROLES.filter((r) => branding.demoTry.includes(r)) : [];
  if (!roles.length) return null;
  return () => {
    const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const buttons = [...roles, ...(roles.length > 1 ? ['any'] : [])].map((who) => h('button', {
      type: 'button',
      class: who === 'any' ? 'btn btn--primary demo-try__any' : 'btn btn--outline',
      onclick: async (event) => {
        const button = event.currentTarget;
        button.setAttribute('aria-busy', 'true');
        error.hidden = true;
        try {
          const res = await api(`/auth/demo/${who}`, { method: 'POST', body: { random: true }, redirectOn401: false });
          if (res.twoFactor && onTwoFactor) {
            dialog.close();
            onTwoFactor(res);
          } else onDone(res.home);
        } catch (err) {
          error.textContent = err.code === 'too_many_attempts' ? attemptsText(err) : errorText(err);
          error.hidden = false;
        } finally {
          button.removeAttribute('aria-busy');
        }
      },
    }, t(`sitemode.try.${who}`)));
    const dialog = h('dialog', { class: 'sheet', id: 'demo-try', 'aria-labelledby': 'demo-try-title', 'aria-describedby': 'demo-try-hint' },
      h('div', { class: 'sheet__body' },
        h('h2', { class: 'sheet__title', id: 'demo-try-title' }, t('sitemode.try.title')),
        h('p', { class: 'sheet__intro', id: 'demo-try-hint' }, t('sitemode.try.hint')),
        h('div', { class: 'demo-try__buttons', id: 'demo-try-buttons' }, buttons),
        error,
        h('div', { class: 'sheet__actions' }, h('button', { type: 'button', class: 'btn btn--soft', onclick: () => dialog.close() }, t('common.close')))));
    dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
    return dialog;
  };
}
