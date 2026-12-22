'use strict';

/**
 * Sign-in edge cases found in the security review, checked piece by piece without a server
 * (the server-level ones live next to the flows they belong to):
 *   - the university sign-in accepts only the university's own Microsoft tenant, never a shared one
 *   - signing in on a browser ends the session that browser had before
 *   - a passkey with missing key parts is refused as bad data, not a server error
 */

const http = require('node:http');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const oidc = require('../../server/lib/oidc');
const { isSsoReady } = require('../../server/api/sso');
const { createAuth } = require('../../server/lib/auth');
const { createSessionStore } = require('../../server/lib/session');
const { createSecondStep } = require('../../server/lib/second-step');
const { parseCookies } = require('../../server/lib/http');
const { coseToJwk } = require('../../server/lib/webauthn');

const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

/** A key list on this computer, and a function that signs ID tokens with its key. */
async function keyServer() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const sign = (claims) => {
    const data = `${b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' })}.${b64(claims)}`;
    return `${data}.${crypto.sign('sha256', Buffer.from(data), privateKey).toString('base64url')}`;
  };
  return { jwksUri: `http://127.0.0.1:${server.address().port}/jwks`, sign, close: () => server.close() };
}

async function signInChecks({ check }) {
  await check('sso: a shared Microsoft endpoint (any organisation) is not accepted', async () => {
    const keys = await keyServer();
    try {
      const now = Math.floor(Date.now() / 1000);
      // Someone's own Microsoft organisation, with the university's email address put on its account.
      const tid = '11111111-2222-3333-4444-555555555555';
      const claims = {
        iss: `https://login.microsoftonline.com/${tid}/v2.0`, tid, aud: 'app', nonce: 'n1',
        email: 'admin@university.ac.th', iat: now, exp: now + 300,
      };
      const token = keys.sign(claims);
      const shared = 'https://login.microsoftonline.com/{tenantid}/v2.0';
      await assert.rejects(
        oidc.verifyIdToken(token, { jwksUri: keys.jwksUri, issuer: shared, clientId: 'app', nonce: 'n1' }),
        (err) => err.code === 'bad_claims',
      );
      // The same token is fine when that organisation is the one set up (the check itself works).
      const own = await oidc.verifyIdToken(token, { jwksUri: keys.jwksUri, issuer: claims.iss, clientId: 'app', nonce: 'n1' });
      assert.equal(own.email, 'admin@university.ac.th');

      const settingsWith = (tenantId) => ({
        get: () => ({ auth: { sso: { enabled: true, provider: 'microsoft', tenantId, clientId: 'app' } } }),
        secret: () => 'a-secret',
      });
      for (const shared of ['common', 'organizations', 'Consumers']) {
        assert.equal(isSsoReady(settingsWith(shared)), false, `${shared} is not one university`);
      }
      assert.equal(isSsoReady(settingsWith(tid)), true);
    } finally {
      keys.close();
    }
  });

  await check('sessions: signing in on a browser ends the session that browser had before', async () => {
    const sessions = createSessionStore({ ttlHours: 8 });
    const auth = createAuth({ db: {}, sessions, secureCookies: false });
    const res = { headers: {}, getHeader(n) { return this.headers[n]; }, setHeader(n, v) { this.headers[n] = v; } };
    const before = sessions.create('student-a'); // left signed in on a shared computer
    const req = { headers: { cookie: `scx_sid=${before}`, 'user-agent': 'Chrome/120 Windows' } };
    await auth.startSession(res, { id: 'student-b' }, req);
    assert.equal(sessions.get(before), null, 'the old cookie no longer signs anyone in');
    assert.equal(sessions.listUser('student-a').length, 0, 'and it is not left in that person\'s device list');
    assert.equal(sessions.listUser('student-b').length, 1);
  });

  await check('passkey: a key with missing parts is bad data (400), not a server error', async () => {
    for (const cose of [
      new Map([[1, 2], [3, -7], [-1, 1]]),
      new Map([[1, 2], [3, -7], [-1, 1], [-2, 'not bytes'], [-3, Buffer.alloc(32)]]),
      new Map([[1, 3], [3, -257]]),
    ]) {
      assert.throws(() => coseToJwk(cose), (err) => err.status === 400 && err.code === 'bad_passkey_data');
    }
  });

  await check('cookies: with https the sign-in cookies are __Host- (Secure, Path=/, no Domain); a name sent twice counts as none', async () => {
    assert.deepEqual(parseCookies('a=1; b=2; a=3; c=4; a=5'), { b: '2', c: '4' });
    const resOf = () => ({ headers: {}, getHeader(n) { return this.headers[n]; }, setHeader(n, v) { this.headers[n] = v; } });
    const sessions = createSessionStore({ ttlHours: 8 });
    const db = { async findUserById(id) { return { id, role: 'student' }; } };

    const secure = createAuth({ db, sessions, secureCookies: true });
    const res = resOf();
    await secure.startSession(res, { id: 'student-a' }, { headers: {} });
    const set = [].concat(res.headers['Set-Cookie'])[0];
    assert.match(set, /^__Host-scx_sid=[\w-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
    const token = set.split(';')[0].split('=')[1];
    const userOf = (cookie) => secure.currentUser({ headers: { cookie } }).then((u) => (u ? u.id : null));
    assert.equal(await userOf(`__Host-scx_sid=${token}`), 'student-a');
    assert.equal(await userOf(`scx_sid=${token}`), null, 'without the prefix (a cookie another subdomain could set) it is ignored');
    const planted = sessions.create('attacker');
    assert.equal(await userOf(`__Host-scx_sid=${planted}; __Host-scx_sid=${token}`), null, 'two of the same name: no session');
    assert.equal(await userOf(`__Host-scx_sid=${token}; __Host-scx_sid=${planted}`), null);

    const step = createSecondStep({ secure: true });
    const stepRes = resOf();
    step.begin(stepRes, { id: 'student-a' });
    const stepCookie = [].concat(stepRes.headers['Set-Cookie'])[0];
    assert.match(stepCookie, /^__Host-scx_2fa=[\w-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=300; Secure$/);
    assert.equal(step.peek({ headers: { cookie: stepCookie.split(';')[0] } }), 'student-a');
    assert.equal(step.peek({ headers: { cookie: stepCookie.split(';')[0].replace('__Host-', '') } }), null);

    const plain = createAuth({ db, sessions, secureCookies: false });
    const plainRes = resOf();
    await plain.startSession(plainRes, { id: 'student-b' }, { headers: {} });
    assert.match([].concat(plainRes.headers['Set-Cookie'])[0], /^scx_sid=[\w-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+$/, 'plain http (this computer) keeps the plain name');
    const plainStep = resOf();
    createSecondStep({ secure: false }).begin(plainStep, { id: 'student-b' });
    assert.match([].concat(plainStep.headers['Set-Cookie'])[0], /^scx_2fa=[\w-]+; Path=\/api\/auth; /);
  });
}

module.exports = { signInChecks };
