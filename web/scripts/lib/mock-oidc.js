'use strict';

/**
 * A tiny OpenID Connect provider for tests (stands in for Microsoft/Google).
 * It signs real RS256 ID tokens and checks PKCE, client secret and redirect address.
 * Never use it for real sign-ins.
 *
 *   const idp = await startMockOidc();
 *   idp.issuer, idp.clientId, idp.clientSecret
 *   idp.state.user = { email, name, student_id, sub }   // who "signs in" (sub: by default made from the email)
 *   idp.state.tweak = { claims: {...}, badSig: true, deny: true }   // to test failures
 */

const http = require('node:http');
const crypto = require('node:crypto');

const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

function startMockOidc({ clientId = 'scholaryx-test', clientSecret = 'test-secret-value' } = {}) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'mock-key-1', use: 'sig', alg: 'RS256' };
  const codes = new Map();
  const state = {
    user: { email: 'jirayu.j@example.edu', name: 'จิรายุ ใจดี', student_id: '64000001' },
    tweak: {},
  };
  let issuer = '';

  function sign(claims, { badSig = false } = {}) {
    const data = `${b64({ alg: 'RS256', kid: 'mock-key-1', typ: 'JWT' })}.${b64(claims)}`;
    let sig = crypto.sign('sha256', Buffer.from(data), privateKey);
    if (badSig) sig = Buffer.from(sig.map((x, i) => (i === 5 ? x ^ 0xff : x)));
    return `${data}.${sig.toString('base64url')}`;
  }

  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, issuer);
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(res, 200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ['code'],
        id_token_signing_alg_values_supported: ['RS256'],
      });
    }
    if (url.pathname === '/jwks') return json(res, 200, { keys: [jwk] });

    if (url.pathname === '/authorize') {
      const p = url.searchParams;
      const back = new URL(p.get('redirect_uri'));
      if (p.get('client_id') !== clientId) return json(res, 400, { error: 'unauthorized_client' });
      if (state.tweak.deny) {
        back.search = new URLSearchParams({ error: 'access_denied', state: p.get('state') }).toString();
      } else {
        const code = crypto.randomBytes(16).toString('hex');
        codes.set(code, {
          nonce: p.get('nonce'),
          challenge: p.get('code_challenge'),
          redirectUri: p.get('redirect_uri'),
          user: { ...state.user },
        });
        back.search = new URLSearchParams({ code, state: p.get('state') }).toString();
      }
      res.writeHead(302, { Location: back.toString() });
      return res.end();
    }

    if (url.pathname === '/token' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const f = new URLSearchParams(body);
        const entry = codes.get(f.get('code'));
        codes.delete(f.get('code'));
        if (!entry) return json(res, 400, { error: 'invalid_grant', error_description: 'unknown code' });
        if (f.get('client_id') !== clientId || f.get('client_secret') !== clientSecret) {
          return json(res, 401, { error: 'invalid_client', error_description: 'wrong client secret' });
        }
        if (f.get('redirect_uri') !== entry.redirectUri) return json(res, 400, { error: 'invalid_grant', error_description: 'redirect mismatch' });
        const check = crypto.createHash('sha256').update(f.get('code_verifier') || '').digest('base64url');
        if (check !== entry.challenge) return json(res, 400, { error: 'invalid_grant', error_description: 'PKCE failed' });
        const now = Math.floor(Date.now() / 1000);
        const claims = {
          iss: issuer,
          aud: clientId,
          sub: entry.user.sub || `sub-${entry.user.email}`,
          email: entry.user.email,
          email_verified: true,
          name: entry.user.name,
          student_id: entry.user.student_id,
          nonce: entry.nonce,
          iat: now,
          exp: now + 300,
          ...(state.tweak.claims || {}),
        };
        return json(res, 200, { access_token: 'mock', token_type: 'Bearer', id_token: sign(claims, state.tweak) });
      });
      return undefined;
    }
    return json(res, 404, { error: 'not_found' });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      issuer = `http://127.0.0.1:${server.address().port}`;
      resolve({ issuer, clientId, clientSecret, state, close: () => server.close() });
    });
  });
}

module.exports = { startMockOidc };
