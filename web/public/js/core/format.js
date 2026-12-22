import { getLang, formatDate as formatLangDate, enabledLanguages } from './i18n.js';

const locale = () => (enabledLanguages().find((l) => l.code === getLang()) || {}).locale || (getLang() === 'th' ? 'th-TH' : 'en-GB');

export function formatDate(iso) {
  return formatLangDate(iso, { month: 'short' });
}

export function formatDateTime(iso) {
  return formatLangDate(iso, { month: 'short', year: false, withTime: true });
}

export function formatNumber(n, options = {}) {
  return new Intl.NumberFormat(locale(), options).format(Number(n) || 0);
}

/** First visible letter of a name, skipping Thai leading vowels. */
export function initial(name) {
  const chars = [...String(name || '').trim()];
  const first = chars.find((c) => !/[เแโใไ\s]/.test(c));
  return (first || '?').toUpperCase();
}

export function firstName(name) {
  return String(name || '').trim().split(/\s+/)[0] || '';
}
