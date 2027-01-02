// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const { changeKept } = require('./kept-settings');

const KEY_BYTES = 32;
const SALT_BYTES = 16;
const CIPHERS = Object.freeze([
  Object.freeze({ id: 1, name: 'aes-256-gcm', nonce: 12, tag: 16 }),
  Object.freeze({ id: 2, name: 'chacha20-poly1305', nonce: 12, tag: 16 }),
]);
const MACS = Object.freeze([
  Object.freeze({ id: 1, name: 'hmac-sha256', hash: 'sha256' }),
  Object.freeze({ id: 2, name: 'hmac-sha512', hash: 'sha512' }),
]);
const KDFS = Object.freeze([
  Object.freeze({ id: 1, name: 'hkdf-sha256', typed: false }),
  Object.freeze({ id: 2, name: 'scrypt', typed: true, N: 32768, r: 8, p: 3 }),
]);
const SETTINGS = { cipher: ['SCX_SEAL_CIPHER', CIPHERS], mac: ['SCX_SEAL_MAC', MACS] };
const KEPT_KEYS = 64;

const byId = (list, id) => list.find((x) => x.id === id) || null;
const cipherById = (id) => byId(CIPHERS, id);
const macById = (id) => byId(MACS, id);
const kdfById = (id) => byId(KDFS, id);

function chosen(what, env = process.env) {
  const [name, list] = SETTINGS[what];
  const wanted = String(env[name] || '').trim().toLowerCase();
  const found = wanted ? list.find((x) => x.name === wanted) : list[0];
  if (!found) throw Object.assign(new Error(`${name} is not one of: ${list.map((x) => x.name).join(', ')}`), { code: 'seal_setting' });
  return found;
}

function encrypt(cipher, key, nonce, plain, aad = null) {
  const c = crypto.createCipheriv(cipher.name, key, nonce, { authTagLength: cipher.tag });
  if (aad) c.setAAD(aad, { plaintextLength: plain.length });
  const body = Buffer.concat([c.update(plain), c.final()]);
  return { body, tag: c.getAuthTag() };
}

function decrypt(cipher, key, nonce, body, tag, aad = null) {
  const d = crypto.createDecipheriv(cipher.name, key, nonce, { authTagLength: cipher.tag });
  if (aad) d.setAAD(aad, { plaintextLength: body.length });
  d.setAuthTag(tag);
  return Buffer.concat([d.update(body), d.final()]);
}

const hkdf = (key, salt, info) => Buffer.from(crypto.hkdfSync('sha256', key, salt, info, KEY_BYTES));

function keyOf(raw) {
  if (!raw) return null;
  if (Buffer.isBuffer(raw)) return { strong: true, bytes: raw, text: '' };
  if (typeof raw === 'object') return raw;
  const text = String(raw);
  const bytes = Buffer.from(text, 'base64url');
  return bytes.length === KEY_BYTES ? { strong: true, bytes, text } : { strong: false, bytes: crypto.hash('sha256', text, 'buffer'), text };
}

const isTyped = (raw) => Boolean(raw) && !keyOf(raw).strong;
const nameOfText = (text) => crypto.hash('sha256', text, 'base64url');

const slowKeys = new Map();
function slowKey(text, salt) {
  const name = `${nameOfText(text)}.${salt.toString('base64url')}`;
  let key = slowKeys.get(name);
  if (key) return key;
  const { N, r, p } = kdfById(2);
  key = crypto.scryptSync(text, salt, KEY_BYTES, { N, r, p, maxmem: 128 * N * r + 1024 * 1024 });
  if (slowKeys.size >= KEPT_KEYS) slowKeys.delete(slowKeys.keys().next().value);
  slowKeys.set(name, key);
  return key;
}

const salts = new Map();
function saltOf(text) {
  const name = nameOfText(text);
  if (!salts.has(name)) salts.set(name, crypto.randomBytes(SALT_BYTES));
  return salts.get(name);
}

const saltFrom = (text) => {
  const salt = typeof text === 'string' ? Buffer.from(text, 'base64url') : null;
  return salt && salt.length === SALT_BYTES ? salt : null;
};

function keepSalts(settings, names) {
  const typed = names.flatMap((name) => [name, `${name}_PREVIOUS`].map((from) => [name, settings.secret(from) || ''])).filter(([, raw]) => isTyped(raw));
  if (!typed.length) return;
  const kept = changeKept(settings, 'keySalts', (before) => {
    const missing = typed.filter(([name]) => !saltFrom(before[name]));
    if (!missing.length) return before;
    const next = { ...before };
    for (const [name, raw] of missing) if (!saltFrom(next[name])) next[name] = saltOf(raw).toString('base64url');
    return next;
  });
  if (kept) for (const [name, raw] of typed) salts.set(nameOfText(raw), saltFrom(kept[name]));
}

const LABELLED = /^m(\d{1,3})\.([\w-]{22}|)\.([\w-]{40,100})$/;

function sameBytes(a, b) {
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const hmac = (hash, key, text) => crypto.createHmac(hash, key).update(text).digest();

function makeMac(raw, text, { plainKey = null, encoding = 'base64url' } = {}) {
  const key = keyOf(raw);
  if (!key) return '';
  const mac = chosen('mac');
  if (key.strong && mac.id === 1) return hmac('sha256', plainKey || key.bytes, text).toString(encoding);
  const salt = key.strong ? null : saltOf(key.text);
  const own = salt ? slowKey(key.text, salt) : plainKey || key.bytes;
  return `m${mac.id}.${salt ? salt.toString('base64url') : ''}.${hmac(mac.hash, own, text).toString('base64url')}`;
}

function macFits(raw, text, stored, { plainKey = null, encoding = 'base64url' } = {}) {
  const key = keyOf(raw);
  if (!key || typeof stored !== 'string' || !stored) return false;
  const m = LABELLED.exec(stored);
  if (!m) return sameBytes(Buffer.from(hmac('sha256', plainKey || key.bytes, text).toString(encoding)), Buffer.from(stored));
  const mac = macById(Number(m[1]));
  if (!mac || Boolean(m[2]) === key.strong) return false;
  const own = m[2] ? slowKey(key.text, Buffer.from(m[2], 'base64url')) : plainKey || key.bytes;
  return sameBytes(hmac(mac.hash, own, text), Buffer.from(m[3], 'base64url'));
}

const isLabelledMac = (stored) => typeof stored === 'string' && LABELLED.test(stored);

module.exports = {
  KEY_BYTES, SALT_BYTES, CIPHERS, MACS, KDFS, SETTINGS, cipherById, kdfById, chosen, encrypt, decrypt, hkdf, keyOf, isTyped, slowKey, saltOf, keepSalts, makeMac, macFits, isLabelledMac,
};
