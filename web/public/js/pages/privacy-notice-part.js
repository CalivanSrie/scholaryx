import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, getLang, formatDate } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { sectionsOf } from '../components/reveal.js';

export const ready = (me) => Boolean(me && me.privacy);

const LEGAL_PAGES = { terms: ['/terms', 'legal.terms.link'], cookies: ['/cookies', 'legal.cookies.link'] };

const inLang = (text, lang) => {
  const v = text && typeof text === 'object' ? text : {};
  return String(v[lang] || v.en || v.th || '');
};

export function noticeBody(notice, lang = getLang(), { sections = false } = {}) {
  const out = [];
  for (const b of Array.isArray(notice && notice.blocks) ? notice.blocks : []) {
    const text = inLang(b.text, lang);
    if (!text) continue;
    if (b.kind === 'heading') out.push(h('h3', { class: 'pv-notice-heading' }, text));
    else if (b.kind === 'list') out.push(h('ul', { class: 'pv-list pv-notice-list' }, ...text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => h('li', {}, l))));
    else out.push(...text.split(/\n{2,}/).map((p) => h('p', { class: 'pv-notice-text' }, p)));
  }
  const parts = sections ? sectionsOf(out, { open: 1 }) : out;
  return h('div', { class: `pv-notice-body${parts !== out ? ' rv-doc' : ''}`, lang: lang === 'th' && notice && notice.title && notice.title.th ? 'th' : 'en' }, ...parts);
}

export const noticeTitle = (notice, lang = getLang()) => inLang(notice && notice.title, lang);

let cache = null;
export async function privacyMe(fresh = false) {
  if (!cache || fresh) cache = api('/privacy/me');
  try {
    return await cache;
  } catch (err) {
    cache = null;
    throw err;
  }
}

function card(n, reload) {
  const box = h('article', { class: 'pv-panel' },
    h('h2', { class: 'pv-title' }, noticeTitle(n)),
    h('p', { class: 'pv-hint' }, t('privacy.notice.meta', { number: n.number, date: formatDate(n.publishedAt) })),
    noticeBody(n, getLang(), { sections: true }));
  const message = h('p', { class: 'pv-warn', role: 'alert', hidden: true });
  if (n.ackAt) {
    box.append(h('p', { class: 'pv-hint', role: 'status' }, t('privacy.notice.acked', { date: formatDate(n.ackAt, { withTime: true }) })));
  } else {
    const button = h('button', { type: 'button', class: 'btn btn--primary' }, t('privacy.notice.ack'));
    button.addEventListener('click', async () => {
      button.setAttribute('aria-busy', 'true');
      message.hidden = true;
      try {
        await api(`/privacy/notices/${encodeURIComponent(n.id)}/ack`, { method: 'POST', body: {} });
        await reload();
      } catch (err) {
        button.removeAttribute('aria-busy');
        message.textContent = errorText(err);
        message.hidden = false;
      }
    });
    box.append(h('p', { class: 'pv-hint' }, t('privacy.notice.ackHint')), message, h('div', { class: 'pv-actions' }, button));
  }
  return box;
}

export async function render(box) {
  const draw = async (fresh) => {
    const data = await privacyMe(fresh);
    const list = Array.isArray(data.notices) ? data.notices : data.notice ? [data.notice] : [];
    const docs = (Array.isArray(data.legal) ? data.legal : []).filter((k) => LEGAL_PAGES[k] && k !== 'privacy');
    const links = docs.length ? [h('p', { class: 'pv-hint pv-legal' }, ...docs.map((k) => h('a', { href: LEGAL_PAGES[k][0] }, t(LEGAL_PAGES[k][1]))))] : [];
    if (!list.length) {
      box.replaceChildren(h('p', { class: 'pv-empty' }, t('privacy.notice.none')), ...links);
      return;
    }
    box.replaceChildren(...list.map((n) => card(n, () => draw(true))), ...links);
  };
  await draw(false);
}
