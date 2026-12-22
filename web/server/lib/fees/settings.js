'use strict';

const money = require('../money');
const L = require('./ledger');

const STAFF_CHANNELS = ['cash', 'bank_transfer', 'promptpay', 'cheque'];
const PP_KINDS = ['phone', 'tax_id', 'ewallet'];
const DEFAULTS = Object.freeze({
  currency: 'THB',
  institution: { taxId: '', address: '' },
  invoiceNumber: 'IV{YYYY}-{seq:6}',
  receiptNumber: 'RC{YYYY}-{seq:6}',
  receiptLang: 'th',
  dueDays: 30,
  hold: { registration: true, graceDays: 0 },
  channels: [...STAFF_CHANNELS],
  slips: true,
  promptPay: { enabled: false, kind: 'phone', id: '', name: '' },
  installments: { enabled: true, maxParts: 3, minPartSatang: 100000, lastDueDays: 180 },
  graduationItemId: null,
});
const KEYS = Object.keys(DEFAULTS);
const SUB = { institution: ['taxId', 'address'], hold: ['registration', 'graceDays'], promptPay: ['enabled', 'kind', 'id', 'name'], installments: ['enabled', 'maxParts', 'minPartSatang', 'lastDueDays'] };

const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => JSON.parse(JSON.stringify(v));
const intIn = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const cleanLine = (v, max) => (typeof v === 'string' ? Array.from(v.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, max + 1).join('') : null);

function thaiTaxId(id) {
  if (!/^\d{13}$/.test(id)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i += 1) sum += Number(id[i]) * (13 - i);
  return (11 - (sum % 11)) % 10 === Number(id[12]);
}

function readSettings(given, { langs = ['th', 'en'] } = {}) {
  const fields = {};
  if (!isPlain(given)) throw Object.assign(new Error('invalid_fields'), { fields: { settings: 'invalid' } });
  for (const k of Object.keys(given)) if (!KEYS.includes(k)) fields[k] = 'unknown_setting';
  for (const [k, subs] of Object.entries(SUB)) {
    if (given[k] === undefined) continue;
    if (!isPlain(given[k])) fields[k] = 'invalid';
    else for (const s of Object.keys(given[k])) if (!subs.includes(s)) fields[`${k}.${s}`] = 'unknown_setting';
  }
  const out = clone(DEFAULTS);
  const take = (k) => (given[k] === undefined ? undefined : given[k]);
  const sub = (k, s) => (isPlain(given[k]) && given[k][s] !== undefined ? given[k][s] : DEFAULTS[k][s]);
  if (take('currency') !== undefined) {
    if (!money.isCurrency(given.currency)) fields.currency = 'invalid';
    else out.currency = given.currency;
  }
  const taxId = sub('institution', 'taxId');
  if (typeof taxId !== 'string' || !/^[0-9A-Z-]{0,20}$/.test(taxId)) fields['institution.taxId'] = 'invalid';
  else out.institution.taxId = taxId;
  const address = cleanLine(sub('institution', 'address'), 300);
  if (address === null || Array.from(address).length > 300) fields['institution.address'] = 'invalid';
  else out.institution.address = address;
  for (const k of ['invoiceNumber', 'receiptNumber']) {
    if (given[k] === undefined) continue;
    if (!L.validFormat(given[k])) fields[k] = 'invalid';
    else out[k] = given[k];
  }
  if (given.receiptLang !== undefined) {
    if (!langs.includes(given.receiptLang)) fields.receiptLang = 'invalid';
    else out.receiptLang = given.receiptLang;
  } else if (!langs.includes(out.receiptLang)) out.receiptLang = langs[0] || 'en';
  if (given.dueDays !== undefined) {
    if (!intIn(given.dueDays, 1, 180)) fields.dueDays = 'invalid';
    else out.dueDays = given.dueDays;
  }
  const holdReg = sub('hold', 'registration');
  const grace = sub('hold', 'graceDays');
  if (typeof holdReg !== 'boolean') fields['hold.registration'] = 'invalid';
  else out.hold.registration = holdReg;
  if (!intIn(grace, 0, 90)) fields['hold.graceDays'] = 'invalid';
  else out.hold.graceDays = grace;
  if (given.channels !== undefined) {
    if (!Array.isArray(given.channels) || given.channels.length > STAFF_CHANNELS.length || given.channels.some((c) => !STAFF_CHANNELS.includes(c)) || new Set(given.channels).size !== given.channels.length) fields.channels = 'invalid';
    else out.channels = STAFF_CHANNELS.filter((c) => given.channels.includes(c));
  }
  if (given.slips !== undefined) {
    if (typeof given.slips !== 'boolean') fields.slips = 'invalid';
    else out.slips = given.slips;
  }
  const pp = { enabled: sub('promptPay', 'enabled'), kind: sub('promptPay', 'kind'), id: sub('promptPay', 'id'), name: sub('promptPay', 'name') };
  if (typeof pp.enabled !== 'boolean') fields['promptPay.enabled'] = 'invalid';
  if (!PP_KINDS.includes(pp.kind)) fields['promptPay.kind'] = 'invalid';
  if (typeof pp.id !== 'string' || pp.id.length > 20) fields['promptPay.id'] = 'invalid';
  const ppName = cleanLine(pp.name, 60);
  if (ppName === null || Array.from(ppName).length > 60) fields['promptPay.name'] = 'invalid';
  if (!fields['promptPay.enabled'] && !fields['promptPay.kind'] && !fields['promptPay.id'] && !fields['promptPay.name']) {
    if (pp.enabled) {
      if (out.currency !== 'THB') fields['promptPay.enabled'] = 'thb_only';
      if (pp.kind === 'phone' && !/^\+66\d{9}$/.test(pp.id)) fields['promptPay.id'] = 'invalid';
      if (pp.kind === 'tax_id' && !thaiTaxId(pp.id)) fields['promptPay.id'] = 'invalid';
      if (pp.kind === 'ewallet' && !/^\d{15}$/.test(pp.id)) fields['promptPay.id'] = 'invalid';
      if (!ppName) fields['promptPay.name'] = 'required';
    }
    out.promptPay = { enabled: pp.enabled, kind: pp.kind, id: pp.id, name: ppName };
  }
  const inst = { enabled: sub('installments', 'enabled'), maxParts: sub('installments', 'maxParts'), minPartSatang: sub('installments', 'minPartSatang'), lastDueDays: sub('installments', 'lastDueDays') };
  if (typeof inst.enabled !== 'boolean') fields['installments.enabled'] = 'invalid';
  if (!intIn(inst.maxParts, 2, 6)) fields['installments.maxParts'] = 'invalid';
  if (!money.isAmount(inst.minPartSatang) || inst.minPartSatang < 100) fields['installments.minPartSatang'] = 'invalid';
  if (!intIn(inst.lastDueDays, 30, 365)) fields['installments.lastDueDays'] = 'invalid';
  out.installments = inst;
  if (given.graduationItemId !== undefined) {
    if (given.graduationItemId !== null && (typeof given.graduationItemId !== 'string' || !/^fi_[A-Za-z0-9-]{8,60}$/.test(given.graduationItemId))) fields.graduationItemId = 'invalid';
    else out.graduationItemId = given.graduationItemId;
  }
  if (Object.keys(fields).length) throw Object.assign(new Error('invalid_fields'), { fields });
  return out;
}

module.exports = { DEFAULTS, STAFF_CHANNELS, readSettings, thaiTaxId };
