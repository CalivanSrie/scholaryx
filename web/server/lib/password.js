'use strict';

const crypto = require('node:crypto');
const { isPublicPassword } = require('./demo-accounts');
const { isCommonPassword } = require('./common-passwords');
const { siteWords, onlySiteWords } = require('./site-words');
const hashTurns = require('./hash-turns');
const { isStrict } = require('./strict-mode');

const KEY_LEN = 64;
const PARAMS = Object.freeze({ N: 32768, r: 8, p: 3 });
const MAX_MEMORY = 256 * 1024 * 1024;

const scrypt = (password, salt, { N, r, p }, options) => hashTurns.scrypt(password, salt, KEY_LEN, { N, r, p, maxmem: 128 * N * r + 1024 * 1024 }, options);

function paramsOf(stored) {
  if (typeof stored !== 'string') return null;
  const [algo, costText, salt, hash, extra] = stored.split('$');
  if (algo !== 'scrypt' || !salt || !hash || extra !== undefined || typeof costText !== 'string') return null;
  const parts = costText.split(':');
  if (parts.length !== 1 && parts.length !== 3) return null;
  if (!parts.every((x) => /^[1-9][0-9]{0,8}$/.test(x))) return null;
  const [N, r, p] = parts.length === 3 ? parts.map(Number) : [Number(parts[0]), 8, 1];
  if (N < 1024 || N > 1048576 || (N & (N - 1)) !== 0 || r > 32 || p > 64 || 128 * N * r > MAX_MEMORY) return null;
  return { N, r, p, salt, hash };
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('base64url');
  const key = await scrypt(password, salt, PARAMS, { patient: true });
  return `scrypt$${PARAMS.N}:${PARAMS.r}:${PARAMS.p}$${salt}$${key.toString('base64url')}`;
}

const workOf = ({ N, r, p }) => N * r * p;

async function workTheRest(password, { N, r, p }) {
  const missing = workOf(PARAMS) - workOf({ N, r, p });
  if (missing > 0) await scrypt(password, crypto.randomBytes(16).toString('base64url'), { N, r, p: Math.ceil(missing / (N * r)) });
}

async function verifyPassword(password, stored) {
  const params = paramsOf(stored);
  if (!params) return false;
  const expected = Buffer.from(params.hash, 'base64url');
  const actual = await scrypt(password, params.salt, params);
  await workTheRest(password, params);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

const isPasswordHash = (stored) => paramsOf(stored) !== null;

function needsRehash(stored) {
  const params = paramsOf(stored);
  if (!params) return false;
  return workOf(params) < workOf(PARAMS) || params.N < PARAMS.N || params.r < PARAMS.r;
}

const MIN_LENGTH = 10;
const COMMON = new Set(['password', 'password1', 'password123', '1234567890', '12345678910', 'qwertyuiop', 'scholaryx', 'iloveyou', 'abcdefghij', '0000000000', '1111111111']);

/**
 * Checks a new password. Returns null when it is fine, otherwise a reason:
 * too_short, too_long, too_common, looks_like_account (contains the student number or email name).
 */
function passwordProblem(password, { studentId = '', email = '' } = {}, site = {}) {
  if (typeof password !== 'string' || password.length < MIN_LENGTH) return 'too_short';
  if (password.length > 256) return 'too_long';
  const lower = password.toLowerCase();
  // The demo passwords are printed in the README, and a live site refuses them at sign-in: choosing one
  // would lock the person out.
  if (COMMON.has(lower) || /^(.)\1+$/.test(password) || isPublicPassword(password) || isCommonPassword(password)) return 'too_common';
  if (onlySiteWords(password, siteWords(site))) return 'too_common';
  const parts = [studentId, String(email).split('@')[0]].map((p) => String(p || '').toLowerCase()).filter((p) => p.length >= 4);
  if (parts.some((p) => lower.includes(p))) return 'looks_like_account';
  return null;
}

/** A random password for a new or reset account, shown once to the admin. No look-alike characters. */
function temporaryPassword(length = isStrict() ? 24 : 14) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let out = '';
  while (out.length < length) out += chars[crypto.randomInt(chars.length)];
  return out;
}

module.exports = { hashPassword, verifyPassword, isPasswordHash, needsRehash, passwordProblem, temporaryPassword, MIN_LENGTH, PASSWORD_HASH_PARAMS: PARAMS };
