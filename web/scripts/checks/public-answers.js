// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const from = (address) => ({ headers: {}, socket: { remoteAddress: address } });
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

async function publicAnswerChecks({ check }) {
  await check('forgot password: the answer is ready before the account is looked up, so its time tells nothing; the link is made after it, and a failure there reaches nobody', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-answers-'));
    const error = console.error;
    try {
      const did = [];
      const people = {
        known: { id: 'u1', studentId: 'known', name: 'Known', email: 'known@example.org', passwordHash: 'x', active: true },
        off: { id: 'u2', studentId: 'off', name: 'Off', email: 'off@example.org', passwordHash: 'x', active: false },
      };
      const routes = {};
      require('../../server/api/reset').register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
        db: {
          async findUserByLogin(login) {
            did.push(`look ${login}`);
            if (login === 'broken') throw new Error('down for Secret-77');
            return people[login] || null;
          },
          async updateUser() {},
        },
        auth: {}, config: { app: { server: {} } }, rateLimits: { take() {} },
        settings: { privateDir: tmp, audit: (e) => did.push(e.action) },
        mail: { passwordResetReady: () => true, passwordReset: (u) => did.push(`mail ${u.studentId}`) },
      });
      const said = [];
      console.error = (text) => said.push(text);
      const ask = async (identifier) => {
        const res = new EventEmitter();
        did.length = 0;
        const answer = await routes['POST /api/auth/forgot']({ req: from('203.0.113.5'), res, body: { identifier } });
        const before = [...did];
        res.emit('close');
        await wait(300);
        return { answer, before, after: [...did] };
      };
      assert.deepEqual(await ask('known'), { answer: { ok: true }, before: [], after: ['look known', 'mail known', 'password_reset_requested'] });
      assert.deepEqual(await ask('nobody'), { answer: { ok: true }, before: [], after: ['look nobody'] });
      assert.deepEqual(await ask('off'), { answer: { ok: true }, before: [], after: ['look off'] });
      assert.deepEqual(await ask('broken'), { answer: { ok: true }, before: [], after: ['look broken'] });
      assert.equal(said.length, 1);
      assert.ok(!said[0].includes('Secret-77') && !said[0].includes('broken'), said[0]);
    } finally {
      console.error = error;
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  await check('document check: one address checks 30 codes a minute and 500 a day, right and wrong codes alike; another address is not affected', async () => {
    const verify = require('../../server/api/verify');
    const file = { id: '0123456789abcdef0123', kind: 'issued', requestId: 'r1', name: 'letter.pdf', createdAt: '2026-11-20T00:00:00.000Z', sha256: 'aa', size: 10 };
    const secret = { nationalId: '1103700000000', email: 'ann@example.org', birthDate: '2005-01-02' };
    let looked = 0;
    const db = {
      getFile: async (id) => { looked += 1; return id === file.id ? file : null; },
      getRequestById: async () => ({ status: 'approved', item: { title: { en: 'Letter' } }, reference: 'R-1', student: { name: 'Ann Lee', studentId: '64000001', ...secret }, contact: secret, history: [], updatedAt: file.createdAt }),
    };
    let handler = null;
    verify.register((m, p, h) => { handler = h; }, { db });
    const ask = (code, address = '203.0.113.6') => handler({ req: from(address), params: { code } }).then((out) => ({ status: 200, out }), (err) => ({ status: err.status, code: err.code, retryAfter: err.retryAfter }));
    const good = await ask(file.id);
    assert.equal(good.status, 200);
    for (const value of [...Object.values(secret), 'Lee', '64000001']) assert.ok(!JSON.stringify(good.out).includes(value), value);
    const missing = await ask('ffffffffffffffffffff');
    const malformed = await ask('not a code');
    assert.deepEqual(missing, malformed, 'a wrong code and one that does not exist get the same answer');
    for (let i = 3; i < verify.PER_MINUTE; i += 1) assert.equal((await ask('ffffffffffffffffffff')).status, 404);
    const before = looked;
    const over = await ask(file.id);
    assert.deepEqual([over.status, over.code], [429, 'too_many_requests']);
    assert.ok(over.retryAfter > 0);
    assert.equal(looked, before, 'nothing is looked up over the limit');
    assert.equal((await ask(file.id, '203.0.113.7')).status, 200);
    assert.deepEqual([verify.PER_MINUTE, verify.PER_DAY], [30, 500]);
  });
}

module.exports = { publicAnswerChecks };
