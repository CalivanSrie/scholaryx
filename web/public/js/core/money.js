export const MAX = 99999999999;
const PLAIN = /^\d{1,9}(\.\d{1,2})?$/;
const GROUPED = /^\d{1,3}(,\d{3})+(\.\d+)?$/;
const SPACED = /^\d{1,3}( \d{3})+(\.\d+)?$/;
const SPACES = /[\u00a0\u2007\u2009\u202f]/g;
const TEXT_MAX = 40;
export const CURRENCIES = Object.freeze(['THB', 'USD', 'EUR', 'GBP', 'SGD', 'MYR', 'CNY', 'AUD', 'HKD', 'PHP', 'INR', 'IDR']);

export const isAmount = (n) => Number.isSafeInteger(n) && n >= 0 && n <= MAX;
export const isSigned = (n) => Number.isSafeInteger(n) && n !== 0 && n <= MAX && n >= -MAX;
export const isCurrency = (code) => typeof code === 'string' && CURRENCIES.includes(code);

export function parse(text) {
  if (typeof text !== 'string' || text.length > TEXT_MAX) return null;
  let s = text.replace(SPACES, ' ').trim();
  if (s.includes(',')) {
    if (!GROUPED.test(s)) return null;
    s = s.split(',').join('');
  } else if (s.includes(' ')) {
    if (!SPACED.test(s)) return null;
    s = s.split(' ').join('');
  }
  if (!PLAIN.test(s)) return null;
  const [whole, part = ''] = s.split('.');
  const satang = parseInt(whole, 10) * 100 + parseInt(`${part}00`.slice(0, 2), 10);
  return isAmount(satang) ? satang : null;
}

export function plain(satang) {
  if (!Number.isSafeInteger(satang) || satang > MAX || satang < -MAX) throw new RangeError('money: not an amount in satang');
  const digits = String(satang < 0 ? -satang : satang).padStart(3, '0');
  return `${satang < 0 ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

const OPTIONS = (currency) => ({ style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2 });

function numberFormat(lang, currency) {
  try {
    return new Intl.NumberFormat(lang, OPTIONS(currency));
  } catch (err) {
    if (!(err instanceof RangeError)) throw err;
    return new Intl.NumberFormat('en', OPTIONS(currency));
  }
}

export function format(satang, currency, lang = 'en') {
  if (!isCurrency(currency)) throw new RangeError('money: unknown currency');
  return numberFormat(typeof lang === 'string' && lang ? lang : 'en', currency).format(plain(satang));
}

export function sum(list) {
  if (!Array.isArray(list)) throw new RangeError('money: sum needs a list');
  let total = 0;
  for (const n of list) {
    if (!Number.isSafeInteger(n)) throw new RangeError('money: not an amount in satang');
    total += n;
    if (!Number.isSafeInteger(total)) throw new RangeError('money: total out of range');
  }
  return total;
}

