'use strict';

const fs = require('node:fs');
const path = require('node:path');

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const KEY = '([a-zA-Z0-9_.-]+)';
const EMPTY_TEXT = new RegExp(`<([a-zA-Z][a-zA-Z0-9-]*)((?:\\s[^<>]*?)?\\sdata-i18n="${KEY}"[^<>]*)></\\1>`, 'g');
const ATTR_TEXT = [
  [new RegExp(`<[a-zA-Z][^<>]*\\sdata-i18n-placeholder="${KEY}"[^<>]*>`, 'g'), 'placeholder'],
  [new RegExp(`<[a-zA-Z][^<>]*\\sdata-i18n-label="${KEY}"[^<>]*>`, 'g'), 'aria-label'],
];

function withText(html, dict) {
  const t = (key) => String(dict[key] ?? key);
  let out = html.replace(EMPTY_TEXT, (whole, tag, attrs, key) => (/\sdata-i18n-lines=/.test(attrs) ? whole : `<${tag}${attrs}>${esc(t(key))}</${tag}>`));
  for (const [re, name] of ATTR_TEXT) {
    out = out.replace(re, (tag, key) => {
      if (new RegExp(`\\s${name}=`).test(tag)) return tag;
      const end = tag.endsWith('/>') ? tag.length - 2 : tag.length - 1;
      return `${tag.slice(0, end)} ${name}="${esc(t(key))}"${tag.slice(end)}`;
    });
  }
  return out;
}

const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="/assets/icons.svg#${esc(name)}"/></svg>`;

function pickName(text, lang, defaultLang) {
  if (text == null) return '';
  if (typeof text !== 'object') return String(text);
  const filled = (code) => typeof text[code] === 'string' && text[code].trim() !== '';
  const code = [lang, defaultLang, ...Object.keys(text)].find(filled);
  return code ? text[code] : '';
}

const SKELETON = '<li class="skeleton skeleton--card" aria-hidden="true"></li>';
const POPULAR_SHOWN = 3;
const LIST_SHOWN = 4;

function hubParts(html, { categories, dict, lang, defaultLang, query }) {
  const chosen = query.get('category') || '';
  const all = [{ id: '', name: String(dict['common.all'] ?? 'common.all'), icon: 'grid' }, ...categories];
  const chips = all.map((c) => `<button type="button" class="chip" aria-pressed="${String(chosen === String(c.id))}" data-id="${esc(c.id)}">${icon(c.icon || 'docs')}${esc(pickName(c.name, lang, defaultLang))}</button>`).join('');
  let out = html.replace('<div class="chips" id="cat-list"></div>', () => `<div class="chips" id="cat-list">${chips}</div>`);
  if (chosen) out = out.replace('<section id="popular-section"', '<section id="popular-section" hidden');
  out = out.replace('<ul class="doc-list" id="popular-list"></ul>', `<ul class="doc-list" id="popular-list">${SKELETON.repeat(POPULAR_SHOWN)}</ul>`);
  return out.replace(/(<ul class="doc-list" id="doc-list"[^>]*>)(<\/ul>)/, `$1${SKELETON.repeat(LIST_SHOWN)}$2`);
}

const FIRST_FONTS = {
  th: ['ibm-plex-sans-thai-thai-400-normal'],
  en: ['ibm-plex-sans-thai-latin-400-normal'],
};

function withFonts(html, lang) {
  const fonts = FIRST_FONTS[lang] || FIRST_FONTS.en;
  const links = fonts.map((name) => `<link rel="preload" href="/assets/fonts/${name}.woff2" as="font" type="font/woff2" crossorigin>`).join('\n  ');
  return html.replace(/(\n?([ \t]*))<link rel="stylesheet" href="\/css\/base\/fonts\.css">/, (whole, lead, indent) => `${lead}${links.replace(/\n  /g, `\n${indent}`)}${whole}`);
}

const EARLY_ADDRESS = /^\/(?:i18n\/page\/[a-z][a-z0-9-]{0,40}\.[a-z]{2,3}\.json\?v=[A-Za-z0-9_-]{1,32}|api\/(?:branding|me))$/;
const PAGE_DATA = {
  home: ['/api/home'],
  teacher: ['/api/home', '/api/teacher/requests?state=waiting'],
  grades: ['/api/grades/me', '/api/grades/me/plan'],
  registration: ['/api/registration/me'],
  'calendar-links': ['/api/calendar/feeds'],
};
const PAGE_ADDRESSES = new Set(Object.values(PAGE_DATA).flat());
const pageData = (view) => [...(PAGE_DATA[view] || [])];

function withEarlyData(html, { text = '', fetches = [] } = {}) {
  const list = [...new Set([text, ...fetches])].filter((href) => EARLY_ADDRESS.test(href) || PAGE_ADDRESSES.has(href));
  if (!list.length) return html;
  const links = list.map((href) => `<link rel="preload" href="${esc(href)}" as="fetch" crossorigin>`);
  return html.replace(/(\n?([ \t]*))<script type="module" src="\/js\/core\/lazy\.js\?page=/, (whole, lead, indent) => `${lead}${links.join(`\n${indent}`)}${whole}`);
}

const LOADING_SHEET = '<link rel="stylesheet" href="/css/base/loading.css">';

function withLoadingSheet(html) {
  if (html.includes(LOADING_SHEET)) return html;
  return html.replace(/(\n?([ \t]*))<script type="module" src="\/js\/core\/lazy\.js\?page=/, (whole, lead, indent) => `${lead}${LOADING_SHEET}${whole}`);
}

const plain = (text) => String(text || '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

function withOldBrowserNote(html, dict) {
  const note = `
  <div class="old-browser" id="old-browser" role="alert" hidden>${plain(dict['oldBrowser.text'])}</div>
  <noscript><div class="old-browser" role="note">${plain(dict['oldBrowser.noScript'])}</div></noscript>
  <script src="/js/core/old-browser.js" defer></script>`;
  return html.replace(/<body[^>]*>/, (tag) => `${tag}${note}`);
}

function institutionOf(branding, lang) {
  const inst = (branding && branding.institution) || {};
  const name = lang === 'en' ? inst.name || inst.nameLocal : inst.nameLocal || inst.name;
  return typeof name === 'string' ? name : '';
}

function withInstitution(html, branding, lang) {
  const name = institutionOf(branding, lang);
  if (!name) return html;
  return html.replace(/(<([a-z][a-z0-9]*) [^<>]*data-brand="institution"[^<>]*>)(<\/\2>)/g, (whole, open, tag, close) => `${open}${esc(name)}${close}`);
}

const unhide = (html, id) => html.replace(new RegExp(`(<[a-z]+ [^<>]*id="${id}"[^<>]*?) hidden>`), '$1>');

function loginParts(html, { passkey = false, passwordReset = false, notice = false, demo = false } = {}) {
  let out = demo ? unhide(html, 'demo-empty-hint') : html;
  if (passkey) out = unhide(unhide(out, 'btn-passkey'), 'login-or');
  if (passwordReset) out = unhide(out, 'forgot-row');
  if (notice) out = unhide(out, 'privacy-notice-link');
  return out;
}

const HOLD_VIEWS =new Set(['admin', 'bookings', 'dashboard', 'feedback', 'privacy', 'profile', 'scholarships', 'site', 'staff', 'system-health', 'teacher']);
const HOLD_FROM = {
  'calendar-links': '<section class="cal-panel" aria-labelledby="cal-mine-title"',
  home: '<section aria-labelledby="shortcuts-title" id="shortcuts"',
};

function withHold(html, view) {
  if (HOLD_VIEWS.has(view)) return html.replace('<main class="app-main">', '<main class="app-main" data-hold>');
  const from = HOLD_FROM[view];
  return from ? html.replace(from, `${from} data-hold-from`) : html;
}

const STATIC_IMPORT = /^[ \t]*(?:import|export)\b[^'"`;]*?\bfrom\s*['"](\.{1,2}\/[^'"]+\.js)['"]/gm;
const graphs = new Map();

function importsOf(file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return [];
  }
  const hit = graphs.get(file);
  if (hit && hit.mtime === stat.mtimeMs) return hit.list;
  const src = fs.readFileSync(file, 'utf8');
  const list = [...src.matchAll(STATIC_IMPORT)].map((m) => path.resolve(path.dirname(file), m[1]));
  graphs.set(file, { mtime: stat.mtimeMs, list });
  return list;
}

function pageModules(publicDir, page) {
  const jsDir = path.join(publicDir, 'js');
  const start = path.join(jsDir, 'pages', `${page}.js`);
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length) {
    for (const next of importsOf(queue.shift())) {
      if (!next.startsWith(jsDir + path.sep) || seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return [...seen].slice(1).map((f) => `/js/${path.relative(jsDir, f).split(path.sep).join('/')}`);
}

function withModules(html, publicDir) {
  return html.replace(/<script type="module" src="\/js\/core\/lazy\.js\?page=([a-z][a-z-]{0,40})"><\/script>/, (tag, page) => {
    const list = pageModules(publicDir, page);
    return list.length ? tag.replace('></script>', ` data-modules="${esc(list.join(' '))}"></script>`) : tag;
  });
}

module.exports = { withText, withFonts, withModules, withEarlyData, pageData, PAGE_DATA, withLoadingSheet, withOldBrowserNote, withHold, HOLD_VIEWS, HOLD_FROM, withInstitution, loginParts, pageModules, hubParts };
