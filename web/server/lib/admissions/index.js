'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const vault = require('../vault');
const { REQUIRED_METHODS } = require('../../db/admissions');
const { IDS, FILE_ID, newFileId } = require('../../db/admissions/rows');

const FEATURE = 'admissions';
const KEY_NAME = 'SCX_ADMISSIONS_KEY';
const PREVIOUS_NAME = 'SCX_ADMISSIONS_KEY_PREVIOUS';
const KEY_TEXT = /^[A-Za-z0-9_-]{43}$/;
const API_PREFIXES = ['/api/apply', '/api/admissions'];
const PAGE_PREFIXES = ['/apply', '/admissions-office'];

const under = (pathname, prefixes) => {
  const p = String(pathname || '');
  return prefixes.some((x) => p === x || p.startsWith(`${x}/`));
};
const isAdmissionsApi = (pathname) => under(pathname, API_PREFIXES);
const isAdmissionsPage = (pathname) => under(pathname, PAGE_PREFIXES);

function keyProblem(raw) {
  const text = String(raw || '').trim();
  if (!text) return 'missing';
  if (!KEY_TEXT.test(text)) return 'bad';
  const bytes = Buffer.from(text, 'base64url');
  if (bytes.length !== 32) return 'bad';
  if (new Set(bytes).size < 16) return 'sample';
  return '';
}

const normalEmail = (email) => String(email || '').trim().toLowerCase();
const subKeyOf = (keyBytes, label) => crypto.createHmac('sha256', keyBytes).update(`scholaryx-admissions:${label}`).digest();
const emailHashWith = (keyBytes, email) => crypto.createHmac('sha256', subKeyOf(keyBytes, 'email')).update(normalEmail(email)).digest('base64url');

const dbReady = (db) => Boolean(db) && REQUIRED_METHODS.every((m) => typeof db[m] === 'function');

const cache = new WeakMap();

function forCtx(ctx) {
  if (cache.has(ctx)) return cache.get(ctx);
  const rawKey = () => (ctx.settings && typeof ctx.settings.secret === 'function' ? String(ctx.settings.secret(KEY_NAME) || '').trim() : '');
  const keyState = () => keyProblem(rawKey()) || 'ok';
  const key = () => {
    const raw = rawKey();
    if (keyProblem(raw)) throw new Error('admissions key missing');
    return raw;
  };
  const db = () => (dbReady(ctx.admissionsDb) ? ctx.admissionsDb : null);
  const ready = () => Boolean(db()) && keyState() === 'ok';
  const on = () => Boolean(ctx.features && ctx.features.on(FEATURE)) && ready();
  const previousKey = () => {
    const raw = String(ctx.settings.secret(PREVIOUS_NAME) || '').trim();
    return keyProblem(raw) ? '' : raw;
  };
  const keys = () => [key(), previousKey()].filter(Boolean);

  function seal(value) {
    if (Buffer.isBuffer(value)) return vault.sealWithKey(key(), value);
    return vault.sealWithKey(key(), Buffer.from(String(value), 'utf8')).toString('base64');
  }
  function open(value) {
    if (Buffer.isBuffer(value)) {
      if (!vault.isSealed(value)) throw new Error('admissions: not sealed');
      return vault.openWithKey(keys(), value);
    }
    const buf = Buffer.from(String(value || ''), 'base64');
    if (!vault.isSealed(buf)) throw new Error('admissions: not sealed');
    return vault.openWithKey(keys(), buf).toString('utf8');
  }
  const sealJson = (obj) => seal(JSON.stringify(obj === undefined ? null : obj));
  const openJson = (text) => (text ? JSON.parse(open(text)) : null);
  const emailHash = (email) => emailHashWith(Buffer.from(keys().at(-1), 'base64url'), email);

  const filesRoot = () => {
    const dir = ctx.uploads && ctx.uploads.dir;
    if (!dir) throw new Error('admissions: no upload folder');
    return path.join(path.resolve(dir), 'admissions');
  };
  function filePath(applicantId, id) {
    if (!IDS.applicant.test(String(applicantId))) throw new Error('admissions: bad applicant id');
    if (id !== undefined && !FILE_ID.test(String(id))) throw new Error('admissions: bad file id');
    const dir = path.join(filesRoot(), String(applicantId));
    return id === undefined ? dir : path.join(dir, String(id));
  }
  async function writeFile(applicantId, plain) {
    const body = Buffer.isBuffer(plain) ? plain : Buffer.from(plain);
    const dir = filePath(applicantId);
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    const id = newFileId();
    await fsp.writeFile(path.join(dir, id), seal(body), { mode: 0o600, flag: 'wx' });
    return { id, size: body.length, sha256: crypto.createHash('sha256').update(body).digest('hex') };
  }
  async function readFile(applicantId, id) {
    return open(await fsp.readFile(filePath(applicantId, id)));
  }
  async function removeFile(applicantId, id) {
    try {
      await fsp.unlink(filePath(applicantId, id));
      return true;
    } catch (err) {
      if (err.code === 'ENOENT') return false;
      throw err;
    }
  }
  const fileExists = (applicantId, id) => fs.existsSync(filePath(applicantId, id));

  const api = {
    on, ready, db, keyState, seal, open, sealJson, openJson, emailHash, normalEmail,
    filesRoot, filePath, writeFile, readFile, removeFile, fileExists,
  };
  cache.set(ctx, api);
  return api;
}

const gone = (ctx) => !forCtx(ctx).on();

module.exports = { FEATURE, KEY_NAME, API_PREFIXES, PAGE_PREFIXES, isAdmissionsApi, isAdmissionsPage, keyProblem, emailHashWith, dbReady, forCtx, gone };
