import { h, icon } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { errorText } from '../core/errors.js';

export function skeletons(count = 3, kind = '') {
  return Array.from({ length: count }, () => h('li', { class: kind ? `skeleton skeleton--${kind}` : 'skeleton', 'aria-hidden': 'true' }));
}

export function emptyState(message, action = null) {
  return h('li', { class: 'empty' },
    h('p', {}, message),
    action ? h('a', { class: 'btn btn--soft', href: action.href }, action.label) : null,
  );
}

export function nothingHere() {
  return h('div', { class: 'empty', role: 'status' }, h('p', {}, t('common.nothingHere')));
}

export function errorState(onRetry, error) {
  const retry = h('button', { type: 'button', class: 'btn btn--outline', 'data-retry': '' }, icon('refresh'), t('common.retry'));
  retry.addEventListener('click', onRetry);
  return h('li', { class: 'empty' },
    h('p', { role: 'alert' }, errorText(error)),
    retry,
  );
}
