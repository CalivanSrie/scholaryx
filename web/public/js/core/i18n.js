import { appHeaders } from './app-shell.js';

const BUILT_IN = [
  { code: 'en', native: 'English', short: 'EN', era: 'CE' },
  { code: 'th', native: 'ไทย', short: 'TH', era: 'BE' },
];
const LOCALES = { en: 'en-GB', th: 'th-TH' };
const COOKIE = 'scx_lang';
const HOST_COOKIE = `__Host-${COOKIE}`;
const PLAIN_NAME_UNTIL = Date.UTC(2028, 0, 1);

export const LANGUAGES = BUILT_IN.map((l) => ({ ...l, label: l.native }));

let lang = 'en';
let fallbackLang = 'en';
let dict = {};
let siteZone = '';

const knownZone = (zone) => {
  if (typeof zone !== 'string' || !zone || zone.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone }).format(0);
    return true;
  } catch {
    return false;
  }
};

const CLOCK = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
const sameClock = (d) => {
  try {
    return new Intl.DateTimeFormat('en-CA', { ...CLOCK, timeZone: siteZone }).format(d) === new Intl.DateTimeFormat('en-CA', CLOCK).format(d);
  } catch {
    return true;
  }
};

export function useTimeZone(zone) {
  siteZone = knownZone(zone) ? zone : '';
}

const supported = (code) => typeof code === 'string' && LANGUAGES.some((l) => l.code === code);
const onHttps = () => location.protocol === 'https:';
const readCookie = (name) => {
  const row = document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  const value = row ? row.slice(name.length + 1) : '';
  return /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/.test(value) ? value : null;
};
const plainLang = () => (onHttps() && Date.now() >= PLAIN_NAME_UNTIL ? null : readCookie(COOKIE));
const cookieLang = () => readCookie(HOST_COOKIE) || plainLang();

export function getLang() {
  return lang;
}

export function defaultLanguage() {
  return fallbackLang;
}

export function enabledLanguages() {
  return LANGUAGES.map((l) => ({ ...l }));
}

export function requiredLanguage() {
  return supported('en') ? 'en' : fallbackLang;
}

export function languageName(code) {
  const key = `langpolish.lang.${code}`;
  if (Object.hasOwn(dict, key)) return dict[key];
  const entry = LANGUAGES.find((l) => l.code === code);
  return entry ? entry.label : code;
}

export function langLabel(label, code, { need = '' } = {}) {
  if (LANGUAGES.length < 2) return need === 'optional' ? t('langpolish.optional', { label }) : label;
  const optional = need === 'optional' || (need === 'required' && code !== requiredLanguage());
  return t(optional ? 'langpolish.inOptional' : 'langpolish.in', { label, language: languageName(code) });
}

const LINE_ORDER = ['th', 'en'];
const lineRank = (code) => (LINE_ORDER.includes(code) ? LINE_ORDER.indexOf(code) : LINE_ORDER.length);

export function lineLanguages() {
  return LANGUAGES.map((l) => l.code).sort((a, b) => lineRank(a) - lineRank(b));
}

export function lineFormat(...extra) {
  return [...lineLanguages().map(languageName), ...extra].join(' | ');
}

function lineNames(value) {
  const v = value && typeof value === 'object' ? value : {};
  const codes = lineLanguages();
  const names = codes.map((code) => String(v[code] || '').trim());
  if (!names.some(Boolean)) names[Math.max(0, codes.indexOf(fallbackLang))] = pick(v).trim();
  return names;
}

export function textLine(value, ...extra) {
  const parts = [...lineNames(value), ...extra];
  while (parts.length > 1 && !parts[parts.length - 1]) parts.pop();
  return parts.join(' | ');
}

export function readLines(lines, earlier = []) {
  const codes = lineLanguages();
  const typed = lines.map((line) => {
    const parts = String(line).split('|').map((x) => x.trim());
    const names = codes.map((code, i) => parts[i] || '');
    return { key: names.join('|'), text: Object.fromEntries(codes.map((code, i) => [code, names[i]])), rest: parts.slice(codes.length) };
  });
  const keys = earlier.map((item) => lineNames(item.name).join('|'));
  const free = new Set(earlier.map((item, i) => i));
  const found = new Map();
  const claim = (find) => typed.forEach((line, i) => {
    if (found.has(i)) return;
    const j = find(line, i);
    if (j === undefined || !free.has(j)) return;
    free.delete(j);
    found.set(i, j);
  });
  claim((line, i) => (keys[i] === line.key ? i : undefined));
  claim((line) => [...free].find((j) => keys[j] === line.key));
  claim((line) => (line.rest[0] ? [...free].find((j) => earlier[j].url === line.rest[0]) : undefined));
  return typed.map(({ key, text, rest }, i) => {
    if (!found.has(i)) return { text, rest };
    const j = found.get(i);
    const stored = Object.entries(earlier[j].name || {}).filter(([, words]) => typeof words === 'string');
    if (keys[j] === key) return { text: { ...Object.fromEntries(codes.map((code) => [code, ''])), ...Object.fromEntries(stored) }, rest };
    return { text: { ...Object.fromEntries(stored.filter(([code]) => !codes.includes(code))), ...text }, rest };
  });
}

function remember(code) {
  document.cookie = `${onHttps() ? HOST_COOKIE : COOKIE}=${code}; Path=/; Max-Age=31536000; SameSite=Lax${onHttps() ? '; Secure' : ''}`;
  if (onHttps()) document.cookie = `${COOKIE}=; Path=/; Max-Age=0; SameSite=Lax; Secure`;
}

function useLanguages(state) {
  const list = state && Array.isArray(state.list) && state.list.length
    ? state.list.filter((l) => l && typeof l.code === 'string')
    : state && Array.isArray(state.enabled) && state.enabled.length
      ? state.enabled.map((code) => BUILT_IN.find((l) => l.code === code) || { code, native: code, short: code.toUpperCase(), era: 'CE' })
      : BUILT_IN;
  LANGUAGES.splice(0, LANGUAGES.length, ...list.map((l) => ({ ...l, label: l.native || l.code, short: l.short || l.code.toUpperCase() })));
}

function hideOffLanguages() {
  const root = document.documentElement;
  root.dataset.langs = LANGUAGES.map((l) => l.code).join(' ');
  const rule = `[data-lang]${LANGUAGES.map((l) => `:not([data-lang="${l.code}"])`).join('')}{display:none !important}`;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(rule);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  } catch {
    const hide = () => document.querySelectorAll('[data-lang]').forEach((el) => {
      if (!supported(el.dataset.lang)) el.hidden = true;
    });
    hide();
    new MutationObserver(hide).observe(root, { childList: true, subtree: true });
  }
}

let early = null;
let partial = false;
let whole = null;
const missed = new Set();
const found = new Set();
const KEY_LIKE = /^[a-z][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)+$/;
const PLURAL = /\{(\w+)\|([^|{}]*)\|([^|{}]*)\}/g;
const PAGE_TEXT = /^\/i18n\/page\/([a-z][a-z0-9-]{0,40})\.([a-z]{2,3})\.json(?:\?v=[A-Za-z0-9_-]{1,32})?$/;

function pageTextAddress() {
  const link = typeof document.querySelector === 'function' ? document.querySelector('link[rel="preload"][as="fetch"][href^="/i18n/page/"]') : null;
  const href = link ? link.getAttribute('href') : '';
  const m = PAGE_TEXT.exec(href);
  return m ? { href, view: m[1], code: m[2] } : null;
}

const readJson = (href, headers = {}) => fetch(href, { credentials: 'same-origin', headers }).then((res) => (res.ok === false ? null : res.json())).catch(() => null);

export function prefetchText() {
  const root = document.documentElement;
  const code = root.getAttribute('lang') || '';
  if (early || !root.hasAttribute('data-langs') || !/^[a-z]{2,3}$/.test(code)) return;
  const page = pageTextAddress();
  early = page && page.code === code
    ? { code, partial: true, dict: readJson(page.href) }
    : { code, partial: false, dict: readJson(`/i18n/${code}.json`, appHeaders()) };
}

async function textFor(code) {
  if (early && early.code === code) {
    const got = await early.dict;
    if (got) return { dict: got, partial: early.partial };
  }
  const page = pageTextAddress();
  if (page) {
    const got = await readJson(page.code === code ? page.href : `/i18n/page/${page.view}.${code}.json`);
    if (got) return { dict: got, partial: true };
  }
  return { dict: (await readJson(`/i18n/${code}.json`, appHeaders())) || {}, partial: false };
}

function loadWhole() {
  if (whole) return whole;
  whole = readJson(`/i18n/${lang}.json`, appHeaders()).then((all) => {
    if (!all) return;
    for (const key of missed) if (Object.hasOwn(all, key)) found.add(key);
    dict = { ...all, ...dict };
    partial = false;
    applyI18n(document);
  });
  return whole;
}

export async function missingText() {
  if (whole) await whole;
  return [...found];
}

export async function initI18n(defaultLang, languages = null) {
  useLanguages(languages);
  const first = LANGUAGES[0] ? LANGUAGES[0].code : 'en';
  fallbackLang = supported(languages && languages.default) ? languages.default : supported(defaultLang) ? defaultLang : first;
  const asked = new URLSearchParams(location.search).get('lang');
  if (supported(asked) && asked !== cookieLang()) remember(asked);
  else if (onHttps() && !readCookie(HOST_COOKIE) && supported(plainLang())) remember(plainLang());
  const root = document.documentElement;
  const fromServer = root.hasAttribute('data-langs') ? root.getAttribute('lang') : null;
  lang = [asked, cookieLang(), fromServer, fallbackLang].find(supported) || first;
  ({ dict, partial } = await textFor(lang));
  root.lang = lang;
  hideOffLanguages();
  applyI18n(document);
}

export function setLang(code) {
  if (!supported(code)) return;
  remember(code);
  if (code === lang) return;
  const url = new URL(location.href);
  if (url.searchParams.has('lang')) {
    url.searchParams.delete('lang');
    location.replace(url.href);
  } else {
    location.reload();
  }
}

export function t(key, vars) {
  if (partial && !Object.hasOwn(dict, key) && typeof key === 'string' && KEY_LIKE.test(key) && !missed.has(key)) {
    missed.add(key);
    loadWhole();
  }
  let text = dict[key] ?? key;
  if (vars) text = text.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ''));
  return text.replace(PLURAL, (_, k, one, other) => (vars && Number(vars[k]) === 1 ? one : other));
}

export function hasText(key) {
  return Object.hasOwn(dict, key);
}

export function applyI18n(root) {
  root.querySelectorAll('[data-i18n]').forEach((el) => {
    const lines = el.dataset.i18nLines;
    el.textContent = t(el.dataset.i18n, lines === undefined ? undefined : { format: lineFormat(...lines.split(' ').filter(Boolean).map((key) => t(key))) });
  });
  root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder));
  });
  root.querySelectorAll('[data-i18n-label]').forEach((el) => {
    el.setAttribute('aria-label', t(el.dataset.i18nLabel));
  });
  root.querySelectorAll('[data-i18n-field]').forEach((el) => {
    const box = el.closest('[data-lang]');
    el.textContent = langLabel(t(el.dataset.i18nField), box ? box.dataset.lang : '', { need: el.dataset.need || '' });
  });
}

const filled = (text, code) => typeof text[code] === 'string' && text[code].trim() !== '';

export function pick(text) {
  if (text == null) return '';
  if (typeof text !== 'object') return String(text);
  if (filled(text, lang)) return text[lang];
  if (filled(text, fallbackLang)) return text[fallbackLang];
  const any = [...LANGUAGES.map((l) => l.code), ...Object.keys(text)].find((code) => filled(text, code));
  return any ? text[any] : '';
}

export function alternate(text) {
  if (!text || typeof text !== 'object' || LANGUAGES.length < 2) return '';
  const main = pick(text);
  const other = Object.entries(text).find(([code, value]) => code !== lang && supported(code) && value && value !== main);
  return other ? other[1] : '';
}

export function secondTitle(text) {
  if (lang === 'en' || !text || typeof text !== 'object' || LANGUAGES.length < 2) return null;
  const main = pick(text);
  const other = Object.entries(text).find(([code, value]) => code !== lang && supported(code) && value && value !== main);
  return other ? { text: other[1], lang: other[0] } : null;
}

export function formatDate(value, { lang: code = lang, withTime = false, month = 'long', year = true } = {}) {
  const d = value instanceof Date ? value : new Date(value);
  if (value == null || value === '' || Number.isNaN(d.getTime())) return '';
  const entry = LANGUAGES.find((l) => l.code === code) || BUILT_IN.find((l) => l.code === code) || { code, era: 'CE' };
  const calendar = entry.era === 'BE' ? 'buddhist' : 'gregory';
  const options = {
    day: 'numeric',
    month,
    ...(year ? { year: 'numeric' } : {}),
    ...(withTime ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : {}),
  };
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) options.timeZone = 'UTC';
  else if (siteZone) {
    options.timeZone = siteZone;
    if (withTime && !sameClock(d)) options.timeZoneName = 'short';
  }
  try {
    return new Intl.DateTimeFormat(`${entry.locale || LOCALES[code] || code}-u-ca-${calendar}`, options).format(d);
  } catch {
    return d.toISOString().slice(0, withTime ? 16 : 10).replace('T', ' ');
  }
}
