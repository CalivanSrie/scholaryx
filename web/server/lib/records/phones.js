'use strict';

const TABLE = [
  ['TH', '66', 8, 9], ['LA', '856', 8, 10], ['MM', '95', 7, 10], ['KH', '855', 8, 9], ['VN', '84', 9, 10], ['MY', '60', 7, 10],
  ['SG', '65', 8, 8], ['ID', '62', 8, 12], ['PH', '63', 10, 10], ['CN', '86', 11, 11], ['HK', '852', 8, 8], ['TW', '886', 9, 9],
  ['JP', '81', 9, 10], ['KR', '82', 9, 10], ['IN', '91', 10, 10], ['PK', '92', 10, 10], ['BD', '880', 10, 10], ['LK', '94', 9, 9],
  ['NP', '977', 10, 10], ['AU', '61', 9, 9], ['NZ', '64', 8, 10], ['GB', '44', 10, 10], ['IE', '353', 9, 9], ['DE', '49', 10, 11],
  ['FR', '33', 9, 9], ['IT', '39', 9, 11], ['ES', '34', 9, 9], ['NL', '31', 9, 9], ['CH', '41', 9, 9], ['SE', '46', 7, 10],
  ['RU', '7', 10, 10], ['US', '1', 10, 10], ['MX', '52', 10, 10], ['BR', '55', 10, 11], ['AE', '971', 8, 9], ['SA', '966', 9, 9],
  ['TR', '90', 10, 10], ['EG', '20', 9, 10], ['ZA', '27', 9, 9], ['NG', '234', 8, 10],
].map(([key, dial, min, max]) => Object.freeze({ key, dial, min, max }));

const BY_DIAL = [...TABLE].sort((a, b) => b.dial.length - a.dial.length);
const DEFAULT_COUNTRY = 'TH';
const GENERIC = /^[1-9]\d{6,14}$/;

const countryOf = (digits) => BY_DIAL.find((c) => digits.startsWith(c.dial)) || null;

function fromDigits(digits) {
  const country = countryOf(digits);
  if (!country) return GENERIC.test(digits) ? `+${digits}` : null;
  let national = digits.slice(country.dial.length);
  if (country.key === 'TH' && /^0\d{8,9}$/.test(national)) national = national.slice(1);
  if (national.length < country.min || national.length > country.max) return null;
  return `+${country.dial}${national}`;
}

function parse(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return null;
  const digits = text.replace(/[\s().-]/g, '');
  if (/^0\d{8,9}$/.test(digits)) return fromDigits(`66${digits.slice(1)}`);
  if (/^\+\d+$/.test(digits)) return fromDigits(digits.slice(1));
  return null;
}

function defaultCountry(settings) {
  const saved = settings && typeof settings.get === 'function' ? (settings.get() || {}).country : null;
  return typeof saved === 'string' && TABLE.some((c) => c.key === saved.toUpperCase()) ? saved.toUpperCase() : DEFAULT_COUNTRY;
}

function view() {
  const en = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'code' });
  const th = new Intl.DisplayNames(['th'], { type: 'region', fallback: 'code' });
  return TABLE.map((c) => ({ key: c.key, dial: c.dial, min: c.min, max: c.max, name: { en: en.of(c.key), th: th.of(c.key) } }));
}

module.exports = { TABLE, DEFAULT_COUNTRY, parse, defaultCountry, view };
