'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { findLeaks } = require('../lib/leaks');

const DAY = 864e5;
const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const iso = (offsetDays) => new Date(Date.now() + offsetDays * DAY).toISOString();
const NAME_MARK = 'APPLICANT-NAME-7731';
const NOTE_MARK = 'NOTE-MARK-4402 private view';
const CASE_LEAKS = Object.freeze({ numbers: [130, 90, 110], texts: [NOTE_MARK, NAME_MARK, 'NOTE-MARK', 'APPLICANT-NAME'], keys: /score|total|mean|points|grade|interview|portfolio/i });

async function openJson(file) {
  const { ConflictError } = require('../../server/db');
  return require('../../server/db/admissions/admissions-json')({ file }, { ConflictError });
}

async function reviewWorld(root) {
  const { examWorld } = require('./exams');
  const w = await examWorld(root);
  const { db, access, ids, units, settings } = w;
  const key = crypto.randomBytes(32).toString('base64url');
  settings.setSecret('SCX_ADMISSIONS_KEY', key);
  const adb = await openJson(path.join(w.tmp, 'admissions', 'admissions.json'));
  w.ctx.admissionsDb = adb;
  for (const [id, perms] of [['adm_manage', ['admissions.manage', 'admissions.view']], ['adm_review', ['admissions.review']], ['adm_decide', ['admissions.decide']],
    ['adm_view', ['admissions.view']], ['adm_rank', ['admissions.manage']]]) {
    await db.createRole({ id, name: { en: id, th: id }, permissions: perms, builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  }
  const at = (roleId, unitId) => ({ roleId, scopeUnitId: unitId });
  const person = async (label, roles, home) => (await db.createUser({
    studentId: `ad${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: home, roles,
  })).id;
  ids.mgr = await person('Admissions Manager', [at('adm_manage', units.fac.id), at('adm_decide', units.fac.id)], units.fac.id);
  ids.ranker = await person('Admissions Ranker', [at('adm_rank', units.fac.id)], units.fac.id);
  ids.rev1 = await person('Committee One', [at('adm_review', units.fac.id)], units.fac.id);
  ids.rev2 = await person('Committee Two', [at('adm_review', units.fac.id), at('adm_decide', units.fac.id)], units.fac.id);
  ids.rev3 = await person('Committee Three', [at('adm_review', units.fac.id)], units.fac.id);
  ids.revFar = await person('Committee Far', [at('adm_review', units.fac2.id)], units.fac2.id);
  ids.dec = await person('Registrar Decider', [at('adm_decide', units.fac.id)], units.fac.id);
  ids.viewer = await person('Admissions Viewer', [at('adm_view', units.fac.id)], units.fac.id);
  await access.reload(db);
  await require('../lib/grant-keeper').confirmHolders(db);
  await access.reload(db);
  const review = require('../../server/lib/admissions/review');
  const x = review.forCtx(w.ctx);
  const adm = require('../../server/lib/admissions').forCtx(w.ctx);
  const routes = [];
  const routeCtx = { ...w.ctx, auth: {}, jobs: null };
  require('../../server/api/admissions-review').register((method, pattern, handler, options = {}) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, re, keys, handler, options });
  }, routeCtx);
  const call = async (method, url, { user = null, body = undefined, query = {}, cookie = '' } = {}) => {
    const r = routes.find((y) => y.method === method && y.re.test(url));
    if (!r) throw new Error(`no route ${method} ${url}`);
    const m = url.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const headers = {};
    const res = { statusCode: 200, headersSent: false, setHeader(k, v) { headers[k] = v; }, writeHead(s, h) { this.statusCode = s; Object.assign(headers, h); }, end(b) { this.body = b; } };
    try {
      const req = { headers: cookie ? { cookie } : {} };
      const found = cookie ? await require('../../server/lib/admissions/applicants').sessionOf(routeCtx, req) : null;
      const out = await r.handler({ req, res, user: user ? await w.user(user) : null, applicant: found ? found.applicant : null, body, params, query: q(query) });
      return { out, status: res.statusCode, headers, body: res.body };
    } catch (err) {
      return { err, status: err.status, code: err.code, extra: err.extra };
    }
  };
  let n = 0;
  const round = async (over = {}) => {
    n += 1;
    const r = await adb.saveRound({
      code: `RV${n}${crypto.randomBytes(2).toString('hex').toUpperCase()}`, unitId: units.fac.id, name: { en: 'Portfolio', th: 'แฟ้มสะสมผลงาน' }, kind: 'portfolio',
      opensAt: iso(-30), closesAt: iso(-1), announceAt: iso(-0.5), confirmBy: iso(7), status: 'closed', committeeIds: [ids.rev1, ids.rev2],
      scoreItems: [{ key: 'interview', name: { en: 'Interview', th: 'สัมภาษณ์' }, max: 50, weight: 1 }, { key: 'portfolio', name: { en: 'Portfolio', th: 'แฟ้ม' }, max: 50, weight: 2 }],
      passScore: 30, createdBy: ids.mgr, ...over,
    });
    return r;
  };
  const programme = async (r, seats, waitlist = 0, sort = 0) => adb.saveProgramme({ roundId: r.id, seats, waitlist, level: 'bachelor', sort });
  let s = 0;
  const applicant = async (label = NAME_MARK) => adb.saveApplicant({ emailHash: crypto.randomBytes(16).toString('base64url'), sealed: adm.sealJson({ name: { en: `${label} ${s}`, th: `${label} ${s}` } }) });
  const application = async (r, programmeIds, { sentAt = null, status = 'sent' } = {}) => {
    s += 1;
    const a = await applicant();
    return adb.saveApplication({ roundId: r.id, applicantId: a.id, programmeIds, status, sentAt: sentAt || new Date(Date.now() - (1000 - s) * 60000).toISOString() }, { assignNumber: true });
  };
  const score = (who, appId, interview, portfolio, note) => call('POST', `/api/admissions/applications/${appId}/score`, { user: who, body: { items: { interview, portfolio }, ...(note ? { note } : {}) } });
  const cookieFor = async (applicantId, { expiresAt = iso(1), createdAt = iso(0) } = {}) => {
    const raw = crypto.randomBytes(32).toString('base64url');
    const { hashOf } = require('../../server/lib/admissions/applicants');
    await adb.createApplySession({ id: hashOf(raw), applicantId, createdAt, expiresAt });
    return `scx_apply=${raw}`;
  };
  return { ...w, adb, adm, x, review, call, round, programme, application, applicant, score, cookieFor, routeCtx };
}

async function admissionsReviewUnitChecks({ check }) {
  const R = require('../../server/lib/admissions/ranking');
  await check('admissions review: ties go to the earlier sent time, then the lower application number', async () => {
    const programmes = [{ id: 'p1', seats: 2, waitlist: 1 }];
    const apps = [
      { applicationId: 'a', number: 'R-00003', sentAt: '2030-01-01T10:00:00.000Z', programmeIds: ['p1'], total: 80 },
      { applicationId: 'b', number: 'R-00002', sentAt: '2030-01-01T09:00:00.000Z', programmeIds: ['p1'], total: 80 },
      { applicationId: 'c', number: 'R-00001', sentAt: '2030-01-01T10:00:00.000Z', programmeIds: ['p1'], total: 80 },
      { applicationId: 'd', number: 'R-00004', sentAt: '2030-01-01T08:00:00.000Z', programmeIds: ['p1'], total: 49.99994 },
    ];
    const out = R.rank({ apps, programmes, passScore: 50 });
    const by = Object.fromEntries(out.rows.map((r) => [r.applicationId, [r.outcome, r.rank]]));
    assert.deepEqual(by, { b: ['passed', 1], c: ['passed', 2], a: ['waitlist', 1], d: ['failed', null] }, 'below the pass score even when it was sent first');
    assert.deepEqual(out.counts, { passed: 2, waitlist: 1, failed: 1 });
    assert.equal(R.digestOf(out.rows), R.digestOf([...out.rows].reverse()), 'the digest does not depend on order');
  });

  await check('admissions review: choices are placed in the applicant\'s order as a stable matching; the pass score and seats decide the rest', async () => {
    const programmes = [{ id: 'p1', seats: 1, waitlist: 2 }, { id: 'p2', seats: 1, waitlist: 0 }, { id: 'p3', seats: 0, waitlist: 0 }];
    const apps = [
      { applicationId: 'top', number: 'N1', sentAt: null, programmeIds: ['p1', 'p2'], total: 95 },
      { applicationId: 'second', number: 'N2', sentAt: null, programmeIds: ['p1', 'p2'], total: 90 },
      { applicationId: 'third', number: 'N3', sentAt: null, programmeIds: ['p2', 'p1'], total: 85 },
      { applicationId: 'low', number: 'N4', sentAt: null, programmeIds: ['p3', 'p1'], total: 40 },
      { applicationId: 'below', number: 'N5', sentAt: null, programmeIds: ['p1'], total: 10 },
      { applicationId: 'nowhere', number: 'N6', sentAt: null, programmeIds: ['px'], total: 99 },
    ];
    const out = R.rank({ apps, programmes, passScore: 20 });
    const by = Object.fromEntries(out.rows.map((r) => [r.applicationId, [r.outcome, r.programmeId, r.rank]]));
    assert.deepEqual(by.top, ['passed', 'p1', 1], 'the best applicant gets the first choice');
    assert.deepEqual(by.second, ['passed', 'p2', 1], 'the second takes the second choice and pushes out a lower first choice');
    assert.deepEqual(by.third, ['waitlist', 'p1', 1], 'pushed out of p2, the next choice has only a waiting list');
    assert.deepEqual(by.low, ['waitlist', 'p1', 2]);
    assert.deepEqual(by.below, ['failed', null, null], 'below the pass score');
    assert.deepEqual(by.nowhere, ['failed', null, null], 'no programme of the round');
    for (const a of apps) {
      const mine = by[a.applicationId];
      if (mine[0] !== 'passed') continue;
      const better = a.programmeIds.slice(0, a.programmeIds.indexOf(mine[1]));
      for (const p of better) {
        const held = out.rows.filter((r) => r.programmeId === p && r.outcome === 'passed');
        const cap = programmes.find((x) => x.id === p).seats;
        assert.ok(held.length >= cap && held.every((r) => r.total >= a.total), `no blocking pair for ${a.applicationId} at ${p}`);
      }
    }
  });
}

async function reviewAdapterSemantics(check, label, adb) {
  const tag = crypto.randomBytes(3).toString('hex').toUpperCase();
  const r = await adb.saveRound({ code: `SEM${tag}`, status: 'announced', confirmBy: '2099-01-01T00:00:00Z' });
  const p = await adb.saveProgramme({ roundId: r.id, seats: 2, waitlist: 3 });
  const apps = [];
  for (let i = 0; i < 6; i += 1) {
    const a = await adb.saveApplicant({ emailHash: crypto.randomBytes(16).toString('base64url') });
    apps.push(await adb.saveApplication({ roundId: r.id, applicantId: a.id, programmeIds: [p.id], status: 'sent', sentAt: `2030-01-0${i + 1}T00:00:00Z` }, { assignNumber: true }));
  }
  await check(`admissions review (${label}): scores are one row per member, counted and summed in one call per page`, async () => {
    await adb.saveScore({ applicationId: apps[0].id, reviewerId: 'u1', items: { a: 10 }, total: 10 });
    await adb.saveScore({ applicationId: apps[0].id, reviewerId: 'u1', items: { a: 12 }, total: 12, noteSealed: 'sealed' });
    await adb.saveScore({ applicationId: apps[0].id, reviewerId: 'u2', items: { a: 8 }, total: 8 });
    await adb.saveScore({ applicationId: apps[1].id, reviewerId: 'u1', items: { a: 5.5 }, total: 5.5 });
    await assert.rejects(adb.saveScore({ applicationId: 'aa_00000000-0000-0000-0000-000000000000', reviewerId: 'u1', items: {}, total: 1 }), (e) => e.field === 'application');
    assert.equal((await adb.getScore(apps[0].id, 'u1')).total, 12);
    assert.deepEqual(await adb.scoreCounts({ roundId: r.id, reviewerIds: ['u1', 'u2'], status: ['sent'] }), { applications: 6, scores: 3 });
    const totals = await adb.scoreTotals({ roundId: r.id, reviewerIds: ['u1', 'u2'], status: ['sent'], limit: 2, offset: 0 });
    assert.deepEqual(totals.map((t) => [t.applicationId, t.n, t.sum]), [[apps[0].id, 2, 20], [apps[1].id, 1, 5.5]]);
    assert.equal((await adb.listScores({ applicationIds: [apps[0].id], reviewerId: ['u2'] })).length, 1);
  });
  await check(`admissions review (${label}): results are written once per case, published together and never rewritten after`, async () => {
    const rows = apps.map((a, i) => ({ applicationId: a.id, programmeId: i < 6 ? p.id : null, rank: i < 2 ? i + 1 : i - 1, outcome: i < 2 ? 'passed' : 'waitlist', total: 50 - i }));
    rows[5] = { applicationId: apps[5].id, programmeId: null, rank: null, outcome: 'failed', total: 1 };
    await assert.rejects(adb.writeResults('ar_00000000-0000-0000-0000-000000000000', [], { caseId: 'wf_case1234' }), (e) => e.field === 'round');
    assert.deepEqual(await adb.writeResults(r.id, rows, { caseId: 'wf_case1234' }), { written: 6, again: false });
    assert.deepEqual(await adb.writeResults(r.id, rows, { caseId: 'wf_case1234' }), { written: 6, again: true });
    assert.equal(await adb.countResults({ roundId: r.id, published: false }), 6);
    assert.equal(await adb.publishResults(r.id, { at: '2030-02-01T00:00:00Z', confirmBy: '2099-01-01T00:00:00Z' }), 6);
    assert.equal(await adb.publishResults(r.id, { at: '2030-02-02T00:00:00Z' }), 0);
    await assert.rejects(adb.writeResults(r.id, rows, { caseId: 'wf_other1234' }), (e) => e.field === 'published');
    assert.deepEqual((await adb.listApplications({ roundId: r.id })).map((a) => a.status), ['passed', 'passed', 'waitlist', 'waitlist', 'waitlist', 'failed']);
    assert.equal((await adb.getResult(apps[0].id)).confirmBy, '2099-01-01T00:00:00.000Z');
    assert.equal((await adb.getResult(apps[2].id)).confirmBy, null);
  });
  await check(`admissions review (${label}): a seat is confirmed only within the seats, a decline frees it and the waiting list is offered in order, once per key`, async () => {
    await adb.confirmSeat(apps[0].id, { at: '2030-02-03T00:00:00Z' });
    await assert.rejects(adb.confirmSeat(apps[2].id, { at: '2030-02-03T00:00:00Z' }), (e) => e.field === 'status');
    assert.deepEqual(await adb.offerSeats({ programmeId: p.id, at: '2030-02-03T00:00:00Z', confirmBy: '2099-01-01T00:00:00Z' }), [], 'no seat free');
    await adb.declineSeat(apps[1].id, { at: '2030-02-04T00:00:00Z' });
    const offered = await adb.offerSeats({ programmeId: p.id, at: '2030-02-04T00:00:00Z', confirmBy: '2030-03-01T00:00:00Z' });
    assert.deepEqual(offered, [{ applicationId: apps[2].id, offerKey: `wl|${p.id}|1` }]);
    assert.deepEqual(await adb.offerSeats({ programmeId: p.id, at: '2030-02-04T00:00:00Z' }), [], 'idempotent');
    assert.equal((await adb.getApplication(apps[2].id)).status, 'passed');
    const lapsed = await adb.lapseSeats({ roundId: r.id, at: '2030-03-02T00:00:00Z' });
    assert.deepEqual(lapsed.map((l) => l.applicationId), [apps[2].id]);
    await assert.rejects(adb.confirmSeat(apps[2].id, { at: '2030-03-02T00:00:00Z' }), (e) => e.field === 'status');
    const next = await adb.offerSeats({ programmeId: p.id, at: '2030-03-02T00:00:00Z', confirmBy: '2030-04-01T00:00:00Z' });
    assert.deepEqual(next, [{ applicationId: apps[3].id, offerKey: `wl|${p.id}|2` }]);
    await assert.rejects(adb.confirmSeat(apps[3].id, { at: '2030-04-02T00:00:00Z' }), (e) => e.field === 'deadline');
  });
  await check(`admissions review (${label}): 20 confirmations at once on 5 seats confirm exactly 5`, async () => {
    const r2 = await adb.saveRound({ code: `RACE${tag}`, status: 'announced' });
    const p2 = await adb.saveProgramme({ roundId: r2.id, seats: 5, waitlist: 0 });
    const list = [];
    for (let i = 0; i < 20; i += 1) {
      const a = await adb.saveApplicant({ emailHash: crypto.randomBytes(16).toString('base64url') });
      list.push(await adb.saveApplication({ roundId: r2.id, applicantId: a.id, programmeIds: [p2.id], status: 'sent' }, { assignNumber: true }));
    }
    await adb.writeResults(r2.id, list.map((a, i) => ({ applicationId: a.id, programmeId: p2.id, rank: i + 1, outcome: 'passed', total: 1 })), { caseId: 'wf_race12345' });
    await adb.publishResults(r2.id, { at: new Date().toISOString(), confirmBy: '2099-01-01T00:00:00Z' });
    const got = await Promise.allSettled(list.map((a) => adb.confirmSeat(a.id, { at: new Date().toISOString() })));
    assert.equal(got.filter((g) => g.status === 'fulfilled').length, 5);
    assert.ok(got.filter((g) => g.status === 'rejected').every((g) => g.reason.field === 'seats'));
    assert.equal(await adb.countApplications({ roundId: r2.id, status: 'confirmed' }), 5);
  });
  await check(`admissions review (${label}): one ranking row per round with a version`, async () => {
    const a = await adb.saveRanking({ roundId: r.id, caseId: 'wf_rank12345', status: 'pending', digest: 'd', counts: { passed: 1 }, createdBy: 'u1' });
    assert.equal(a.version, 1);
    await assert.rejects(adb.saveRanking({ roundId: r.id, status: 'pending' }), (e) => e.field === 'version');
    const b = await adb.saveRanking({ roundId: r.id, status: 'approved' }, { expectedVersion: 1 });
    assert.deepEqual([b.status, b.caseId, b.createdBy, b.version], ['approved', 'wf_rank12345', 'u1', 2]);
    await assert.rejects(adb.saveRanking({ roundId: r.id, status: 'published' }, { expectedVersion: 1 }), (e) => e.field === 'version');
  });
}

async function admissionsReviewJsonChecks({ check }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-adm-review-'));
  const adb = await openJson(path.join(tmp, 'admissions.json'));
  try {
    await reviewAdapterSemantics(check, 'json', adb);
  } finally {
    await adb.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function admissionsReviewPostgresChecks({ check }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_ADMISSIONS_DB_URL) return;
  const { ConflictError } = require('../../server/db');
  const opts = require('../../server/lib/config').loadConfig().database.postgres || {};
  const adb = await require('../../server/db/admissions/admissions-postgres')({ url: process.env.SCX_ADMISSIONS_DB_URL, ssl: opts.ssl, sslRejectUnauthorized: opts.sslRejectUnauthorized }, { ConflictError });
  try {
    await reviewAdapterSemantics(check, 'postgres', adb);
    if (process.env.SCX_FIXTURE_APPLICANTS) await scaleChecks(check, adb);
  } finally {
    await adb.close();
  }
}

async function scaleChecks(check, adb) {
  const count = Math.max(1000, Number(process.env.SCX_FIXTURE_APPLICANTS) || 20000);
  const tag = `sc${crypto.randomBytes(4).toString('hex')}`;
  await check(`admissions review scale (postgres): ${count} applications × 5 scores — counts, totals and a results page are one query each`, async () => {
    const r = await adb.saveRound({ code: tag.toUpperCase(), status: 'closed' });
    const p = await adb.saveProgramme({ roundId: r.id, seats: 100, waitlist: 50 });
    await adb.pool.query(`INSERT INTO adm_applicants (id, email_hash) SELECT 'ac_' || $1 || '_' || g, $1 || g FROM generate_series(1, $2::int) g`, [tag, count]);
    await adb.pool.query(`INSERT INTO adm_applications (id, number, round_id, programme_ids, applicant_id, status, sent_at) SELECT 'aa_' || $1 || '_' || g, $1 || '-' || lpad(g::text, 6, '0'), $3,
      ARRAY[$4]::text[], 'ac_' || $1 || '_' || g, 'sent', now() FROM generate_series(1, $2::int) g`, [tag, count, r.id, p.id]);
    await adb.pool.query(`INSERT INTO adm_scores (application_id, reviewer_id, items, total) SELECT 'aa_' || $1 || '_' || g, 'u' || k, '{}', (g * k) % 97
      FROM generate_series(1, $2::int) g, generate_series(1, 5) k`, [tag, count]);
    await adb.pool.query('ANALYZE adm_applications; ANALYZE adm_scores');
    const pg = adb.pool;
    const orig = pg.query;
    let n = 0;
    pg.query = function counting(...a) {
      n += 1;
      return orig.apply(this, a);
    };
    try {
      const reviewers = ['u1', 'u2', 'u3', 'u4', 'u5'];
      const started = Date.now();
      const counts = await adb.scoreCounts({ roundId: r.id, reviewerIds: reviewers, status: ['sent'] });
      assert.deepEqual([n, counts.applications, counts.scores], [1, count, count * 5]);
      n = 0;
      const page = await adb.scoreTotals({ roundId: r.id, reviewerIds: reviewers, status: ['sent'], limit: 5000, offset: 0 });
      assert.deepEqual([n, page.length], [1, Math.min(5000, count)]);
      assert.ok(Date.now() - started < 20000, 'fast enough');
      n = 0;
      assert.equal((await adb.listResults({ roundId: r.id, limit: 50 })).length, 0);
      assert.equal(n, 1);
    } finally {
      pg.query = orig;
    }
  });
}

async function admissionsReviewChecks({ check, root }) {
  const w = await reviewWorld(root);
  const { x, adb, db, ids, call, round, programme, application, score, decide, eligible, refused, cookieFor, settings, audits } = w;
  try {
    await check('admissions review: off = gone — feature off, no admissions database or a missing method answers 404 on every route, and the jobs do nothing', async () => {
      const r = await round();
      const routesToTry = [['GET', `/api/admissions/rounds/${r.id}/applications`], ['GET', `/api/admissions/rounds/${r.id}/rank`], ['POST', `/api/admissions/rounds/${r.id}/rank`],
        ['GET', '/api/admissions/applications/aa_00000000-0000-0000-0000-000000000000'], ['POST', '/api/admissions/applications/aa_00000000-0000-0000-0000-000000000000/score'],
        ['GET', `/api/admissions/applications/aa_00000000-0000-0000-0000-000000000000/files/ad_${'0'.repeat(32)}`],
        ['GET', '/api/apply/applications/aa_00000000-0000-0000-0000-000000000000/result'], ['POST', '/api/apply/applications/aa_00000000-0000-0000-0000-000000000000/confirm'],
        ['POST', '/api/apply/applications/aa_00000000-0000-0000-0000-000000000000/decline']];
      const tryAll = async (why) => {
        for (const [m, u] of routesToTry) {
          const out = await call(m, u, { user: m === 'GET' && u.startsWith('/api/apply') ? null : 'mgr', body: {} });
          assert.equal(out.status, 404, `${why}: ${m} ${u}`);
        }
      };
      w.off.add('admissions');
      try {
        assert.equal(x.on(), false);
        await tryAll('feature off');
        assert.equal(x.session ? Boolean(x.on()) : false, false);
      } finally {
        w.off.delete('admissions');
      }
      assert.equal(x.on(), true);
      const saved = adb.offerSeats;
      delete adb.offerSeats;
      try {
        assert.equal(x.on(), false);
        await tryAll('a method missing');
      } finally {
        adb.offerSeats = saved;
      }
      w.ctx.admissionsDb = null;
      try {
        assert.equal(x.on(), false);
      } finally {
        w.ctx.admissionsDb = adb;
      }
      const types = require('../../server/lib/workflow').types;
      assert.equal(types.get('admissions.results').feature, 'admissions');
      assert.equal(types.get('admissions.application').feature, 'admissions');
      const imp = require('../../server/lib/imports').getType('admission-scores');
      assert.equal(imp.feature, 'admissions');
      assert.equal(imp.enabled({ db }), true);
      w.off.add('admissions');
      try {
        assert.equal(imp.enabled({ db }), false);
      } finally {
        w.off.delete('admissions');
      }
    });

    const r = await round();
    const p1 = await programme(r, 1, 1, 0);
    const p2 = await programme(r, 1, 0, 1);
    const a1 = await application(r, [p1.id, p2.id]);
    const a2 = await application(r, [p1.id]);
    const a3 = await application(r, [p2.id, p1.id]);
    const draft = await adb.saveApplication({ roundId: r.id, applicantId: (await w.applicant()).id, programmeIds: [p1.id], status: 'draft' });

    await check('admissions review: who sees applications — admin 404, another unit 404, a committee member and an admissions.view holder see names, drafts never', async () => {
      assert.equal((await call('GET', `/api/admissions/rounds/${r.id}/applications`, { user: 'admin' })).status, 404);
      assert.equal((await call('GET', `/api/admissions/rounds/${r.id}/applications`, { user: 'revFar' })).status, 404);
      assert.equal((await call('GET', `/api/admissions/rounds/${r.id}/applications`, { user: 'rev3' })).status, 404, 'the review right alone, not on this committee');
      const list = await call('GET', `/api/admissions/rounds/${r.id}/applications`, { user: 'rev1' });
      assert.equal(list.status, 200);
      assert.equal(list.out.total, 3);
      assert.ok(list.out.items.every((i) => i.name && i.name.en.startsWith(NAME_MARK)));
      assert.equal(list.headers['Cache-Control'], 'no-store');
      const ranker = await call('GET', `/api/admissions/rounds/${r.id}/applications`, { user: 'ranker' });
      assert.equal(ranker.status, 200);
      assert.ok(ranker.out.items.every((i) => i.name === undefined), 'admissions.manage without view sees numbers only');
      assert.equal((await call('GET', `/api/admissions/applications/${a1.id}`, { user: 'ranker' })).status, 403);
      assert.equal((await call('GET', `/api/admissions/applications/${draft.id}`, { user: 'viewer' })).status, 404);
      const one = await call('GET', `/api/admissions/applications/${a1.id}`, { user: 'viewer' });
      assert.equal(one.status, 200);
      assert.ok(one.out.application.applicant.details.name.en.startsWith(NAME_MARK));
      const logged = await db.listDataAccess({ limit: 50 });
      assert.ok(logged.some((l) => l.what === 'admissions.application' && l.subjectId === a1.applicantId && l.viewerId === ids.viewer), 'the view is in the access log');
    });

    await check('admissions review: documents — only through the staff route, as an attachment, logged; another application\'s file is 404', async () => {
      const f = await w.adm.writeFile(a1.applicantId, Buffer.from('%PDF-1.4 test document'));
      await adb.addApplicationFile({ id: f.id, applicationId: a1.id, docKey: 'transcript', size: f.size, sha256: f.sha256 });
      const got = await call('GET', `/api/admissions/applications/${a1.id}/files/${f.id}`, { user: 'viewer' });
      assert.equal(got.status, 200);
      assert.equal(got.body.toString('latin1').slice(0, 5), '%PDF-');
      assert.match(String(got.headers['Content-Disposition']), /attachment/);
      assert.equal((await call('GET', `/api/admissions/applications/${a2.id}/files/${f.id}`, { user: 'viewer' })).status, 404);
      assert.equal((await call('GET', `/api/admissions/applications/${a1.id}/files/${f.id}`, { user: 'admin' })).status, 404);
      const onDisk = fs.readFileSync(w.adm.filePath(a1.applicantId, f.id));
      assert.ok(!onDisk.includes(Buffer.from('%PDF')), 'sealed at rest');
    });

    await check('admissions review: scores — committee members only, every item 0 to max, the note sealed; the viewer gets 403, a far reviewer 404', async () => {
      assert.equal((await score('viewer', a1.id, 10, 10)).status, 403);
      assert.equal((await score('revFar', a1.id, 10, 10)).status, 404);
      assert.equal((await score('admin', a1.id, 10, 10)).status, 404);
      const bad = await score('rev1', a1.id, 51, 10);
      assert.equal(bad.code, 'invalid_fields');
      assert.equal((await call('POST', `/api/admissions/applications/${a1.id}/score`, { user: 'rev1', body: { items: { interview: 1 } } })).code, 'invalid_fields');
      assert.equal((await call('POST', `/api/admissions/applications/${a1.id}/score`, { user: 'rev1', body: { items: { interview: 1, portfolio: 1, extra: 2 } } })).code, 'invalid_fields');
      assert.equal((await call('POST', `/api/admissions/applications/${a1.id}/score`, { user: 'rev1', body: { items: { interview: 1, portfolio: 1 }, total: 3 } })).code, 'invalid_fields');
      const ok = await score('rev1', a1.id, 40, 45, NOTE_MARK);
      assert.equal(ok.status, 200);
      assert.equal(ok.out.score.total, 130);
      assert.equal(ok.out.score.note, NOTE_MARK);
      const stored = await adb.getScore(a1.id, ids.rev1);
      assert.ok(!stored.noteSealed.includes('NOTE-MARK'), 'the note is sealed');
      const raw = fs.readFileSync(adb.file, 'utf8');
      assert.ok(!raw.includes(NOTE_MARK) && !raw.includes(NAME_MARK), 'no note or name in the admissions file');
      assert.equal((await score('rev1', draft.id, 1, 1)).status, 404);
    });

    await check('admissions review: blind until all are in — a member sees only their own score until every live member has scored', async () => {
      let v = await call('GET', `/api/admissions/applications/${a1.id}`, { user: 'rev2' });
      assert.equal(v.out.reviews.mine, null);
      assert.deepEqual(v.out.reviews.others, []);
      assert.equal(v.out.reviews.allIn, false);
      let list = await call('GET', `/api/admissions/rounds/${r.id}/applications`, { user: 'rev2' });
      assert.equal(list.out.items.find((i) => i.id === a1.id).meanScore, undefined);
      assert.equal((await score('rev2', a1.id, 30, 30)).status, 200);
      v = await call('GET', `/api/admissions/applications/${a1.id}`, { user: 'rev2' });
      assert.equal(v.out.reviews.allIn, true);
      assert.deepEqual(v.out.reviews.others.map((o) => [o.reviewerId, o.total, o.note]), [[ids.rev1, 130, NOTE_MARK]]);
      list = await call('GET', `/api/admissions/rounds/${r.id}/applications`, { user: 'rev2' });
      assert.equal(list.out.items.find((i) => i.id === a1.id).meanScore, 110);
      const c = await db.getCase(review().caseIdOf(a1.id));
      assert.ok(c, 'the review case was opened');
      assert.equal(c.type, 'admissions.application');
      assert.equal(c.status, 'approved', 'it closes once the scores asked are in');
      assert.deepEqual(findLeaks(c, CASE_LEAKS), [], 'no note, name or score in the case');
    });

    await check('admissions review: ranking before every live member scored is refused with reviews_missing', async () => {
      const out = await call('POST', `/api/admissions/rounds/${r.id}/rank`, { user: 'ranker', body: {} });
      assert.equal(out.code, 'reviews_missing');
      assert.equal(out.status, 409);
      assert.equal((await call('POST', `/api/admissions/rounds/${r.id}/rank`, { user: 'rev1', body: {} })).status, 403);
      const pv = await call('GET', `/api/admissions/rounds/${r.id}/rank`, { user: 'ranker' });
      assert.equal(pv.out.missing, 'reviews_missing');
    });

    await check('admissions review: a committee member removed mid-round can no longer score, and the scores of the members left decide', async () => {
      await score('rev1', a2.id, 20, 20);
      await score('rev2', a2.id, 50, 50);
      const cur = await adb.getRound(r.id);
      await adb.saveRound({ id: r.id, committeeIds: [ids.rev1, ids.rev3] }, { expectedVersion: cur.version });
      assert.equal((await score('rev2', a3.id, 10, 10)).status, 403, 'no longer on the committee; still sees the round as a decider');
      assert.equal((await call('GET', `/api/admissions/applications/${a3.id}`, { user: 'rev2' })).status, 403);
      const v = await call('GET', `/api/admissions/applications/${a2.id}`, { user: 'rev1' });
      assert.equal(v.out.reviews.needed, 2);
      assert.equal(v.out.reviews.done, 1, 'the removed member\'s score is not counted');
      for (const a of [a1, a2, a3]) assert.equal((await score('rev3', a.id, 25, 25)).status, 200);
      assert.equal((await score('rev1', a3.id, 45, 50)).status, 200);
      const c = await db.getCase(review().caseIdOf(a3.id));
      assert.equal(c.status, 'approved');
    });

    let resultsCase = null;
    await check('admissions review: the ranked list goes to admissions.results; four-eyes keeps out the round creator, committee members and the ranker', async () => {
      const cur = await adb.getRound(r.id);
      await adb.saveRound({ id: r.id, announceAt: iso(2) }, { expectedVersion: cur.version });
      const out = await call('POST', `/api/admissions/rounds/${r.id}/rank`, { user: 'ranker', body: {} });
      assert.equal(out.status, 200, JSON.stringify([out.code, out.extra, out.err && out.err.message]));
      assert.equal(out.out.ranking.status, 'pending');
      assert.equal((await adb.getRound(r.id)).status, 'reviewing');
      resultsCase = out.out.ranking.caseId;
      const c = await db.getCase(resultsCase);
      assert.equal(c.type, 'admissions.results');
      assert.ok(!JSON.stringify(c).includes(NAME_MARK));
      assert.equal((await call('POST', `/api/admissions/rounds/${r.id}/rank`, { user: 'ranker', body: {} })).code, 'ranking_pending');
      assert.equal((await score('rev1', a1.id, 1, 1)).code, 'ranking_pending', 'scores are frozen while the list waits');
      assert.equal(await eligible('mgr', resultsCase), false, 'the round creator');
      assert.equal(await eligible('rev2', resultsCase), false, 'a former committee member who scored in this round, though no longer named and holding decide');
    });

    await check('admissions review: the decider approves with proof; results are written but invisible to applicants before announceAt', async () => {
      const cur = await adb.getRound(r.id);
      await adb.saveRound({ id: r.id, committeeIds: [ids.rev1, ids.rev3, ids.rev2] }, { expectedVersion: cur.version });
      assert.equal(await eligible('rev2', resultsCase), false, 'a committee member who holds decide is kept out');
      assert.equal(await eligible('ranker', resultsCase), false);
      assert.equal(await eligible('dec', resultsCase), true);
      await refused(decide('ranker', resultsCase), 'own_case', 403);
      let proved = 0;
      const c0 = await db.getCase(resultsCase);
      await w.engine.decide(resultsCase, await w.user('dec'), { action: 'approve', version: c0.version }, { prove: async () => { proved += 1; } });
      assert.equal(proved, 1, 'proof asked');
      assert.equal((await adb.getRanking(r.id)).status, 'approved');
      assert.equal(await adb.countResults({ roundId: r.id }), 3);
      assert.equal(await adb.countResults({ roundId: r.id, published: true }), 0);
      assert.equal((await adb.getApplication(a1.id)).status, 'sent', 'the status stays until the announcement');
      const cookie = await cookieFor(a1.applicantId);
      const res = await call('GET', `/api/apply/applications/${a1.id}/result`, { cookie });
      assert.equal(res.status, 200);
      assert.deepEqual(res.out.result, { applicationId: a1.id, number: a1.number, published: false, status: 'in_review' });
      assert.equal((await x.publishDue()).published, 0, 'not before announceAt');
    });

    await check('admissions review: published at announceAt by the job; an applicant sees only their own outcome and programme', async () => {
      const cur = await adb.getRound(r.id);
      await adb.saveRound({ id: r.id, announceAt: iso(-0.01) }, { expectedVersion: cur.version });
      const out = await x.publishDue();
      assert.deepEqual(out, { published: 3, rounds: 1 });
      assert.equal((await adb.getRound(r.id)).status, 'announced');
      assert.deepEqual(await x.publishDue(), { published: 0, rounds: 0 });
      const results = await adb.listResults({ roundId: r.id });
      const by = Object.fromEntries(results.map((x2) => [x2.applicationId, [x2.outcome, x2.programmeId]]));
      assert.deepEqual(by[a1.id], ['passed', p1.id], 'a1 total (130+50+75)/3 ranks first in its first choice');
      assert.deepEqual(by[a3.id], ['passed', p2.id], 'a3 takes its first choice');
      assert.deepEqual(by[a2.id], ['waitlist', p1.id]);
      const mine = await call('GET', `/api/apply/applications/${a2.id}/result`, { cookie: await cookieFor(a2.applicantId) });
      assert.equal(mine.out.result.status, 'waitlist');
      assert.equal(mine.out.result.programme.id, p1.id);
      const text = JSON.stringify(mine.out);
      for (const word of ['total', 'rank', 'score', 'reviewer', 'note', a1.id, a3.id]) assert.ok(!text.includes(word), `no ${word} in the applicant's answer`);
      assert.equal((await call('GET', `/api/apply/applications/${a1.id}/result`, { cookie: await cookieFor(a2.applicantId) })).status, 404, 'another applicant\'s application');
      assert.equal((await call('GET', `/api/apply/applications/${a1.id}/result`, {})).status, 401);
      assert.equal((await call('GET', `/api/apply/applications/${a1.id}/result`, { cookie: await cookieFor(a1.applicantId, { expiresAt: iso(-0.01) }) })).status, 401, 'an expired session');
      assert.equal((await call('GET', `/api/apply/applications/${a1.id}/result`, { cookie: await cookieFor(a1.applicantId, { createdAt: iso(-0.1) }) })).status, 401, 'a session idle for more than two hours, as on every apply route');
      assert.equal((await call('GET', `/api/apply/applications/${a1.id}/result`, { user: 'viewer', cookie: await cookieFor(a1.applicantId) })).status, 404, 'a staff session is never an applicant');
    });

    await check('admissions review: a decline frees the seat and the waiting list is offered in order by the job, idempotently', async () => {
      const c1 = await cookieFor(a1.applicantId);
      const ok = await call('POST', `/api/apply/applications/${a1.id}/confirm`, { cookie: c1, body: {} });
      assert.equal(ok.out.result.status, 'confirmed');
      assert.equal((await call('POST', `/api/apply/applications/${a2.id}/confirm`, { cookie: await cookieFor(a2.applicantId), body: {} })).code, 'not_offered');
      const no = await call('POST', `/api/apply/applications/${a1.id}/decline`, { cookie: c1, body: {} });
      assert.equal(no.out.result.status, 'declined');
      assert.equal((await adb.getApplication(a2.id)).status, 'passed', 'offered at once');
      assert.equal((await adb.getResult(a2.id)).offerKey, `wl|${p1.id}|1`);
      assert.deepEqual(await x.runWaitlist(), { lapsed: 0, offered: 0 }, 'the job adds nothing on a second pass');
      const again = await call('GET', `/api/apply/applications/${a2.id}/result`, { cookie: await cookieFor(a2.applicantId) });
      assert.equal(again.out.result.can.confirm, true);
    });

    await check('admissions review: 20 concurrent confirmations on 5 seats confirm exactly 5; the waiting list is offered in rank order after lapses', async () => {
      const r2 = await round({ committeeIds: [ids.rev1], passScore: 0 });
      const p = await programme(r2, 5, 15);
      const apps = [];
      for (let i = 0; i < 20; i += 1) apps.push(await application(r2, [p.id]));
      for (const [i, a] of apps.entries()) await score('rev1', a.id, 50 - i, 50 - i);
      const out = await call('POST', `/api/admissions/rounds/${r2.id}/rank`, { user: 'ranker', body: {} });
      assert.equal(out.status, 200, JSON.stringify(out.code));
      await decide('dec', out.out.ranking.caseId);
      assert.equal((await adb.getRanking(r2.id)).status, 'published', 'announceAt already passed: published at once');
      const cookies = new Map(await Promise.all(apps.map(async (a) => [a.id, await cookieFor(a.applicantId)])));
      const got = await Promise.all(apps.map((a) => call('POST', `/api/apply/applications/${a.id}/confirm`, { cookie: cookies.get(a.id), body: {} })));
      assert.equal(got.filter((g) => g.status === 200).length, 5);
      assert.ok(got.filter((g) => g.status !== 200).every((g) => g.code === 'not_offered'));
      assert.deepEqual(apps.filter((a, i) => got[i].status === 200).map((a) => a.id), apps.slice(0, 5).map((a) => a.id));
      await call('POST', `/api/apply/applications/${apps[1].id}/decline`, { cookie: cookies.get(apps[1].id), body: {} });
      await call('POST', `/api/apply/applications/${apps[3].id}/decline`, { cookie: cookies.get(apps[3].id), body: {} });
      assert.deepEqual((await adb.listApplications({ roundId: r2.id, status: 'passed' })).map((a) => a.id), [apps[5].id, apps[6].id], 'offered in rank order');
      const later = Date.now() + 40 * DAY;
      x.clock = () => later;
      try {
        const run = await x.runWaitlist();
        assert.equal(run.offered, 2, 'the earlier round has no one left to offer');
        assert.equal(await adb.countApplications({ roundId: r2.id, status: 'passed' }), 2);
        assert.deepEqual((await adb.listApplications({ roundId: r2.id, status: 'passed' })).map((a) => a.id), [apps[7].id, apps[8].id]);
        assert.deepEqual(await x.runWaitlist(), { lapsed: 0, offered: 0 });
      } finally {
        x.clock = () => Date.now();
      }
      assert.equal(await adb.countApplications({ roundId: r2.id, status: 'confirmed' }), 3);
    });

    await check('admissions review: imported scores (CSV/XLSX) count as one more reviewer and are refused while a list waits', async () => {
      const r3 = await round({ kind: 'exam', committeeIds: [ids.rev1], scoreItems: [{ key: 'exam', name: { en: 'Exam', th: 'สอบ' }, max: 100, weight: 1 }], passScore: 0 });
      const p = await programme(r3, 2);
      const a = await application(r3, [p.id]);
      const b = await application(r3, [p.id]);
      const type = require('../../server/lib/imports').getType('admission-scores');
      const ictx = { db, settings, user: await w.user('ranker'), state: {} };
      await type.prepare(ictx);
      const row = await type.parseRow({ application_number: a.number, item: 'exam', score: '72.5' }, ictx);
      assert.deepEqual(row.value.score, 72.5);
      assert.equal((await type.parseRow({ application_number: a.number, item: 'nope', score: '1' }, ictx)).errors[0].code, 'unknown_reference');
      assert.equal((await type.parseRow({ application_number: a.number, item: 'exam', score: '101' }, ictx)).errors[0].code, 'invalid');
      const far = { db, settings, user: await w.user('revFar'), state: {} };
      await type.prepare(far);
      assert.equal((await type.parseRow({ application_number: a.number, item: 'exam', score: '1' }, far)).errors[0].code, 'out_of_scope');
      const rowB = await type.parseRow({ application_number: b.number, item: 'exam', score: '40' }, ictx);
      assert.deepEqual(type.checkAll([{ line: 2, value: row.value }, { line: 3, value: row.value }], ictx).map((e) => e.code), ['duplicate_in_file']);
      await type.commit([{ line: 2, value: row.value }, { line: 3, value: rowB.value }], ictx);
      assert.equal((await adb.getScore(a.id, 'import')).total, 72.5);
      assert.equal((await call('POST', `/api/admissions/rounds/${r3.id}/rank`, { user: 'ranker', body: {} })).code, 'reviews_missing', 'the committee still scores');
      for (const one of [a, b]) assert.equal((await call('POST', `/api/admissions/applications/${one.id}/score`, { user: 'rev1', body: { items: { exam: 0 } } })).status, 200);
      const pv = await call('GET', `/api/admissions/rounds/${r3.id}/rank`, { user: 'ranker' });
      assert.deepEqual(pv.out.rows.map((x2) => [x2.applicationId, x2.total]), [[a.id, 36.25], [b.id, 20]]);
      const exported = await type.exportRows(ictx, q({ roundId: r3.id }));
      assert.deepEqual(exported.map((e) => [e.application_number, e.item, e.score]), [[a.number, 'exam', '72.5'], [b.number, 'exam', '40']]);
      assert.equal((await call('POST', `/api/admissions/rounds/${r3.id}/rank`, { user: 'ranker', body: {} })).status, 200);
      await assert.rejects(type.commit([{ line: 2, value: row.value }], ictx), (e) => e.code === 'ranking_pending');
    });

    await check('admissions review: a score file from another faculty gets one answer whatever the application stands at', async () => {
      const r = await round({ kind: 'exam', committeeIds: [ids.rev1], scoreItems: [{ key: 'exam', name: { en: 'Exam', th: 'สอบ' }, max: 100, weight: 1 }], passScore: 0 });
      const p = await programme(r, 2);
      const sent = await application(r, [p.id]);
      const back = await application(r, [p.id], { status: 'withdrawn' });
      const type = require('../../server/lib/imports').getType('admission-scores');
      const read = async (as, number) => {
        const ictx = { db, settings, user: await w.user(as), state: {} };
        await type.prepare(ictx);
        const out = await type.parseRow({ application_number: number, item: 'exam', score: '1' }, ictx);
        return out.errors ? out.errors[0].code : 'ok';
      };
      assert.deepEqual([await read('revFar', sent.number), await read('revFar', back.number)], ['out_of_scope', 'out_of_scope']);
      assert.deepEqual([await read('ranker', sent.number), await read('ranker', back.number)], ['ok', 'unknown_reference']);
      const file = Buffer.from(`application_number,item,score\n${[sent.number, back.number, `${sent.number.slice(0, -4)}ZZZZ`].map((n) => `${n},exam,1`).join('\n')}\n`);
      const { entries } = await require('../../server/lib/imports').analyse(type, file, { db, settings, access: w.access, user: await w.user('revFar') });
      assert.deepEqual(entries.map((e) => e.errors), Array(3).fill([{ column: 'application_number', code: 'out_of_scope' }]), 'an application that is not there gets the same answer');
    });

    await check('admissions review: a changed ranking cannot be approved, a rejected list can be ranked again', async () => {
      const r4 = await round({ committeeIds: [ids.rev1], passScore: 0 });
      const p = await programme(r4, 1);
      const a = await application(r4, [p.id]);
      await score('rev1', a.id, 10, 10);
      const out = await call('POST', `/api/admissions/rounds/${r4.id}/rank`, { user: 'ranker', body: {} });
      const caseId = out.out.ranking.caseId;
      await adb.saveScore({ applicationId: a.id, reviewerId: ids.rev1, items: { interview: 11, portfolio: 10 }, total: 31 });
      await refused(decide('dec', caseId), 'ranking_changed', 409);
      await decide('dec', caseId, 'reject', 'please check');
      assert.equal((await adb.getRanking(r4.id)).status, 'rejected');
      assert.equal(await adb.countResults({ roundId: r4.id }), 0);
      const again = await call('POST', `/api/admissions/rounds/${r4.id}/rank`, { user: 'ranker', body: {} });
      assert.equal(again.status, 200);
    });

    await check('admissions review: at the confirmation date the round stays open for the waiting list — seats nobody confirmed lapse and go to the next in line before the round is finished', async () => {
      const { closeDue } = require('../../server/lib/admissions/rounds');
      const r6 = await round({ committeeIds: [ids.rev1], passScore: 0, confirmBy: iso(3) });
      const p = await programme(r6, 2, 2);
      const apps = [];
      for (let i = 0; i < 4; i += 1) apps.push(await application(r6, [p.id]));
      for (const [i, a] of apps.entries()) await score('rev1', a.id, 40 - i, 40 - i);
      const out = await call('POST', `/api/admissions/rounds/${r6.id}/rank`, { user: 'ranker', body: {} });
      await decide('dec', out.out.ranking.caseId);
      assert.equal((await adb.getRound(r6.id)).status, 'announced');
      const end = Date.parse((await adb.getRound(r6.id)).confirmBy) + 60e3;
      x.clock = () => end;
      try {
        await closeDue(adb, end);
        const run = await x.runWaitlist();
        assert.deepEqual([run.lapsed >= 2, (await adb.listApplications({ roundId: r6.id, status: 'passed' })).map((a) => a.id)], [true, [apps[2].id, apps[3].id]], 'the two on the waiting list are offered the seats');
        assert.equal((await adb.getRound(r6.id)).status, 'announced', 'not finished while an offer waits');
        const after = end + 8 * DAY;
        x.clock = () => after;
        await closeDue(adb, after);
        await x.runWaitlist();
        await closeDue(adb, after);
        assert.equal((await adb.getRound(r6.id)).status, 'done', 'finished once no offer waits');
      } finally {
        x.clock = () => Date.now();
      }
    });

    await check('admissions review: privacy — audit lines and case titles carry ids, numbers and counts only', async () => {
      const lines = await adb.listAdmissionsAudit({ limit: 500 });
      const text = JSON.stringify(lines) + JSON.stringify(audits);
      for (const word of [NAME_MARK, NOTE_MARK, '"130"', 'interview']) assert.ok(!text.includes(word), `no ${word}`);
      assert.ok(lines.some((l) => l.action === 'admissions.seat_offered'));
    });

    await check('admissions review: the session shows the review keys to holders only, and nothing to an admin', async () => {
      assert.deepEqual(x.session(await w.user('admin')), { office: false, view: false, committee: false, decide: false });
      assert.deepEqual(x.session(await w.user('rev1')), { office: false, view: false, committee: true, decide: false });
      assert.deepEqual(x.session(await w.user('mgr')), { office: true, view: true, committee: false, decide: true });
    });

    await check('admissions review: json scale — 1,500 applications rank in one pass', async () => {
      const r5 = await round({ committeeIds: [ids.rev1], passScore: 0 });
      const p = await programme(r5, 100, 50);
      const t0 = Date.now();
      const many = [];
      for (let i = 0; i < 1500; i += 1) {
        const ap = await adb.saveApplicant({ emailHash: crypto.randomBytes(16).toString('base64url') });
        many.push(await adb.saveApplication({ roundId: r5.id, applicantId: ap.id, programmeIds: [p.id], status: 'sent', sentAt: iso(-1) }, { assignNumber: true }));
      }
      for (const [i, ap] of many.entries()) await adb.saveScore({ applicationId: ap.id, reviewerId: ids.rev1, items: { interview: i % 50, portfolio: 0 }, total: i % 50 });
      const t1 = Date.now();
      const plan = await x.plan(await adb.getRound(r5.id));
      assert.deepEqual(plan.counts, { passed: 100, waitlist: 50, failed: 1350 });
      assert.ok(Date.now() - t1 < 5000, `ranking took ${Date.now() - t1} ms`);
      void t0;
      const pv = await call('GET', `/api/admissions/rounds/${r5.id}/applications`, { user: 'rev1', query: { limit: 500 } });
      assert.equal(pv.out.items.length, 200, 'a page is at most 200 rows');
    });
  } finally {
    await adb.close();
    w.cleanup();
  }
  function review() {
    return w.review;
  }
}

async function admissionsReviewHttpChecks({ check, root }) {
  const { startAdmissionsServer } = require('./admissions-fixture');
  const ROUTES = [['GET', '/api/admissions/rounds/ar_1/applications'], ['GET', '/api/admissions/applications/aa_1'], ['GET', '/api/admissions/applications/aa_1/files/ad_1'],
    ['POST', '/api/admissions/applications/aa_1/score'], ['POST', '/api/admissions/rounds/ar_1/rank'], ['GET', '/api/admissions/rounds/ar_1/rank'],
    ['GET', '/api/apply/applications/aa_1/result'], ['POST', '/api/apply/applications/aa_1/confirm'], ['POST', '/api/apply/applications/aa_1/decline']];
  await check('admissions review (http): with admissions off every review route answers 404 before any sign-in check', async () => {
    const s = await startAdmissionsServer(root, { features: { admissions: false } });
    try {
      for (const [m, u] of ROUTES) assert.equal((await s.call(m, u, m === 'POST' ? { body: {} } : {})).status, 404, `${m} ${u}`);
    } finally {
      await s.stop();
    }
  });
  await check('admissions review (http): with admissions on, staff routes need a sign-in, applicant routes need an applicant session, the admin sees 404', async () => {
    const s = await startAdmissionsServer(root);
    try {
      for (const [m, u] of ROUTES.filter(([, x]) => x.startsWith('/api/admissions'))) assert.equal((await s.call(m, u, m === 'POST' ? { body: {} } : {})).status, 401, `${m} ${u}`);
      for (const [m, u] of ROUTES.filter(([, x]) => x.startsWith('/api/apply'))) assert.equal((await s.call(m, u, m === 'POST' ? { body: {} } : {})).status, 401, `${m} ${u}`);
      await s.signIn('admin');
      assert.equal((await s.call('GET', '/api/admissions/rounds/ar_00000000-0000-0000-0000-000000000000/applications', { as: 'admin' })).status, 404);
      assert.equal((await s.call('POST', '/api/apply/applications/aa_00000000-0000-0000-0000-000000000000/confirm', { as: 'admin', body: {} })).status, 404, 'a staff session is never an applicant');
      const me = await s.call('GET', '/api/auth/me', { as: 'admin' });
      assert.ok(!JSON.stringify(me.data).includes('"committee":true'));
      const types = await s.call('GET', '/api/admin/workflow/types', { as: 'admin' });
      if (types.status === 200) assert.ok(JSON.stringify(types.data).includes('admissions.results'), 'the approval type is listed while on');
    } finally {
      await s.stop();
    }
  });
}

async function admissionsReviewI18nChecks({ check, root }) {
  await check('admissions review: every admissions.review.* text the page uses exists in English and Thai', async () => {
    const en = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'en.json'), 'utf8'));
    const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));
    const src = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'admissions-office-review.js'), 'utf8');
    const used = new Set([...src.matchAll(/'(admissions\.review\.[A-Za-z0-9_.]+)'/g)].map((m) => m[1]));
    const html = fs.readFileSync(path.join(root, 'views', 'admissions-office.html'), 'utf8');
    for (const m of html.matchAll(/data-i18n="(admissions\.review\.[A-Za-z0-9_.]+)"/g)) used.add(m[1]);
    assert.ok(used.size > 10);
    for (const k of used) {
      if (en[k] === undefined && Object.keys(en).some((x) => x.startsWith(`${k}.`))) continue;
      assert.equal(typeof en[k], 'string', `en ${k}`);
      assert.equal(typeof th[k], 'string', `th ${k}`);
      assert.ok(en[k] && th[k] && en[k] !== th[k], `${k} translated`);
    }
  });
}

module.exports = { admissionsReviewUnitChecks, admissionsReviewJsonChecks, admissionsReviewPostgresChecks, admissionsReviewChecks, admissionsReviewHttpChecks, admissionsReviewI18nChecks, reviewWorld, CASE_LEAKS };
