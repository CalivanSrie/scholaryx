'use strict';

/**
 * OpenID Connect client (sign in with the university account), using only Node's crypto.
 * Works with Microsoft Entra ID (Microsoft 365), Google Workspace, Keycloak and other OIDC providers.
 * Flow: authorization code + PKCE, state bound to a cookie, nonce checked in the signed ID token.
 */

const crypto = require('node:crypto');
const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const { isAllowedUrl } = require('./urls');
const { isPublicAddress } = require('./integrations/egress');
const { sameSecret } = require('./same-secret');
const { isStrict } = require('./strict-mode');

const CACHE_MS = 60 * 60 * 1000;
const discoveryCache = new Map();
const jwksCache = new Map();

class OidcError extends Error {
  constructor(code, detail) {
    super(detail || code);
    this.code = code;
  }
}

const BODY_MAX = 1_000_000;
const TIMEOUT_MS = 10000;
const THIS_COMPUTER = new Set(['localhost', '127.0.0.1', '[::1]']);
const bare = (host) => String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
const isLoopback = (address) => address === '::1' || /^127\./.test(address) || /^::ffff:127\./i.test(address);
const listedPrivate = () => String(process.env.SCX_SSO_PRIVATE_HOSTS || '').split(',').map((h) => bare(h.trim())).filter(Boolean);
const localDefault = () => process.env.NODE_ENV !== 'production';

async function lookupAll(host) {
  return dns.promises.lookup(host, { all: true, verbatim: true });
}

async function addressOf(u, { local = localDefault(), resolve = lookupAll } = {}) {
  const host = bare(u.hostname);
  let found;
  if (net.isIP(host)) found = [{ address: host, family: net.isIP(host) }];
  else {
    try {
      found = await resolve(host);
    } catch (err) {
      throw new OidcError('unreachable', `Cannot reach ${u.host}: ${err.code || err.message}`);
    }
  }
  found = (Array.isArray(found) ? found : []).filter((a) => a && net.isIP(a.address));
  if (!found.length) throw new OidcError('unreachable', `Cannot reach ${u.host}: ENOTFOUND`);
  const listed = listedPrivate().includes(host);
  const allowed = (a) => isPublicAddress(a.address) || listed || (local && THIS_COMPUTER.has(u.hostname.toLowerCase()) && isLoopback(a.address));
  if (!found.every(allowed)) throw new OidcError('bad_url', `Not an allowed address: ${u.host}`);
  return { address: found[0].address, family: net.isIP(found[0].address) };
}

function requestOnce(u, where, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined || body === null ? null : Buffer.from(String(body));
    const host = bare(u.hostname);
    const lookup = (name, opts, cb) => {
      const callback = typeof opts === 'function' ? opts : cb;
      if (opts && typeof opts === 'object' && opts.all) callback(null, [where]);
      else callback(null, where.address, where.family);
    };
    let done = false;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fn(value);
    };
    const fail = (why) => finish(reject, new OidcError('unreachable', `Cannot reach ${u.host}: ${why}`));
    const req = (u.protocol === 'https:' ? https : http).request({
      protocol: u.protocol, hostname: host, port: u.port || undefined, path: `${u.pathname}${u.search}`, method,
      headers: { ...headers, ...(payload ? { 'Content-Length': payload.length } : {}) },
      lookup, agent: false, autoSelectFamily: false, maxHeaderSize: 16384, ...(net.isIP(host) ? {} : { servername: host }),
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400) {
        res.destroy();
        return fail('redirect refused');
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > BODY_MAX) {
          res.destroy();
          return finish(reject, new OidcError('bad_response', 'Response too large'));
        }
        chunks.push(chunk);
      });
      res.on('error', () => fail('connection closed'));
      res.on('end', () => finish(resolve, { status: res.statusCode || 0, text: Buffer.concat(chunks).toString('utf8') }));
    });
    const timer = setTimeout(() => {
      req.destroy();
      fail('timeout');
    }, TIMEOUT_MS);
    req.on('error', (err) => fail(err.code || err.message));
    req.end(payload || undefined);
  });
}

async function fetchJson(url, options = {}) {
  if (!isAllowedUrl(url)) throw new OidcError('bad_url', `Not an allowed address: ${url}`);
  const u = new URL(url);
  const where = await addressOf(u, options);
  const res = await requestOnce(u, where, { ...options, headers: { Accept: 'application/json', ...(options.headers || {}) } });
  const { text } = res;
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new OidcError('bad_response', `${u.host} did not answer with JSON (HTTP ${res.status})`);
  }
  if (!data || typeof data !== 'object') throw new OidcError('bad_response', `${u.host} did not answer with JSON (HTTP ${res.status})`);
  if (res.status < 200 || res.status >= 300) throw new OidcError('provider_error', String(data.error_description || data.error || `HTTP ${res.status}`).slice(0, 300));
  return data;
}

const MICROSOFT = 'https://login.microsoftonline.com/';
const TENANT_ID = /^https:\/\/login\.microsoftonline\.com\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/v2\.0$/i;

function issuerMatches(configured, named) {
  const plain = named.replace(/[/]+$/, '');
  if (plain === configured) return true;
  if (TENANT_ID.test(configured)) return plain.toLowerCase() === configured.toLowerCase();
  return configured.startsWith(MICROSOFT) && named.startsWith(MICROSOFT);
}

/** Reads <issuer>/.well-known/openid-configuration (cached for an hour). */
async function discover(issuer, { fresh = false, local, expected = '' } = {}) {
  const key = String(issuer || '').replace(/\/+$/, '');
  if (!isAllowedUrl(key)) throw new OidcError('bad_url', 'The issuer address must start with https://');
  const exact = (doc) => {
    if (expected && doc.issuer !== expected) throw new OidcError('bad_discovery', 'The provider names another issuer than the one saved when the university sign-in was set up');
    return doc;
  };
  const hit = discoveryCache.get(key);
  if (hit && !fresh && hit.expires > Date.now()) return exact(hit.value);
  const doc = await fetchJson(`${key}/.well-known/openid-configuration`, { local });
  for (const field of ['issuer', 'authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
    if (typeof doc[field] !== 'string') throw new OidcError('bad_discovery', `The provider did not list "${field}"`);
  }
  for (const field of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
    if (!isAllowedUrl(doc[field])) throw new OidcError('bad_discovery', `"${field}" is not an https address`);
  }
  if (!issuerMatches(key, doc.issuer)) throw new OidcError('bad_discovery', 'The provider names another issuer than the configured one');
  exact(doc);
  discoveryCache.set(key, { value: doc, expires: Date.now() + CACHE_MS });
  return doc;
}

/** Signing key by id from the provider's key list. Refreshes at most once a minute for unknown ids. */
async function signingKey(jwksUri, kid, local) {
  let entry = jwksCache.get(jwksUri);
  const find = () => entry && entry.keys.find((k) => (!kid || k.kid === kid) && (!k.use || k.use === 'sig'));
  const stale = !entry || entry.expires < Date.now();
  if (stale || (!find() && Date.now() - entry.fetchedAt > 60 * 1000)) {
    const jwks = await fetchJson(jwksUri, { local });
    entry = { keys: Array.isArray(jwks.keys) ? jwks.keys : [], fetchedAt: Date.now(), expires: Date.now() + CACHE_MS };
    jwksCache.set(jwksUri, entry);
  }
  const jwk = find();
  if (!jwk) throw new OidcError('unknown_key', 'The token was signed with a key the provider does not list');
  return jwk;
}

const ALGS = {
  RS256: { hash: 'sha256', kty: 'RSA' },
  PS256: { hash: 'sha256', kty: 'RSA', pss: true },
  ES256: { hash: 'sha256', dsaEncoding: 'ieee-p1363', kty: 'EC', crv: 'P-256' },
};
const STRICT_ALGS = ['PS256', 'ES256'];
const STRICT_RSA_BITS = 3072;
const allowedAlgs = () => (isStrict() ? STRICT_ALGS : Object.keys(ALGS));

function decodePart(part) {
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    throw new OidcError('bad_token', 'Unreadable token');
  }
}

/** Checks the ID token's signature and claims. Returns the claims. */
async function verifyIdToken(token, { jwksUri, issuer, clientId, nonce, now = Date.now(), local }) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new OidcError('bad_token', 'Not a signed token');
  const header = decodePart(parts[0]);
  const claims = decodePart(parts[1]);
  const alg = allowedAlgs().includes(header.alg) ? ALGS[header.alg] : null;
  if (!alg) throw new OidcError('bad_token', `Unsupported signature type ${header.alg}`);
  if (/^(?:application\/)?(?:at|logout|secevent)\+jwt$/i.test(String(header.typ || ''))) throw new OidcError('bad_token', 'Not an ID token');

  const jwk = await signingKey(jwksUri, header.kid, local);
  if (jwk.kty !== alg.kty || (alg.crv && jwk.crv !== alg.crv) || (jwk.alg && jwk.alg !== header.alg)) throw new OidcError('bad_token', 'The signing key does not fit the signature type');
  let key;
  try {
    key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  } catch {
    throw new OidcError('bad_token', 'Provider key is unusable');
  }
  if (alg.kty === 'RSA' && key.asymmetricKeyDetails.modulusLength < (isStrict() ? STRICT_RSA_BITS : 2048)) throw new OidcError('bad_token', 'The provider key is too short');
  const signed = Buffer.from(`${parts[0]}.${parts[1]}`);
  const signature = Buffer.from(parts[2], 'base64url');
  const pss = { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST };
  const ok = crypto.verify(alg.hash, signed, alg.pss ? pss : alg.dsaEncoding ? { key, dsaEncoding: alg.dsaEncoding } : key, signature);
  if (!ok) throw new OidcError('bad_signature', 'Token signature is not valid');

  // Microsoft's shared "common"/"organizations" endpoints publish a {tenantid} placeholder as the issuer.
  // Filling it in from the token would accept any Microsoft organisation, including one an attacker made
  // with any email address they like on its accounts. Only one fixed issuer (the university's) is accepted.
  if (issuer.includes('{tenantid}')) throw new OidcError('bad_claims', 'A shared Microsoft endpoint is not accepted: use the university tenant ID');
  if (claims.iss !== issuer) throw new OidcError('bad_claims', 'Token is from a different issuer');
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(clientId)) throw new OidcError('bad_claims', 'Token is for a different application');
  if (claims.azp !== undefined ? claims.azp !== clientId : audiences.length > 1) throw new OidcError('bad_claims', 'Token is for a different application');
  const nowSec = Math.floor(now / 1000);
  if (typeof claims.exp !== 'number' || claims.exp < nowSec - 60) throw new OidcError('expired', 'Token has expired');
  if (typeof claims.iat === 'number' && claims.iat > nowSec + 300) throw new OidcError('bad_claims', 'Token is dated in the future');
  if (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || claims.nbf > nowSec + 60)) throw new OidcError('bad_claims', 'Token is not valid yet');
  if (!nonce || !sameSecret(claims.nonce, nonce)) throw new OidcError('bad_claims', 'Token does not belong to this sign-in');
  return claims;
}

async function exchangeCode({ tokenEndpoint, code, redirectUri, clientId, clientSecret, verifier, local }) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    client_secret: clientSecret,
    code_verifier: verifier,
  });
  return fetchJson(tokenEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    local,
  });
}

const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const pkceChallenge = (verifier) => crypto.hash('sha256', verifier, 'base64url');

// Microsoft sign-in addresses shared by every organisation (or by personal accounts), not one university's.
const SHARED_TENANTS = new Set(['common', 'organizations', 'consumers', '9188040d-6c67-4c5b-b112-36a304b66dad']);
/** True when the Microsoft tenant is a shared one: anyone with any Microsoft account could sign in. */
const isSharedTenant = (sso) => sso.provider === 'microsoft' && SHARED_TENANTS.has(String(sso.tenantId || '').toLowerCase());

/** Issuer address for each provider choice in the back office. */
function issuerFor(sso) {
  if (sso.provider === 'microsoft') return sso.tenantId ? `https://login.microsoftonline.com/${sso.tenantId}/v2.0` : '';
  if (sso.provider === 'google') return 'https://accounts.google.com';
  return sso.issuer || '';
}

const lowerList = (v) => (Array.isArray(v) ? v : [v]).filter((x) => typeof x === 'string' && x).map((x) => x.toLowerCase());

function usedTwoSteps(claims, accepted = []) {
  const shown = [...lowerList(claims.amr), ...lowerList(claims.acr), ...lowerList(claims.acrs)];
  return lowerList(claims.amr).includes('mfa') || lowerList(accepted).some((v) => shown.includes(v));
}

module.exports = { allowedAlgs, usedTwoSteps, OidcError, fetchJson, discover, verifyIdToken, exchangeCode, randomToken, pkceChallenge, issuerFor, issuerMatches, isSharedTenant };
