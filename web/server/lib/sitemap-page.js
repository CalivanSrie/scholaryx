// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { parts } = require('./landing-page');
const { localFaculty } = require('./site-text');

const { esc, attr, icon, context, subPage, organization, langAttr } = parts;
const STYLES = ['/css/pages/sitemap.css'];
const KIND_ORDER = ['faculty', 'institute', 'division', 'school'];

function labelOf(c, site, href) {
  const { t, pick, view } = c;
  const button = (key) => (view && Array.isArray(view.buttons) ? view.buttons.find((b) => b.key === key) : null);
  if (href === '/') return t('site.home');
  if (site && href === `/${site.folder}/`) return c.instName || t('sitemap.university');
  const words = {
    '/news': () => pick((button('news') || {}).title) || t('landing.newsTitle'),
    '/programs': () => pick((button('programs') || {}).title) || t('landing.programsTitle'),
    '/units': () => t('units.title'),
    '/contact': () => t('contact.title'),
    '/qa': () => t('qa.title'),
    '/feedback': () => t('feedback.title'),
    '/apply': () => t('apply.pageTitle'),
    '/verify': () => t('verify.pageTitle'),
    '/privacy-notice': () => t('privacy.public.title'),
    '/terms': () => t('legal.terms.title'),
    '/cookies': () => t('legal.cookies.title'),
  };
  return words[href] ? words[href]() : href;
}

function linkItem(href, label, lang = '', inner = '') {
  return `<li class="sm-item"><a class="sm-link" href="${attr(href)}"${lang}>${icon('chevron-right', 'icon sm-link__icon')}<span>${esc(label)}</span></a>${inner}</li>`;
}

function group(id, heading, items) {
  if (!items.length) return '';
  return `<section class="sm-group sm-group--${id}" aria-labelledby="sm-${id}">
        <h2 class="sm-group__title" id="sm-${id}">${esc(heading)}</h2>
        <ul class="sm-list">${items.join('')}</ul>
      </section>`;
}

function siteItems(c, site, sites) {
  const sorted = [...sites].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
  return sorted.map((raw) => {
    const fs = localFaculty(raw, c.lang, c.defaultLang);
    const base = `/${site.folder}/${fs.code}/`;
    const name = (c.lang === 'en' ? fs.faculty.en || fs.faculty.th : fs.faculty.th || fs.faculty.en) || fs.code;
    const pages = fs.pages.filter((p) => p.published && p.title);
    const inner = pages.length
      ? `<ul class="sm-list sm-list--sub">${pages.map((p) => linkItem(`${base}${p.id}`, p.title, langAttr(c, p.titleLang))).join('')}</ul>`
      : '';
    return linkItem(base, name, '', inner);
  });
}

function renderSitemap({ site = null, links = {}, sites = [], ...options }) {
  const c = context({ ...options, pagePath: '/sitemap' });
  const { t, instName, appName } = c;
  const heading = t('sitemap.title');
  const list = (paths) => (Array.isArray(paths) ? paths : []).map((href) => linkItem(href, labelOf(c, site, href)));
  const groups = [
    group('main', t('sitemap.main'), list(links.main)),
    group('contact', t('sitemap.contact'), list(links.contact)),
    group('services', t('sitemap.services'), list(links.services)),
    site ? group('sites', t('sitemap.sites'), siteItems(c, site, sites)) : '',
  ].filter(Boolean);
  return subPage(c, site, {
    heading,
    items: `<div class="sm-groups">
      ${groups.join('\n      ')}
    </div>`,
    title: `${heading} · ${instName || appName}`,
    description: `${heading} ${instName || appName}`,
    jsonLd: organization(c),
    styles: STYLES,
  });
}

module.exports = { renderSitemap };
