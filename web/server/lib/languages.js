'use strict';

const { parseCookies, serializeCookie, appendCookie, hostCookieName, readHostCookie } = require('./http');

const LANGUAGES = [
  { code: 'en', name: { en: 'English', th: 'อังกฤษ' }, native: 'English', short: 'EN', era: 'CE', locale: 'en-GB', og: 'en_US' },
  { code: 'th', name: { en: 'Thai', th: 'ไทย' }, native: 'ไทย', short: 'TH', era: 'BE', locale: 'th-TH', og: 'th_TH' },
];

const CODES = LANGUAGES.map((l) => l.code);
const FRESH_DEFAULT = 'en';
const LOCKED_KEYS = ['SCX_FILES_KEY', 'SCX_2FA_KEY', 'SCX_SIGNING_KEY', 'SCX_AUDIT_KEY', 'SCX_RECORDS_KEY'];

const known = (code) => typeof code === 'string' && CODES.includes(code);
const byCode = (code) => LANGUAGES.find((l) => l.code === code) || null;
const copy = (l) => ({ ...l, name: { ...l.name } });

function list() {
  return LANGUAGES.map(copy);
}

function codes() {
  return [...CODES];
}

function sourceOf(settings) {
  if (!settings) return {};
  if (typeof settings.get === 'function') return settings.get() || {};
  return settings;
}

function normalize(value) {
  const v = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const asked = Array.isArray(v.enabled) ? v.enabled.filter(known) : CODES;
  const enabled = CODES.filter((c) => asked.includes(c));
  const on = enabled.length ? enabled : [...CODES];
  const def = known(v.default) && on.includes(v.default) ? v.default : on.includes(FRESH_DEFAULT) ? FRESH_DEFAULT : on[0];
  return { enabled: on, default: def };
}

const stateOf = (settings) => normalize(sourceOf(settings).languages);

function enabled(settings) {
  return stateOf(settings).enabled;
}

function defaultLang(settings) {
  return stateOf(settings).default;
}

function askedOr(code, settings) {
  return known(code) ? code : defaultLang(settings);
}

function isEnabled(code, settings) {
  return known(code) && stateOf(settings).enabled.includes(code);
}

const COOKIE = 'scx_lang';
const COOKIE_AGE = 365 * 24 * 3600;

const savedChoice = (cookies, options = {}) => readHostCookie(cookies, COOKIE, { ...options, valid: known });

function cookieOf(header) {
  return savedChoice(parseCookies(String(header || ''))).value;
}

const readable = (cookie) => cookie.replace('; HttpOnly', '');

function rememberChoice(res, code, secure) {
  appendCookie(res, readable(serializeCookie(hostCookieName(COOKIE, secure), code, { maxAge: COOKIE_AGE, secure })));
  if (secure) appendCookie(res, readable(serializeCookie(COOKIE, '', { maxAge: 0, secure })));
}

function carryChoice(req, res, secure) {
  if (!secure || !String(req.headers.cookie || '').includes(COOKIE)) return;
  const { value, plain } = savedChoice(parseCookies(req.headers.cookie), { secure });
  if (plain) rememberChoice(res, value, secure);
}

function deviceCodes(header) {
  return String(header || '').split(',').map((part) => {
    const [tag, ...params] = part.trim().toLowerCase().split(';');
    const q = params.map((p) => /^\s*q=([\d.]+)\s*$/.exec(p)).find(Boolean);
    return { code: tag.split('-')[0], q: q ? Number(q[1]) : 1 };
  }).filter((x) => known(x.code) && x.q > 0).sort((a, b) => b.q - a.q).map((x) => x.code);
}

function choose({ query = null, cookie = '', user = null, device = '' } = {}, settings) {
  const { enabled: on, default: def } = stateOf(settings);
  if (on.includes(query)) return { lang: query, fromQuery: true };
  if (on.includes(cookie)) return { lang: cookie, fromQuery: false };
  if (user && on.includes(user.lang)) return { lang: user.lang, fromQuery: false };
  return { lang: deviceCodes(device).find((code) => on.includes(code)) || def, fromQuery: false };
}

function negotiate(req, settings, user = null) {
  let query = null;
  try {
    query = new URL((req && req.url) || '/', 'http://localhost').searchParams.get('lang');
  } catch {
    query = null;
  }
  return choose({ query, cookie: cookieOf(req && req.headers && req.headers.cookie), user }, settings).lang;
}

function forUser(user, settings) {
  return choose({ user }, settings).lang;
}

function pick(value, lang, settings) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value !== 'object') return String(value);
  const filled = (code) => typeof value[code] === 'string' && value[code].trim() !== '';
  if (filled(lang)) return value[lang];
  const def = settings ? defaultLang(settings) : FRESH_DEFAULT;
  if (filled(def)) return value[def];
  const any = [...CODES, ...Object.keys(value)].find(filled);
  return any ? value[any] : '';
}

function formatDate(value, { lang = FRESH_DEFAULT, withTime = false, timeZone, month = 'long' } = {}) {
  const d = value instanceof Date ? value : new Date(value);
  if (value == null || value === '' || Number.isNaN(d.getTime())) return '';
  const l = byCode(lang) || byCode(FRESH_DEFAULT);
  const calendar = l.era === 'BE' ? 'buddhist' : 'gregory';
  const options = { day: 'numeric', month, year: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : {}), ...(timeZone ? { timeZone } : {}) };
  return new Intl.DateTimeFormat(`${l.locale}-u-ca-${calendar}`, options).format(d);
}

const printedTime = (value, lang, timeZone) => `${formatDate(value, { lang, timeZone, withTime: true })}${lang === 'th' ? ' น.' : ''}`;

function yearOf(year, lang) {
  const l = byCode(lang);
  return Number(year) + (l && l.era === 'BE' ? 543 : 0);
}

function requiredLang(settings) {
  if (!settings || isEnabled('en', settings)) return 'en';
  return defaultLang(settings);
}

function textMissing(value, settings) {
  const code = requiredLang(settings);
  return !(value && typeof value === 'object' && typeof value[code] === 'string' && value[code].trim() !== '');
}

function nameMissing(name, settings) {
  return textMissing(name, settings);
}

class LanguageError extends Error {
  constructor(code, field) {
    super(code);
    this.code = code;
    this.field = field;
  }
}

function plan(input, settings) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new LanguageError('invalid_fields', 'enabled');
  const { enabled: asked, default: def } = input;
  if (!Array.isArray(asked) || asked.length > CODES.length * 2 || !asked.every(known)) throw new LanguageError('invalid_fields', 'enabled');
  const on = CODES.filter((c) => asked.includes(c));
  if (!on.length) throw new LanguageError('languages_none', 'enabled');
  if (!known(def)) throw new LanguageError('invalid_fields', 'default');
  if (!on.includes(def)) throw new LanguageError('default_not_enabled', 'default');
  const before = stateOf(settings);
  const next = { enabled: on, default: def };
  return {
    before,
    next,
    turnedOn: on.filter((c) => !before.enabled.includes(c)),
    turnedOff: before.enabled.filter((c) => !on.includes(c)),
    defaultChanged: before.default !== def,
    changed: before.default !== def || before.enabled.join() !== on.join(),
  };
}

function save(settings, input) {
  const p = plan(input, settings);
  if (!settings || typeof settings.saveOverrides !== 'function') throw new LanguageError('not_available');
  if (p.changed) settings.saveOverrides({ ...settings.getOverrides(), languages: p.next });
  return p;
}

function hasEarlierStart(envState) {
  const values = (envState && envState.fileValues) || {};
  return LOCKED_KEYS.some((k) => typeof values[k] === 'string' && values[k] !== '');
}

function start(settings, { envState = null, oldDefault = '' } = {}) {
  if (!settings || typeof settings.getOverrides !== 'function' || typeof settings.saveOverrides !== 'function') return null;
  const overrides = settings.getOverrides();
  const isSet = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  if (isSet(overrides.languages) || isSet((settings.get() || {}).languages)) return null;
  const existing = Object.keys(overrides).length > 0 || hasEarlierStart(envState);
  const def = existing && known(oldDefault) ? oldDefault : FRESH_DEFAULT;
  const value = { enabled: [...CODES], default: def };
  settings.saveOverrides({ ...overrides, languages: value });
  return { existing, ...value };
}

function publicState(settings) {
  const s = stateOf(settings);
  return {
    enabled: [...s.enabled],
    default: s.default,
    list: LANGUAGES.filter((l) => s.enabled.includes(l.code)).map((l) => ({ code: l.code, native: l.native, short: l.short, era: l.era, locale: l.locale })),
  };
}

function adminState(settings) {
  const s = stateOf(settings);
  return {
    enabled: [...s.enabled],
    default: s.default,
    languages: LANGUAGES.map((l) => ({ code: l.code, name: { ...l.name }, native: l.native, short: l.short, era: l.era })),
  };
}

module.exports = {
  LANGUAGES, CODES, list, codes, byCode, known, normalize, enabled, defaultLang, askedOr, isEnabled, choose, negotiate, cookieOf, savedChoice, rememberChoice, carryChoice, forUser, pick,
  formatDate, printedTime, yearOf, requiredLang, textMissing, nameMissing, plan, save, start, publicState, adminState, LanguageError,
};
