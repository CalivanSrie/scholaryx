'use strict';

const crypto = require('node:crypto');

const STEP_SECONDS = 15;
const TOKEN = /^[A-Za-z0-9_-]{22}$/;
const CODE = /^\d{6}$/;

const stepOf = (ms) => Math.floor(ms / 1000 / STEP_SECONDS);
const newSecret = () => crypto.randomBytes(32).toString('base64url');
const mac = (secret, sessionId, step) => crypto.createHmac('sha256', Buffer.from(String(secret), 'base64url')).update(`${sessionId}|${step}`).digest();
const tokenOf = (secret, sessionId, step) => mac(secret, sessionId, step).toString('base64url').slice(0, 22);
const codeOf = (secret, sessionId, step) => String(mac(secret, sessionId, step).readUInt32BE(0) % 1e6).padStart(6, '0');

function same(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  if (x.length !== y.length) {
    crypto.timingSafeEqual(x, x);
    return false;
  }
  return crypto.timingSafeEqual(x, y);
}

function accepted(make, secret, sessionId, given, now) {
  const step = stepOf(now);
  let ok = false;
  for (const s of [step, step - 1]) ok = same(make(secret, sessionId, s), given) || ok;
  return ok;
}

const validToken = (secret, sessionId, token, now) => typeof token === 'string' && TOKEN.test(token) && accepted(tokenOf, secret, sessionId, token, now);
const validCode = (secret, sessionId, code, now) => typeof code === 'string' && CODE.test(code) && accepted(codeOf, secret, sessionId, code, now);

function current(secret, sessionId, now) {
  const step = stepOf(now);
  const token = tokenOf(secret, sessionId, step);
  return { token, code: codeOf(secret, sessionId, step), step, expiresAt: new Date((step + 1) * STEP_SECONDS * 1000).toISOString() };
}

module.exports = { STEP_SECONDS, TOKEN, CODE, stepOf, newSecret, tokenOf, codeOf, same, validToken, validCode, current };
