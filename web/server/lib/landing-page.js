'use strict';

/**
 * Builds the public pages as finished HTML on the server, so search engines and visitors get the whole
 * page at once, with no JavaScript at all:
 *   /           the front page (banner, the two big buttons, social links)
 *   /news       announcements posted by staff (the admin can switch this page off)
 *   /programs   the faculties the admin lists
 * The language buttons are plain links (?lang=en), each language has its own address, and every page
 * carries a description, canonical address, hreflang alternates, Open Graph tags and schema.org data.
 * Also builds /robots.txt and /sitemap.xml.
 *
 * Every value from settings or the database goes through esc() (text) or attr() (attributes); links were
 * checked when saved (server/lib/landing.js) and are checked again here.
 */

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { isLinkAllowed } = require('./landing');
const { encode: encodeText, cut: cutText } = require('./text');
const { telHref } = require('./faculty-sites');

const languages = require('./languages');
const { localPage, localFaculty, localText } = require('./site-text');
const { creditHtml } = require('./credit');
const { newsName: nameIn } = require('./news-names');
const { clampHtml, isLong } = require('./reveal-html');
const { RICH_TYPES } = require('./blocks');
const { isRich, richBody, lookHero, lookClass } = require('./rich-block-html');

const LANGS = languages.codes();
const PUBLIC_PATHS = ['/', '/news', '/programs'];
const LANG_LABEL = Object.fromEntries(languages.LANGUAGES.map((l) => [l.code, l.native]));
const LANG_SHORT = Object.fromEntries(languages.LANGUAGES.map((l) => [l.code, l.short]));
const OG_LOCALE = Object.fromEntries(languages.LANGUAGES.map((l) => [l.code, l.og]));
const BUTTON_ICONS = { news: 'megaphone', programs: 'cap' };
const SOCIAL_NAMES = { facebook: 'Facebook', x: 'X', youtube: 'YouTube', instagram: 'Instagram', tiktok: 'TikTok', line: 'LINE' };
const HOST = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?$/i;
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const attr = esc;

/** Reads public/i18n/<lang>.json, again only when the file changes. */
function createDictionaries(publicDir) {
  const cache = new Map();
  return (lang) => {
    const file = path.join(publicDir, 'i18n', `${lang}.json`);
    let mtime = 0;
    try {
      mtime = fs.statSync(file).mtimeMs;
    } catch {
      return {};
    }
    const hit = cache.get(lang);
    if (hit && hit.mtime === mtime) return hit.dict;
    let dict = {};
    try {
      dict = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      dict = {};
    }
    cache.set(lang, { mtime, dict });
    return dict;
  };
}

/** The language to show: ?lang=, then the visitor's saved choice (cookie), then the institution default. */
function pickLang(url, cookies, settings, user = null, device = '') {
  return languages.choose({ query: url.searchParams.get('lang'), cookie: languages.savedChoice(cookies).value, user, device }, settings);
}

function safeHost(value) {
  const m = HOST.exec(value);
  if (!m) return '';
  const [, name, port] = m;
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) return '';
  if (name.startsWith('[')) return net.isIPv6(name.slice(1, -1)) ? value.toLowerCase() : '';
  if (name.length > 253) return '';
  const labels = name.split('.');
  if (!labels.every((l) => HOST_LABEL.test(l))) return '';
  if (/^\d+$/.test(labels[labels.length - 1]) && !net.isIPv4(name)) return '';
  return value.toLowerCase();
}

function listedOrigins(list) {
  return (Array.isArray(list) ? list : []).map((o) => {
    try {
      const u = new URL(String(o));
      return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u : null;
    } catch {
      return null;
    }
  }).filter(Boolean);
}

/** http(s)://site for absolute addresses: the public address when set, else this request's host. */
function originFor(req, publicUrl, allowedOrigins = []) {
  if (publicUrl) return publicUrl.replace(/\/+$/, '');
  const host = safeHost(String((req && req.headers && req.headers.host) || ''));
  const listed = listedOrigins(allowedOrigins);
  if (listed.length) return (listed.find((u) => u.host === host) || listed[0]).origin;
  return host ? `http://${host}` : '';
}

const icon = (name, cls = 'icon') => `<svg class="${cls}" aria-hidden="true"><use href="/assets/icons.svg#${attr(name)}"/></svg>`;
const linkAttrs = (url) => (/^https?:\/\//i.test(url) ? `href="${attr(url)}" target="_blank" rel="noopener noreferrer"` : `href="${attr(url)}"`);

/** What every public page needs: the language, words, institution names and address helpers. */
function context({ view, branding, lang, dict, origin, defaultLang, langs = LANGS, year, pagePath, query = null, legal = [], linkLive = () => true, demo = false }) {
  const t = (key, vars) => String(dict[key] ?? key).replace(/\{(\w+)\}/g, (_, k) => (vars && vars[k] != null ? vars[k] : ''));
  const pick = (pair) => {
    if (typeof pair === 'string') return pair;
    return (pair && (pair[lang] || Object.entries(pair).find(([k, v]) => k !== lang && v)?.[1])) || '';
  };
  const inst = branding.institution || {};
  const instName = lang === 'en' ? inst.name || inst.nameLocal || '' : inst.nameLocal || inst.name || '';
  const appName = branding.appName || 'Scholaryx';
  const hrefFor = (code, p = pagePath) => (code === defaultLang ? p : `${p}?lang=${code}`);
  const abs = (p) => (origin ? `${origin}${p}` : p);
  return { view, branding, lang, defaultLang, langs, t, pick, inst, instName, appName, hrefFor, abs, origin, year, pagePath, query, legal: Array.isArray(legal) ? legal : [], logo: branding.logo || '/assets/logo.svg', linkLive, demo: demo === true };
}

function demoShare(c) {
  if (!c.demo) return null;
  const words = { title: c.t('sitemode.share.title', { name: c.appName }), text: c.t('sitemode.share.text', { name: c.appName }) };
  return c.appName === 'Scholaryx' ? { ...words, image: '/assets/share-demo.jpg', size: [1200, 630] } : words;
}

const langAttr = (c, code) => (code && code !== c.lang ? ` lang="${attr(code)}"` : '');
const otherLang = (c) => (c.lang === 'en' ? 'th' : 'en');
const localPosts = (c, list) => list.map((p) => localPage(p, c.lang, c.defaultLang));

// What a page is showing (a search, a category, a page of a list) stays when the visitor changes the language.
const KEEP_ON_LANG = ['q', 'cat', 'pinned', 'page'];

/** This same page in another language: ?lang= plus what it is showing. */
function langHref(c, code) {
  const params = new URLSearchParams();
  for (const key of KEEP_ON_LANG) {
    const value = c.query && typeof c.query.get === 'function' ? c.query.get(key) : null;
    if (value) params.set(key, value.slice(0, 200));
  }
  params.set('lang', code);
  return `${c.pagePath}?${params}`;
}

/** TH / EN links to this same page in the other language. */
function langLinks(c, cls) {
  if (c.langs.length < 2) return '';
  return `<nav class="${cls}" aria-label="${attr(c.t('lang.label'))}">
      ${c.langs.map((code) => `<a href="${attr(langHref(c, code))}" hreflang="${code}" lang="${code}" aria-label="${attr(`${LANG_SHORT[code]} ${LANG_LABEL[code]}`)}"${code === c.lang ? ' aria-current="page"' : ''}>${LANG_SHORT[code]}</a>`).join('\n      ')}
    </nav>`;
}

/** The university's social links (set on the front page's back office). */
function socialLinks(c, cls = 'lp-social') {
  const social = c.view.social.filter((s) => isLinkAllowed(s.url));
  return social.length
    ? `<ul class="${cls}">${social.map((s) => `<li><a class="lp-social__link lp-social--${attr(s.key)}" ${linkAttrs(s.url)} aria-label="${attr(SOCIAL_NAMES[s.key] || s.key)}" title="${attr(SOCIAL_NAMES[s.key] || s.key)}"><svg class="lp-social__icon" aria-hidden="true"><use href="/assets/social.svg#${attr(s.key)}"/></svg></a></li>`).join('')}</ul>`
    : '';
}

function copyrightText(c) {
  const own = c.pick(c.view.footer.copyright);
  if (own) return own;
  const name = String(c.instName || '').trim();
  return name && name.toLowerCase() !== String(c.appName).trim().toLowerCase() ? c.t('landing.copyright', { year: c.year, name }) : '';
}

const LEGAL_LINKS = [['/privacy-notice', 'privacy.public.link'], ['/terms', 'legal.terms.link'], ['/cookies', 'legal.cookies.link']];
const liveLegal = (c) => LEGAL_LINKS.filter(([href]) => c.legal.includes(href));

function legalNav(c, cls, first = []) {
  const links = [...first, ...liveLegal(c)];
  return links.length ? `<nav class="${cls}" aria-label="${attr(c.t('menu.group.legal'))}">${links.map(([href, key]) => `<a href="${attr(href)}">${esc(c.t(key))}</a>`).join('')}</nav>` : '';
}

function menuExtra(c, { lang = true, cta = '', links = '' } = {}) {
  const legal = liveLegal(c).map(([href, key]) => `<li><a href="${attr(href)}">${esc(c.t(key))}</a></li>`).join('');
  const parts = [
    lang ? langLinks(c, 'segmented segmented--dark st-menu__lang') : '',
    cta,
    links ? `<ul class="st-menu__more">${links}</ul>` : '',
    legal ? `<ul class="st-menu__more st-menu__legal">${legal}</ul>` : '',
  ].filter(Boolean);
  return parts.length ? `<li class="st-menu__extra">${parts.join('\n          ')}</li>` : '';
}

/** The page frame: head with search-engine tags, then the body, then the footer (the short shared one unless a page brings its own). */
function shell(c, { title: rawTitle, description, bodyClass = 'landing-page', main, jsonLd, image = '', robots = 'index, follow', footerLang = true, footer = '', footerLinks = [], styles = [], script = '', share = null }) {
  // "Page · Institution", without saying the same name twice (the home page heading is often the institution).
  const title = [...new Set(rawTitle.split(' · ').map((part) => part.trim()).filter(Boolean))].join(' · ');
  const { lang, instName, appName, hrefFor, abs, origin, pagePath } = c;
  const socialList = socialLinks(c);
  const copyright = copyrightText(c);
  // "<" is escaped so the text can never close the script tag.
  const ld = jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>` : '';
  const hasSocial = Boolean(socialList && !footer);
  // The front page must fit one screen, so its root text size may shrink on small windows (landing.css).
  const rootClass = bodyClass === 'landing-page' ? 'lp-root lp-front' : 'lp-root';
  const card = { title, text: description, image, size: null, ...share };
  const own = script || (main.includes('<video data-ambient') ? '/js/core/lazy.js?page=site-public' : '');

  return `<!doctype html>
<html lang="${lang}" class="${rootClass}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#0B1640">
  <title>${esc(title)}</title>
  <meta name="description" content="${attr(description.slice(0, 300))}">
  <meta name="robots" content="${attr(robots)}">
  ${origin ? `<link rel="canonical" href="${attr(abs(hrefFor(lang)))}">` : ''}
  ${origin && c.langs.length > 1 ? c.langs.map((code) => `<link rel="alternate" hreflang="${code}" href="${attr(abs(hrefFor(code)))}">`).join('\n  ') : ''}
  ${origin && c.langs.length > 1 ? `<link rel="alternate" hreflang="x-default" href="${attr(abs(pagePath))}">` : ''}
  <meta property="og:type" content="website">
  <meta property="og:title" content="${attr(card.title)}">
  <meta property="og:description" content="${attr(card.text.slice(0, 300))}">
  <meta property="og:site_name" content="${attr(instName || appName)}">
  <meta property="og:locale" content="${OG_LOCALE[lang]}">
  ${origin ? `<meta property="og:url" content="${attr(abs(hrefFor(lang)))}">` : ''}
  ${origin && card.image ? `<meta property="og:image" content="${attr(abs(card.image))}">` : ''}
  ${origin && card.image && card.size ? `<meta property="og:image:width" content="${card.size[0]}">\n  <meta property="og:image:height" content="${card.size[1]}">` : ''}
  <meta name="twitter:card" content="${card.image ? 'summary_large_image' : 'summary'}">
  <link rel="manifest" href="/manifest.webmanifest">
  <link rel="icon" href="/assets/logo.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/css/base/fonts.css">
  <link rel="stylesheet" href="/css/base/reset.css">
  <link rel="stylesheet" href="/css/base/tokens.css">
  <link rel="stylesheet" href="/brand.css">
  <link rel="stylesheet" href="/css/base/shell.css">
  <link rel="stylesheet" href="/css/components/button.css">
  <link rel="stylesheet" href="/css/components/chip.css">
  <link rel="stylesheet" href="/css/pages/landing.css">
  ${styles.map((href) => `<link rel="stylesheet" href="${attr(href)}">`).join('\n  ')}
  ${ld}
  ${own ? `<script type="module" src="${attr(own)}"></script>` : ''}
</head>
<body class="${bodyClass}${hasSocial ? ' lp-has-social' : ''}">
  ${main}

  ${footer || `<footer class="lp-foot">
    ${footerLang ? langLinks(c, 'segmented') : ''}
    ${copyright ? `<p class="lp-foot__copy">${esc(copyright)}</p>` : ''}
    ${socialList}
    <p class="lp-foot__powered">${creditHtml()}</p>
    ${legalNav(c, 'lp-legal', footerLinks)}
  </footer>`}
</body>
</html>
`;
}

/** schema.org data about the institution. */
function organization(c) {
  const { inst, instName, appName, lang, origin, abs, logo, view } = c;
  const sameAs = view.social.map((s) => s.url).filter((u) => /^https?:\/\//.test(u));
  return {
    '@context': 'https://schema.org',
    '@type': 'CollegeOrUniversity',
    name: instName || appName,
    ...(c.langs.length > 1 && inst.name && inst.nameLocal ? { alternateName: lang === 'en' ? inst.nameLocal : inst.name } : {}),
    ...(origin ? { url: abs('/'), logo: abs(logo) } : {}),
    ...(sameAs.length ? { sameAs } : {}),
  };
}

/** linkLive(url): false for a link to a public page that is switched off (it would not be found). */
function renderLanding({ banners, linkLive = () => true, ...options }) {
  const c = context({ ...options, pagePath: '/' });
  const { view, t, pick, instName, appName } = c;
  // Admissions are always for next year's intake: 2570 (Buddhist era) in Thai when it is 2026 (2569) now.
  const intake = languages.yearOf(c.year + 1, c.lang);
  const heroTitle = pick(view.hero.title) || t('landing.heroTitle', { year: intake });
  const heroSub = pick(view.hero.subtitle) || t('landing.heroSub');
  const faculties = view.programs.list.length;
  const banner = banners[c.lang] || Object.values(banners).find(Boolean) || null;
  const heroLink = isLinkAllowed(view.hero.link) && linkLive(view.hero.link) ? view.hero.link : '';

  const photo = banner && view.hero.cover === true;
  const made = banner && view.hero.aiPicture === true ? `<small class="lp-hero__made">${esc(t('landing.aiPicture'))}</small>` : '';
  const more = heroLink ? `<a class="btn btn--ghost-light btn--lg" ${linkAttrs(heroLink)}>${esc(t('landing.learnMore'))}${icon('chevron-right')}</a>` : '';

  const hero = banner && !photo
    ? `<section class="lp-hero lp-hero--banner" aria-labelledby="lp-hero-title">
      <h1 class="visually-hidden" id="lp-hero-title">${esc(heroTitle)}</h1>
      ${heroLink ? `<a class="lp-banner" ${linkAttrs(heroLink)}>` : '<div class="lp-banner">'}<img class="lp-banner__img" src="${attr(banner.url)}" alt="${attr(pick(view.hero.alt) || heroTitle)}" width="${banner.width}" height="${banner.height}" fetchpriority="high" decoding="async">${heroLink ? '</a>' : '</div>'}${made}
    </section>`
    : `<section class="lp-hero lp-hero--default${photo ? ' lp-hero--photo' : ''}" aria-labelledby="lp-hero-title">
      ${photo ? `<img class="lp-hero__photo" src="${attr(banner.url)}" alt="${attr(pick(view.hero.alt))}" width="${banner.width}" height="${banner.height}" fetchpriority="high" decoding="async">${made}` : ''}
      <div class="lp-wrap lp-hero__inner">
        <div class="lp-hero__text">
          ${instName ? `<p class="lp-hero__eyebrow">${esc(instName)}</p>` : ''}
          <h1 class="lp-hero__title" id="lp-hero-title">${esc(heroTitle)}</h1>
          <p class="lp-hero__sub">${esc(heroSub)}</p>
          <div class="lp-hero__cta">${more}<a class="btn btn--ghost-light btn--lg lp-hero__signin" href="/login">${esc(t('login.submit'))}</a></div>
        </div>
        ${photo ? '' : `<div class="lp-hero__art" aria-hidden="true">
          <span class="lp-orbit lp-orbit--1"></span>
          <span class="lp-orbit lp-orbit--2"></span>
          <span class="lp-hero__emblem">${icon('cap')}</span>
          <span class="lp-chip lp-chip--a">${icon('building')}${esc(faculties ? t('landing.chipFaculties', { n: faculties }) : t('landing.chipPrograms'))}</span>
          <span class="lp-chip lp-chip--b">${icon('coins')}${esc(t('landing.chipScholarships'))}</span>
          <span class="lp-chip lp-chip--c">${icon('book')}${esc(t('landing.chipPractice'))}</span>
        </div>`}
      </div>
    </section>`;

  const buttons = view.buttons.filter((b) => isLinkAllowed(b.url) && linkLive(b.url));
  const actions = buttons.length
    ? `<nav class="lp-wrap lp-actions${buttons.length === 1 ? ' lp-actions--single' : ''}" aria-label="${attr(t('landing.actions'))}">
      ${buttons.map((b) => `<a class="lp-card lp-card--${attr(b.key)}" ${linkAttrs(b.url)}>
        <span class="lp-card__icon">${icon(BUTTON_ICONS[b.key] || 'chevron-right')}</span>
        <span class="lp-card__text">${pick(b.subtitle) ? `<small>${esc(pick(b.subtitle))}</small>` : ''}<strong>${esc(pick(b.title))}</strong></span>
        <span class="lp-card__go">${icon('chevron-right')}</span>
      </a>`).join('\n      ')}
    </nav>`
    : '';

  return shell(c, {
    title: instName || appName, // the front page ("/") is simply the university's name; /edu/ is "Home · University"
    description: `${instName ? `${instName}: ` : ''}${heroSub}`,
    main: `<main>
    ${hero}
    ${actions}
  </main>`,
    jsonLd: organization(c),
    image: banner ? banner.url : '',
    share: demoShare(c),
    footerLinks: banner && !photo ? [['/login', 'login.submit']] : [],
  });
}

/**
 * /news and /programs: with the university pages switched on they wear the same header and menu as
 * /edu/ (current page lit in the menu); otherwise a simple band that leads back to the front page.
 */
function subPage(c, site, { heading, intro, items, title, description, jsonLd, styles = [], aiPictures = false }) {
  if (site) {
    return siteFrame(c, site, {
      aiPictures,
      title,
      description,
      current: c.pagePath,
      jsonLd,
      styles,
      content: `<div class="st-wrap st-body">
      <div class="st-pagehead">
        <h1 class="st-article__title">${esc(heading)}</h1>
        ${intro ? `<p class="st-pagehead__intro">${esc(intro)}</p>` : ''}
      </div>
      ${items}
    </div>`,
    });
  }
  return shell(c, {
    title,
    description,
    bodyClass: 'landing-page landing-page--sub',
    styles,
    main: `<main>
    ${subHeader(c, heading, intro)}
    <div class="lp-wrap lp-sub__body">
      ${items}
    </div>
  </main>`,
    jsonLd,
  });
}

/** Header band for /news and /programs when the university pages are off: back to the front page, then the heading. */
function subHeader(c, heading, intro) {
  return `<header class="lp-sub">
      <div class="lp-wrap lp-sub__inner">
        <a class="lp-sub__back" href="/">${icon('chevron-left')}<span>${esc(c.t('landing.backHome'))}</span></a>
        ${c.instName ? `<p class="lp-hero__eyebrow">${esc(c.instName)}</p>` : ''}
        <h1 class="lp-sub__title">${esc(heading)}</h1>
        ${intro ? `<p class="lp-sub__intro">${esc(intro)}</p>` : ''}
      </div>
    </header>`;
}

function renderNews({ announcements, site = null, ...options }) {
  const c = context({ ...options, pagePath: '/news' });
  const { t, pick, instName, appName, lang } = c;
  const button = c.view.buttons.find((b) => b.key === 'news');
  const heading = (button && pick(button.title)) || t('landing.newsTitle');
  const intro = (button && pick(button.subtitle)) || '';
  const dateText = (iso) => languages.formatDate(iso, { lang });
  const items = announcements.length
    ? `<ol class="lp-news">${announcements.map((a) => `<li class="lp-news__item${a.important ? ' lp-news__item--important' : ''}">
        <article>
          <p class="lp-news__meta">${a.important ? `<span class="lp-news__flag">${esc(t('landing.important'))}</span>` : ''}${a.publishedAt ? `<time datetime="${attr(a.publishedAt)}">${esc(dateText(a.publishedAt))}</time>` : ''}</p>
          <h2 class="lp-news__title">${esc(pick(a.title))}</h2>
          ${pick(a.body) ? clampHtml(esc(pick(a.body)), { t, long: isLong(pick(a.body)), tag: 'p', className: 'lp-news__body' }) : ''}
        </article>
      </li>`).join('\n      ')}</ol>`
    : `<p class="lp-empty">${esc(t('landing.newsEmpty'))}</p>`;

  return subPage(c, site, {
    heading,
    intro,
    items,
    title: `${heading} · ${instName || appName}`,
    description: `${heading}${instName ? ` ${instName}` : ''}${announcements[0] ? `: ${pick(announcements[0].title)}` : ''}`,
    jsonLd: organization(c),
    styles: announcements.some((a) => isLong(pick(a.body))) ? ['/css/components/reveal.css'] : [],
  });
}

/** Cards that lead to faculty or unit websites: picture, Thai and English name, "Read more". */
function directoryCards(c, sites) {
  return `<ul class="st-feed dir-feed">${sites.map((s) => {
    const main = c.lang === 'en' ? s.name.en || s.name.th : s.name.th || s.name.en;
    const second = c.langs.length > 1 ? (c.lang === 'en' ? s.name.th : s.name.en) : '';
    return `<li>
      <a class="st-card dir-card" href="${attr(s.url)}">
        ${s.cover ? `<img class="st-card__cover" src="${attr(s.cover)}" alt="" width="640" height="360" loading="lazy" decoding="async">` : `<span class="st-card__cover st-card__cover--none">${icon('building')}</span>`}
        <span class="st-card__body">
          <strong class="st-card__title">${esc(main)}</strong>
          ${second && second !== main ? `<span class="dir-card__other" lang="${otherLang(c)}">${esc(second)}</span>` : ''}
        </span>
        <span class="dir-card__more">${esc(c.t('site.readMore'))}${icon('chevron-right')}</span>
      </a>
    </li>`;
  }).join('\n    ')}</ul>`;
}

/**
 * /programs: the faculties. With the university pages on, every published faculty website is a card; faculties
 * in the admin's list without a website follow as a plain list. A faculty without a link set by the admin
 * leads to its own website when it has one. facultyPages: [{ name: {th, en}, url, cover }] (faculties only).
 */
function renderPrograms({ site = null, facultyPages = [], linkLive = () => true, ...options }) {
  const c = context({ ...options, pagePath: '/programs' });
  const { t, pick, instName, appName, view } = c;
  const button = view.buttons.find((b) => b.key === 'programs');
  const heading = (button && pick(button.title)) || t('landing.programsTitle');
  const intro = (button && pick(button.subtitle)) || '';
  const key = (n) => String(n || '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
  const pageOf = (name) => facultyPages.find((f) => [f.name.th, f.name.en].some((n) => n && [name.th, name.en].some((m) => m && key(m) === key(n))));
  const cards = site && facultyPages.length ? directoryCards(c, facultyPages) : '';
  const listed = view.programs.list.map((entry) => (entry.url ? entry : { ...entry, url: (pageOf(entry.name) || {}).url || '' }));
  // With cards, the plain list keeps only faculties that have no website of their own.
  const list = cards ? view.programs.list.filter((entry) => !pageOf(entry.name))
    : [...listed, ...facultyPages.filter((f) => !view.programs.list.some((entry) => pageOf(entry.name) === f)).map((f) => ({ name: f.name, url: f.url }))];
  const other = c.lang === 'en' ? 'th' : 'en';
  const items = cards || list.length
    ? `${cards}${list.length ? `<ul class="lp-programs">${list.map((p) => {
      const main = pick(p.name);
      const second = c.langs.length > 1 && p.name[other] && p.name[other] !== main ? p.name[other] : '';
      const inner = `<span class="lp-programs__icon">${icon('cap')}</span><span class="lp-programs__text"><strong>${esc(main)}</strong>${second ? `<small>${esc(second)}</small>` : ''}</span>${p.url ? `<span class="lp-programs__go">${icon('chevron-right')}</span>` : ''}`;
      return `<li>${p.url && isLinkAllowed(p.url) && linkLive(p.url) ? `<a class="lp-programs__card" ${linkAttrs(p.url)}>${inner}</a>` : `<div class="lp-programs__card">${inner}</div>`}</li>`;
    }).join('\n      ')}</ul>` : ''}`
    : `<p class="lp-empty">${esc(t('landing.programsEmpty'))}</p>`;

  const everyone = [...(cards ? facultyPages : []), ...list];
  const org = organization(c);
  if (everyone.length) org.department = everyone.map((p) => ({ '@type': 'CollegeOrUniversity', name: pick(p.name), ...(p.url && /^https?:\/\//.test(p.url) ? { url: p.url } : {}) }));

  return subPage(c, site, {
    heading,
    intro,
    items,
    title: `${heading} · ${instName || appName}`,
    description: `${heading}${instName ? ` ${instName}` : ''}: ${everyone.map((p) => pick(p.name)).slice(0, 8).join(', ')}`,
    jsonLd: org,
    aiPictures: Boolean(cards) && facultyPages.some((p) => p.aiPictures),
  });
}

/** /units: the university's offices, institutes, divisions and school, each leading to its own website. */
function renderUnits({ site, groups, ...options }) {
  const c = context({ ...options, pagePath: '/units' });
  const { t, instName, appName } = c;
  const heading = t('units.title');
  const filled = groups.filter((g) => g.sites.length);
  const items = filled.length
    ? filled.map((g, i) => `<section class="st-section dir-group" aria-labelledby="dir-${i}">
        <h2 class="dir-group__title" id="dir-${i}">${esc(t(`units.kind.${g.kind}`))}</h2>
        ${directoryCards(c, g.sites)}
      </section>`).join('\n      ')
    : `<p class="lp-empty">${esc(t('units.empty'))}</p>`;
  return subPage(c, site, {
    heading,
    items,
    title: `${heading} · ${instName || appName}`,
    description: `${heading} ${instName || appName}: ${filled.flatMap((g) => g.sites.map((s) => c.pick(s.name))).slice(0, 8).join(', ')}`,
    jsonLd: { ...organization(c), department: filled.flatMap((g) => g.sites.map((s) => ({ '@type': 'Organization', name: c.pick(s.name) }))) },
    aiPictures: filled.some((g) => g.sites.some((s) => s.aiPictures)),
  });
}

// ---------- The university's own pages (/<folder>/, /edu/ by default) ----------

const dateText = (lang, iso) => languages.formatDate(iso, { lang });

const sheetScrim = '<label class="st-menu__scrim" for="st-menu-toggle" aria-hidden="true"></label>';
const sheetHead = (c) => `<li class="st-menu__head"><strong>${esc(c.t('site.menuOpen'))}</strong><label class="btn btn--outline btn--sm" for="st-menu-toggle">${esc(c.t('common.close'))}</label></li>`;

function siteTabs(c, tabs) {
  const face = (name, label) => `<span class="app-nav__pill">${icon(name)}</span><span class="app-nav__label">${esc(label)}</span>`;
  const tab = (x) => `<li><a class="app-nav__link" href="${attr(x.href)}"${x.here ? ' aria-current="page"' : ''}>${face(x.icon, x.label)}</a></li>`;
  return `<nav class="st-tabs" aria-label="${attr(c.t('site.tabs'))}"><ul class="app-nav__bar">${tabs.map(tab).join('')}<li><label class="app-nav__link" for="st-menu-toggle">${face('menu', c.t('site.menuOpen'))}</label></li></ul></nav>`;
}

const mainTabs = (c, site, current) => [
  { href: `/${site.folder}/`, icon: 'home', label: c.t('site.home') },
  { href: '/news', icon: 'megaphone', label: c.t('landing.newsTitle') },
  { href: '/programs', icon: 'cap', label: c.t('site.tab.programs') },
  { href: '/contact', icon: 'phone', label: c.t('site.tab.contact') },
].filter((x, i) => !i || c.linkLive(x.href)).map((x) => ({ ...x, here: x.href === current }));

/** Header: logo and names, language, the highlighted button, then the menu with a search box. */
function siteHeader(c, site, current) {
  const { t, pick, inst, lang } = c;
  const home = `/${site.folder}/`;
  const first = lang === 'en' ? inst.name || inst.nameLocal : inst.nameLocal || inst.name;
  const second = c.langs.length > 1 ? (lang === 'en' ? inst.nameLocal : inst.name) : '';
  const cta = site.cta.url && pick(site.cta.label)
    ? `<a class="btn st-cta" ${linkAttrs(site.cta.url)}>${icon('book')}<span>${esc(pick(site.cta.label))}</span></a>` : '';
  const live = (m) => !m.url || c.linkLive(m.url);
  const items = [{ name: { th: t('site.home'), en: t('site.home') }, url: home, children: [] }, ...site.menu]
    .map((m) => ({ ...m, url: live(m) ? m.url : '', children: m.children.filter((ch) => ch.url && live(ch)) }))
    .filter((m) => m.url || m.children.length);
  // A main item with a list under it: the list opens on hover or keyboard focus on wide windows (CSS only)
  // and is shown under its item inside the "Menu" panel on narrow ones. A main item without its own link
  // opens the first item of its list when clicked.
  const menuItem = (m, i) => {
    const url = m.url || (m.children[0] && m.children[0].url) || '';
    // Posts, search and error pages have no menu item of their own (current is ''): nothing is lit there,
    // not even a main item that has no link of its own.
    const here = Boolean(current) && m.url === current;
    const inside = Boolean(current) && m.children.some((ch) => ch.url === current);
    const label = esc(pick(m.name));
    const top = url
      ? `<a${inside ? ' class="is-current"' : ''} ${linkAttrs(url)}${here ? ' aria-current="page"' : ''}>${label}</a>`
      : `<button${inside ? ' class="is-current"' : ''} type="button" aria-haspopup="true">${label}</button>`;
    if (!m.children.length) return `<li class="st-menu__item">${top}</li>`;
    return `<li class="st-menu__item st-menu__item--sub">${top}${icon('chevron-down', 'icon st-menu__caret')}
            <input class="st-sub__toggle visually-hidden" type="checkbox" id="st-sub-${i}" aria-label="${attr(t('site.subOpen', { name: pick(m.name) }))}"${here || inside ? ' checked' : ''}><label class="st-sub__open" for="st-sub-${i}">${icon('chevron-down')}</label>
            <ul class="st-sub">${m.children.map((ch) => `<li><a ${linkAttrs(ch.url)}${current && ch.url === current ? ' aria-current="page"' : ''}>${esc(pick(ch.name))}</a></li>`).join('')}</ul>
          </li>`;
  };
  return `<header class="st-head">
    <div class="st-wrap st-head__row">
      <a class="st-brand" href="${attr(home)}">
        <img class="st-brand__logo" src="${attr(c.logo)}" alt="" width="56" height="56">
        <span class="st-brand__names"><strong>${esc(first || c.appName)}</strong>${second && second !== first ? `<small lang="${otherLang(c)}">${esc(second)}</small>` : ''}</span>
      </a>
      <div class="st-head__side">
        ${langLinks(c, 'segmented st-lang')}
        ${cta}
      </div>
    </div>
    <nav class="st-menu" aria-label="${attr(t('site.menu'))}">
      <div class="st-wrap st-menu__row">
        <input class="st-menu__toggle visually-hidden" type="checkbox" id="st-menu-toggle" aria-controls="st-menu-list" autocomplete="off">
        <label class="st-menu__open" for="st-menu-toggle">${icon('menu')}<span>${esc(t('site.menuOpen'))}</span></label>
        ${sheetScrim}
        <ul class="st-menu__list" id="st-menu-list">
          ${sheetHead(c)}
          ${items.map(menuItem).join('\n          ')}
          ${menuExtra(c, { cta, links: footParts(c, site).links })}
        </ul>
        <form class="st-search" action="/${attr(site.folder)}/search" method="get" role="search">
          <input class="st-search__input" type="search" name="q" maxlength="80" placeholder="${attr(t('site.searchPlaceholder'))}" aria-label="${attr(t('site.search'))}">
          <button class="st-search__go" type="submit" aria-label="${attr(t('site.search'))}">${icon('search')}</button>
        </form>
      </div>
    </nav>
  </header>`;
}

function slideWords(c, slide) {
  const line = (tag, cls, value) => {
    const own = localText(value, c.lang, c.defaultLang);
    return own.text ? `<${tag} class="${cls}"${langAttr(c, own.lang)}>${esc(own.text)}</${tag}>` : '';
  };
  const words = `${line('strong', 'st-slide__title', slide.title)}${line('span', 'st-slide__text', slide.text)}`;
  return words && `<span class="st-slide__words">${words}</span>`;
}

/** Wide pictures that slide sideways (swipe or scroll). A small script adds arrows and turning when idle. */
function siteSlides(c, site) {
  if (!site.slides.length) return '';
  const slides = site.slides.map((s, i) => {
    const img = `<img class="st-slide__img" src="${attr(s.url)}" alt="${attr(s.alt)}" width="${s.width}" height="${s.height}"${i === 0 ? ' fetchpriority="high"' : ' loading="lazy"'} decoding="async">`;
    const words = slideWords(c, s);
    if (words) return `<li class="st-slide st-slide--words">${s.link ? `<a class="st-slide__in" ${linkAttrs(s.link)}>${img}${words}</a>` : `<div class="st-slide__in">${img}${words}</div>`}</li>`;
    return `<li class="st-slide">${s.link ? `<a ${linkAttrs(s.link)}>${img}</a>` : img}</li>`;
  });
  return `<section class="st-slides" aria-label="${attr(c.t('site.slides'))}" aria-roledescription="carousel" data-prev="${attr(c.t('site.prev'))}" data-next="${attr(c.t('site.next'))}">
    <ul class="st-slides__track" tabindex="0">${slides.join('')}</ul>
  </section>`;
}

/** Cards for a list of posts, like a news board: cover, category, title, and the date at the bottom. */
function siteFeed(c, site, posts, { summary = false } = {}) {
  if (!posts.length) return `<p class="lp-empty">${esc(c.t('site.noPosts'))}</p>`;
  const covers = posts.some((p) => p.cover);
  return `<ul class="st-feed">${posts.map((p) => {
    const tags = `${p.pinned ? `<span class="st-card__tag st-card__tag--pin">${esc(c.t('site.pinned'))}</span>` : ''}${p.categories[0] ? `<span class="st-card__tag">${esc(nameIn(p.categories[0], c.lang, site))}</span>` : ''}`;
    return `<li>
      <a class="st-card" href="/${attr(site.folder)}/${attr(p.slug)}">
        ${p.cover ? `<img class="st-card__cover" src="/media/${attr(p.cover)}" alt="" width="640" height="360" loading="lazy" decoding="async">` : covers ? `<span class="st-card__cover st-card__cover--none">${icon('docs')}</span>` : ''}
        <span class="st-card__body">
          ${tags ? `<span class="st-card__tags">${tags}</span>` : ''}
          <strong class="st-card__title"${langAttr(c, p.titleLang)}>${esc(p.title)}</strong>
          ${summary && p.summary ? `<span class="st-card__summary"${langAttr(c, p.titleLang)}>${esc(p.summary)}</span>` : ''}
        </span>
        <span class="st-card__date">${icon('calendar')}<time datetime="${attr(p.createdAt)}">${esc(dateText(c.lang, p.createdAt))}</time></span>
      </a>
    </li>`;
  }).join('\n    ')}</ul>`;
}

const coversByAi = (posts) => posts.some((p) => p.cover && p.aiPictures);

const BOARD_SIZE = 8; // two rows of four on the home page
const POSTS_PER_PAGE = 12;

/** Footer of the university pages: name and social links, related links, contact; then copyright and credit. */
function footParts(c, site) {
  const { pick, lang } = c;
  const f = site.footer;
  const address = f.address[lang] || f.address[lang === 'en' ? 'th' : 'en'] || '';
  const contact = [
    address ? `<li>${icon('building')}<span>${address.split('\n').map(esc).join('<br>')}</span></li>` : '',
    f.phone ? `<li>${icon('phone')}<span>${esc(f.phone)}</span></li>` : '',
    f.email.length ? `<li>${icon('mail')}<span>${f.email.map((e) => `<a href="mailto:${attr(e)}">${esc(e)}</a>`).join('<br>')}</span></li>` : '',
  ].join('');
  const links = f.links.filter((m) => c.linkLive(m.url)).map((m) => `<li><a ${linkAttrs(m.url)}>${icon('chevron-right')}<span>${esc(pick(m.name))}</span></a></li>`).join('');
  return { contact, links };
}

function siteFooter(c, site, aiPictures = false) {
  const { t, inst, lang, appName } = c;
  const first = lang === 'en' ? inst.name || inst.nameLocal : inst.nameLocal || inst.name;
  const second = c.langs.length > 1 ? (lang === 'en' ? inst.nameLocal : inst.name) : '';
  const { contact, links } = footParts(c, site);
  return `<footer class="st-foot">
    <div class="st-wrap st-foot__grid">
      <div class="st-foot__about">
        <a class="st-foot__brand" href="/${attr(site.folder)}/">
          <img class="st-foot__logo" src="${attr(c.logo)}" alt="" width="44" height="44" loading="lazy">
          <span class="st-foot__names"><strong>${esc(first || appName)}</strong>${second && second !== first ? `<small lang="${otherLang(c)}">${esc(second)}</small>` : ''}</span>
        </a>
        ${socialLinks(c, 'lp-social st-foot__social')}
      </div>
      ${links ? `<nav class="st-foot__col" aria-labelledby="st-foot-links"><h2 class="st-foot__title" id="st-foot-links">${esc(t('site.footLinks'))}</h2><ul class="st-foot__links">${links}</ul></nav>` : ''}
      ${contact ? `<section class="st-foot__col" aria-labelledby="st-foot-contact"><h2 class="st-foot__title" id="st-foot-contact">${esc(t('site.footContact'))}</h2><address><ul class="st-foot__contact">${contact}</ul></address></section>` : ''}
    </div>
    <div class="st-foot__bar">
      <div class="st-wrap st-foot__barrow">
        ${copyrightText(c) ? `<p>${esc(copyrightText(c))}</p>` : ''}
        <p>${creditHtml()}</p>${aiPictures ? `\n        <p>${esc(t('faculty.aiPictures'))}</p>` : ''}
        ${legalNav(c, 'lp-legal st-foot__legal')}
      </div>
    </div>
  </footer>`;
}

/** The board's heading: title, a thin line, and "See all" on the right. */
function boardHead(c, id, title, allHref = '', tag = 'h2') {
  return `<div class="st-board__head">
        <${tag} class="st-board__title" id="${id}">${esc(title)}</${tag}>
        ${allHref ? `<a class="st-board__all" href="${attr(allHref)}">${esc(c.t('site.seeAll'))}${icon('chevron-right')}</a>` : ''}
      </div>`;
}

/** Highlights: the newest pinned post as one wide card (picture beside the text). */
function siteHighlight(c, site, pinned) {
  const p = pinned[0];
  if (!p) return '';
  const href = `/${site.folder}/${p.slug}`;
  return `<section class="st-section st-board" aria-labelledby="st-highlight">
        ${boardHead(c, 'st-highlight', c.t('site.highlights'), pinned.length > 1 ? '/news?pinned=1' : '')}
        <article class="st-feature">
          ${p.cover ? `<a class="st-feature__media" href="${attr(href)}" tabindex="-1" aria-hidden="true"><img class="st-feature__img" src="/media/${attr(p.cover)}" alt="" width="1200" height="800" loading="lazy" decoding="async"></a>` : ''}
          <div class="st-feature__body">
            ${p.categories[0] ? `<span class="st-card__tags"><span class="st-card__tag">${esc(nameIn(p.categories[0], c.lang, site))}</span></span>` : ''}
            <h3 class="st-feature__title"${langAttr(c, p.titleLang)}><a href="${attr(href)}">${esc(p.title)}</a></h3>
            <p class="st-feature__date">${icon('calendar')}<time datetime="${attr(p.createdAt)}">${esc(dateText(c.lang, p.createdAt))}</time></p>
            ${p.summary ? `<p class="st-feature__summary"${langAttr(c, p.titleLang)}>${esc(p.summary)}</p>` : ''}
            <a class="btn btn--primary st-more" href="${attr(href)}" aria-label="${attr(`${c.t('site.readMore')}: ${p.title}`)}">${esc(c.t('site.readMore'))}${icon('chevron-right')}</a>
          </div>
        </article>
      </section>`;
}

function siteFrame(c, site, { title, description, current, content, jsonLd, image = '', robots, slides = false, styles = [], script = '', aiPictures = false }) {
  return shell(c, {
    title,
    description,
    bodyClass: 'landing-page site-page',
    styles: ['/css/pages/site-public.css', ...styles],
    // Only a page that shows two or more slides loads the small script that adds arrows to them
    // (or a page that brings its own, such as the contact forms).
    script: script || (slides && site.slides.length > 1 ? '/js/core/lazy.js?page=site-public' : ''),
    footerLang: false,
    footer: siteFooter(c, site, aiPictures),
    robots,
    image,
    jsonLd,
    main: `${siteHeader(c, site, current)}
  <main>
    ${content}
  </main>
  ${siteTabs(c, mainTabs(c, site, current))}`,
  });
}

function renderSiteHome({ site, home: rawHome, posts: rawPosts, ...options }) {
  const c = context({ ...options, pagePath: `/${site.folder}/` });
  const home = localPage(rawHome, c.lang, c.defaultLang);
  const posts = localPosts(c, rawPosts);
  const { instName, appName, t } = c;
  const heading = (home && home.title) || instName || appName;
  // The highlighted post is not repeated on the board below it.
  const pinned = posts.filter((p) => p.pinned);
  const board = posts.filter((p) => p !== pinned[0]);
  const content = `${siteSlides(c, site)}
    <div class="st-wrap st-body">
      ${home ? `<article class="st-article st-article--home"><h1 class="st-article__title"${langAttr(c, home.titleLang)}>${esc(home.title)}</h1>${renderBlocks(c, '/media/', home.blocks)}</article>` : `<h1 class="st-article__title">${esc(heading)}</h1>`}
      ${siteHighlight(c, site, pinned)}
      ${board.length || !pinned.length ? `<section class="st-section st-board" aria-labelledby="st-latest">
        ${boardHead(c, 'st-latest', t('site.latest'), posts.length ? '/news' : '')}
        ${siteFeed(c, site, board.slice(0, BOARD_SIZE))}
        ${board.length > BOARD_SIZE ? `<p class="st-board__more"><a class="btn btn--outline st-more" href="/news">${esc(t('site.seeMore'))}${icon('chevron-right')}</a></p>` : ''}
      </section>` : ''}
    </div>`;
  return siteFrame(c, site, {
    title: `${t('site.home')} · ${instName || appName}`, // "Home · University", like every home page
    description: (home && home.summary) || `${instName || appName}: ${posts.slice(0, 3).map((p) => p.title).join(', ')}`,
    current: `/${site.folder}/`,
    content,
    jsonLd: organization(c),
    image: site.slides[0] ? site.slides[0].url : '',
    slides: true,
    styles: richStyles(home && home.blocks),
    aiPictures: Boolean(home && home.aiPictures) || coversByAi([...pinned.slice(0, 1), ...board.slice(0, BOARD_SIZE)]),
  });
}

const sizeText = (bytes) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : bytes > 0 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : '');
// encodeText/cutText (server/lib/text.js) never throw on half an emoji, which would break the whole page.
const categoryHref = (name) => `/news?cat=${encodeText(name)}`;

/** Buttons that share the post on Facebook, X and LINE (need the site's own full address). */
function shareButtons(c, url, title) {
  if (!url) return '';
  const u = encodeText(url);
  const targets = [
    ['facebook', 'Facebook', `https://www.facebook.com/sharer/sharer.php?u=${u}`],
    ['x', 'X', `https://twitter.com/intent/tweet?url=${u}&text=${encodeText(cutText(title, 200))}`],
    ['line', 'LINE', `https://social-plugins.line.me/lineit/share?url=${u}`],
  ];
  return `<div class="st-share">
          <span class="st-share__label">${esc(c.t('site.share'))}</span>
          <ul class="st-share__list">${targets.map(([key, name, href]) => `<li><a class="st-share__btn st-share--${key}" href="${attr(href)}" target="_blank" rel="noopener noreferrer" aria-label="${attr(c.t('site.shareOn', { name }))}"><svg class="st-share__icon" aria-hidden="true"><use href="/assets/social.svg#${key}"/></svg><span>${esc(name)}</span></a></li>`).join('')}</ul>
        </div>`;
}

function renderSitePost({ site, page: rawPage, views = 0, ...options }) {
  const c = context({ ...options, pagePath: `/${site.folder}/${rawPage.slug}` });
  const page = localPage(rawPage, c.lang, c.defaultLang);
  const { instName, appName, t, lang, abs, origin } = c;
  const cover = page.cover ? `/media/${page.cover}` : '';
  const meta = [
    `<li>${icon('clock')}<time datetime="${attr(page.createdAt)}">${esc(dateText(lang, page.createdAt))}</time></li>`,
    page.author ? `<li>${icon('user')}<span>${esc(nameIn(page.author, c.lang, site))}</span></li>` : '',
    page.categories.length ? `<li>${icon('folder')}<span>${page.categories.map((name) => `<a href="${attr(categoryHref(name))}">${esc(nameIn(name, c.lang, site))}</a>`).join(', ')}</span></li>` : '',
    `<li>${icon('eye')}<span>${esc(t('site.views', { n: views.toLocaleString(lang === 'th' ? 'th-TH' : 'en-US') }))}</span></li>`,
  ].join('');
  const files = page.attachments.length ? `<ul class="st-files" aria-label="${attr(t('site.files'))}">${page.attachments.map((a) => `<li>
          <a class="btn st-download" href="/media/${attr(a.file)}" download="${attr(a.name)}">${icon('download')}<span><strong>${esc(t('site.download'))}</strong> ${esc(a.name.replace(/\.pdf$/i, ''))}</span>${a.size ? `<small>PDF · ${esc(sizeText(a.size))}</small>` : ''}</a>
        </li>`).join('')}</ul>` : '';
  const content = `<div class="st-posthead">
      <div class="st-wrap st-posthead__inner">
        <nav class="st-crumbs st-crumbs--dark" aria-label="${attr(t('site.crumbs'))}"><a href="/${attr(site.folder)}/">${esc(t('site.home'))}</a><span aria-hidden="true">›</span><a href="/news">${esc(t('site.allPosts'))}</a></nav>
        <h1 class="st-posthead__title"${langAttr(c, page.titleLang)}>${esc(page.title)}</h1>
        <ul class="st-postmeta">${meta}</ul>
      </div>
    </div>
    <div class="st-wrap st-body">
      <article class="st-article st-article--post">
        ${cover ? `<img class="st-article__cover" src="${attr(cover)}" alt="" width="1200" height="675" fetchpriority="high" decoding="async">` : ''}
        ${renderBlocks(c, '/media/', page.blocks)}
        ${files}
        ${shareButtons(c, origin ? abs(`/${site.folder}/${page.slug}`) : '', page.title)}
      </article>
    </div>`;
  return siteFrame(c, site, {
    title: `${page.title} · ${instName || appName}`,
    description: page.summary || page.title,
    current: `/${site.folder}/${page.slug}`, // a menu item that leads to this post is lit
    content,
    image: cover,
    styles: richStyles(page.blocks),
    aiPictures: page.aiPictures === true,
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'Article',
      headline: page.title.slice(0, 110),
      datePublished: page.createdAt,
      dateModified: page.updatedAt,
      ...(page.author ? { author: { '@type': 'Person', name: page.author } } : {}),
      publisher: organization(c),
      ...(origin && cover ? { image: abs(cover) } : {}),
      ...(origin ? { mainEntityOfPage: abs(`/${site.folder}/${page.slug}`) } : {}),
    },
  });
}

// ---------- A faculty's own page (/<folder>/<code>/), built only from ready-made sections ----------

const multiline = (s) => s.split('\n').map(esc).join('<br>');
const HIDDEN_CHARS = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\ufff9-\ufffb]/g;
const readableUrl = (u) => {
  try {
    return decodeURI(u).replace(HIDDEN_CHARS, (ch) => encodeURIComponent(ch));
  } catch {
    return String(u).replace(HIDDEN_CHARS, (ch) => encodeURIComponent(ch));
  }
};

/**
 * One ready-made block (server/lib/blocks.js) as HTML. Every value is plain text, escaped here.
 * mediaBase: where the page's files are (/media/ or /media/<faculty>/). wide: a full-width band (a faculty
 * page) rather than a part of an article (a post).
 */
function renderBlock(c, mediaBase, s, i, { wide = false } = {}) {
  const id = `bk-${i + 1}`;
  const media = (file) => `${attr(mediaBase)}${attr(file)}`;
  const head = s.title ? `<h2 class="bk__title" id="${id}-title">${esc(s.title)}</h2>` : '';
  const label = s.title ? `aria-labelledby="${id}-title"` : `aria-label="${attr(c.t(`blocks.type.${s.type}`))}"`;
  const picture = (file, w = 960, h = 720) => (file ? `<figure class="bk__media"><img src="${media(file)}" alt="${attr(s.alt)}" width="${w}" height="${h}" loading="lazy" decoding="async"></figure>` : '');
  let body = '';
  if (s.type === 'text') {
    body = `<div class="bk-split${s.image ? ` bk-split--${s.side}` : ''}">
          <div class="bk__text">${head}${s.body.map((p) => `<p>${multiline(p)}</p>`).join('')}</div>
          ${picture(s.image)}
        </div>`;
  } else if (s.type === 'list') {
    const groups = s.groups.map((g) => `<div class="bk-group">${g.title ? `<h3 class="bk-group__title">${esc(g.title)}</h3>` : ''}${g.note ? `<p class="bk-group__note">${esc(g.note)}</p>` : ''}${g.items.length ? `<ul class="bk-group__items">${g.items.map((it) => `<li>${esc(it)}</li>`).join('')}</ul>` : ''}</div>`).join('');
    body = `<div class="bk-split${s.image ? ` bk-split--${s.side}` : ''}">
          <div class="bk__text">${head}${groups}</div>
          ${picture(s.image, 720, 960)}
        </div>`;
  } else if (s.type === 'image') {
    body = `${head}${s.image ? `<figure class="bk-figure"><img src="${media(s.image)}" alt="${attr(s.alt || s.caption)}" width="1600" height="900" loading="lazy" decoding="async">${s.caption ? `<figcaption>${esc(s.caption)}</figcaption>` : ''}</figure>` : ''}`;
  } else if (s.type === 'video') {
    const start = s.image ? `poster="${media(s.image)}" width="1600" height="900" preload="none"${s.alt ? ` aria-label="${attr(s.alt)}"` : ''}` : 'preload="metadata"';
    const open = s.background ? '<figure class="bk-figure bk-figure--ambient"><video data-ambient' : '<figure class="bk-figure"><video';
    const how = s.background ? 'muted loop disablepictureinpicture disableremoteplayback' : 'controls';
    body = `${head}${s.video ? `${open} src="${media(s.video)}" ${how} ${start} playsinline></video>${s.caption ? `<figcaption>${esc(s.caption)}</figcaption>` : ''}</figure>` : ''}`;
  } else if (s.type === 'map') {
    const where = `${s.place ? `<strong class="bk-place">${esc(s.place)}</strong>` : ''}${s.address.length ? `<p>${s.address.map(esc).join('<br>')}</p>` : ''}`;
    body = `${head}<div class="bk-map">
          ${where ? `<div class="bk-map__card">${icon('building')}<div>${where}</div></div>` : ''}
          ${s.map ? `<iframe class="bk-map__frame" src="${attr(s.map)}" title="${attr(s.place || s.title || c.t('blocks.type.map'))}" loading="lazy" referrerpolicy="no-referrer-when-downgrade" sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"></iframe>` : ''}
        </div>`;
  } else if (RICH_TYPES.includes(s.type)) {
    body = richBody(s, { esc, attr, multiline, media, head, headingId: `${id}-title`, label, linkOf: (url) => (isLinkAllowed(url) && c.linkLive(url) ? linkAttrs(url) : '') });
  } else {
    const rows = [
      s.address.length ? `<li>${icon('building')}<span>${s.address.map(esc).join('<br>')}</span></li>` : '',
      s.phone ? `<li>${icon('phone')}<span>${esc(s.phone)}</span></li>` : '',
      s.email.length ? `<li>${icon('mail')}<span>${s.email.map((e) => `<a href="mailto:${attr(e)}">${esc(e)}</a>`).join('<br>')}</span></li>` : '',
      s.website ? `<li>${icon('home')}<span><a ${linkAttrs(s.website)}>${esc(readableUrl(s.website))}</a></span></li>` : '',
    ].join('');
    body = `${head}${rows ? `<ul class="bk-contact">${rows}</ul>` : ''}`;
  }
  const own = langAttr(c, s.lang);
  return wide
    ? `<section class="bk bk--wide bk--${s.type}" id="${id}" ${label}${own}>
      <div class="st-wrap bk__inner">
        ${body}
      </div>
    </section>`
    : `<section class="bk bk--${s.type}" id="${id}" ${label}${own}>${body}</section>`;
}

const richStyles = (blocks) => (isRich(blocks) ? ['/css/pages/site-blocks.css'] : []);
const renderBlocks = (c, mediaBase, blocks, options) => blocks.map((b, i) => renderBlock(c, mediaBase, b, i, options)).join('\n    ');
/** Headings of the blocks, as a list of jumps to them. */
const blockNav = (c, blocks) => blocks.map((b, i) => (b.title ? `<li${langAttr(c, b.lang)}><a href="#bk-${i + 1}">${esc(b.title)}</a></li>` : '')).join('');

/** An outside address as people read it: no https://www., no closing slash, Thai readable again. */
const shortUrl = (u) => readableUrl(u).replace(/^https?:\/\/(?:www\.)?/i, '').replace(/\/$/, '');

/**
 * The rows of a faculty's footer contact column: its contact details (phone, email, Facebook, outside
 * website), with the address (and any other phone or email) from its first contact block. '' when it has
 * neither. Phones are tel: links (digits only), emails mailto:, outside links open in a new tab.
 */
function facultyContactRows(fac) {
  const own = fac.contact || {};
  // Only from pages people can open: a draft page's details stay hidden until it is published (as on /contact).
  const block = [fac.blocks, ...fac.pages.filter((p) => p.published).map((p) => p.blocks)].flat().find((b) => b.type === 'contact') || { address: [], phone: '', email: [] };
  const phone = own.phone || block.phone;
  const tel = telHref(phone);
  const seen = new Set();
  const emails = [own.email, ...block.email].filter((e) => e && !seen.has(e.toLowerCase()) && seen.add(e.toLowerCase()));
  return [
    block.address.length ? `<li>${icon('building')}<span>${block.address.map(esc).join('<br>')}</span></li>` : '',
    phone ? `<li>${icon('phone')}<span>${tel ? `<a href="${attr(tel)}">${esc(phone)}</a>` : esc(phone)}</span></li>` : '',
    emails.length ? `<li>${icon('mail')}<span>${emails.map((e) => `<a href="mailto:${attr(e)}">${esc(e)}</a>`).join('<br>')}</span></li>` : '',
    own.facebook && isLinkAllowed(own.facebook) ? `<li><svg class="icon icon--mark" aria-hidden="true"><use href="/assets/social.svg#facebook"/></svg><span><a ${linkAttrs(own.facebook)}>${esc(shortUrl(own.facebook))}</a></span></li>` : '',
    own.link && isLinkAllowed(own.link) ? `<li>${icon('home')}<span><a ${linkAttrs(own.link)}>${esc(shortUrl(own.link))}</a></span></li>` : '',
  ].join('');
}

/**
 * A faculty's own website (/<folder>/<code>/ and /<folder>/<code>/<page>), kept apart from the university's
 * pages like a sub-site: its own header with the faculty's name, its own menu (its home and its pages), its
 * own footer from its contact block, and a thin bar back to the university above everything.
 * page: one of its pages, or null for its home page. preview: an unpublished page shown to its editors.
 */
function renderFacultySite({ site, faculty: rawSite, page: rawPage = null, preview = false, ...options }) {
  const base = `/${site.folder}/${rawSite.code}/`;
  const c = context({ ...options, pagePath: rawPage ? `${base}${rawPage.id}` : base });
  const fs = localFaculty(rawSite, c.lang, c.defaultLang);
  const page = rawPage ? fs.pages.find((p) => p.id === rawPage.id) || null : null;
  const { t, lang, instName, appName } = c;
  const name = (lang === 'en' ? fs.faculty.en || fs.faculty.th : fs.faculty.th || fs.faculty.en) || fs.code;
  const other = c.langs.length > 1 ? (lang === 'en' ? fs.faculty.th : fs.faculty.en) : '';
  const media = `/media/${fs.code}/`;
  const pages = fs.pages.filter((p) => p.published || p === page);
  const menu = [{ href: base, label: t('site.home'), here: !page }, ...pages.map((p) => ({ href: `${base}${p.id}`, label: p.title, lang: p.titleLang, here: p === page }))];
  const contact = facultyContactRows(fs);
  const visit = fs.website ? `<a class="btn st-cta" ${linkAttrs(fs.website)}>${icon('book')}<span>${esc(t('faculty.visit'))}</span></a>` : '';

  const header = `<div class="fc-top">
    <div class="st-wrap fc-top__row">
      <a class="fc-top__back" href="/${attr(site.folder)}/">${icon('chevron-left')}<span>${esc(instName || appName)}</span></a>
      ${langLinks(c, 'segmented segmented--dark st-lang fc-top__lang')}
    </div>
  </div>
  <header class="st-head fc-head">
    <div class="st-wrap st-head__row">
      <a class="st-brand" href="${attr(base)}">
        <img class="st-brand__logo" src="${attr(c.logo)}" alt="" width="56" height="56">
        <span class="st-brand__names"><strong>${esc(name)}</strong><small>${[other && other !== name ? `<span lang="${otherLang(c)}">${esc(other)}</span>` : '', esc(instName)].filter(Boolean).join(' · ')}</small></span>
      </a>
      ${visit ? `<div class="st-head__side">${visit}</div>` : ''}
    </div>
    <nav class="st-menu" aria-label="${attr(t('faculty.menu', { name }))}">
      <div class="st-wrap st-menu__row">
        <input class="st-menu__toggle visually-hidden" type="checkbox" id="st-menu-toggle" aria-controls="st-menu-list" autocomplete="off">
        <label class="st-menu__open" for="st-menu-toggle">${icon('menu')}<span>${esc(t('site.menuOpen'))}</span></label>
        ${sheetScrim}
        <ul class="st-menu__list" id="st-menu-list">
          ${sheetHead(c)}
          ${menu.map((m) => `<li class="st-menu__item"><a href="${attr(m.href)}"${m.here ? ' aria-current="page"' : ''}${langAttr(c, m.lang)}>${esc(m.label)}</a></li>`).join('\n          ')}
          ${menuExtra(c, { lang: false, cta: visit })}
        </ul>
      </div>
    </nav>
  </header>`;

  const footer = `<footer class="st-foot">
    <div class="st-wrap st-foot__grid">
      <div class="st-foot__about">
        <a class="st-foot__brand" href="${attr(base)}">
          <img class="st-foot__logo" src="${attr(c.logo)}" alt="" width="44" height="44" loading="lazy">
          <span class="st-foot__names"><strong>${esc(name)}</strong><small>${esc(instName || appName)}</small></span>
        </a>
      </div>
      ${pages.length ? `<nav class="st-foot__col" aria-labelledby="fc-foot-pages"><h2 class="st-foot__title" id="fc-foot-pages">${esc(t('faculty.pagesTitle'))}</h2><ul class="st-foot__links">${pages.map((p) => `<li><a href="${attr(`${base}${p.id}`)}">${icon('chevron-right')}<span${langAttr(c, p.titleLang)}>${esc(p.title)}</span></a></li>`).join('')}<li><a href="/${attr(site.folder)}/">${icon('chevron-right')}<span>${esc(instName || appName)}</span></a></li></ul></nav>` : ''}
      ${contact ? `<section class="st-foot__col" aria-labelledby="fc-foot-contact"><h2 class="st-foot__title" id="fc-foot-contact">${esc(t('site.footContact'))}</h2><address><ul class="st-foot__contact">${contact}</ul></address></section>` : ''}
    </div>
    <div class="st-foot__bar">
      <div class="st-wrap st-foot__barrow">
        ${instName && instName.toLowerCase() !== String(appName).toLowerCase() ? `<p>${esc(`© ${c.year} ${name} · ${instName}`)}</p>` : ''}
        <p>${creditHtml()}</p>${fs.aiPictures ? `\n        <p>${esc(t('faculty.aiPictures'))}</p>` : ''}
        ${legalNav(c, 'lp-legal st-foot__legal')}
      </div>
    </div>
  </footer>`;

  const empty = `<div class="st-wrap st-body"><p class="lp-empty">${esc(t('faculty.empty'))}</p></div>`;
  let content;
  if (page) {
    content = `<div class="st-posthead">
      <div class="st-wrap st-posthead__inner">
        <nav class="st-crumbs st-crumbs--dark" aria-label="${attr(t('site.crumbs'))}"><a href="${attr(base)}">${esc(name)}</a><span aria-hidden="true">›</span><span aria-current="page"${langAttr(c, page.titleLang)}>${esc(page.title)}</span></nav>
        <h1 class="st-posthead__title"${langAttr(c, page.titleLang)}>${esc(page.title)}</h1>
      </div>
    </div>
    ${page.blocks.length ? renderBlocks(c, media, page.blocks, { wide: true }) : empty}`;
  } else {
    const nav = blockNav(c, fs.blocks);
    const themed = fs.look && lookHero(fs, {
      media: (file) => `${attr(media)}${attr(file)}`,
      text: `<h1 class="fl-hero__name">${esc(name)}</h1>
          ${other && other !== name ? `<p class="fl-hero__other" lang="${otherLang(c)}">${esc(other)}</p>` : ''}
          ${fs.intro ? `<p class="fl-hero__intro"${langAttr(c, fs.introLang)}>${esc(fs.intro)}</p>` : ''}`,
    });
    content = `${themed || `<div class="fc-hero">
      ${fs.cover ? `<img class="fc-hero__img" src="${attr(media)}${attr(fs.cover)}" alt="" width="1920" height="600" fetchpriority="high" decoding="async">` : ''}
      <div class="st-wrap fc-hero__inner">
        <div class="fc-hero__names">
          <h1 class="fc-hero__name">${esc(name)}</h1>
          ${other && other !== name ? `<p class="fc-hero__other" lang="${otherLang(c)}">${esc(other)}</p>` : ''}
          ${fs.intro ? `<p class="fc-hero__intro"${langAttr(c, fs.introLang)}>${esc(fs.intro)}</p>` : ''}
        </div>
      </div>
    </div>`}
    ${nav ? `<nav class="fc-nav" aria-label="${attr(t('faculty.sections'))}"><div class="st-wrap"><ul class="fc-nav__list">${nav}</ul></div></nav>` : ''}
    ${fs.blocks.length ? renderBlocks(c, media, fs.blocks, { wide: true }) : empty}`;
  }

  const title = page ? `${page.title} · ${name}` : name;
  return shell(c, {
    title: `${title} · ${instName || appName}`,
    description: (page ? `${page.title} ${name}` : fs.intro || name).slice(0, 300),
    bodyClass: `landing-page site-page fc-page${lookClass(fs.look)}`,
    styles: ['/css/pages/site-public.css', ...richStyles(page ? page.blocks : fs.blocks), ...(fs.look ? ['/css/pages/faculty-look.css'] : [])],
    footerLang: false,
    footer,
    robots: preview ? 'noindex' : 'index, follow',
    image: fs.cover ? `${media}${fs.cover}` : '',
    jsonLd: { '@context': 'https://schema.org', '@type': 'CollegeOrUniversity', name, ...(other ? { alternateName: other } : {}), parentOrganization: organization(c) },
    main: `${header}
  <main>
    ${content}
  </main>
  ${siteTabs(c, [
    { href: base, icon: 'home', label: t('site.home'), here: !page },
    { href: `/${site.folder}/`, icon: 'building', label: t('site.tab.university') },
    ...(c.linkLive('/programs') ? [{ href: '/programs', icon: 'cap', label: t('site.tab.programs') }] : []),
  ])}`,
  });
}

function renderSiteSearch({ site, q, results: rawResults, ...options }) {
  const c = context({ ...options, pagePath: `/${site.folder}/search` });
  const results = localPosts(c, rawResults);
  const { instName, appName, t } = c;
  const heading = q ? t('site.resultsFor', { q }) : t('site.search');
  const content = `<div class="st-wrap st-body">
      <h1 class="st-article__title">${esc(heading)}</h1>
      <form class="st-search st-search--light" action="/${attr(site.folder)}/search" method="get" role="search">
        <input class="st-search__input" type="search" name="q" value="${attr(q)}" maxlength="80" placeholder="${attr(t('site.searchPlaceholder'))}" aria-label="${attr(t('site.search'))}">
        <button class="st-search__go" type="submit" aria-label="${attr(t('site.search'))}">${icon('search')}</button>
      </form>
      ${!q ? '' : results.length ? siteFeed(c, site, results, { summary: true }) : `<p class="lp-empty">${esc(t('site.noResults'))}</p>`}
    </div>`;
  return siteFrame(c, site, { title: `${heading} · ${instName || appName}`, description: heading, current: '', content, robots: 'noindex, follow', aiPictures: coversByAi(results) });
}

/**
 * /news with the university pages on: every published post (or only the pinned ones, ?pinned=1, or one
 * category, ?cat=), twelve at a time (?page=2). /<folder>/posts sends visitors here.
 */
function renderSitePosts({ site, posts: rawAll, page: asked = 1, pinnedOnly = false, category = '', ...options }) {
  const c = context({ ...options, pagePath: '/news' });
  const all = localPosts(c, rawAll);
  const { instName, appName, t } = c;
  const wanted = category.toLowerCase();
  const posts = all.filter((p) => (!pinnedOnly || p.pinned) && (!wanted || p.categories.some((x) => x.toLowerCase() === wanted)));
  const pages = Math.max(1, Math.ceil(posts.length / POSTS_PER_PAGE));
  const page = Math.min(Math.max(1, Number.isInteger(asked) ? asked : 1), pages);
  const shown = posts.slice((page - 1) * POSTS_PER_PAGE, page * POSTS_PER_PAGE);
  const to = (n) => {
    const q = [pinnedOnly ? 'pinned=1' : '', category ? `cat=${encodeText(category)}` : '', n > 1 ? `page=${n}` : ''].filter(Boolean).join('&');
    return `/news${q ? `?${q}` : ''}`;
  };
  const pager = pages > 1 ? `<nav class="st-pager" aria-label="${attr(t('site.pages'))}">
        ${page > 1 ? `<a class="btn btn--outline btn--sm" href="${attr(to(page - 1))}" rel="prev">${icon('chevron-left')}${esc(t('site.prevPage'))}</a>` : '<span></span>'}
        <span class="st-pager__at">${esc(t('site.pageOf', { n: page, total: pages }))}</span>
        ${page < pages ? `<a class="btn btn--outline btn--sm" href="${attr(to(page + 1))}" rel="next">${esc(t('site.nextPage'))}${icon('chevron-right')}</a>` : '<span></span>'}
      </nav>` : '';
  // Named like the menu item and the front page's News button, so all three say the same thing.
  const button = c.view.buttons.find((b) => b.key === 'news');
  const newsName = (button && c.pick(button.title)) || t('landing.newsTitle');
  const knownCategory = wanted ? all.flatMap((p) => p.categories).find((x) => x.toLowerCase() === wanted) || '' : '';
  const heading = (knownCategory && nameIn(knownCategory, c.lang, site)) || (pinnedOnly ? t('site.highlights') : newsName);
  const filtered = pinnedOnly || category;
  const categories = [...new Map(all.flatMap((p) => p.categories).map((x) => [x.toLowerCase(), x])).values()];
  const chip = (href, label, here) => `<li><a class="st-cats__link" href="${attr(href)}"${here ? ' aria-current="page"' : ''}>${esc(label)}</a></li>`;
  const categoryBar = categories.length ? `<nav class="st-cats" aria-label="${attr(t('site.categories'))}"><ul>${chip('/news', t('site.allPosts'), !filtered)}${categories.map((x) => chip(categoryHref(x), nameIn(x, c.lang, site), x.toLowerCase() === wanted)).join('')}</ul></nav>` : '';
  const content = `<div class="st-wrap st-body">
      <nav class="st-crumbs" aria-label="${attr(t('site.crumbs'))}"><a href="/${attr(site.folder)}/">${esc(t('site.home'))}</a><span aria-hidden="true">›</span>${filtered ? `<a href="/news">${esc(newsName)}</a><span aria-hidden="true">›</span>` : ''}<span aria-current="page">${esc(heading)}</span></nav>
      ${categoryBar}
      <section class="st-section st-board" aria-labelledby="st-all">
        ${boardHead(c, 'st-all', heading, filtered ? '/news' : '', 'h1')}
        ${siteFeed(c, site, shown)}
        ${pager}
      </section>
    </div>`;
  return siteFrame(c, site, {
    title: `${heading}${page > 1 ? ` (${t('site.pageOf', { n: page, total: pages })})` : ''} · ${instName || appName}`,
    description: `${heading} ${instName || appName}: ${shown.slice(0, 3).map((p) => p.title).join(', ')}`,
    current: '/news',
    content,
    aiPictures: coversByAi(shown),
    // Later pages repeat what the first page and the posts themselves already offer.
    robots: page > 1 || filtered ? 'noindex, follow' : 'index, follow',
  });
}

/**
 * An error shown inside the university pages' header and footer, like a post.
 * @param {{ status: number, title: string, text: string, actions: {href: string, label: string, primary?: boolean}[], note: string }} error
 */
function renderSiteError({ site, error, posts: rawPosts = [], path: pagePath = '/', ...options }) {
  const c = context({ ...options, pagePath: typeof pagePath === 'string' && /^\/(?![/\\])[^\s"'<>?\\]*$/.test(pagePath) ? pagePath : '/' });
  const { instName, appName, t } = c;
  const posts = localPosts(c, rawPosts);
  // A visitor's mistake (4xx): offer a search and the latest posts. A fault on our side (5xx): just the buttons.
  const helpful = error.status < 500;
  const content = `<div class="st-wrap st-body">
      <section class="st-error" aria-labelledby="st-error-title">
        <p class="st-error__code" aria-hidden="true">${error.status}</p>
        <h1 class="st-article__title" id="st-error-title">${esc(error.title)}</h1>
        <p class="st-error__text">${esc(error.text)}</p>
        ${helpful ? `<form class="st-search st-search--light" action="/${attr(site.folder)}/search" method="get" role="search">
          <input class="st-search__input" type="search" name="q" maxlength="80" placeholder="${attr(t('site.searchPlaceholder'))}" aria-label="${attr(t('site.search'))}">
          <button class="st-search__go" type="submit" aria-label="${attr(t('site.search'))}">${icon('search')}</button>
        </form>` : ''}
        <div class="st-error__actions">${error.actions.map((a) => `<a class="btn ${a.primary ? 'btn--primary' : 'btn--outline'} btn--lg" href="${attr(a.href)}">${esc(a.label)}</a>`).join('')}</div>
        ${helpful && posts.length ? `<h2 class="st-section__title">${esc(t('error.latest'))}</h2>
        <ul class="st-error__latest">${posts.map((p) => `<li${langAttr(c, p.titleLang)}><a href="/${attr(site.folder)}/${attr(p.slug)}">${esc(p.title)}</a></li>`).join('')}</ul>` : ''}
        <p class="st-error__note">${esc(error.note)}</p>
      </section>
    </div>`;
  return siteFrame(c, site, { title: `${error.status} · ${error.title} · ${instName || appName}`, description: error.text, current: '', content, robots: 'noindex' });
}

/**
 * folder: the university pages' folder ('' when they are off); pages: the other public pages that are on.
 * Rules are prefixes, so "Disallow: /site" alone would also shut out /sitemap.xml, and "Disallow: /home" a
 * folder named "homepage": the longer Allow lines win over them.
 */
function robotsTxt(origin, { folder = '', pages = [] } = {}) {
  return [
    'User-agent: *',
    'Allow: /$',
    'Allow: /?lang=',
    'Allow: /sitemap.xml',
    ...(folder ? [`Allow: /${folder}/`] : []),
    // Only the public pages that are there now (pages: /news, /programs, /units, /contact, /qa, /feedback).
    ...pages.map((p) => `Allow: ${p}`),
    'Allow: /login',
    'Allow: /assets/',
    'Allow: /css/',
    'Disallow: /api/',
    'Disallow: /staff',
    'Disallow: /sign',
    'Disallow: /teacher',
    'Disallow: /site',
    'Disallow: /home',
    'Disallow: /hub',
    'Disallow: /request',
    'Disallow: /status',
    'Disallow: /profile',
    ...(origin ? ['', `Sitemap: ${origin}/sitemap.xml`] : []),
    '',
  ].join('\n');
}

/** Every public page in both languages, each pointing at its other-language twin. */
function sitemapXml(origin, defaultLang, paths = PUBLIC_PATHS, langs = LANGS, { signIn = true } = {}) {
  const hrefFor = (p, code) => `${origin}${code === defaultLang ? p : `${p}?lang=${code}`}`;
  const urls = paths.flatMap((p) => langs.map((code) => `  <url>
    <loc>${esc(hrefFor(p, code))}</loc>
${(langs.length > 1 ? langs : []).map((alt) => `    <xhtml:link rel="alternate" hreflang="${alt}" href="${esc(hrefFor(p, alt))}"/>`).join('\n')}
  </url>`));
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${[...urls, ...(signIn ? [`  <url>
    <loc>${esc(`${origin}/login`)}</loc>
  </url>`] : [])].join('\n')}
</urlset>
`;
}

module.exports = {
  // The pieces other public pages are built from (server/lib/contact-pages.js).
  parts: { esc, attr, icon, linkAttrs, context, socialLinks, siteFrame, organization, dateText, readableUrl, LANGS, subPage, langAttr },
  LANGS, PUBLIC_PATHS, renderLanding, renderNews, renderPrograms, renderSiteHome, renderSitePost, renderSitePosts, renderSiteSearch, renderSiteError, renderFacultySite, renderUnits,
  robotsTxt, sitemapXml, createDictionaries, pickLang, originFor,
};
