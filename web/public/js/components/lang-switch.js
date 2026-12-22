import { h } from '../core/dom.js';
import { LANGUAGES, getLang, setLang, t } from '../core/i18n.js';

export function renderLangSwitch(container, { short = true, onPick = null } = {}) {
  if (!container) return false;
  if (LANGUAGES.length < 2) {
    container.replaceChildren();
    container.hidden = true;
    return false;
  }
  const group = h('div', { class: 'segmented', role: 'group', 'aria-label': t('lang.label') },
    LANGUAGES.map((l) => {
      const btn = h('button', {
        type: 'button', lang: l.code, 'aria-pressed': String(l.code === getLang()), ...(short ? { 'aria-label': `${l.short} ${l.label}` } : {}),
      }, short ? l.short : l.label);
      btn.addEventListener('click', async () => {
        if (onPick) {
          btn.setAttribute('aria-busy', 'true');
          try {
            await onPick(l.code);
          } catch {
            btn.removeAttribute('aria-busy');
          }
        }
        setLang(l.code);
      });
      return btn;
    }),
  );
  container.hidden = false;
  container.replaceChildren(group);
  return true;
}
