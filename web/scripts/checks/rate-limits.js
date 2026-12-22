'use strict';

/**
 * Rate limits. Runs last, because it uses up the limits of the accounts it tries.
 */

const assert = require('node:assert/strict');
const { createRateLimits } = require('../../server/lib/rate-limits');
const { createFailureLock } = require('../../server/lib/rate-limit');

async function rateLimitChecks({ check, call, signIn }) {
  await check('rate limit: each limit counts on its own and says how long to wait', async () => {
    const limits = createRateLimits({ rateLimits: { downloads: { maxPerWindow: 3, windowMinutes: 10 } } });
    for (let i = 0; i < 3; i++) limits.take('downloads', 'a');
    assert.throws(() => limits.take('downloads', 'a'), (err) => err.status === 429 && err.code === 'too_many_downloads' && err.retryAfter > 500);
    assert.doesNotThrow(() => limits.take('downloads', 'b'), 'another account is not affected');
    assert.doesNotThrow(() => limits.take('uploads', 'a'), 'another kind of limit is not affected');
  });

  await check('rate limit: wrong passwords for one account wait longer each time, up to the longest wait', async () => {
    const lock = createFailureLock({ settings: () => ({ maxFailures: 2, firstWaitMinutes: 1, maxWaitMinutes: 3 }), windowMinutes: 15 });
    const trip = () => [lock.fail('id:a'), lock.fail('id:a')];
    assert.equal(lock.waitFor('id:a'), 0);
    assert.deepEqual(trip(), [0, 60], 'the second failure starts a one-minute wait');
    assert.ok(lock.waitFor('id:a') > 55 && lock.waitFor('id:a') <= 60);
    assert.deepEqual(trip(), [0, 120], 'then twice as long');
    assert.deepEqual(trip(), [0, 180], 'then no longer than the longest wait');
    assert.deepEqual(trip(), [0, 180]);
    assert.equal(lock.waitFor('id:b'), 0, 'another account is not affected');
    lock.fail('id:b');
    lock.succeed('id:b');
    assert.equal(lock.fail('id:b'), 0, 'a success clears the count');
    lock.succeed('id:a');
    assert.ok(lock.waitFor('id:a') > 0, 'but not a wait that is running (for addresses the account has not used)');
  });

  await check('rate limit: the wrong-password lock is saved and read back (a restart keeps the wait and the doubling)', async () => {
    let changes = 0;
    const settings = () => ({ maxFailures: 2, firstWaitMinutes: 10, maxWaitMinutes: 60 });
    const lock = createFailureLock({ settings, windowMinutes: 15, onChange: () => { changes += 1; } });
    assert.equal(lock.trips('id:a'), 0);
    lock.fail('id:a');
    lock.fail('id:a');
    assert.equal(lock.trips('id:a'), 1, 'the first wait in a row');
    lock.fail('id:b');
    assert.equal(changes, 3, 'each change is reported, so it can be saved');
    const rows = JSON.parse(JSON.stringify(lock));
    assert.equal(rows.length, 2);
    const again = createFailureLock({ settings, windowMinutes: 15, saved: [...rows, ['id:junk', 'x', {}, -1], 'junk', [42], null] });
    assert.ok(again.waitFor('id:a') > 590 && again.waitFor('id:a') <= 600, 'the wait goes on');
    assert.equal(again.trips('id:a'), 1);
    assert.equal(again.toJSON().length, 2, 'odd rows are left out');
    assert.equal(again.fail('id:b'), 600, 'the count goes on: the second failure starts the first wait');
    again.fail('id:a');
    assert.equal(again.fail('id:a'), 1200, 'and the doubling goes on');
    assert.equal(again.trips('id:a'), 2);
  });

  await check('rate limit: profile picture changes are limited per account', async () => {
    await signIn('64000001', 'scholaryx-demo');
    let last;
    for (let i = 0; i < 25; i++) {
      last = await call('POST', '/api/me/avatar/delete', { body: {} });
      if (last.status === 429) break;
    }
    assert.equal(last.status, 429);
    assert.equal(last.data.error, 'too_many_changes');
    assert.ok(Number(last.headers.get('retry-after')) > 0, 'says how long to wait');
  });

  await check('rate limit: one account calling too fast is stopped; other accounts are not', async () => {
    await signIn('test@example.org', 'long-enough-pw');
    let last;
    let calls = 0;
    for (; calls < 400; calls++) {
      last = await call('GET', '/api/me');
      if (last.status === 429) break;
    }
    assert.equal(last.status, 429, 'never stopped');
    assert.ok(calls <= 300, `stopped only after ${calls} calls`);
    assert.equal(last.data.error, 'too_many_requests');
    const wait = Number(last.headers.get('retry-after'));
    assert.ok(wait > 0 && wait <= 60, `Retry-After ${wait}`);
    await signIn('staff-001', 'scholaryx-staff');
    assert.equal((await call('GET', '/api/me')).status, 200);
  });
}

module.exports = { rateLimitChecks };
