'use strict';

const EMAIL = /^[^\s@<>"']{1,64}@[^\s@<>"']{1,190}\.[^\s@<>"'.]{2,63}$/;
const PHONE = /^\+[1-9]\d{6,14}$/;
const COUNTRY = /^[A-Z]{2}$/;
const DAYS = [15, 90];

const ch = (code) => String.fromCharCode(code);
const span = (a, b) => `${ch(a)}-${ch(b)}`;
const HIDDEN = `${ch(0x200e)}${ch(0x200f)}${ch(0x2028)}${ch(0x2029)}${span(0x202a, 0x202e)}${span(0x2066, 0x2069)}`;
const CONTROL = new RegExp(`[${span(0x00, 0x1f)}${span(0x7f, 0x9f)}${HIDDEN}]`, 'g');
const LONG_CONTROL = new RegExp(`[${span(0x00, 0x09)}${span(0x0b, 0x1f)}${span(0x7f, 0x9f)}${HIDDEN}]`, 'g');

const DEFAULTS = Object.freeze({
  controller: Object.freeze({ name: Object.freeze({ en: '', th: '' }), email: '', phone: '', address: Object.freeze({ country: '', lines: Object.freeze([]) }) }),
  dpo: Object.freeze({ name: '', email: '' }),
  requestDays: 30,
});

const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const text = (v, max) => (typeof v === 'string' ? Array.from(v.normalize('NFC').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim()).slice(0, max).join('') : null);

function fresh() {
  return { controller: { name: { en: '', th: '' }, email: '', phone: '', address: { country: '', lines: [] } }, dpo: { name: '', email: '' }, requestDays: 30 };
}

function readSettings(given) {
  const fields = {};
  const out = fresh();
  const only = (obj, allowed, prefix) => {
    for (const k of Object.keys(obj)) if (!allowed.includes(k)) fields[`${prefix}${k}`] = 'unknown_field';
  };
  const str = (v, max, path) => {
    if (v === undefined || v === null) return '';
    const s = text(v, max + 1);
    if (s === null || Array.from(s).length > max) {
      fields[path] = 'invalid';
      return '';
    }
    return s;
  };
  const email = (v, path) => {
    const s = str(v, 254, path);
    if (s && !EMAIL.test(s)) fields[path] = 'invalid';
    return s.toLowerCase();
  };
  if (!isPlain(given)) {
    const err = new Error('invalid_fields');
    err.fields = { settings: 'invalid' };
    throw err;
  }
  only(given, ['controller', 'dpo', 'requestDays'], '');
  if (given.controller !== undefined) {
    const c = given.controller;
    if (!isPlain(c)) fields.controller = 'invalid';
    else {
      only(c, ['name', 'email', 'phone', 'address'], 'controller.');
      if (c.name !== undefined) {
        if (!isPlain(c.name)) fields['controller.name'] = 'invalid';
        else {
          only(c.name, ['en', 'th'], 'controller.name.');
          out.controller.name = { en: str(c.name.en, 160, 'controller.name.en'), th: str(c.name.th, 160, 'controller.name.th') };
        }
      }
      out.controller.email = email(c.email, 'controller.email');
      const phone = str(c.phone, 16, 'controller.phone').replace(/\s+/g, '');
      if (phone && !PHONE.test(phone)) fields['controller.phone'] = 'invalid';
      out.controller.phone = phone;
      if (c.address !== undefined) {
        if (!isPlain(c.address)) fields['controller.address'] = 'invalid';
        else {
          only(c.address, ['country', 'lines'], 'controller.address.');
          const country = str(c.address.country, 2, 'controller.address.country').toUpperCase();
          if (country && !COUNTRY.test(country)) fields['controller.address.country'] = 'invalid';
          const lines = c.address.lines === undefined || c.address.lines === null ? [] : c.address.lines;
          if (!Array.isArray(lines) || lines.length > 6) fields['controller.address.lines'] = 'invalid';
          else out.controller.address.lines = lines.map((l, i) => str(l, 120, `controller.address.lines.${i}`)).filter(Boolean);
          if (out.controller.address.lines.length && !country) fields['controller.address.country'] = 'required';
          out.controller.address.country = country;
        }
      }
    }
  }
  if (given.dpo !== undefined) {
    const d = given.dpo;
    if (!isPlain(d)) fields.dpo = 'invalid';
    else {
      only(d, ['name', 'email'], 'dpo.');
      out.dpo = { name: str(d.name, 160, 'dpo.name'), email: email(d.email, 'dpo.email') };
    }
  }
  if (given.requestDays !== undefined) {
    const n = typeof given.requestDays === 'number' || typeof given.requestDays === 'string' ? Number(given.requestDays) : NaN;
    if (!Number.isInteger(n) || n < DAYS[0] || n > DAYS[1]) fields.requestDays = 'out_of_range';
    else out.requestDays = n;
  }
  if (Object.keys(fields).length) {
    const err = new Error('invalid_fields');
    err.fields = fields;
    throw err;
  }
  return out;
}

module.exports = { DEFAULTS, readSettings, fresh, EMAIL, PHONE, DAYS, CONTROL, LONG_CONTROL };
