'use strict';

const { sendText } = require('./static');
const { hasLongMarks } = require('./long-marks');

class HttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function sendJson(res, status, payload, req = null) {
  const body = JSON.stringify(payload);
  if (req) return sendText(req, res, status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/** 302 by default; 301 for addresses that moved for good (old post names, /<folder>/posts → /news). */
function redirect(res, location, status = 302) {
  res.writeHead(status, { Location: location, 'Cache-Control': status === 301 ? 'public, max-age=86400' : 'no-store' });
  res.end();
}

const JSON_LIMIT = 64 * 1024;
const DRAIN_BYTES = 1024 * 1024;

/**
 * Reads and drops the rest of a body that will not be used (the answer is an error), so the sender gets the
 * answer instead of a cut connection. Only up to the body's limit again (at least 1 MB): a sender that keeps
 * going is cut off. Returns true when the declared size is past that, so the answer must close the connection.
 */
function dropBody(req, limitBytes = JSON_LIMIT) {
  if (req.complete) return false;
  const cap = limitBytes + Math.max(limitBytes, DRAIN_BYTES);
  if (Number(req.headers['content-length']) > cap) return true;
  let dropped = 0;
  req.on('data', (chunk) => {
    dropped += chunk.length;
    if (dropped > cap) req.destroy();
  });
  req.resume();
  return false;
}

/** Collects a request body up to limitBytes, else fails with 413 `code` (the rest is dropped, see dropBody). */
function readBody(req, limitBytes, code) {
  return new Promise((resolve, reject) => {
    const tooLarge = () => {
      const err = new HttpError(413, code);
      err.close = dropBody(req, limitBytes);
      reject(err);
    };
    if (Number(req.headers['content-length']) > limitBytes) return tooLarge();
    const aborted = () => reject(new HttpError(400, 'bad_request'));
    if (req.destroyed) return aborted();
    let size = 0;
    const chunks = [];
    const onData = (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        req.off('data', onData);
        return tooLarge();
      }
      chunks.push(chunk);
    };
    req.on('data', onData);
    req.on('end', () => size <= limitBytes && resolve(Buffer.concat(chunks)));
    req.on('error', aborted);
    req.on('close', () => {
      if (!req.readableEnded) aborted();
    });
  });
}

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const readable = (key, value) => {
  if (hasLongMarks(key) || hasLongMarks(value)) throw new HttpError(400, 'bad_request');
  return UNSAFE_KEYS.has(key) ? undefined : value;
};

async function readJsonBody(req, limitBytes = JSON_LIMIT) {
  const raw = await readBody(req, limitBytes, 'payload_too_large');
  if (raw.length === 0) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw.toString('utf8'), readable);
  } catch (err) {
    throw err instanceof HttpError ? err : new HttpError(400, 'invalid_json');
  }
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
}

/**
 * Reads a plain HTML form (application/x-www-form-urlencoded) into { name: value } (a name sent twice is
 * refused), stopping as soon as it passes the limit. Only the public contact forms use it; everything else is JSON.
 */
async function readFormBody(req, limitBytes = 32 * 1024) {
  const raw = await readBody(req, limitBytes, 'payload_too_large');
  const fields = [...new URLSearchParams(raw.toString('utf8'))].filter(([key]) => !UNSAFE_KEYS.has(key));
  if (new Set(fields.map(([key]) => key)).size !== fields.length || fields.flat().some(hasLongMarks)) throw new HttpError(400, 'bad_request');
  return Object.fromEntries(fields);
}

/** Reads a raw (binary) body, stopping as soon as it passes the limit. */
function readRawBody(req, limitBytes) {
  return readBody(req, limitBytes, 'file_too_large');
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  const twice = new Set();
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key in Object.prototype) continue;
    if (twice.has(key) || Object.prototype.hasOwnProperty.call(out, key)) {
      twice.add(key);
      delete out[key];
      continue;
    }
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      out[key] = value;
    }
  }
  return out;
}

function serializeCookie(name, value, { maxAge, secure, path = '/' }) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${path}`, 'HttpOnly', 'SameSite=Lax'];
  if (maxAge !== undefined) parts.push(`Max-Age=${Math.floor(maxAge)}`);
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

const isSecure = (secure) => Boolean(typeof secure === 'function' ? secure() : secure);

let cookieSpace = '';
function useCookieSpace(space) {
  cookieSpace = typeof space === 'string' && /^[a-z]{1,10}$/.test(space) ? space : '';
}
const spaced = (name) => (cookieSpace && name.startsWith('scx_') ? `scx_${cookieSpace}_${name.slice(4)}` : name);

function cookieName(name, secure) {
  return isSecure(secure) ? `__Host-${spaced(name)}` : spaced(name);
}

function readAuthCookie(req, name, secure) {
  return parseCookies(req.headers.cookie)[cookieName(name, secure)];
}

function authCookie(name, value, { maxAge, secure, path = '/' }) {
  const on = isSecure(secure);
  return serializeCookie(cookieName(name, on), value, { maxAge, secure: on, path: on ? '/' : path });
}

const PLAIN_NAMES_UNTIL = Date.UTC(2028, 0, 1);
const hostCookieName = (name, secure) => (isSecure(secure) ? `__Host-${name}` : name);

function readHostCookie(cookies, name, { secure = siteSecure, valid = Boolean, now = Date.now() } = {}) {
  const on = isSecure(secure);
  const own = cookies[`__Host-${name}`];
  if (valid(own)) return { value: own, plain: false };
  const before = !on || now < PLAIN_NAMES_UNTIL ? cookies[name] : undefined;
  return valid(before) ? { value: before, plain: on } : { value: '', plain: false };
}

/** Adds a Set-Cookie header without replacing ones already set on this response. */
function appendCookie(res, cookie) {
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prev ? [].concat(prev, cookie) : cookie);
}

function dropCookie(res, name) {
  const left = [].concat(res.getHeader('Set-Cookie') || []).filter((line) => !line.startsWith(`${name}=`));
  if (left.length) res.setHeader('Set-Cookie', left);
  else res.removeHeader('Set-Cookie');
}

const replies = new WeakMap();
const rememberReply = (req, res) => replies.set(req, res);
const replyOf = (req) => (req && typeof req === 'object' && replies.get(req)) || null;

/** Trimmed string or empty string; caps length to stop oversized input. */
function str(value, max = 200) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, max).replace(/[\ud800-\udbff]$/, '');
}

const CLIENT_ERRORS = {
  HPE_HEADER_OVERFLOW: '431 Request Header Fields Too Large',
  HPE_CHUNK_EXTENSIONS_OVERFLOW: '413 Payload Too Large',
  ERR_HTTP_REQUEST_TIMEOUT: '408 Request Timeout',
};
const LINGER_MS = 5000;
const BARE_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

const STRICT_TRANSPORT = 'max-age=31536000; includeSubDomains';
let siteSecure = false;
function useSiteSecure(secure) {
  siteSecure = secure;
}
const bareHeaders = () => (isSecure(siteSecure) ? { ...BARE_HEADERS, 'Strict-Transport-Security': STRICT_TRANSPORT } : BARE_HEADERS);

const UNREAD_MS = 60 * 1000;
function countEach(what, { log = console, windowMs = UNREAD_MS } = {}) {
  let counts = null;
  return (status) => {
    if (!counts) {
      counts = new Map();
      setTimeout(() => {
        const list = [...counts].map(([name, n]) => `${name} ×${n}`).join(', ');
        counts = null;
        log.warn(`[http] requests ${what} in the last ${Math.round(windowMs / 1000)} seconds: ${list}`);
      }, windowMs).unref();
    }
    counts.set(status, (counts.get(status) || 0) + 1);
  };
}

function clientErrorHandler({ log = console, windowMs = UNREAD_MS } = {}) {
  const answered = new WeakSet();
  const count = countEach('that could not be read and were refused', { log, windowMs });
  return (err, socket) => {
    if (answered.has(socket)) return;
    answered.add(socket);
    socket.on('error', () => {});
    const open = socket.writable && !(socket._httpMessage && socket._httpMessage.headersSent);
    if (!open || (err && err.code === 'ECONNRESET')) {
      socket.destroy();
      return;
    }
    const status = CLIENT_ERRORS[err && err.code] || '400 Bad Request';
    count(status);
    const safe = Object.entries(bareHeaders()).map(([name, value]) => `${name}: ${value}\r\n`).join('');
    socket.end(`HTTP/1.1 ${status}\r\n${safe}Connection: close\r\nContent-Length: 0\r\n\r\n`);
    if (err && err.code === 'ERR_HTTP_REQUEST_TIMEOUT') {
      socket.destroy();
      return;
    }
    socket.resume();
    setTimeout(() => socket.destroy(), LINGER_MS).unref();
  };
}

module.exports = { HttpError, sendJson, redirect, readJsonBody, readRawBody, readFormBody, dropBody, parseCookies, serializeCookie, cookieName, readAuthCookie, authCookie, appendCookie, dropCookie, rememberReply, replyOf, hostCookieName, readHostCookie, PLAIN_NAMES_UNTIL, str, useCookieSpace, useSiteSecure, countEach, clientErrorHandler, bareHeaders, BARE_HEADERS, STRICT_TRANSPORT };
