'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { attendanceWorld } = require('./attendance');

async function attendanceQrChecks({ check, root }) {
  const Q = require('../../server/lib/attendance/qr');
  const w = await attendanceWorld(root);
  const { x, db, user, refused, section, clock } = w;
  try {
    await check('attendance QR: a token and a 6-digit code are accepted for the current and the previous 15-second step only', async () => {
      const secret = Q.newSecret();
      const id = 'ats_00000000-0000-4000-8000-000000000000';
      const t0 = 1_800_000_000_000;
      const step = Q.stepOf(t0);
      const token = Q.tokenOf(secret, id, step);
      const code = Q.codeOf(secret, id, step);
      assert.match(token, /^[A-Za-z0-9_-]{22}$/);
      assert.match(code, /^\d{6}$/);
      assert.equal(Q.validToken(secret, id, token, t0), true);
      assert.equal(Q.validToken(secret, id, token, t0 + 15000), true, 'previous step');
      assert.equal(Q.validToken(secret, id, token, t0 + 30000), false, 'two steps later');
      assert.equal(Q.validToken(secret, id, token, t0 - 15000), false, 'a future token');
      assert.equal(Q.validCode(secret, id, code, t0 + 15000), true);
      assert.equal(Q.validCode(secret, id, code, t0 + 30000), false);
      assert.equal(Q.validToken(Q.newSecret(), id, token, t0), false, 'another session secret');
      assert.equal(Q.validToken(secret, id, `${token.slice(0, 21)}A` === token ? `${token.slice(0, 21)}B` : `${token.slice(0, 21)}A`, t0), false);
      assert.equal(Q.same('abc', 'abcd'), false);
      const src = fs.readFileSync(path.join(root, 'server', 'lib', 'attendance', 'qr.js'), 'utf8');
      assert.ok(src.includes('timingSafeEqual') && !/===\s*given|given\s*===/.test(src), 'compared in constant time');
    });

    const s1 = await section('AT201', { students: ['student', 'student2', 'student3'], teachers: ['teacher'] });

    await check('attendance QR: check-in by link and by code — present before lateAfter, late after, a second check-in answers the same status, old and wrong codes are code_expired', async () => {
      const teacher = await user('teacher');
      const opened = (await x.open(teacher, s1.id, { mode: 'qr', minutes: 30, lateAfterMinutes: 10 })).session;
      const c = await x.code(teacher, opened.id);
      assert.ok(c.url.startsWith(`/attend?s=${opened.id}&t=`));
      const first = await x.checkIn(await user('student'), { sessionId: opened.id, token: c.token }, 'dev-a');
      assert.equal(first.status, 'present');
      assert.equal(first.courseCode, 'AT201');
      const again = await x.checkIn(await user('student'), { sessionId: opened.id, token: c.token }, 'dev-a');
      assert.equal(again.status, 'present', 'idempotent');
      clock.add(31000);
      await refused(x.checkIn(await user('student2'), { sessionId: opened.id, token: c.token }, 'dev-b'), 'code_expired', 409);
      await refused(x.checkIn(await user('student2'), { code: c.code }, 'dev-b'), 'code_expired', 409);
      await refused(x.checkIn(await user('student2'), { code: '000000' === c.code ? '000001' : '000000' }, 'dev-b'), 'code_expired', 409);
      clock.add(11 * 60000);
      const fresh = await x.code(teacher, opened.id);
      const late = await x.checkIn(await user('student2'), { code: fresh.code }, 'dev-b');
      assert.equal(late.status, 'late');
      await refused(x.checkIn(await user('student3'), { sessionId: opened.id, token: fresh.token }, 'dev-b'), 'device_used', 409);
      await refused(x.checkIn(await user('far'), { sessionId: opened.id, token: fresh.token }, 'dev-z'), 'not_found', 404);
      clock.add(20 * 60000);
      const past = await x.code(teacher, opened.id);
      await refused(x.checkIn(await user('student3'), { sessionId: opened.id, token: past.token }, 'dev-c'), 'not_open', 409);
      await x.close(teacher, opened.id);
      await refused(x.checkIn(await user('student3'), { sessionId: opened.id, token: past.token }, 'dev-c'), 'not_open', 409);
      await refused(x.code(teacher, opened.id), 'session_closed', 409);
      const marks = await db.listAttendanceMarks({ sessionId: opened.id });
      assert.deepEqual(marks.map((m) => [m.userId, m.status]).sort(), [[w.ids.student, 'present'], [w.ids.student2, 'late'], [w.ids.student3, 'absent']].sort());
    });

    await check('attendance QR: with https the device cookie is a __Host- one for the whole site, and a phone known by the older name stays the same device', async () => {
      const teacher = await user('teacher');
      const opened = (await x.open(teacher, s1.id, { mode: 'qr' })).session;
      const c = await x.code(teacher, opened.id);
      const checkIn = async (who, cookie = '') => w.call('POST', '/api/attendance/check-in', { user: await user(who), body: { sessionId: opened.id, token: c.token }, cookie });
      const before = String((await checkIn('student')).headers['set-cookie']).split(';')[0];
      assert.match(before, /^scx_att=[\w-]{43}$/, 'the cookie of a site without https, as every site had it before');
      const plain = w.routeCtx.secureCookies;
      w.routeCtx.secureCookies = () => true;
      try {
        const moved = await checkIn('student', before);
        assert.equal(moved.out && moved.out.status, 'present');
        const [own, gone] = [].concat(moved.headers['set-cookie']);
        assert.equal(own, `__Host-${before}; Path=/; HttpOnly; SameSite=Strict; Max-Age=15552000; Secure`, 'the same value under the new name');
        assert.equal(gone, 'scx_att=; Path=/api/attendance; HttpOnly; SameSite=Strict; Max-Age=0; Secure', 'and the older one ends');
        const other = await checkIn('student2', own.split(';')[0]);
        assert.equal(other.err && other.err.code, 'device_used', 'still one device for one person');
        assert.equal(other.headers['set-cookie'], undefined);
        const fresh = await checkIn('student2');
        assert.match(String(fresh.headers['set-cookie']), /^__Host-scx_att=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=15552000; Secure$/, 'a new phone gets only the new name');
      } finally {
        w.routeCtx.secureCookies = plain;
      }
      await x.cancel(teacher, opened.id);
    });

    await check('attendance QR: the check-in route sets an httpOnly SameSite=Strict device cookie on /api/attendance and refuses a second student on it; 429 after 10 tries a minute', async () => {
      const teacher = await user('teacher');
      const opened = (await x.open(teacher, s1.id, { mode: 'qr' })).session;
      const c = await x.code(teacher, opened.id);
      const r1 = await w.call('POST', '/api/attendance/check-in', { user: await user('student'), body: { sessionId: opened.id, token: c.token } });
      assert.equal(r1.out.status, 'present');
      const set = String(r1.headers['set-cookie']);
      assert.ok(/HttpOnly/.test(set) && /SameSite=Strict/.test(set) && /Path=\/api\/attendance/.test(set) && /Max-Age=15552000/.test(set), set);
      const cookie = set.split(';')[0];
      const r2 = await w.call('POST', '/api/attendance/check-in', { user: await user('student2'), body: { sessionId: opened.id, token: c.token }, cookie });
      assert.equal(r2.err && r2.err.code, 'device_used');
      let last = null;
      for (let i = 0; i < 12; i += 1) last = await w.call('POST', '/api/attendance/check-in', { user: await user('student3'), body: { code: 'abc' } });
      assert.equal(last.err && last.err.status, 429);
      await x.cancel(teacher, opened.id);
    });
  } finally {
    w.cleanup();
  }
}

module.exports = { attendanceQrChecks };
