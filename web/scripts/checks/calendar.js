'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { examWorld } = require('./exams');

const DAY = 864e5;
const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const PURPOSE = 'PURPOSE-MARKER-5512 secret meeting';
const TOPIC = 'TOPIC-MARKER-8841 money trouble';
const TOKEN_RE = /\/api\/calendar\/feed\/([A-Za-z0-9_-]{43})\.ics$/;

function captureConsole() {
  const lines = [];
  const orig = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  for (const k of Object.keys(orig)) console[k] = (...a) => lines.push(a.map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
  return { lines, restore: () => Object.assign(console, orig) };
}

async function calendarWorld(root, opts = {}) {
  const w = await examWorld(root, opts);
  const { db, access, ids, units, isoDay } = w;
  const { hashPassword } = require('../../server/lib/password');
  await db.updateUser(ids.admin, { passwordHash: await hashPassword('calendar-admin-pass') });
  const s1 = await w.section('EX101', { teachers: ['teacher'], students: ['student', 'student2'], schedule: [{ day: 1, start: '09:00', end: '12:00', room: 'R-301', building: 'B7' }, { day: 3, start: '13:00', end: '15:00', room: 'R-302' }] });
  const s2 = await w.section('EX102', { teachers: ['teacher2'], students: ['student3'], schedule: [{ day: 2, start: '10:00', end: '11:00', room: 'R-9' }] });
  await db.saveCalendarEvent({ id: 'cal-midterm-week', termId: '2569-1', kind: 'exam', name: { en: 'Midterm week', th: 'สัปดาห์สอบกลางภาค' }, startsOn: isoDay(10), endsOn: isoDay(14), unitId: null });
  await db.saveCalendarEvent({ id: 'cal-far-holiday', termId: '2569-1', kind: 'holiday', name: { en: 'Far faculty day', th: 'วันคณะอื่น' }, startsOn: isoDay(5), endsOn: isoDay(5), unitId: units.fac2.id });
  const published = (date, start, end, invigilatorIds = []) => ({ date, start, end, rooms: [{ room: 'H-1', building: 'Hall', capacity: 50 }], invigilatorIds, forUserIds: [], note: { en: '', th: '' } });
  await db.saveExamSlot({ termId: '2569-1', sectionId: s1.id, unitId: units.dept.id, kind: 'final', date: isoDay(20), start: '09:00', end: '12:00', rooms: [], invigilatorIds: [ids.teacher2], status: 'published', published: published(isoDay(20), '09:00', '12:00', [ids.teacher2]) }, { expectedVersion: 0 });
  await db.saveExamSlot({ termId: '2569-1', sectionId: s2.id, unitId: units.dept.id, kind: 'midterm', date: isoDay(12), start: '13:00', end: '15:00', rooms: [], invigilatorIds: [], status: 'draft', published: null }, { expectedVersion: 0 });
  await db.saveAssignment({ sectionId: s1.id, termId: '2569-1', unitId: units.dept.id, title: 'Lab report 1', instructions: 'INSTRUCTIONS-MARKER', attachmentIds: [], opensAt: new Date(Date.now() - DAY).toISOString(), dueAt: new Date(Date.now() + 7 * DAY).toISOString(), lateUntil: null, latePenaltyPercent: 0, maxScore: 10, maxFiles: 1, allowText: true, status: 'published', publishedAt: new Date().toISOString() }, { expectedVersion: 0 });
  const resource = await db.saveBookingResource({ unitId: units.fac.id, kind: 'room', code: 'SEM-7', name: { en: 'Seminar', th: 'สัมมนา' }, building: 'B2', room: '201', audience: 'all', active: true, rules: {} }, { expectedVersion: 0 });
  const bookDay = isoDay(3);
  const R = require('../../server/lib/bookings/rules');
  const tz = 'Asia/Bangkok';
  await db.createBooking({ resourceId: resource.id, unitId: units.fac.id, userId: ids.student, kind: 'room', date: bookDay, start: '10:00', end: '11:00', startsAt: R.instantOf(bookDay, '10:00', tz), endsAt: R.instantOf(bookDay, '11:00', tz), purpose: PURPOSE, status: 'approved' }, R.roomSlots(bookDay, '10:00', '11:00'));
  const apptDay = isoDay(4);
  const [appt] = await db.addAdvisorAppointments(ids.teacher, [{ date: apptDay, start: '14:00', end: '14:30', startsAt: R.instantOf(apptDay, '14:00', tz), endsAt: R.instantOf(apptDay, '14:30', tz), mode: 'in_person', place: 'Room T-5', link: '', topic: '', status: 'open' }]);
  await db.bookAdvisorAppointment({ id: appt.id, studentId: ids.student, topic: TOPIC, at: new Date().toISOString(), maxBooked: 5 });
  const actDay = isoDay(6);
  const span = { firstStartsAt: R.instantOf(actDay, '08:00', tz), lastEndsAt: R.instantOf(actDay, '12:00', tz) };
  const activity = await db.saveActivity({ ref: 'ACT-CAL-1', unitId: units.fac.id, category: 'volunteer', name: { en: 'Beach clean-up', th: 'เก็บขยะชายหาด' }, description: { en: 'DESCRIPTION-MARKER', th: '' }, place: 'North beach', sessions: [{ id: 'ses1', date: actDay, start: '08:00', end: '12:00', minutes: 240 }], audience: 'students', unitIds: [], capacity: 50, waitlist: false, signUp: true, staffIds: [], status: 'open', ...span }, { expectedVersion: 0 });
  await db.signUpActivity({ activityId: activity.id, userId: ids.student, capacity: 50, waitlist: false, at: new Date().toISOString() });
  await access.reload(db);

  let offset = 0;
  const clock = { add: (ms) => { offset += ms; }, reset: () => { offset = 0; } };

  const routes = [];
  let ended = [];
  const ctx = { ...w.ctx, auth: { endAllSessions: (id) => { ended.push(id); } }, config: { app: { server: {} } }, noticeSources: [] };
  const made = require('../../server/lib/calendar').forCtx(ctx);
  made.clock = () => Date.now() + offset;
  require('../../server/api/calendar').register((method, pattern, handler, options = {}) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, pattern, re, keys, handler, options });
  }, ctx);
  const call = async (method, url, { user = null, body = undefined, query = {}, ip = '10.0.0.1', host = 'campus.example' } = {}) => {
    const r = routes.find((y) => y.method === method && y.re.test(url));
    if (!r) throw new Error(`no route ${method} ${url}`);
    const m = url.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const headers = {};
    const res = {
      statusCode: 200, body: null,
      setHeader: (k, v) => { headers[k.toLowerCase()] = v; },
      writeHead: (status, h) => { res.statusCode = status; for (const [k, v] of Object.entries(h || {})) headers[k.toLowerCase()] = v; },
      end: (b) => { res.body = b ? Buffer.from(b).toString('utf8') : ''; },
    };
    const req = { headers: { host }, socket: { remoteAddress: ip } };
    try {
      const out = await r.handler({ req, res, user, body, params, query: q(query) });
      return { out, status: res.statusCode, headers, text: res.body };
    } catch (err) {
      return { err, status: err.status, code: err.code, headers };
    }
  };
  const fetchFeed = async (url, o = {}) => call('GET', new URL(url, 'https://campus.example').pathname, o);
  return { ...w, x: made, clock, call, fetchFeed, routes, ctx, ended: () => ended, resetEnded: () => { ended = []; }, s1, s2, resource, appt, activity };
}

async function calendarChecks({ check, root }) {
  const w = await calendarWorld(root);
  const { x, db, ids, user, call, fetchFeed, audits, clock, ctx, access } = w;
  const cap = captureConsole();
  const tokens = [];
  const own = (out) => {
    const m = TOKEN_RE.exec(out.url || '');
    if (m) tokens.push(m[1]);
    return m ? m[1] : '';
  };
  const ALL = ['classes', 'exams', 'academic', 'assignments', 'bookings', 'appointments', 'activities'];
  try {
    await check('calendar: every route is behind the calendarFeeds switch, only the feed is public, and the switch off answers 404 before any rights check', async () => {
      assert.ok(w.routes.length >= 8);
      for (const r of w.routes) assert.equal(r.options.feature, 'calendarFeeds', r.pattern);
      assert.deepEqual(w.routes.filter((r) => r.options.public).map((r) => r.pattern), ['/api/calendar/feed/:token']);
      w.off.add('calendarFeeds');
      try {
        assert.equal((await call('GET', '/api/admin/calendar/settings', { user: await user('student') })).status, 404);
        assert.equal((await call('POST', '/api/calendar/feeds', { user: await user('student'), body: {} })).status, 404);
        assert.equal((await call('GET', `/api/calendar/feed/${'A'.repeat(43)}.ics`)).status, 404);
        assert.deepEqual(await ctx.noticeSources[0](await user('student'), Date.now() - DAY), []);
      } finally {
        w.off.delete('calendarFeeds');
      }
    });

    await check('calendar: the file for the calendar of a phone holds the own events of the chosen kinds once, keeps private words out, and says so when there is nothing', async () => {
      const get = async (who, query = {}) => call('GET', '/api/calendar/file', { user: await user(who), query });
      const all = await get('student', { lang: 'en' });
      assert.equal(all.status, 200, all.code);
      assert.match(all.headers['content-type'], /^text\/calendar/);
      assert.match(all.headers['content-disposition'], /^attachment; filename="scholaryx\.ics"/);
      assert.match(all.headers['cache-control'], /no-store/);
      const kinds = (text) => [...new Set([...text.matchAll(/^UID:([a-z]+)-/gm)].map((m) => m[1]))].length;
      assert.ok(kinds(all.text) >= 5, all.text.slice(0, 400));
      const some = await get('student', { sources: 'classes,exams', lang: 'th' });
      assert.ok(kinds(some.text) <= 2 && /BEGIN:VEVENT/.test(some.text) && some.text.length < all.text.length);
      for (const secret of [PURPOSE, TOPIC, 'INSTRUCTIONS-MARKER', 'DESCRIPTION-MARKER']) assert.ok(!all.text.includes(secret), secret);
      assert.ok(!/STATUS:CANCELLED/.test(all.text));
      assert.equal((await get('student', { sources: 'classes,secrets' })).status, 400);
      assert.equal((await get('student', { lang: 'xx' })).status, 400);
      const before = w.off.has('assignments');
      w.off.add('assignments');
      try {
        const none = await get('student', { sources: 'assignments' });
        assert.deepEqual([none.status, none.code], [409, 'calendar_empty'], 'a kind that is switched off gives nothing');
      } finally {
        if (!before) w.off.delete('assignments');
      }
      const s = await user('student');
      assert.equal(await db.countCalendarFeeds({ userId: s.id, status: 'active' }), 0, 'no link is made');
    });

    await check('calendar: a person makes a link with chosen sources and language; the address is shown once and only a hint stays; at most maxFeeds links', async () => {
      const s = await user('student');
      const r = await call('POST', '/api/calendar/feeds', { user: s, body: { name: '  My\u0007 classes  ', sources: ALL, lang: 'th' } });
      assert.equal(r.status, 201, JSON.stringify(r.err && r.err.fields));
      const token = own(r.out);
      assert.ok(token, r.out.url);
      assert.ok(r.out.url.startsWith('http://campus.example/api/calendar/feed/'));
      assert.equal(r.out.feed.name, 'My classes');
      assert.equal(r.out.feed.tokenHint, token.slice(-4));
      assert.ok(!('tokenHash' in r.out.feed) && !('userId' in r.out.feed));
      const stored = await db.getCalendarFeed(r.out.feed.id);
      assert.equal(stored.tokenHash, crypto.createHash('sha256').update(token).digest('hex'));
      assert.ok(!JSON.stringify(stored).includes(token));
      const list = await call('GET', '/api/calendar/feeds', { user: s });
      assert.equal(list.out.items.length, 1);
      assert.deepEqual(list.out.sources, ALL);
      assert.equal(list.out.max, 3);
      assert.ok(!JSON.stringify(list.out).includes(token));
      for (let i = 0; i < 2; i += 1) own((await call('POST', '/api/calendar/feeds', { user: s, body: { name: `Extra ${i}`, sources: ['classes'], lang: 'en' } })).out);
      const over = await call('POST', '/api/calendar/feeds', { user: s, body: { name: 'One too many', sources: ['classes'], lang: 'en' } });
      assert.deepEqual([over.status, over.code], [409, 'too_many_feeds']);
      assert.ok(audits.some((a) => a.action === 'calendar_feed_created' && a.name === r.out.feed.id));
    });

    await check('calendar: bad bodies are refused — unknown fields, empty or long names, unknown, repeated or switched-off sources, a language that is not on', async () => {
      const s = await user('student2');
      const bad = async (body, field) => {
        const r = await call('POST', '/api/calendar/feeds', { user: s, body });
        assert.equal(r.status, 400, JSON.stringify(body));
        assert.ok(r.err.fields && r.err.fields[field], `${field}: ${JSON.stringify(r.err.fields)}`);
      };
      await bad({ name: 'x', sources: ['classes'], lang: 'en', token: 'mine' }, 'token');
      await bad({ name: '   ', sources: ['classes'], lang: 'en' }, 'name');
      await bad({ name: 'n'.repeat(61), sources: ['classes'], lang: 'en' }, 'name');
      await bad({ name: 'x', sources: [], lang: 'en' }, 'sources');
      await bad({ name: 'x', sources: ['grades'], lang: 'en' }, 'sources');
      await bad({ name: 'x', sources: ['classes', 'classes'], lang: 'en' }, 'sources');
      await bad({ name: 'x', sources: 'classes', lang: 'en' }, 'sources');
      await bad({ name: 'x', sources: ['classes'], lang: 'xx' }, 'lang');
      w.off.add('bookings');
      try {
        await bad({ name: 'x', sources: ['bookings'], lang: 'en' }, 'sources');
      } finally {
        w.off.delete('bookings');
      }
    });

    let feedUrl = '';
    let feedId = '';
    await check('calendar: the feed is RFC 5545 text/calendar with classes, exams, dates, due work, bookings, appointments and activities — and no other person\'s name, no purpose, topic, notes or descriptions', async () => {
      const s = await user('student');
      const mine = (await call('GET', '/api/calendar/feeds', { user: s })).out.items;
      for (const f of mine) await call('POST', `/api/calendar/feeds/${f.id}/revoke`, { user: s, body: { version: f.version } });
      const r = await call('POST', '/api/calendar/feeds', { user: s, body: { name: 'All of it', sources: ALL, lang: 'en' } });
      own(r.out);
      feedUrl = r.out.url;
      feedId = r.out.feed.id;
      const got = await fetchFeed(feedUrl);
      assert.equal(got.status, 200, got.code);
      assert.equal(got.headers['content-type'], 'text/calendar; charset=utf-8');
      assert.equal(got.headers['cache-control'], 'private, no-store', 'a personal timetable is not kept by anything on the way');
      assert.equal(got.headers['x-robots-tag'], 'noindex');
      assert.equal(got.headers['referrer-policy'], 'no-referrer');
      const text = got.text;
      assert.match(text, /^BEGIN:VCALENDAR\r\nVERSION:2\.0\r\nPRODID:-\/\/Scholaryx\/\/Calendar\/\/EN\r\n/);
      assert.match(text, /X-WR-CALNAME:All of it\r\n/);
      assert.match(text, /REFRESH-INTERVAL;VALUE=DURATION:PT6H/);
      assert.match(text, /SUMMARY:EX101 sec 01\r\n/);
      assert.match(text, /LOCATION:B7 R-301\r\n/);
      assert.match(text, /SUMMARY:Final exam EX101/);
      assert.doesNotMatch(text, /Midterm exam EX102/, 'draft exams of other sections stay out');
      assert.match(text, /SUMMARY:Midterm week\r\n/);
      assert.doesNotMatch(text, /Far faculty day/, 'dates of another faculty stay out');
      assert.match(text, /SUMMARY:Due: EX101 Lab report 1/);
      assert.match(text, /SUMMARY:Booking: SEM-7/);
      assert.match(text, /SUMMARY:Advising appointment\r\n/);
      assert.match(text, /LOCATION:Room T-5/);
      assert.match(text, /SUMMARY:Beach clean-up/);
      assert.match(text, /DTSTART;VALUE=DATE:\d{8}\r\nDTEND;VALUE=DATE:\d{8}/);
      assert.ok(/DTSTART:\d{8}T\d{6}Z/.test(text));
      assert.match(text, /UID:classes-2569-1_EX101_01-\d{4}-\d{2}-\d{2}-09_00@campus\.example\r\n/);
      for (const bad of [PURPOSE, TOPIC, 'INSTRUCTIONS-MARKER', 'DESCRIPTION-MARKER', 'Exam Teacher', 'Exam Student Two', 'Exam Student One', 'ATTENDEE', 'ORGANIZER']) assert.ok(!text.includes(bad), bad);
      assert.ok(text.split('\r\n').every((line) => Buffer.byteLength(line, 'utf8') <= 75));
      assert.ok(text.endsWith('END:VCALENDAR\r\n'));
      const again = await fetchFeed(feedUrl);
      const uids = (t) => (t.match(/^UID:.*$/gm) || []).sort();
      assert.deepEqual(uids(again.text), uids(text), 'UIDs are stable');
      const th = await call('POST', '/api/calendar/feeds', { user: s, body: { name: 'ไทย', sources: ['classes', 'appointments', 'exams'], lang: 'th' } });
      own(th.out);
      const thText = (await fetchFeed(th.out.url)).text;
      assert.match(thText, /SUMMARY:EX101 กลุ่ม 01/);
      assert.match(thText, /SUMMARY:นัดพบอาจารย์ที่ปรึกษา/);
      assert.match(thText, /สอบปลายภาค EX101/);
    });

    await check('calendar: teachers get their teaching and the exams they invigilate; advisors get the appointment without the student\'s name or topic', async () => {
      const t2 = await user('teacher2');
      const r = await call('POST', '/api/calendar/feeds', { user: t2, body: { name: 'Teaching', sources: ['classes', 'exams'], lang: 'en' } });
      own(r.out);
      const text = (await fetchFeed(r.out.url)).text;
      assert.match(text, /SUMMARY:EX102 sec 01/);
      assert.match(text, /SUMMARY:Final exam EX101/, 'invigilated exam');
      assert.match(text, /LOCATION:Hall H-1/);
      const t1 = await user('teacher');
      const a = await call('POST', '/api/calendar/feeds', { user: t1, body: { name: 'Advising', sources: ['appointments', 'classes'], lang: 'en' } });
      own(a.out);
      const at = (await fetchFeed(a.out.url)).text;
      assert.match(at, /SUMMARY:Advising appointment/);
      assert.match(at, /SUMMARY:EX101 sec 01/);
      assert.ok(!at.includes('Exam Student One') && !at.includes(TOPIC) && !at.includes('s0001'));
    });

    await check('calendar: a source switched off in settings or by its system is absent from every feed; on again it comes back', async () => {
      const before = (await fetchFeed(feedUrl)).text;
      assert.match(before, /Booking: SEM-7/);
      w.off.add('bookings');
      w.off.add('advisors');
      try {
        const text = (await fetchFeed(feedUrl)).text;
        assert.doesNotMatch(text, /Booking: SEM-7/);
        assert.doesNotMatch(text, /Advising appointment/);
        assert.ok(!(await call('GET', '/api/calendar/feeds', { user: await user('student') })).out.sources.includes('bookings'));
      } finally {
        w.off.delete('bookings');
        w.off.delete('advisors');
      }
      w.settings.saveOverrides({ ...w.settings.getOverrides(), calendarFeeds: { sources: { exams: false } } });
      try {
        assert.doesNotMatch((await fetchFeed(feedUrl)).text, /Final exam/);
      } finally {
        const o = { ...w.settings.getOverrides() };
        delete o.calendarFeeds;
        w.settings.saveOverrides(o);
      }
      assert.match((await fetchFeed(feedUrl)).text, /Booking: SEM-7/);
    });

    await check('calendar: a bad, revoked, rotated or idle token and an inactive or held owner all get the same 404', async () => {
      const s = await user('student');
      const mine = (await call('GET', '/api/calendar/feeds', { user: s })).out.items;
      const target = mine.find((f) => f.id === feedId);
      const wrong = await call('POST', `/api/calendar/feeds/${feedId}/rotate`, { user: s, body: { version: target.version + 5 } });
      assert.deepEqual([wrong.status, wrong.code], [409, 'feed_changed']);
      const rotated = await call('POST', `/api/calendar/feeds/${feedId}/rotate`, { user: s, body: { version: target.version } });
      assert.equal(rotated.status, 201);
      own(rotated.out);
      const answers = [];
      answers.push(await fetchFeed(feedUrl));
      assert.equal((await db.getCalendarFeed(feedId)).revokedReason, 'rotated');
      answers.push(await call('GET', `/api/calendar/feed/${'Z'.repeat(43)}.ics`));
      answers.push(await call('GET', '/api/calendar/feed/short.ics'));
      answers.push(await call('GET', `/api/calendar/feed/${'Z'.repeat(43)}`));
      const fresh = rotated.out;
      assert.equal((await fetchFeed(fresh.url)).status, 200);
      await db.updateUser(ids.student, { active: false });
      answers.push(await fetchFeed(fresh.url));
      await db.updateUser(ids.student, { active: true });
      access.useHolds((u) => (u && u.id === ids.student ? Date.now() + DAY : 0));
      try {
        answers.push(await fetchFeed(fresh.url));
        assert.equal((await call('POST', '/api/calendar/feeds', { user: await user('student'), body: { name: 'x', sources: ['classes'], lang: 'en' } })).status, 404, 'held: no new link');
      } finally {
        access.useHolds(() => 0);
      }
      assert.equal((await fetchFeed(fresh.url)).status, 200);
      clock.add(181 * DAY);
      try {
        answers.push(await fetchFeed(fresh.url));
      } finally {
        clock.reset();
      }
      assert.equal((await db.getCalendarFeed(fresh.feed.id)).revokedReason, 'idle');
      answers.push(await fetchFeed(fresh.url));
      for (const a of answers) assert.deepEqual([a.status, a.code], [404, 'not_found']);
      const other = await call('POST', `/api/calendar/feeds/${fresh.feed.id}/revoke`, { user: await user('student2'), body: { version: 1 } });
      assert.equal(other.status, 404, 'another person\'s link is not found');
      assert.equal((await call('POST', '/api/calendar/feeds/cf_not-a-uuid/revoke', { user: s, body: { version: 1 } })).status, 404);
    });

    await check('calendar: the owner stops a link; it answers 404 at once and leaves the list; version mismatch refused', async () => {
      const s = await user('student3');
      const r = await call('POST', '/api/calendar/feeds', { user: s, body: { name: 'Stop me', sources: ['classes'], lang: 'en' } });
      own(r.out);
      assert.equal((await fetchFeed(r.out.url)).status, 200);
      assert.equal((await call('POST', `/api/calendar/feeds/${r.out.feed.id}/revoke`, { user: s, body: { version: 9 } })).code, 'feed_changed');
      assert.equal((await call('POST', `/api/calendar/feeds/${r.out.feed.id}/revoke`, { user: s, body: { version: 1, extra: 1 } })).status, 400);
      const done = await call('POST', `/api/calendar/feeds/${r.out.feed.id}/revoke`, { user: s, body: { version: 1 } });
      assert.equal(done.status, 200);
      assert.equal(done.out.feed.status, 'revoked');
      assert.equal((await fetchFeed(r.out.url)).status, 404);
      assert.equal((await call('GET', '/api/calendar/feeds', { user: s })).out.items.length, 0);
      assert.ok(audits.some((a) => a.action === 'calendar_feed_revoked' && a.name === r.out.feed.id));
    });

    await check('calendar: ending all of a person\'s sessions (password change or reset, two-step reset, deactivation) stops all their links and leaves a notice; other people keep theirs', async () => {
      const t = await user('teacher');
      const other = await user('teacher2');
      const before = (await call('GET', '/api/calendar/feeds', { user: other })).out.items.length;
      const r = await call('POST', '/api/calendar/feeds', { user: t, body: { name: 'Second', sources: ['classes'], lang: 'en' } });
      own(r.out);
      const since = Date.now() - 1000;
      w.resetEnded();
      ctx.auth.endAllSessions(t.id);
      await ctx.calendarPending;
      assert.deepEqual(w.ended(), [t.id], 'the sessions are still ended');
      assert.equal((await fetchFeed(r.out.url)).status, 404);
      const rows = await db.listCalendarFeeds({ userId: t.id, status: 'revoked' });
      assert.ok(rows.length >= 2 && rows.every((f) => f.revokedReason === 'account'));
      assert.equal((await call('GET', '/api/calendar/feeds', { user: other })).out.items.length, before);
      const notes = await ctx.noticeSources[0](t, since);
      assert.ok(notes.length >= 2 && notes.every((n) => n.kind === 'calendar_feed_stopped' && n.href === '/calendar-links'));
      assert.ok(!JSON.stringify(notes).includes(r.out.feed.id));
    });

    await check('calendar: settings need admin.settings at the root and proof; unknown keys and out-of-range values are refused; revoke-all stops every link', async () => {
      const admin = await user('admin');
      assert.equal((await call('GET', '/api/admin/calendar/settings', { user: await user('officer') })).status, 403);
      assert.equal((await call('POST', '/api/admin/calendar/settings', { user: await user('student'), body: {} })).status, 403);
      const cur = await call('GET', '/api/admin/calendar/settings', { user: admin });
      assert.equal(cur.out.settings.maxFeeds, 3);
      for (const body of [{ colour: 'red' }, { maxFeeds: 6 }, { pastDays: -1 }, { idleDays: 29 }, { futureDays: 1.5 }, { sources: { grades: true } }, { sources: { exams: 'no' } }, { sources: [] }]) {
        const r = await call('POST', '/api/admin/calendar/settings', { user: admin, body: { ...body, password: 'calendar-admin-pass' } });
        assert.equal(r.status, 400, JSON.stringify(body));
      }
      assert.equal((await call('POST', '/api/admin/calendar/settings', { user: admin, body: { maxFeeds: 2 } })).code, 'proof_needed');
      const saved = await call('POST', '/api/admin/calendar/settings', { user: admin, body: { maxFeeds: 2, sources: { activities: false }, password: 'calendar-admin-pass' } });
      assert.equal(saved.status, 200);
      assert.equal(saved.out.settings.maxFeeds, 2);
      assert.equal(saved.out.settings.sources.activities, false);
      assert.ok(!(await call('GET', '/api/calendar/feeds', { user: await user('student') })).out.sources.includes('activities'));
      assert.ok(audits.some((a) => a.action === 'calendar_settings_changed'));
      await call('POST', '/api/admin/calendar/settings', { user: admin, body: { maxFeeds: 3, sources: { activities: true }, password: 'calendar-admin-pass' } });
      assert.equal((await call('POST', '/api/admin/calendar/revoke-all', { user: await user('officer'), body: {} })).status, 403);
      assert.equal((await call('POST', '/api/admin/calendar/revoke-all', { user: admin, body: { password: 'calendar-admin-pass', also: 1 } })).status, 400);
      const active = await db.countCalendarFeeds({ status: 'active' });
      assert.ok(active > 0);
      const all = await call('POST', '/api/admin/calendar/revoke-all', { user: admin, body: { password: 'calendar-admin-pass' } });
      assert.equal(all.out.revoked, active);
      assert.equal(await db.countCalendarFeeds({ status: 'active' }), 0);
      assert.ok(audits.some((a) => a.action === 'calendar_feeds_revoked_all' && a.count === active));
      const s = await user('student');
      const notes = await ctx.noticeSources[0](s, Date.now() - 5000);
      assert.ok(notes.some((n) => n.kind === 'calendar_feed_stopped'));
    });

    await check('calendar: the session shows use and the count of live links; a held or inactive person gets no use', async () => {
      const s = await user('student3');
      const r = await call('POST', '/api/calendar/feeds', { user: s, body: { name: 'Again', sources: ['classes'], lang: 'en' } });
      own(r.out);
      assert.deepEqual(await x.session(s), { use: true, feeds: 1 });
      assert.deepEqual(await x.session({ ...s, active: false }), { use: false, feeds: 0 });
      w.settings.saveOverrides({ ...w.settings.getOverrides(), calendarFeeds: { sources: Object.fromEntries(ALL.map((k) => [k, false])) } });
      try {
        assert.deepEqual(await x.session(s), { use: false, feeds: 0 });
      } finally {
        const o = { ...w.settings.getOverrides() };
        delete o.calendarFeeds;
        w.settings.saveOverrides(o);
      }
    });

    await check('calendar: limits — 10 new links an hour per person, 60 reads an hour per link and 300 per address answer 429', async () => {
      const s = await user('student2');
      let last;
      for (let i = 0; i < 11; i += 1) {
        last = await call('POST', '/api/calendar/feeds', { user: s, body: { name: `L${i}`, sources: ['classes'], lang: 'en' } });
        if (last.status === 201) {
          own(last.out);
          await call('POST', `/api/calendar/feeds/${last.out.feed.id}/revoke`, { user: s, body: { version: 1 } });
        }
      }
      assert.deepEqual([last.status, last.code], [429, 'too_many_changes']);
      const t = await user('student3');
      const r = await call('POST', '/api/calendar/feeds', { user: t, body: { name: 'Busy', sources: ['academic'], lang: 'en' } });
      own(r.out);
      let got;
      for (let i = 0; i < 61; i += 1) got = await fetchFeed(r.out.url, { ip: `10.1.${Math.floor(i / 200)}.${i % 200}` });
      assert.equal(got.status, 429);
      for (let i = 0; i < 301; i += 1) got = await call('GET', `/api/calendar/feed/${'Q'.repeat(43)}.ics`, { ip: '10.9.9.9' });
      assert.equal(got.status, 429);
    });

    await check('calendar: a person with many sections gets at most 2,000 events', async () => {
      for (let i = 0; i < 40; i += 1) {
        const code = `CL${String(i).padStart(3, '0')}`;
        await db.saveCourse({ code, name: { en: code, th: code }, credits: 3, creditPattern: '3(3-0-6)', unitId: w.units.dept.id, prerequisites: [], description: {}, active: true });
        await w.section(code, { teachers: ['head'], students: [], schedule: [1, 2, 3, 4, 5, 6, 7].map((d) => ({ day: d, start: '08:00', end: '09:00', room: `R${i}` })) });
      }
      const head = await user('head');
      const r = await call('POST', '/api/calendar/feeds', { user: head, body: { name: 'Lots', sources: ['classes'], lang: 'en' } });
      own(r.out);
      const text = (await fetchFeed(r.out.url)).text;
      assert.equal((text.match(/^BEGIN:VEVENT$/gm) || []).length, 2000);
    });

    await check('calendar: no token or feed path in audit, notices or log lines', async () => {
      assert.ok(tokens.length > 10);
      const audit = JSON.stringify(audits);
      const logs = cap.lines.join('\n');
      for (const tok of tokens) {
        assert.ok(!audit.includes(tok), 'audit');
        assert.ok(!logs.includes(tok), 'logs');
      }
      assert.ok(!audit.includes('/api/calendar/feed/'));
      assert.ok(!logs.includes('/api/calendar/feed/'));
      for (const bad of [PURPOSE, TOPIC]) assert.ok(!audit.includes(bad) && !logs.includes(bad));
    });
  } finally {
    cap.restore();
    w.cleanup();
  }
}

async function adapterSemantics(db, check, label) {
  const user = `cal-sem-${crypto.randomBytes(3).toString('hex')}`;
  const hash = () => crypto.randomBytes(32).toString('hex');
  await check(`calendar adapter (${label}): insert, version, unique hash, list order, touch every 15 minutes, revoke by person and for everyone`, async () => {
    const { ConflictError } = require('../../server/db');
    const at = (ms) => new Date(Date.parse('2027-03-01T00:00:00Z') + ms).toISOString();
    const base = { userId: user, name: 'A', sources: ['classes'], lang: 'en', tokenHint: 'abcd', status: 'active', lastFetchedAt: null, fetches: 0 };
    const h1 = hash();
    const a = await db.saveCalendarFeed({ ...base, id: `cf_${crypto.randomUUID()}`, tokenHash: h1, createdAt: at(0) }, { expectedVersion: 0 });
    assert.equal(a.version, 1);
    assert.equal(a.createdAt, at(0));
    await assert.rejects(db.saveCalendarFeed({ ...base, id: a.id, tokenHash: hash(), createdAt: at(0) }, { expectedVersion: 0 }), (e) => e instanceof ConflictError && e.field === 'version');
    await assert.rejects(db.saveCalendarFeed({ ...base, id: `cf_${crypto.randomUUID()}`, tokenHash: h1, createdAt: at(1) }, { expectedVersion: 0 }), (e) => e instanceof ConflictError && e.field === 'token');
    const b = await db.saveCalendarFeed({ ...base, id: `cf_${crypto.randomUUID()}`, tokenHash: hash(), createdAt: at(1000) }, { expectedVersion: 0 });
    assert.deepEqual((await db.listCalendarFeeds({ userId: user })).map((f) => f.id), [b.id, a.id]);
    assert.equal((await db.findCalendarFeedByHash(h1)).id, a.id);
    assert.equal(await db.findCalendarFeedByHash(hash()), null);
    await assert.rejects(db.saveCalendarFeed({ ...a, name: 'B' }, { expectedVersion: 7 }), (e) => e.field === 'version');
    const renamed = await db.saveCalendarFeed({ ...a, name: 'B' }, { expectedVersion: 1 });
    assert.deepEqual([renamed.name, renamed.version, renamed.createdAt], ['B', 2, at(0)]);
    assert.equal(await db.touchCalendarFeed({ id: a.id, at: at(DAY) }), true);
    assert.equal(await db.touchCalendarFeed({ id: a.id, at: at(DAY + 14 * 60e3) }), false);
    assert.equal(await db.touchCalendarFeed({ id: a.id, at: at(DAY + 15 * 60e3) }), true);
    const touched = await db.getCalendarFeed(a.id);
    assert.deepEqual([touched.fetches, touched.lastFetchedAt, touched.version], [2, at(DAY + 15 * 60e3), 2]);
    assert.equal(await db.countCalendarFeeds({ userId: user, status: 'active' }), 2);
    assert.equal(await db.revokeCalendarFeeds({ userId: user, reason: 'account', at: at(2 * DAY) }), 2);
    assert.equal(await db.revokeCalendarFeeds({ userId: user, reason: 'account', at: at(2 * DAY) }), 0);
    const gone = await db.getCalendarFeed(a.id);
    assert.deepEqual([gone.status, gone.revokedReason, gone.revokedAt, gone.version], ['revoked', 'account', at(2 * DAY), 3]);
    assert.equal(await db.touchCalendarFeed({ id: a.id, at: at(3 * DAY) }), false);
    assert.equal((await db.listCalendarFeeds({ userId: user, status: 'revoked', revokedSince: at(2 * DAY) })).length, 2);
    assert.equal((await db.listCalendarFeeds({ userId: user, status: 'revoked', revokedSince: at(2 * DAY + 1) })).length, 0);
    await assert.rejects(db.revokeCalendarFeeds({ reason: 'admin' }));
    await assert.rejects(db.revokeCalendarFeeds({ userId: user, reason: 'whim' }));
    const c = await db.saveCalendarFeed({ ...base, id: `cf_${crypto.randomUUID()}`, tokenHash: hash(), createdAt: at(5) }, { expectedVersion: 0 });
    assert.ok((await db.revokeCalendarFeeds({ all: true, reason: 'admin', at: at(4 * DAY) })) >= 1);
    assert.equal((await db.getCalendarFeed(c.id)).revokedReason, 'admin');
  });
}

async function calendarAdapterChecks({ check, root }) {
  const w = await examWorld(root);
  try {
    await adapterSemantics(w.db, check, 'json');
  } finally {
    w.cleanup();
  }
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const db = await createDb({ ...loadConfig().database, adapter: 'postgres' }, { root });
  try {
    await adapterSemantics(db, check, 'postgres');
  } finally {
    if (typeof db.close === 'function') await db.close();
  }
}

async function calendarScaleChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const students = Math.max(1000, Number(process.env.SCX_FIXTURE_STUDENTS) || 10000);
  const feeds = students * 2;
  const pg = require('pg');
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const config = { ...loadConfig().database, adapter: 'postgres' };
  const opts = config.postgres || {};
  const db = await createDb(config, { root });
  const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
  const tag = `cfx${crypto.randomBytes(4).toString('hex')}`;
  const counted = async (fn) => {
    const orig = pg.Pool.prototype.query;
    let n = 0;
    pg.Pool.prototype.query = function counting(...a) {
      n += 1;
      return orig.apply(this, a);
    };
    try {
      return { out: await fn(), n };
    } finally {
      pg.Pool.prototype.query = orig;
    }
  };
  try {
    await check(`calendar scale (postgres): ${feeds} links — find by hash, a person's list, counts and revoking are one query each and use the indexes`, async () => {
      await client.query(`INSERT INTO scx_calendar_feeds (id, user_id, name, sources, lang, token_hash, token_hint, status, created_at, version)
        SELECT $1 || '_' || n, $1 || 'u' || (n % $3::int), 'Feed', '["classes"]', 'en', encode(sha256(($1 || n)::bytea), 'hex'), 'abcd',
          CASE WHEN n % 4 = 0 THEN 'revoked' ELSE 'active' END, now() - (n || ' seconds')::interval, 1
        FROM generate_series(1, $2::int) n`, [tag, feeds, students]);
      await client.query('ANALYZE scx_calendar_feeds');
      const hash = (await client.query("SELECT encode(sha256(($1 || '7')::bytea), 'hex') AS h", [tag])).rows[0].h;
      const found = await counted(() => db.findCalendarFeedByHash(hash));
      assert.deepEqual([found.n, found.out.id], [1, `${tag}_7`]);
      const list = await counted(() => db.listCalendarFeeds({ userId: `${tag}u7`, status: 'active', limit: 10 }));
      assert.equal(list.n, 1);
      assert.ok(list.out.length >= 1);
      const count = await counted(() => db.countCalendarFeeds({ userId: `${tag}u7`, status: 'active' }));
      assert.equal(count.n, 1);
      const plan = (await client.query('EXPLAIN SELECT * FROM scx_calendar_feeds WHERE token_hash = $1', [hash])).rows.map((r) => r['QUERY PLAN']).join('\n');
      assert.match(plan, /scx_calendar_feeds_token_idx/);
      const byUser = (await client.query("EXPLAIN SELECT * FROM scx_calendar_feeds WHERE user_id = $1 AND status = 'active'", [`${tag}u7`])).rows.map((r) => r['QUERY PLAN']).join('\n');
      assert.match(byUser, /scx_calendar_feeds_user_idx/);
      const revoked = await counted(() => db.revokeCalendarFeeds({ userId: `${tag}u7`, reason: 'account', at: new Date().toISOString() }));
      assert.equal(revoked.n, 1);
      assert.equal(revoked.out, count.out);
    });
  } finally {
    await client.query('DELETE FROM scx_calendar_feeds WHERE id LIKE $1', [`${tag}_%`]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

async function calendarHttpChecks({ check, call, signIn }) {
  await check('calendar (server): a student makes a link, a calendar app reads it without signing in, "sign out everywhere" stops it, and the token is never shown again', async () => {
    const people = [['64000001', 'scholaryx-demo'], ['teacher-002', 'scholaryx-teacher2'], ['teacher-001', 'scholaryx-teacher'], ['staff-002', 'scholaryx-staff2'], ['staff-001', 'scholaryx-staff']];
    let who = null;
    for (const [id, password] of people) {
      await signIn(id, password);
      const me = (await call('GET', '/api/me')).data;
      if (!me || !me.calendarFeeds) continue;
      if (me.calendarFeeds.use) {
        who = [id, password];
        break;
      }
      const refused = await call('POST', '/api/calendar/feeds', { body: { name: 'Paused', sources: ['academic'], lang: 'en' } });
      assert.equal(refused.status, 404, `${id}: a paused account makes no link`);
    }
    assert.ok(who, 'one of the sample accounts can make calendar links');
    assert.equal((await call('GET', '/calendar-links')).status, 200);
    const made = await call('POST', '/api/calendar/feeds', { body: { name: 'Smoke calendar', sources: ['academic', 'classes'], lang: 'en' } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const token = TOKEN_RE.exec(made.data.url)[1];
    const read = await fetch(made.data.url, { headers: { Accept: 'text/calendar' } });
    assert.equal(read.status, 200);
    assert.equal(read.headers.get('content-type'), 'text/calendar; charset=utf-8');
    assert.equal(read.headers.get('referrer-policy'), 'no-referrer');
    assert.match(await read.text(), /^BEGIN:VCALENDAR\r\n/);
    const wrong = await fetch(made.data.url.replace(token, `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`));
    assert.equal(wrong.status, 404);
    const listed = await call('GET', '/api/calendar/feeds');
    assert.ok(!JSON.stringify(listed.data).includes(token));
    const out = await call('POST', '/api/me/sessions/end-others', { body: { password: who[1] } });
    assert.equal(out.status, 200, JSON.stringify(out.data));
    let status = 0;
    for (let i = 0; i < 40 && status !== 404; i += 1) {
      status = (await fetch(made.data.url)).status;
      if (status !== 404) await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(status, 404, 'the link stops when all sessions end');
    assert.equal((await call('GET', '/api/calendar/feeds')).data.items.length, 0);
  });
}

module.exports = { calendarChecks, calendarAdapterChecks, calendarScaleChecks, calendarHttpChecks, calendarWorld };
