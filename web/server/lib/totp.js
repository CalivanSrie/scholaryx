'use strict';

/**
 * Time-based one-time codes (RFC 6238, the 6-digit codes of Google/Microsoft Authenticator).
 * SHA-1, 30-second steps, 6 digits: what every authenticator app understands.
 * A code is accepted for the step before, the current one and the one after (clock drift),
 * and never twice: the step it matched is remembered and older steps are refused.
 */

const crypto = require('node:crypto');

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

/** A new random secret (160 bits), as base32 for the authenticator app. */
const newSecret = () => base32Encode(crypto.randomBytes(20));

function hotp(secretB32, counter, digits = DIGITS) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = crypto.createHmac('sha1', base32Decode(secretB32)).update(msg).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

const stepAt = (ms = Date.now()) => Math.floor(ms / 1000 / STEP_SECONDS);
const codeAt = (secretB32, ms = Date.now()) => hotp(secretB32, stepAt(ms));

/**
 * Checks a 6-digit code. Returns the matched step (remember it as lastStep), or null.
 * @param {number} lastStep the step of the last code accepted for this account (0 if none)
 */
function verify(secretB32, code, { lastStep = 0, now = Date.now() } = {}) {
  const given = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(given)) return null;
  const current = stepAt(now);
  for (const step of [current - 1, current, current + 1]) {
    if (step <= lastStep) continue; // the same code (or an older one) can never be used again
    const expected = hotp(secretB32, step);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(given))) return step;
  }
  return null;
}

/** otpauth:// link the authenticator app reads (also shown as a QR code). */
function otpauthUrl({ secret, account, issuer }) {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const params = new URLSearchParams({ secret, issuer, algorithm: 'SHA1', digits: String(DIGITS), period: String(STEP_SECONDS) });
  return `otpauth://totp/${label}?${params}`;
}

function backupCodes(count = 10) {
  const codes = backupCodeTexts(count);
  return { codes, hashes: codes.map(hashBackupCode) };
}

function backupCodeTexts(count = 10) {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const limit = 256 - (256 % chars.length);
  const codes = [];
  while (codes.length < count) {
    let raw = '';
    while (raw.length < 8) {
      for (const b of crypto.randomBytes(16)) {
        if (b < limit && raw.length < 8) raw += chars[b % chars.length];
      }
    }
    const code = `${raw.slice(0, 4)}-${raw.slice(4)}`;
    if (!codes.includes(code)) codes.push(code);
  }
  return codes;
}

const cleanBackupCode = (code) => String(code).toLowerCase().replace(/[\s-]/g, '');
const hashBackupCode = (code) => crypto.hash('sha256', cleanBackupCode(code), 'base64url');

const BACKUP_COST = 16384;
const SALTED = /^scrypt\$(\d{4,7})\$([\w-]{16,64})\$([\w-]{43,})$/;

function scryptOf(text, salt, cost) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(text, salt, 32, { N: cost, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key.toString('base64url'))));
  });
}

async function newBackupCodes(count = 10) {
  const codes = backupCodeTexts(count);
  const salt = crypto.randomBytes(16).toString('base64url');
  const hashes = [];
  for (const code of codes) hashes.push(`scrypt$${BACKUP_COST}$${salt}$${await scryptOf(cleanBackupCode(code), salt, BACKUP_COST)}`);
  return { codes, hashes };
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
  for (const h of list) {
    const m = SALTED.exec(h);
    if (!m) continue;
    const cost = Number(m[1]);
    if (cost < 1024 || cost > 1048576 || (cost & (cost - 1)) !== 0) continue;
    const key = `${cost}$${m[2]}`;
    if (!done.has(key)) done.set(key, await scryptOf(clean, m[2], cost));
    if (sameText(m[3], done.get(key)) && !found) found = h;
  }
  return found;
}

module.exports = { newSecret, verify, codeAt, hotp, otpauthUrl, backupCodes, newBackupCodes, matchBackupCode, hashBackupCode, base32Encode, base32Decode, stepAt };
