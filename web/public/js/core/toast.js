import { h, icon } from './dom.js';
import { t } from './i18n.js';

function region() {
  let el = document.getElementById('toasts');
  if (!el) {
    el = h('div', { id: 'toasts', class: 'toast-region', 'aria-live': 'polite' });
    document.body.append(el);
  }
  return el;
}

/** Short message at the bottom of the screen. tone: 'info' | 'error'. */
export function toast(message, { tone = 'info', action = null, duration = 4500, persist = false } = {}) {
  if (!message) return;
  const stays = persist || tone === 'error';
  const close = stays ? h('button', { type: 'button', class: 'toast__close', 'aria-label': t('common.close') }, icon('x')) : null;
  const el = h(
    'div',
    { class: `toast ${tone === 'error' ? 'toast--error' : ''}`, role: tone === 'error' ? 'alert' : 'status' },
    h('span', { class: 'toast__text' }, message),
    action ? h('a', { class: 'toast__action', href: action.href }, action.label) : null,
    close,
  );
  region().append(el);
  if (stays) {
    close.addEventListener('click', () => el.remove());
    return el;
  }
  let timer = setTimeout(() => el.remove(), duration);
  const hold = () => clearTimeout(timer);
  const resume = () => { clearTimeout(timer); timer = setTimeout(() => el.remove(), duration); };
  el.addEventListener('pointerenter', hold);
  el.addEventListener('pointerleave', resume);
  el.addEventListener('focusin', hold);
  el.addEventListener('focusout', resume);
  return el;
}
