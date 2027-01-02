import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h, mailHref } from '../core/dom.js';
import { t, getLang, formatDate } from '../core/i18n.js';
import { renderLangSwitch } from '../components/lang-switch.js';
import { noticeBody, noticeTitle } from './privacy-notice-part.js';
import { enhanceDoc } from '../components/reveal.js';

const AUDIENCES = ['everyone', 'students', 'staff'];
const KINDS = ['privacy', 'terms', 'cookies'];

function contactBlock(label, lines) {
  const shown = lines.filter(Boolean);
  if (!shown.length) return null;
  return h('div', { class: 'pn-contact__item' }, h('h3', { class: 'pn-contact__label' }, label), ...shown.map((l) => (l instanceof Node ? l : h('p', { class: 'pn-contact__line' }, l))));
}

const mailLink = (email) => (email ? h('p', { class: 'pn-contact__line' }, h('a', { href: mailHref(email) }, email)) : null);
const phoneLink = (phone) => (phone ? h('p', { class: 'pn-contact__line' }, h('a', { href: `tel:${phone}` }, phone)) : null);

start(async () => {
  await boot({ page: 'privacy-notice', titleKey: 'privacy.public.title', withNav: false });
  renderLangSwitch($('#lang-switch'));
  const lang = getLang();
  const message = $('#pn-message');
  enhanceDoc(document);
  if ($('#pn-body').hasAttribute('data-ready') || !message.hidden) return;
  const kind = KINDS.includes(document.body.dataset.legal) ? document.body.dataset.legal : 'privacy';
  const asked = new URLSearchParams(location.search).get('audience');
  const audience = kind === 'privacy' && AUDIENCES.includes(asked) ? asked : 'everyone';
  let data;
  try {
    data = await api(`/privacy/notice?audience=${audience}&kind=${kind}`, { redirectOn401: false });
  } catch (err) {
    message.textContent = t(err && err.status === 404 ? 'privacy.public.none' : 'common.error');
    message.hidden = false;
    return;
  }
  const title = noticeTitle(data.notice, lang);
  if (title) {
    $('#pn-title').textContent = title;
    document.title = title;
  }
  const meta = $('#pn-meta');
  meta.textContent = t('privacy.notice.meta', { number: data.notice.number, date: formatDate(data.notice.publishedAt) });
  meta.hidden = false;
  $('#pn-body').replaceChildren(noticeBody(data.notice, lang, { sections: true }));
  enhanceDoc(document);
  const c = data.controller || {};
  const d = data.dpo || {};
  const address = c.address && Array.isArray(c.address.lines) ? [...c.address.lines, c.address.country ? new Intl.DisplayNames([lang], { type: 'region' }).of(c.address.country) : ''] : [];
  const blocks = [
    contactBlock(t('privacy.public.controller'), [c.name ? c.name[lang] || c.name.en || c.name.th : '', ...address, mailLink(c.email), phoneLink(c.phone)]),
    contactBlock(t('privacy.public.dpo'), [d.name, mailLink(d.email)]),
  ].filter(Boolean);
  if (blocks.length) {
    $('#pn-contact-grid').replaceChildren(...blocks);
    $('#pn-contact').hidden = false;
  }
});
