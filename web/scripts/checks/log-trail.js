// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { onSite } = require('./sign-in-rules');

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function until(look, ms = 8000) {
  const end = Date.now() + ms;
  let seen = look();
  while (!seen && Date.now() < end) {
    await sleep(50);
    seen = look();
  }
  return seen;
}

const historyOf = (site) => fs.readFileSync(path.join(site.privateDir, 'admin-audit.log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

function visitsOf(site) {
  const dir = path.join(site.privateDir, 'traffic');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.log')).flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l.slice(l.indexOf(' ') + 1))));
}

async function logTrailChecks({ check, root }) {
  await check('logs asvs3 16.2.1, 16.2.4, 16.3.1: one request has the same number and address in the history and in the record of visits, and a wrong password or code on the way to a change is written down', () => onSite(root, { env: { SCX_TRAFFIC_LOG_DAYS: '90' } }, async (site) => {
    const student = site.browser();
    assert.equal((await student.signIn('student')).status, 200);
    assert.equal((await student.call('POST', '/api/me/2fa/setup', { body: { password: 'not the password' } })).data.error, 'wrong_password');
    assert.equal((await student.call('POST', '/api/me/password', { body: { current: 'not the password', next: 'another long password 1' } })).data.error, 'wrong_password');
    assert.equal((await student.call('POST', '/api/me/2fa/setup', { body: { password: site.passwordOf('student') } })).status, 200);
    assert.equal((await student.call('POST', '/api/me/2fa/enable', { body: { code: '000000' } })).data.error, 'wrong_code');
    const lines = historyOf(site).filter((e) => ['password_proof_failed', 'two_factor_failed'].includes(e.action));
    assert.deepEqual(lines.map((e) => [e.action, e.name, e.ip]), [['password_proof_failed', '64000001', '127.0.0.1'], ['password_proof_failed', '64000001', '127.0.0.1'], ['two_factor_failed', '64000001', '127.0.0.1']]);
    assert.ok(lines.every((e) => /^[0-9a-f]{8}$/.test(e.request)), JSON.stringify(lines));
    assert.equal(new Set(lines.map((e) => e.request)).size, 3, 'each request has its own number');
    const wanted = ['/api/me/2fa/setup', '/api/me/password', '/api/me/2fa/enable'];
    const same = await until(() => {
      const visits = visitsOf(site);
      const found = lines.map((e) => (visits.find((v) => v.request === e.request) || {}).address);
      return found.every(Boolean) ? found : null;
    });
    assert.deepEqual(same, wanted);
  }));

  await check('logs asvs3 16.3.1: with the sign-in history switched off, who was let in and who was not is still in the server log', () => onSite(root, {}, async (site) => {
    const admin = site.browser();
    await admin.signIn('admin');
    assert.equal((await admin.call('POST', '/api/admin/features', { body: { changes: { signInStats: false }, password: site.passwordOf('admin') } })).status, 200);
    const person = site.browser();
    assert.equal((await person.signIn('teacher', 'not the password')).status, 401);
    assert.equal((await person.signIn('teacher')).status, 200);
    const seen = await until(() => {
      const lines = site.log().split('\n').filter((l) => l.includes('[sign-in]'));
      return lines.length >= 2 ? lines : null;
    });
    assert.match(seen[0], /^\S+ info \[sign-in\] refused \(wrong_password\): account \S+ by password from 127\.0\.0\.1 \(request [0-9a-f]{8}\)\r?$/);
    assert.match(seen[1], /^\S+ info \[sign-in\] let in: account \S+ by password from 127\.0\.0\.1 \(request [0-9a-f]{8}\)\r?$/);
    assert.ok(!site.log().includes('not the password'));
  }));

  await check('logs asvs3 16.2.4: the server log can be one JSON object a line, and a line written while a request is answered carries its number in both forms', async () => {
    const { lineOf } = require('../../server/lib/server-log');
    const { serve, nowServing, requestIdOf } = require('../../server/lib/request-context');
    const now = new Date('2027-01-02T03:04:05.678Z');
    const text = ['[mail] refused: 550 no\r\n2027-01-02T03:04:05.678Z info [auth] signed in\u001b[2J'];
    assert.deepEqual(JSON.parse(lineOf('warn', text, now, { json: true })), { at: '2027-01-02T03:04:05.678Z', level: 'warn', text: '[mail] refused: 550 no\n2027-01-02T03:04:05.678Z info [auth] signed in\\u001b[2J' });
    assert.equal(lineOf('warn', text, now, { json: true }).split('\n').length, 1);
    const req = {};
    const [id, plain, json] = await serve(req, '203.0.113.5', async () => {
      await sleep(5);
      return [nowServing().id, lineOf('info', ['first\nsecond'], now), lineOf('info', ['first'], now, { json: true })];
    });
    assert.equal(requestIdOf(req), id);
    assert.equal(plain, `2027-01-02T03:04:05.678Z info first (request ${id})\n    second`);
    assert.equal(JSON.parse(json).request, id);
    assert.equal(nowServing(), null);
  });
}

module.exports = { logTrailChecks };
