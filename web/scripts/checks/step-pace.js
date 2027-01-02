// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

async function serverPaceChecks({ check, root }) {
  const { startServer, send } = require('./fuzz-server');
  const { testPort } = require('../lib/ports');
  const s = await startServer({ root, port: await testPort() });
  try {
    await check('time between steps: on the running server a final step right after another request waits, one that comes later does not, and nobody is refused', async () => {
      const { SAMPLE_SEED } = require('../lib/fixtures');
      const person = JSON.parse(fs.readFileSync(SAMPLE_SEED, 'utf8')).users.find((u) => (u.role || 'student') === 'student' && u.active !== false && !u.mustChangePassword);
      const headers = { Origin: `http://127.0.0.1:${s.port}` };
      const inside = await send(s.port, { method: 'POST', path: '/api/auth/login', headers: { ...headers, 'Content-Type': 'application/json' }, body: { identifier: person.studentId, password: person.password } });
      assert.equal(inside.status, 200, inside.text);
      headers.Cookie = (inside.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
      const timed = async (request) => {
        const from = Date.now();
        const r = await send(s.port, { ...request, headers: { ...headers, ...(request.body ? { 'Content-Type': 'application/json' } : {}) } });
        return { status: r.status, ms: Date.now() - from };
      };
      const decide = () => timed({ method: 'POST', path: '/api/workflow/cases/wf_not_there_at_all/decide', body: { action: 'approve', version: 'x' } });
      const look = () => timed({ method: 'GET', path: '/api/workflow/inbox' });
      await decide();
      const warm = await decide();
      assert.equal(warm.status, 404);
      await new Promise((go) => { setTimeout(go, 700); });
      const calm = await decide();
      assert.equal((await look()).status, 200);
      const quick = await decide();
      assert.deepEqual([calm.status, quick.status], [404, 404], 'the step is done, not refused');
      assert.ok(quick.ms >= 400, `right after another request: ${quick.ms} ms`);
      assert.ok(calm.ms < quick.ms, `after a pause: ${calm.ms} ms, else ${quick.ms} ms`);
      for (const pause of [0, 20, 150, 400]) {
        await look();
        const first = decide();
        await new Promise((go) => { setTimeout(go, pause); });
        assert.deepEqual([(await first).status, (await decide()).status], [404, 404], `pressed twice, ${pause} ms apart`);
        assert.deepEqual((await Promise.all([decide(), decide()])).map((r) => r.status), [404, 404], 'pressed twice at once');
      }
      const many = await Promise.all(Array.from({ length: 8 }, decide));
      assert.ok(many.filter((r) => r.status === 429).length >= 3, many.map((r) => r.status).join(' '));
      assert.ok(many.filter((r) => r.status === 404).length >= 3, 'the first ones are done one after the other');
    });
  } finally {
    await s.stop();
  }
}

async function stepPaceChecks({ check, root }) {
  await check('time between steps: every step on the list is a route of the server', async () => {
    const { FINAL_STEPS } = require('../../server/lib/step-pace');
    const dir = path.join(root, 'server', 'api');
    const src = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
    for (const step of FINAL_STEPS) {
      const [method, pattern] = step.split(' ');
      assert.ok(src.includes(`route('${method}', '${pattern}'`), step);
    }
    assert.ok(FINAL_STEPS.size >= 15);
  });

  await check('time between steps: the wait is only the rest of the time, for each person and system apart, and ends in order', async () => {
    const { createStepPace } = require('../../server/lib/step-pace');
    let t = 1000000;
    const waits = [];
    const make = (minMs) => createStepPace({ minMs, now: () => t, wait: async (ms) => { waits.push(ms); } });
    const pace = make(500);
    const submit = '/api/registration/me/cart/submit';
    const step = async (who = 'a', at = submit) => {
      waits.length = 0;
      await pace.finalStep(who, at);
      return waits[0] || 0;
    };
    assert.equal(await step(), 0, 'the first request ever');
    pace.stepDone('a', submit);
    t += 2000;
    pace.stepDone('a', '/api/registration/me/cart');
    t += 120;
    assert.equal(await step(), 380, 'a program: 120 ms after the cart was saved');
    pace.stepDone('a', submit);
    assert.equal(await step('b'), 0, 'another person');
    assert.equal(await step('a', '/api/bookings'), 0, 'another system');
    t += 5000;
    assert.equal(await step(), 0, 'a person who took a moment');
    assert.deepEqual([await step(), await step(), await step()], [500, 1000, 1500]);
    await assert.rejects(pace.finalStep('a', submit), (e) => e.status === 429 && e.retryAfter >= 1);
    t += 3000;
    assert.equal(await step(), 0);
    pace.stepDone('a', '/api/me');
    pace.stepDone(null, submit);
    assert.equal(pace.kept(), 3, 'only people in systems that have such steps are remembered');
    const off = make(0);
    off.stepDone('a', submit);
    waits.length = 0;
    await off.finalStep('a', submit);
    await off.finalStep('a', submit);
    assert.deepEqual([waits.length, off.kept()], [0, 0]);
    for (const wrong of [undefined, 'x', -1, 99999]) {
      const p = make(wrong);
      p.stepDone('a', submit);
      waits.length = 0;
      await p.finalStep('a', submit);
      assert.deepEqual(waits, [500], String(wrong));
    }
  });

  await serverPaceChecks({ check, root });
}

module.exports = { stepPaceChecks };
