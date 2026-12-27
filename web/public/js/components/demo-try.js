import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { errorText, attemptsText } from '../core/errors.js';

const ROLES = ['student', 'teacher', 'staff', 'approver', 'admin'];
const LEGAL = [['/terms', 'legal.terms.link'], ['/privacy-notice', 'privacy.public.link']];

function warning(branding) {
  const published = Array.isArray(branding.features) && branding.features.includes('privacy');
  return h('div', { class: 'demo-try__note', id: 'demo-try-note' },
    h('p', {}, t('sitemode.try.note')),
    published ? h('p', {}, t('sitemode.try.accept')) : null,
    published ? h('p', { class: 'demo-try__links' }, LEGAL.map(([href, key]) => h('a', { href }, t(key)))) : null);
}

export function demoTry(branding, { onDone, onTwoFactor = null }) {
  const roles = branding && branding.siteMode === 'demo' && Array.isArray(branding.demoTry) ? ROLES.filter((r) => branding.demoTry.includes(r)) : [];
  if (!roles.length) return null;
  return () => {
    const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const buttons = [...roles, ...(roles.length > 1 ? ['any'] : [])].map((who, i) => h('button', {
      type: 'button',
      autofocus: i === 0,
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
    const dialog = h('dialog', { class: 'sheet', id: 'demo-try', 'aria-labelledby': 'demo-try-title', 'aria-describedby': 'demo-try-hint demo-try-note' },
      h('div', { class: 'sheet__body' },
        h('h2', { class: 'sheet__title', id: 'demo-try-title' }, t('sitemode.try.title')),
        h('p', { class: 'sheet__intro', id: 'demo-try-hint' }, t('sitemode.try.hint')),
        warning(branding),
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
