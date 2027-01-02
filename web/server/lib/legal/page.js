// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { sectionsHtml } = require('../reveal-html');

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inLang = (text, lang) => {
  const v = text && typeof text === 'object' ? text : {};
  return String(v[lang] || v.en || v.th || '');
};
const fill = (vars) => (text) => String(text).replace(/\{(\w+)\}/g, (all, k) => (vars[k] ?? ''));

function bodyParts(notice, lang) {
  const out = [];
  for (const b of Array.isArray(notice.blocks) ? notice.blocks : []) {
    const text = inLang(b.text, lang);
    if (!text) continue;
    if (b.kind === 'heading') out.push({ heading: text, html: `<h2 class="pv-notice-heading">${esc(text)}</h2>` });
    else if (b.kind === 'list') {
      const items = text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => `<li>${esc(l)}</li>`);
      out.push({ html: `<ul class="pv-list pv-notice-list">${items.join('')}</ul>` });
    } else out.push(...text.split(/\n{2,}/).map((p) => ({ html: `<p class="pv-notice-text">${esc(p)}</p>` })));
  }
  return out;
}

function bodyHtml(notice, lang) {
  return bodyParts(notice, lang).map((p) => p.html).join('\n      ');
}

function regionName(code, lang) {
  try {
    return new Intl.DisplayNames([lang], { type: 'region' }).of(code) || code;
  } catch {
    return code;
  }
}

function contactHtml({ controller, dpo, lang, t }) {
  const c = controller || {};
  const d = dpo || {};
  const line = (v) => (v ? `<p class="pn-contact__line">${esc(v)}</p>` : '');
  const mail = (v) => (v ? `<p class="pn-contact__line"><a href="mailto:${esc(v)}">${esc(v)}</a></p>` : '');
  const phone = (v) => (v ? `<p class="pn-contact__line"><a href="tel:${esc(v)}">${esc(v)}</a></p>` : '');
  const address = c.address && Array.isArray(c.address.lines) ? [...c.address.lines, c.address.country ? regionName(c.address.country, lang) : ''] : [];
  const item = (label, lines) => {
    const shown = lines.filter(Boolean);
    return shown.length ? `<div class="pn-contact__item"><h3 class="pn-contact__label">${esc(label)}</h3>${shown.join('')}</div>` : '';
  };
  return [
    item(t('privacy.public.controller'), [line(c.name ? inLang(c.name, lang) : ''), ...address.map(line), mail(c.email), phone(c.phone)]),
    item(t('privacy.public.dpo'), [line(d.name), mail(d.email)]),
  ].filter(Boolean).join('');
}

function legalHtml(html, { found = null, lang, dict, formatDate, contact = true }) {
  const t = (key, vars) => (vars ? fill(vars)(dict[key] ?? key) : String(dict[key] ?? key));
  if (!found) {
    return html.replace(/<p class="pn-message" id="pn-message" role="status" hidden><\/p>/, () => `<p class="pn-message" id="pn-message" role="status">${esc(t('privacy.public.none'))}</p>`);
  }
  const { notice } = found;
  const title = inLang(notice.title, lang);
  const bodyLang = lang === 'th' && notice.title && notice.title.th ? 'th' : 'en';
  let out = html
    .replace(/<h1 class="pn-title" id="pn-title" data-i18n="[^"]*"><\/h1>/, () => `<h1 class="pn-title" id="pn-title">${esc(title)}</h1>`)
    .replace(/<p class="pn-meta" id="pn-meta" hidden><\/p>/, () => `<p class="pn-meta" id="pn-meta">${esc(t('privacy.notice.meta', { number: notice.number, date: formatDate(notice.publishedAt) }))}</p>`)
    .replace(/<article class="pn-body" id="pn-body"><\/article>/, () => {
      const doc = sectionsHtml(bodyParts(notice, lang), { t, idPrefix: 'pn-sec', tocId: 'pn-toc', controls: 'pn-body' });
      return `${doc.toc}${doc.tools}<article class="pn-body" id="pn-body" data-ready lang="${bodyLang}">\n      ${doc.body}\n    </article>`;
    });
  const people = contact ? contactHtml({ controller: found.controller, dpo: found.dpo, lang, t }) : '';
  if (people) {
    out = out
      .replace(/(<section class="pn-contact" id="pn-contact"[^>]*?) hidden>/, '$1>')
      .replace(/<div class="pn-contact__grid" id="pn-contact-grid"><\/div>/, () => `<div class="pn-contact__grid" id="pn-contact-grid">${people}</div>`);
  }
  return out;
}

module.exports = { legalHtml, bodyHtml, bodyParts, inLang };
