'use strict';

const assert = require('node:assert/strict');
const { createSignIns, RETENTION_DAYS } = require('../../server/lib/sign-ins');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function signInHistoryChecks({ check, call, signIn, signOut }) {
  const month = new Date().toISOString().slice(0, 7);
  const settle = () => sleep(150);
  const callAfterLimit = async (...args) => {
    const first = await call(...args);
    if (first.status !== 429 || first.data.error !== 'too_many_requests') return first;
    await sleep((Math.min(Number(first.headers.get('retry-after')) || 60, 65) + 1) * 1000);
    return call(...args);
  };

  await check('sign-in history: a good and a failed sign-in are kept for the person, with method, address and device', async () => {
    signOut();
    await call('POST', '/api/auth/login', { body: { identifier: '64000001', password: 'not-the-password' }, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36' } });
    await signIn('64000001', 'scholaryx-demo');
    await settle();
    const r = await call('GET', `/api/me/sign-ins?month=${month}`);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.month, month);
    assert.ok(r.data.months.includes(month));
    const failed = r.data.signIns.find((s) => !s.ok && s.method === 'password');
    const good = r.data.signIns.find((s) => s.ok && s.method === 'password');
    assert.ok(failed && failed.reason === 'wrong_password', 'the wrong password is listed with its reason');
    assert.ok(good, 'the good sign-in is listed');
    assert.ok(good.ip && good.device, 'address and device label are kept');
    assert.ok(r.data.signIns.every((s) => !('userId' in s) && !('id' in s)));
    assert.ok(r.data.signIns[0].at >= r.data.signIns[r.data.signIns.length - 1].at, 'newest first');
  });

  await check('sign-in history: a name that is not an account is not kept, and nobody sees the rows of another person', async () => {
    const list = async () => (await call('GET', `/api/me/sign-ins?month=${month}`)).data.signIns;
    await signIn('staff-001', 'scholaryx-staff');
    await settle();
    const staffBefore = (await list()).length;
    signOut();
    await call('POST', '/api/auth/login', { body: { identifier: 'nobody-at-all-1', password: 'x' } });
    await call('POST', '/api/auth/login', { body: { identifier: '64000001', password: 'wrong-again-1' } });
    await settle();
    await signIn('staff-001', 'scholaryx-staff');
    await settle();
    assert.equal((await list()).length, staffBefore + 1, 'only the own new sign-in of the staff member was added');
    await signIn('64000001', 'scholaryx-demo');
    await settle();
    const mine = await call('GET', `/api/me/sign-ins?month=${month}`);
    assert.ok(mine.data.signIns.length >= 2);
    const other = await call('GET', `/api/me/sign-ins?month=${month}&userId=staff-001`);
    assert.deepEqual(other.data.signIns, mine.data.signIns, 'a user id in the address changes nothing');
  });

  await check('sign-in history: the month filter and bad months', async () => {
    await signIn('64000001', 'scholaryx-demo');
    const old = await call('GET', '/api/me/sign-ins?month=1999-01');
    assert.equal(old.status, 200);
    assert.deepEqual(old.data.signIns, []);
    for (const bad of ['2026-13', '26-01', 'abc', '2026-1']) {
      assert.equal((await call('GET', `/api/me/sign-ins?month=${bad}`)).status, 400, bad);
    }
    signOut();
    assert.equal((await call('GET', '/api/me/sign-ins')).status, 401);
  });

  await check('sign-in history: rows older than the retention time are deleted by the job, newer ones stay', async () => {
    const rows = [];
    const db = {
      async addSignIn(r) { rows.push(r); },
      async deleteSignInsBefore(iso) {
        const before = rows.length;
        const keep = rows.filter((r) => r.at >= iso);
        rows.length = 0;
        rows.push(...keep);
        return before - keep.length;
      },
    };
    const signIns = createSignIns({ db, features: { on: () => true }, config: {} });
    const now = Date.parse('2026-11-22T00:00:00Z');
    const day = 86400000;
    await db.addSignIn({ userId: 'u1', at: new Date(now - (RETENTION_DAYS + 1) * day).toISOString() });
    await db.addSignIn({ userId: 'u1', at: new Date(now - (RETENTION_DAYS - 1) * day).toISOString() });
    assert.equal((await signIns.prune(null, now)).removed, 1);
    assert.equal(rows.length, 1);
    assert.equal(RETENTION_DAYS, 180);
  });

  await check('sign-in history: a flood of refused or wrong attempts gives a bounded number of rows and never hides a real sign-in', async () => {
    const rows = [];
    const db = {
      async addSignIn(r) { rows.push({ ...r, at: new Date().toISOString() }); },
      async listSignIns(userId, { ok = null, limit = 500 } = {}) {
        return rows.filter((r) => r.userId === userId && (ok === null || r.ok === ok)).slice(0, limit).reverse();
      },
      async signInMonths() { return [month]; },
    };
    const signIns = createSignIns({ db, features: { on: () => true }, config: {} });
    const user = { id: 'victim' };
    const from = (n) => ({ headers: {}, socket: { remoteAddress: '203.0.113.' + (n % 250) } });
    for (let i = 0; i < 2000; i++) signIns.record(from(7), user, { ok: false, method: 'password', reason: 'too_many_attempts' });
    await sleep(20);
    assert.equal(rows.length, 1, 'refused attempts from one address in one window make one row');
    for (let i = 0; i < 3000; i++) signIns.record(from(i), user, { ok: false, method: 'password', reason: i % 2 ? 'wrong_password' : 'too_many_attempts' });
    await sleep(20);
    assert.ok(rows.length <= 50, 'at most 50 failed rows per account per day, got ' + rows.length);
    for (let i = 0; i < 3; i++) signIns.record(from(i), user, { ok: true, method: 'password' });
    await sleep(20);
    assert.equal(rows.filter((r) => r.ok).length, 3, 'successful sign-ins are always recorded');

    const routes = {};
    require('../../server/api/sign-ins').register((m, u, h) => { routes[m + ' ' + u] = h; }, {
      db, settings: { privateDir: '' }, signIns, jobs: { has: () => true, every() {} },
    });
    for (let i = 0; i < 600; i++) rows.push({ userId: 'victim', ok: false, method: 'password', reason: 'wrong_password', ip: '', device: '', at: new Date(Date.now() + 1000 + i).toISOString() });
    const r = await routes['GET /api/me/sign-ins']({ user, query: new URLSearchParams('month=' + month) });
    assert.equal(r.signIns.length, 500);
    assert.equal(r.signIns.filter((x) => x.ok).length, 3, 'every success stays in the list after a flood');
  });

  await check('sign-in history: the day for the overview starts at midnight of the site time zone, whatever the machine zone is', async () => {
    const signIns = createSignIns({ db: {}, features: { on: () => true }, config: {} });
    assert.equal(signIns.dayStart('Asia/Bangkok', Date.parse('2026-11-22T20:00:00Z')), '2026-11-22T17:00:00.000Z');
    assert.equal(signIns.dayStart('Asia/Bangkok', Date.parse('2026-11-22T10:00:00Z')), '2026-11-21T17:00:00.000Z');
    assert.equal(signIns.dayStart('Asia/Bangkok', Date.parse('2026-11-22T16:59:59Z')), '2026-11-21T17:00:00.000Z');
    assert.equal(signIns.dayStart('UTC', Date.parse('2026-11-22T20:00:00Z')), '2026-11-22T00:00:00.000Z');
    assert.equal(signIns.dayStart('not/a-zone', Date.parse('2026-11-22T10:00:00Z')), '2026-11-21T17:00:00.000Z');
  });

  await check('sign-in history: switched off means the route is 404, nothing more is recorded and the data stays', async () => {
    await signIn('64000001', 'scholaryx-demo');
    await settle();
    const count = async () => (await call('GET', `/api/me/sign-ins?month=${month}`)).data.signIns.filter((s) => s.method === 'password' && s.ok).length;
    const before = await count();
    signOut();
    await call('POST', '/api/auth/login', { body: { identifier: 'admin', password: 'scholaryx-admin' } });
    const off = await callAfterLimit('POST', '/api/admin/features', { body: { changes: { signInStats: false }, password: 'scholaryx-admin' } });
    assert.equal(off.status, 200, JSON.stringify(off.data));
    signOut();
    await signIn('64000001', 'scholaryx-demo');
    assert.equal((await call('GET', '/api/me/sign-ins')).status, 404);
    assert.equal((await call('GET', '/sign-ins')).status, 404);
    signOut();
    await call('POST', '/api/auth/login', { body: { identifier: 'admin', password: 'scholaryx-admin' } });
    const on = await callAfterLimit('POST', '/api/admin/features', { body: { changes: { signInStats: true }, password: 'scholaryx-admin' } });
    assert.equal(on.status, 200, JSON.stringify(on.data));
    signOut();
    await signIn('64000001', 'scholaryx-demo');
    await settle();
    assert.equal(await count(), before + 1, 'earlier rows stay; the sign-in made while it was off was not recorded');
  });
}

module.exports = { signInHistoryChecks };
