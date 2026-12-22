'use strict';

const crypto = require('node:crypto');
const { HttpError, readAuthCookie, authCookie, appendCookie } = require('../http');
const fields = require('../records/fields');
const gate = require('./index');

const COOKIE = 'scx_apply';
const IDLE_MS = 2 * 3600e3;
const MAX_MS = 8 * 3600e3;
const TOUCH_MS = 60e3;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const OPEN_FOR_APPLICANTS = new Set(['GET /api/branding']);

const ADDRESS_KEYS = ['country', 'number', 'building', 'moo', 'soi', 'road', 'line1', 'line2', 'city', 'region', 'subdistrict', 'district', 'province', 'postcode'].map((k) => `current.${k}`);
const DETAIL_KEYS = ['name.th', 'name.en', 'birth.date', 'nationality', 'mobile', 'email.personal', ...ADDRESS_KEYS, 'previous.qualification', 'previous.institution'];
const NEEDED_TO_SEND = ['birth.date', 'nationality', 'mobile', 'current.country', 'previous.qualification', 'previous.institution'];
const DETAIL_SET = new Set(DETAIL_KEYS);
const LISTS = ['nationality', 'country', 'qualification'];

const hashOf = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const isApplyApi = (pathname) => pathname === '/api/apply' || String(pathname || '').startsWith('/api/apply/');
const isApplyPage = (pathname) => pathname === '/apply' || String(pathname || '').startsWith('/apply/');
const PAGE_KEYS = [[/^\/apply\/round\/[A-Za-z0-9_-]{1,40}$/, '/apply/round/:code'], [/^\/apply\/form\/aa_[0-9a-f-]{36}$/, '/apply/form/:id'], [/^\/apply\/result\/aa_[0-9a-f-]{36}$/, '/apply/result/:id']];
const pageKeyOf = (pathname) => {
  const hit = PAGE_KEYS.find(([re]) => re.test(String(pathname || '')));
  return hit ? hit[1] : '';
};

function fieldsView() {
  return DETAIL_KEYS.map((key) => {
    const f = fields.BY_KEY.get(key);
    return { key, type: f.type, name: { ...f.name }, ...(f.max ? { max: f.max } : {}), ...(f.fill ? { fill: f.fill } : {}), ...(NEEDED_TO_SEND.includes(key) ? { needed: true } : {}) };
  });
}

function listsView() {
  return Object.fromEntries(LISTS.map((name) => [name, fields.listOf(name).map((x) => ({ key: x.key, name: { ...x.name } }))]));
}

function cleanDetails(input, current = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'bad_details');
  const keys = Object.keys(input);
  if (keys.length > DETAIL_KEYS.length) throw new HttpError(400, 'bad_details');
  const next = { ...current };
  for (const key of keys) {
    if (!DETAIL_SET.has(key)) {
      const err = new HttpError(400, 'unknown_field');
      err.detail = key.slice(0, 60);
      throw err;
    }
    try {
      const v = fields.cleanValue(fields.BY_KEY.get(key), input[key]);
      if (v === null) delete next[key];
      else next[key] = v;
    } catch (e) {
      if (!(e instanceof fields.FieldError)) throw e;
      const err = new HttpError(400, 'invalid_details');
      err.fields = { [e.field]: e.code };
      throw err;
    }
  }
  try {
    fields.checkAddresses(next);
  } catch (e) {
    if (!(e instanceof fields.FieldError)) throw e;
    const err = new HttpError(400, 'invalid_details');
    err.fields = { [e.field]: e.code };
    throw err;
  }
  return next;
}

function missingDetails(details) {
  const d = details || {};
  const out = NEEDED_TO_SEND.filter((k) => fields.isEmpty(d[k]));
  if (fields.isEmpty(d['name.th']) && fields.isEmpty(d['name.en'])) out.unshift('name.en');
  return out;
}

function detailsOf(ctx, applicant) {
  if (!applicant || !applicant.sealed) return {};
  const raw = gate.forCtx(ctx).openJson(applicant.sealed);
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? Object.fromEntries(Object.entries(raw).filter(([k]) => DETAIL_SET.has(k))) : {};
}

function emailOf(ctx, applicant) {
  if (!applicant || !applicant.emailSealed) return '';
  try {
    return gate.forCtx(ctx).open(applicant.emailSealed);
  } catch {
    return '';
  }
}

const cookieOf = (ctx, req) => {
  const v = readAuthCookie(req, COOKIE, ctx.secureCookies || false);
  return typeof v === 'string' && TOKEN.test(v) ? v : '';
};

async function startSession(ctx, res, applicantId, now = Date.now(), req = null) {
  const db = gate.forCtx(ctx).db();
  const before = req ? cookieOf(ctx, req) : '';
  if (before) await db.deleteApplySession(hashOf(before));
  const token = crypto.randomBytes(32).toString('base64url');
  await db.createApplySession({ id: hashOf(token), applicantId, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + MAX_MS).toISOString() });
  appendCookie(res, authCookie(COOKIE, token, { maxAge: MAX_MS / 1000, secure: ctx.secureCookies || false }));
}

async function sessionOf(ctx, req, now = Date.now()) {
  const token = cookieOf(ctx, req);
  if (!token) return null;
  const x = gate.forCtx(ctx);
  const db = x.db();
  if (!db) return null;
  const s = await db.getApplySession(hashOf(token));
  if (!s) return null;
  const seen = Date.parse(s.lastSeenAt);
  if (Date.parse(s.expiresAt) <= now || seen + IDLE_MS <= now) {
    await db.deleteApplySession(s.id).catch(() => null);
    return null;
  }
  const applicant = await db.getApplicant(s.applicantId);
  if (!applicant) return null;
  if (seen + TOUCH_MS <= now) await db.touchApplySession(s.id, new Date(now).toISOString()).catch(() => null);
  return { applicant, sessionId: s.id };
}

async function endSession(ctx, req, res) {
  const token = cookieOf(ctx, req);
  const db = gate.forCtx(ctx).db();
  if (token && db) await db.deleteApplySession(hashOf(token)).catch(() => null);
  appendCookie(res, authCookie(COOKIE, '', { maxAge: 0, secure: ctx.secureCookies || false }));
}

async function applicantFor(ctx, req, method, pathname) {
  if (!cookieOf(ctx, req) || gate.gone(ctx)) return null;
  const found = await sessionOf(ctx, req);
  if (isApplyApi(pathname)) return found;
  if (found && !OPEN_FOR_APPLICANTS.has(`${method} ${pathname}`)) throw new HttpError(404, 'not_found');
  return null;
}

async function pageRefused(ctx, req, pathname, staff) {
  if (gate.gone(ctx)) return false;
  if (isApplyPage(pathname)) return Boolean(staff);
  if (!cookieOf(ctx, req)) return false;
  return Boolean(await sessionOf(ctx, req));
}

module.exports = {
  COOKIE, IDLE_MS, MAX_MS, TOUCH_MS, DETAIL_KEYS, NEEDED_TO_SEND, OPEN_FOR_APPLICANTS,
  hashOf, isApplyApi, isApplyPage, pageKeyOf, fieldsView, listsView, cleanDetails, missingDetails, detailsOf, emailOf,
  startSession, sessionOf, endSession, applicantFor, pageRefused,
};
