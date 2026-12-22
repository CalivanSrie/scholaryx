'use strict';

const HOSTS = new Set(['login.microsoftonline.com', 'graph.microsoft.com', 'oauth2.googleapis.com', 'admin.googleapis.com']);
const MAX_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 20000;
const ERROR_WORD = /^[a-z][a-z0-9_]{0,40}$/i;

class DirSyncError extends Error {
  constructor(code, detail = '') {
    super(code);
    this.code = code;
    this.detail = String(detail || '').slice(0, 120);
  }
}

function allowedUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || !HOSTS.has(u.hostname) || u.port || u.username || u.password) return null;
  return u;
}

async function readCapped(res) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const text = await res.text();
    if (Buffer.byteLength(text) > MAX_BYTES) throw new DirSyncError('too_large');
    return text;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) {
      try {
        await reader.cancel();
      } catch {
        size = MAX_BYTES + 1;
      }
      throw new DirSyncError('too_large');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function requestJson(url, { method = 'GET', headers = {}, body, fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
  const u = allowedUrl(url);
  if (!u) throw new DirSyncError('bad_host');
  let res;
  try {
    res = await fetchImpl(u.href, {
      method,
      headers: { Accept: 'application/json', ...headers },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new DirSyncError(err && err.name === 'TimeoutError' ? 'timeout' : 'unreachable', u.hostname);
  }
  if (res.status >= 300 && res.status < 400) throw new DirSyncError('redirected', u.hostname);
  const text = await readCapped(res);
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  if (!res.ok) {
    const word = data && typeof data.error === 'string' && ERROR_WORD.test(data.error) ? data.error
      : data && data.error && typeof data.error.code === 'string' && ERROR_WORD.test(data.error.code) ? data.error.code : '';
    const code = res.status === 404 ? 'not_found' : res.status === 401 || res.status === 403 || res.status === 400 ? 'refused' : 'provider_error';
    throw new DirSyncError(code, `${u.hostname} HTTP ${res.status}${word ? ` ${word}` : ''}`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new DirSyncError('bad_response', u.hostname);
  return data;
}

module.exports = { DirSyncError, requestJson, allowedUrl, HOSTS, MAX_BYTES };
