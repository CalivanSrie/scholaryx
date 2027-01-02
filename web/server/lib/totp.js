'use strict';

/**
 * Time-based one-time codes (RFC 6238, the 6-digit codes of Google/Microsoft Authenticator).
 * SHA-1, 30-second steps, 6 digits: what every authenticator app understands.
 * A code is accepted for the step before, the current one and the one after (clock drift),
 * and never twice: the step it matched is remembered and older steps are refused.
 */

const crypto = require('node:crypto');
const hashTurns = require('./hash-turns');
const { isStrict } = require('./strict-mode');

const STEP_SECONDS = 30;
const DIGITS = 6;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(text) {
  const clean = String(text).toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('bad base32');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

const HASHES = { SHA1: 'sha1', SHA256: 'sha256' };
const newAlgorithm = () => (isStrict() ? 'SHA256' : 'SHA1');

/** A new random secret (160 bits; 256 bits for SHA-256), as base32 for the authenticator app. */
const newSecret = (algorithm = 'SHA1') => base32Encode(crypto.randomBytes(algorithm === 'SHA256' ? 32 : 20));

function hotp(secretB32, counter, digits = DIGITS, algorithm = 'SHA1') {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = crypto.createHmac(HASHES[algorithm] || 'sha1', base32Decode(secretB32)).update(msg).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

const stepAt = (ms = Date.now()) => Math.floor(ms / 1000 / STEP_SECONDS);
const codeAt = (secretB32, ms = Date.now(), algorithm = 'SHA1') => hotp(secretB32, stepAt(ms), DIGITS, algorithm);

/**
 * Checks a 6-digit code. Returns the matched step (remember it as lastStep), or null.
 * @param {number} lastStep the step of the last code accepted for this account (0 if none)
 */
function verify(secretB32, code, { lastStep = 0, now = Date.now(), algorithm = 'SHA1' } = {}) {
  const given = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(given)) return null;
  const current = stepAt(now);
  for (const step of isStrict() ? [current] : [current - 1, current, current + 1]) {
    if (step <= lastStep) continue; // the same code (or an older one) can never be used again
    const expected = hotp(secretB32, step, DIGITS, algorithm);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(given))) return step;
  }
  return null;
}

/** otpauth:// link the authenticator app reads (also shown as a QR code). */
function otpauthUrl({ secret, account, issuer, algorithm = 'SHA1' }) {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const params = new URLSearchParams({ secret, issuer, algorithm, digits: String(DIGITS), period: String(STEP_SECONDS) });
  return `otpauth://totp/${label}?${params}`;
}

function backupCodes(count = 10) {
  const codes = backupCodeTexts(count);
  return { codes, hashes: codes.map(hashBackupCode) };
}

function backupCodeTexts(count = 10) {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const limit = 256 - (256 % chars.length);
  const length = isStrict() ? 28 : 8;
  const codes = [];
  while (codes.length < count) {
    let raw = '';
    while (raw.length < length) {
      for (const b of crypto.randomBytes(32)) {
        if (b < limit && raw.length < length) raw += chars[b % chars.length];
      }
    }
    const code = raw.match(/.{4}/g).join('-');
    if (!codes.includes(code)) codes.push(code);
  }
  return codes;
}

const cleanBackupCode = (code) => String(code).toLowerCase().replace(/[\s-]/g, '');
const hashBackupCode = (code) => crypto.hash('sha256', cleanBackupCode(code), 'base64url');

const BACKUP_COST = '32768:8:3';
const SALTED = /^scrypt\$(\d{4,7}(?::\d{1,2}:\d{1,2})?)\$([\w-]{16,64})\$([\w-]{43,})(?:\$(sha256|scrypt:(\d{4,7}):([\w-]{16,64})))?$/;
const PLAIN_HASH = /^[\w-]{43}$/;

function costOf(text) {
  const [N, r = 8, p = 1] = String(text).split(':').map(Number);
  if (N < 1024 || N > 1048576 || (N & (N - 1)) !== 0 || r < 1 || r > 32 || p < 1 || p > 64 || 128 * N * r > 256 * 1024 * 1024) return null;
  return { N, r, p };
}

async function scryptOf(text, salt, cost, options) {
  const { N, r, p } = costOf(cost);
  return (await hashTurns.scrypt(text, salt, 32, { N, r, p, maxmem: 128 * N * r + 1024 * 1024 }, options)).toString('base64url');
}

const newSalt = () => crypto.randomBytes(16).toString('base64url');

async function newBackupCodes(count = 10) {
  const codes = backupCodeTexts(count);
  const salt = newSalt();
  const hashes = [];
  for (const code of codes) hashes.push(`scrypt$${BACKUP_COST}$${salt}$${await scryptOf(cleanBackupCode(code), salt, BACKUP_COST, { patient: true })}`);
  return { codes, hashes };
}

function weakBackupHash(stored) {
  if (typeof stored !== 'string') return null;
  const m = SALTED.exec(stored);
  if (!m) return PLAIN_HASH.test(stored) ? { inner: 'sha256', hash: stored } : null;
  const cost = costOf(m[1]);
  const want = costOf(BACKUP_COST);
  if (m[4] || !cost || cost.r !== 8 || cost.p !== 1 || cost.N * cost.r * cost.p >= want.N * want.r * want.p) return null;
  return { inner: `scrypt:${cost.N}:${m[2]}`, hash: m[3] };
}

const hasWeakBackupHash = (stored) => Array.isArray(stored) && stored.some((h) => weakBackupHash(h) !== null);

async function strongerBackupHashes(stored) {
  const salt = newSalt();
  const out = [];
  for (const h of stored) {
    const weak = weakBackupHash(h);
    out.push(weak ? `scrypt$${BACKUP_COST}$${salt}$${await scryptOf(weak.hash, salt, BACKUP_COST, { patient: true })}$${weak.inner}` : h);
  }
  return out;
}

const sameText = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

async function matchBackupCode(code, stored) {
  const list = Array.isArray(stored) ? stored.filter((h) => typeof h === 'string') : [];
  const clean = cleanBackupCode(code);
  if (!list.length || clean.length < 8 || clean.length > 64) return null;
  let found = null;
  const plain = hashBackupCode(clean);
  for (const h of list) if (!SALTED.test(h) && sameText(h, plain) && !found) found = h;
  const done = new Map();
  const slow = async (text, salt, cost) => {
    const key = `${cost}$${salt}$${text}`;
    if (!done.has(key)) done.set(key, await scryptOf(text, salt, cost));
    return done.get(key);
  };
  for (const h of list) {
    const m = SALTED.exec(h);
    if (!m || !costOf(m[1]) || (m[5] && !costOf(m[5]))) continue;
    const given = m[5] ? await slow(clean, m[6], m[5]) : m[4] ? plain : clean;
    if (sameText(m[3], await slow(given, m[2], m[1])) && !found) found = h;
  }
  return found;
}

module.exports = { HASHES, newAlgorithm,newSecret, verify, codeAt, hotp, otpauthUrl, backupCodes, newBackupCodes, matchBackupCode, hashBackupCode, hasWeakBackupHash, strongerBackupHashes, base32Encode, base32Decode, stepAt };
