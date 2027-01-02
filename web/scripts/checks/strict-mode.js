// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const http = require('node:http');
const assert = require('node:assert/strict');
const { onSite } = require('./sign-in-rules');

const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
const codeOf = (promise) => promise.then(() => 'ok', (err) => err.code || String(err.stack));

async function inMode(strict, run) {
  const before = process.env.SCX_STRICT;
  if (strict) process.env.SCX_STRICT = '1';
  else delete process.env.SCX_STRICT;
  try {
    return await run();
  } finally {
    if (before === undefined) delete process.env.SCX_STRICT;
    else process.env.SCX_STRICT = before;
  }
}

async function signer(alg, bits = 2048) {
  const { privateKey, publicKey } = alg === 'ES256' ? crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }) : crypto.generateKeyPairSync('rsa', { modulusLength: bits });
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg }] }));
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const key = {
    RS256: privateKey,
    PS256: { key: privateKey, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 },
    ES256: { key: privateKey, dsaEncoding: 'ieee-p1363' },
  }[alg];
  const now = Math.floor(Date.now() / 1000);
  const data = `${b64({ alg, kid: 'k1' })}.${b64({ iss: 'https://idp.example.edu', aud: 'app', nonce: 'n1', sub: 's1', iat: now, exp: now + 600 })}`;
  const token = `${data}.${crypto.sign('sha256', Buffer.from(data), key).toString('base64url')}`;
  return { token, publicKey, privateKey, jwksUri: `http://127.0.0.1:${server.address().port}/jwks`, close: () => server.close() };
}

async function strictRuleChecks({ check, root }) {
  const totp = require('../../server/lib/totp');
  const oidc = require('../../server/lib/oidc');
  const webauthn = require('../../server/lib/webauthn');

  await check('strict mode asvs3 6.5.5: a code from the app counts only while the app shows it', async () => {
    const secret = totp.newSecret();
    const now = 1800000015000;
    const read = (at) => totp.verify(secret, totp.codeAt(secret, at), { now }) !== null;
    assert.deepEqual(await inMode(false, () => [read(now - 30000), read(now), read(now + 30000)]), [true, true, true]);
    assert.deepEqual(await inMode(true, () => [read(now - 30000), read(now), read(now + 30000)]), [false, true, false]);
  });

  await check('strict mode asvs3 11.4.1, 11.5.1: a new set-up uses SHA-256, backup codes and temporary passwords have 128 bits, and the long code opens the account', async () => {
    const { temporaryPassword } = require('../../server/lib/password');
    assert.deepEqual([await inMode(false, () => temporaryPassword().length), await inMode(true, () => temporaryPassword().length)], [14, 24]);
    assert.ok(24 * Math.log2(56) >= 128 && 28 * Math.log2(31) >= 128);
    assert.ok((await inMode(false, () => totp.newBackupCodes(2))).codes.every((c) => /^[a-z2-9]{4}-[a-z2-9]{4}$/.test(c)));
    await onSite(root, { env: { SCX_STRICT: '1' } }, async (site) => {
      const b = site.browser();
      await b.signIn('student');
      const password = site.passwordOf('student');
      const setup = await b.call('POST', '/api/me/2fa/setup', { body: { password } });
      const url = new URL(setup.data.otpauth);
      assert.deepEqual([url.searchParams.get('algorithm'), totp.base32Decode(setup.data.secret).length], ['SHA256', 32]);
      const left = 30000 - (Date.now() % 30000);
      if (left < 5000) await new Promise((resolve) => { setTimeout(resolve, left + 50); });
      assert.equal((await b.call('POST', '/api/me/2fa/enable', { body: { code: totp.codeAt(setup.data.secret) } })).data.error, 'wrong_code', 'not a SHA-1 code');
      const on = await b.call('POST', '/api/me/2fa/enable', { body: { code: totp.codeAt(setup.data.secret, Date.now(), 'SHA256') } });
      assert.equal(on.status, 200, JSON.stringify(on.data));
      assert.ok(on.data.backupCodes.every((c) => /^(?:[a-z2-9]{4}-){6}[a-z2-9]{4}$/.test(c)), on.data.backupCodes[0]);
      const again = site.browser();
      await again.signIn('student');
      assert.equal((await again.call('GET', '/api/me')).status, 401);
      const opened = await again.call('POST', '/api/auth/2fa', { body: { code: on.data.backupCodes[0] } });
      assert.equal(opened.status, 200, JSON.stringify(opened.data));
      assert.equal((await again.call('GET', '/api/me')).status, 200);
    });
  });

  await check('strict mode asvs3 11.2.3, 11.6.1: a university token signed with RS256 or a short key is refused, and PS256 with 3072 bits and ES256 are read in both modes', async () => {
    const made = { RS256: await signer('RS256', 3072), 'PS256 short': await signer('PS256', 2048), PS256: await signer('PS256', 3072), ES256: await signer('ES256') };
    try {
      const read = async () => Object.fromEntries(await Promise.all(Object.entries(made).map(async ([name, s]) => [name, await codeOf(oidc.verifyIdToken(s.token, { jwksUri: s.jwksUri, issuer: 'https://idp.example.edu', clientId: 'app', nonce: 'n1', local: true }))])));
      assert.deepEqual(await inMode(false, read), { RS256: 'ok', 'PS256 short': 'ok', PS256: 'ok', ES256: 'ok' });
      assert.deepEqual(await inMode(true, read), { RS256: 'bad_token', 'PS256 short': 'bad_token', PS256: 'ok', ES256: 'ok' });
      const passkey = { alg: -257, jwk: made.RS256.publicKey.export({ format: 'jwk' }) };
      const data = Buffer.from('signed');
      const signature = crypto.sign('sha256', data, made.RS256.privateKey);
      const verify = () => [webauthn.verifySignature(passkey, data, signature), webauthn.algorithms().includes(-257)];
      assert.deepEqual([await inMode(false, verify), await inMode(true, verify)], [[true, true], [false, false]]);
    } finally {
      for (const s of Object.values(made)) s.close();
    }
  });

  await check('strict mode asvs3 11.6.1: a provider that only signs with RS256 is refused when it is set up, and the reason is said', async () => {
    const { startMockOidc } = require('../lib/mock-oidc');
    const { testConnection } = require('../../server/api/sso');
    const idp = await startMockOidc();
    try {
      const run = () => testConnection({ provider: 'other', issuer: idp.issuer });
      assert.equal((await inMode(false, run)).issuer, idp.issuer);
      await assert.rejects(inMode(true, run), /SCX_STRICT.*PS256 or ES256.*RS256/);
    } finally {
      await idp.close();
    }
  });

  await check('strict mode asvs3 10.5.2: a university account found by its email opens no account until the owner linked it', async () => {
    const { linkProblem } = require('../../server/api/sso');
    const user = { id: 'u1', role: 'student' };
    const why = (strict, owner) => inMode(strict, () => linkProblem(user, 'https://idp.example.edu|s1', owner));
    assert.deepEqual([await why(false, null), await why(true, null), await why(true, { id: 'u2' }), await why(true, user)], ['', 'link_first', 'link_first', '']);
  });

  await check('strict mode asvs3 14.2.1: calendar links, whose address holds a key, are not made and not answered; the calendar file still is', async () => {
    const { calendarWorld } = require('./calendar');
    const w = await calendarWorld(root);
    try {
      const user = await w.user('student');
      const body = { name: 'Mine', sources: ['bookings'], lang: 'en' };
      const make = () => w.call('POST', '/api/calendar/feeds', { user, body });
      const made = await inMode(false, make);
      assert.equal(made.status, 201, String(made.err && made.err.stack));
      const seen = async () => [(await w.call('GET', '/api/calendar/feeds', { user })).out.links, (await w.fetchFeed(made.out.url)).status, (await make()).status, (await w.call('GET', '/api/calendar/file', { user })).status];
      assert.deepEqual(await inMode(true, seen), [false, 404, 404, 200]);
      assert.deepEqual(await inMode(false, seen), [true, 200, 201, 200]);
    } finally {
      w.cleanup();
    }
  });
}

async function strictModeChecks({ check, root }) {
  await check('strict mode: it is on only when SCX_STRICT is exactly 1, and off when nothing is set', () => {
    const { isStrict } = require('../../server/lib/strict-mode');
    assert.equal(isStrict({ SCX_STRICT: '1' }), true);
    for (const env of [{}, { SCX_STRICT: '' }, { SCX_STRICT: '0' }, { SCX_STRICT: 'true' }, { SCX_STRICT: ' 1' }, null]) assert.equal(isStrict(env), false, JSON.stringify(env));
    const before = process.env.SCX_STRICT;
    try {
      delete process.env.SCX_STRICT;
      assert.equal(isStrict(), false);
      process.env.SCX_STRICT = '1';
      assert.equal(isStrict(), true);
    } finally {
      if (before === undefined) delete process.env.SCX_STRICT;
      else process.env.SCX_STRICT = before;
    }
  });
  await strictRuleChecks({ check, root });
}

module.exports = { strictModeChecks };
