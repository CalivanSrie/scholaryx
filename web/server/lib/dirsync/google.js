'use strict';

const crypto = require('node:crypto');
const { DirSyncError, requestJson } = require('./http');

const TOKEN = 'https://oauth2.googleapis.com/token';
const API = 'https://admin.googleapis.com/admin/directory/v1';
const SCOPES = [
  'https://www.googleapis.com/auth/admin.directory.user.readonly',
  'https://www.googleapis.com/auth/admin.directory.group.readonly',
  'https://www.googleapis.com/auth/admin.directory.group.member.readonly',
  'https://www.googleapis.com/auth/admin.directory.orgunit.readonly',
].join(' ');
const MAX_PAGES = 400;
const MAX_SCOPES = 2000;
const GROUP_ID = /^[A-Za-z0-9]{6,40}$/;
const OU_PATH = /^\/[^'"\\\u0000-\u001f]{0,400}$/;
const CUSTOMER_ID = /^C[0-9a-z]{5,20}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const clean = (v, max = 254) => (typeof v === 'string' ? v.normalize('NFC').trim().slice(0, max) : '');
const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

function readServiceKey(text) {
  let data;
  try {
    data = JSON.parse(String(text || ''));
  } catch {
    return null;
  }
  if (!data || data.type !== 'service_account' || typeof data.client_email !== 'string' || !EMAIL.test(data.client_email) || typeof data.private_key !== 'string') return null;
  let key;
  try {
    key = crypto.createPrivateKey({ key: data.private_key, format: 'pem' });
  } catch {
    return null;
  }
  if (key.asymmetricKeyType !== 'rsa') return null;
  const der = key.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  return { clientEmail: data.client_email.toLowerCase().slice(0, 254), keyDer: der };
}

function createGoogle({ clientEmail, keyDer, adminEmail, customer = 'my_customer', fetchImpl = fetch, now = Date.now }) {
  let token = null;

  async function accessToken() {
    if (token && token.expires > now() + 60000) return token.value;
    let key;
    try {
      key = crypto.createPrivateKey({ key: Buffer.from(keyDer, 'base64'), format: 'der', type: 'pkcs8' });
    } catch {
      throw new DirSyncError('bad_key');
    }
    const iat = Math.floor(now() / 1000);
    const data = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: clientEmail, sub: adminEmail, scope: SCOPES, aud: TOKEN, iat, exp: iat + 3600 })}`;
    const assertion = `${data}.${crypto.sign('sha256', Buffer.from(data), key).toString('base64url')}`;
    const body = new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion });
    const answer = await requestJson(TOKEN, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString(), fetchImpl });
    if (typeof answer.access_token !== 'string' || !answer.access_token) throw new DirSyncError('bad_response', 'token');
    token = { value: answer.access_token, expires: now() + Math.min(3600, Number(answer.expires_in) || 600) * 1000 };
    return token.value;
  }

  const get = async (path, params) => {
    const qs = new URLSearchParams(params).toString();
    return requestJson(`${API}${path}${qs ? `?${qs}` : ''}`, { headers: { Authorization: `Bearer ${await accessToken()}` }, fetchImpl });
  };

  async function pages(path, params, field, onItem, maxPages = MAX_PAGES) {
    let pageToken = '';
    for (let n = 0; ; n += 1) {
      if (n >= maxPages) throw new DirSyncError('too_many_pages');
      const data = await get(path, { ...params, ...(pageToken ? { pageToken } : {}) });
      const list = data[field];
      if (list !== undefined && !Array.isArray(list)) throw new DirSyncError('bad_response', field);
      for (const item of list || []) onItem(item);
      const next = data.nextPageToken;
      if (next === undefined || next === null || next === '') return;
      if (typeof next !== 'string' || next.length > 2000 || next === pageToken) throw new DirSyncError('bad_response', 'nextPageToken');
      pageToken = next;
    }
  }

  async function listScopes() {
    const out = [];
    const ous = await get(`/customer/${encodeURIComponent(customer)}/orgunits`, { type: 'all' });
    for (const u of Array.isArray(ous.organizationUnits) ? ous.organizationUnits : []) {
      const p = clean(u && u.orgUnitPath, 400);
      if (out.length < MAX_SCOPES && OU_PATH.test(p)) out.push({ scope: `ou:${p}`, name: p });
    }
    await pages('/groups', { customer, maxResults: '200' }, 'groups', (g) => {
      if (out.length < MAX_SCOPES && g && typeof g.id === 'string' && GROUP_ID.test(g.id)) out.push({ scope: `group:${g.id}`, name: `${clean(g.name, 150) || g.id}${g.email ? ` (${clean(g.email)})` : ''}` });
    }, 10);
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  function person(u, seen) {
    if (!u || typeof u.id !== 'string' || !/^[0-9]{1,40}$/.test(u.id)) throw new DirSyncError('bad_response', 'user');
    if (typeof u.customerId !== 'string' || !CUSTOMER_ID.test(u.customerId)) throw new DirSyncError('bad_response', 'customerId');
    if (seen.customer && seen.customer !== u.customerId) throw new DirSyncError('bad_response', 'customerId');
    seen.customer = u.customerId;
    const ext = (Array.isArray(u.externalIds) ? u.externalIds : []).find((x) => x && x.type === 'organization');
    const email = clean(u.primaryEmail).toLowerCase();
    return {
      key: u.id,
      email,
      name: clean(u.name && u.name.fullName, 120),
      enabled: u.suspended !== true && u.archived !== true,
      employeeId: clean(ext && ext.value, 32),
      verified: EMAIL.test(email),
    };
  }

  async function allUsers(seen) {
    if (seen.all) return seen.all;
    const all = new Map();
    await pages('/users', { customer, maxResults: '500', projection: 'basic' }, 'users', (u) => {
      const p = person(u, seen);
      all.set(p.key, p);
    });
    seen.all = all;
    return all;
  }

  async function members(scope, seen) {
    const kind = scope.slice(0, scope.indexOf(':'));
    const id = scope.slice(scope.indexOf(':') + 1);
    if (kind === 'ou') {
      if (!OU_PATH.test(id)) throw new DirSyncError('bad_scope');
      const people = [];
      await pages('/users', { customer, maxResults: '500', projection: 'basic', query: `orgUnitPath='${id}'` }, 'users', (u) => people.push(person(u, seen)));
      return people;
    }
    if (kind !== 'group' || !GROUP_ID.test(id)) throw new DirSyncError('bad_scope');
    const ids = [];
    await pages(`/groups/${encodeURIComponent(id)}/members`, { includeDerivedMembership: 'true', maxResults: '200' }, 'members', (m) => {
      if (m && m.type === 'USER' && typeof m.id === 'string') ids.push(m.id);
    });
    if (!ids.length) return [];
    const all = await allUsers(seen);
    const out = [];
    for (const key of new Set(ids)) {
      if (!all.has(key)) throw new DirSyncError('bad_response', 'member');
      out.push(all.get(key));
    }
    return out;
  }

  async function fetchScopes(scopes) {
    const seen = { customer: '', all: null };
    const lists = [];
    for (const scope of scopes) lists.push(await members(scope, seen));
    if (!seen.customer) return { prefix: '', lists };
    return { prefix: `google:${seen.customer.toLowerCase()}`, lists };
  }

  return { listScopes, fetchScopes };
}

module.exports = { createGoogle, readServiceKey, GROUP_ID, OU_PATH, SCOPES };
