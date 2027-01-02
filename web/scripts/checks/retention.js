'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { examWorld } = require('./exams');

const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const NOW = Date.parse('2031-03-10T03:00:00Z');
const prove = async () => {};

async function retentionWorld(root, opts = {}) {
  const w = await examWorld(root, opts);
  const { db, access, ids, units } = w;
  await db.createRole({ id: 'privacy_officer', name: { en: 'Privacy officer', th: 'เจ้าหน้าที่คุ้มครองข้อมูล' }, permissions: ['privacy.manage'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  const person = async (label, roles, home, role = 'staff') => (await db.createUser({
    studentId: `rt${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: label, faculty: '', passwordHash: 'x', role, orgUnitId: home, roles,
  })).id;
  ids.dpoA = await person('Privacy Officer A', [{ roleId: 'privacy_officer', scopeUnitId: units.top.id }], units.top.id);
  ids.dpoB = await person('Privacy Officer B', [{ roleId: 'privacy_officer', scopeUnitId: units.top.id }], units.top.id);
  ids.dpoFac = await person('Privacy Officer Faculty', [{ roleId: 'privacy_officer', scopeUnitId: units.fac.id }], units.fac.id);
  await access.reload(db);
  await require('../lib/grant-keeper').confirmHolders(db, [ids.dpoA, ids.dpoB, ids.dpoFac]);
  await access.reload(db);
  const ctx = { ...w.ctx, auth: {}, jobs: null, noticeSources: [], siteMode: 'real' };
  const RT = require('../../server/lib/retention');
  const x = RT.forCtx(ctx);
  let offset = 0;
  x.clock = () => NOW + offset;
  x.modeNow = () => 'real';
  const clock = { add: (ms) => { offset += ms; }, reset: () => { offset = 0; } };
  const routes = [];
  const fakeRoute = (method, pattern, handler, options = {}) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/[.]/g, '\\.').replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, pattern, re, keys, handler, options });
  };
  require('../../server/api/retention').register(fakeRoute, ctx);
  const call = async (method, url, { user = null, body = undefined, query = {} } = {}) => {
    const r = routes.find((y) => y.method === method && y.re.test(url));
    if (!r) throw new Error(`no route ${method} ${url}`);
    const m = url.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    try {
      const out = await r.handler({ req: { headers: {} }, res: { setHeader() {} }, user, body, params, query: q(query) });
      return { out, status: 200 };
    } catch (err) {
      return { err, status: err.status, code: err.code };
    }
  };
  const ruleOf = async (key) => (await db.getRetentionRule(key)) || { version: 0, status: 'off' };
  const proposeAs = async (who, key, days) => x.propose(await w.user(who), key, { days, version: (await ruleOf(key)).version }, { prove });
  return { ...w, ctx, x, RT, clock, routes, call, ruleOf, proposeAs, NOW };
}

async function retentionChecks({ check, root }) {
  const w = await retentionWorld(root);
  const { x, db, user, call, ruleOf, proposeAs, decide, refused, eligible, audits, off, mails } = w;
  try {
    await check('retention: every kind starts off, the public list is empty, the office sees every kind of a system that is on with its range and default, kinds without adapter methods are absent', async () => {
      const keys = x.liveKinds().map((k) => k.key);
      assert.deepEqual(keys, ['signIns', 'gradeViews', 'recordViews', 'dataAccess', 'classListViews', 'assistViews', 'integrityViews', 'announcementPeople', 'metricSnapshots', 'apiCalls', 'webhookDeliveries', 'calendarFeedsRevoked', 'feedbackNamed', 'issuePhotos', 'privacyRequestsClosed', 'siteMessages', 'unusedFiles']);
      assert.deepEqual((await call('GET', '/api/retention/kinds', { user: await user('student') })).out, { kinds: [] });
      const office = (await call('GET', '/api/retention/rules', { user: await user('dpoA') })).out;
      assert.equal(office.kinds.length, keys.length);
      const s = office.kinds.find((k) => k.key === 'signIns');
      assert.deepEqual([s.minDays, s.maxDays, s.defaultDays, s.action, s.rule.status, s.rule.days, s.rule.version], [30, 730, 180, 'delete', 'off', 180, 0]);
      assert.equal(office.kinds.find((k) => k.key === 'feedbackNamed').action, 'anonymise');
      assert.equal(await db.listRetentionRules().then((l) => l.length), 0);
      off.add('calendarFeeds');
      try {
        assert.ok(!x.liveKinds().some((k) => k.key === 'calendarFeedsRevoked'), 'a kind of a system that is off is absent');
        assert.equal((await call('POST', '/api/retention/rules/calendarFeedsRevoked/propose', { user: await user('dpoA'), body: { days: 90, version: 0 } })).status, 404);
      } finally {
        off.delete('calendarFeeds');
      }
    });

    await check('retention: rights — the office routes need privacy.manage at the root (admin, a faculty holder and a student get 403), the public list is for everyone, a bad key is 404', async () => {
      for (const who of ['admin', 'dpoFac', 'student', 'officer']) {
        assert.equal((await call('GET', '/api/retention/rules', { user: await user(who) })).status, 403, who);
        assert.equal((await call('GET', '/api/retention/runs', { user: await user(who) })).status, 403, who);
        assert.equal((await call('POST', '/api/retention/rules/signIns/propose', { user: await user(who), body: { days: 90, version: 0, password: 'x' } })).status, 403, who);
        assert.equal((await call('POST', '/api/retention/rules/signIns/off', { user: await user(who), body: { version: 0, password: 'x' } })).status, 403, who);
      }
      assert.equal((await call('GET', '/api/retention/kinds', { user: await user('admin') })).status, 200);
      assert.equal((await call('POST', '/api/retention/rules/noSuchKind/propose', { user: await user('dpoA'), body: { days: 90, version: 0 } })).status, 404);
      assert.equal((await call('POST', '/api/retention/rules/..%2Fx/propose', { user: await user('dpoA'), body: { days: 90, version: 0 } })).status, 404);
      const admin = await user('admin');
      assert.equal(w.access.can(admin, 'privacy.manage'), false, 'the admin role does not hold privacy.manage');
      assert.equal(x.session(admin).office, false);
      assert.equal(x.session(await user('dpoA')).office, true);
    });

    await check('retention: proposals — range, version, unknown keys and missing proof are refused before anything changes', async () => {
      const A = await user('dpoA');
      await refused(x.propose(A, 'signIns', { days: 29, version: 0 }, { prove }), 'out_of_range', 400);
      await refused(x.propose(A, 'signIns', { days: 731, version: 0 }, { prove }), 'out_of_range', 400);
      await refused(x.propose(A, 'signIns', { days: '90', version: 0 }, { prove }), 'out_of_range', 400);
      await refused(x.propose(A, 'signIns', { days: 90, version: 0, colour: 1 }, { prove }), 'invalid_fields', 400);
      await refused(x.propose(A, 'signIns', { days: 90, version: 3 }, { prove }), 'rule_changed', 409);
      const noProof = await call('POST', '/api/retention/rules/signIns/propose', { user: A, body: { days: 90, version: 0 } });
      assert.ok(noProof.status >= 400 && noProof.status < 500, String(noProof.status));
      assert.equal(await db.getRetentionRule('signIns'), null, 'nothing saved without proof');
    });

    await check('retention: a first activation is a case for a second privacy officer (never the proposer, never the admin), payload and description carry the key, days and the dry-run count only, and it starts 7 days after approval', async () => {
      const marker = 'MARKER-RETENTION-TEXT';
      await db.addSignIn({ userId: w.ids.student, at: new Date(NOW - 200 * 864e5).toISOString(), ok: false, reason: 'wrong_password', method: 'password', ip: marker, device: marker });
      const out = await proposeAs('dpoA', 'signIns', 90);
      assert.ok(/^wf_/.test(out.caseId));
      assert.deepEqual([out.rule.status, out.rule.proposedDays, out.rule.days], ['proposed', 90, 180]);
      const c = await db.getCase(out.caseId);
      assert.deepEqual(Object.keys(c.payload).sort(), ['count', 'days', 'key', 'version']);
      const expected = await db.countSignInsBefore({ before: x.cutoff(90).before });
      assert.ok(expected >= 1);
      assert.deepEqual([c.payload.key, c.payload.days, c.payload.count], ['signIns', 90, expected]);
      const def = require('../../server/lib/workflow').types.get('privacy.retention');
      assert.deepEqual(def.describe(c).map((r) => r.value), ['signIns', '90', String(expected)]);
      assert.equal(await eligible('dpoA', out.caseId), false, 'the proposer cannot approve');
      assert.equal(await eligible('admin', out.caseId), false, 'the admin role cannot approve');
      assert.equal(await eligible('dpoFac', out.caseId), false, 'a holder below the root cannot approve');
      assert.equal(await eligible('dpoB', out.caseId), true);
      await refused(proposeAs('dpoA', 'signIns', 60), 'case_open', 409);
      const text = JSON.stringify({ c, audits, mails });
      assert.ok(!text.includes(marker), 'no row content in the case, audit or mails');
      assert.equal(mails.length, 0, 'no mails');
      await decide('dpoB', out.caseId);
      const rule = await db.getRetentionRule('signIns');
      assert.deepEqual([rule.status, rule.days, rule.proposedDays, rule.caseId, rule.effectiveOn], ['active', 90, null, null, '2031-03-17']);
      assert.ok(audits.some((a) => a.action === 'retention_activated' && a.name === 'signIns days=90 from=2031-03-17'));
      assert.equal(x.effective(rule, '2031-03-16'), false);
      assert.equal(x.effective(rule, '2031-03-17'), true);
      const pub = (await call('GET', '/api/retention/kinds', { user: await user('student') })).out.kinds;
      assert.deepEqual(pub.map((k) => [k.key, k.days, k.held, k.from]), [['signIns', 90, false, '2031-03-17']]);
    });

    await check('retention: a longer period applies at once, a shorter one needs a second officer again, a rejected shortening keeps the period in use', async () => {
      const longer = await proposeAs('dpoA', 'signIns', 120);
      assert.equal(longer.caseId, undefined);
      assert.deepEqual([longer.rule.status, longer.rule.days], ['active', 120]);
      assert.ok(audits.some((a) => a.action === 'retention_changed' && a.name === 'signIns days=120'));
      const shorter = await proposeAs('dpoB', 'signIns', 60);
      assert.ok(shorter.caseId);
      assert.deepEqual([shorter.rule.status, shorter.rule.days, shorter.rule.proposedDays], ['active', 120, 60]);
      assert.equal(await eligible('dpoB', shorter.caseId), false);
      await decide('dpoA', shorter.caseId, 'reject');
      const rule = await db.getRetentionRule('signIns');
      assert.deepEqual([rule.status, rule.days, rule.proposedDays, rule.caseId], ['active', 120, null, null]);
    });

    await check('retention: hold and release apply at once with a reason, a hold cancels an open shortening, proposals wait while held, off applies at once and cancels a pending first activation', async () => {
      const A = await user('dpoA');
      const open = await proposeAs('dpoA', 'signIns', 60);
      await refused(x.hold(A, 'signIns', { version: (await ruleOf('signIns')).version, reason: '   ' }, { prove }), 'invalid_fields', 400);
      const held = await x.hold(A, 'signIns', { version: (await ruleOf('signIns')).version, reason: 'Court order\u0000 2031/7' }, { prove });
      assert.deepEqual([held.rule.status, held.rule.heldReason, held.rule.caseId, held.rule.days], ['held', 'Court order 2031/7', null, 120]);
      assert.equal((await db.getCase(open.caseId)).status, 'cancelled');
      assert.ok(!audits.some((a) => a.action === 'retention_held' && a.name.includes('Court')), 'the reason is not in the audit name');
      await refused(proposeAs('dpoA', 'signIns', 200), 'rule_held', 409);
      assert.equal(await x.keepsSignIns(), false, 'the fixed 180-day prune stops while held');
      const pub = (await call('GET', '/api/retention/kinds', { user: await user('student') })).out.kinds;
      assert.equal(pub[0].held, true);
      const released = await x.release(A, 'signIns', { version: held.rule.version }, { prove });
      assert.equal(released.rule.status, 'active');
      await refused(x.release(A, 'signIns', { version: released.rule.version }, { prove }), 'not_held', 409);
      const first = await proposeAs('dpoA', 'gradeViews', 1000);
      const turnedOff = await x.turnOff(A, 'gradeViews', { version: (await ruleOf('gradeViews')).version }, { prove });
      assert.deepEqual([turnedOff.rule.status, turnedOff.rule.caseId], ['off', null]);
      assert.equal((await db.getCase(first.caseId)).status, 'cancelled');
      await refused(x.hold(A, 'gradeViews', { version: turnedOff.rule.version, reason: 'x' }, { prove }), 'not_active', 409);
      for (const action of ['retention_proposed', 'retention_changed', 'retention_held', 'retention_released', 'retention_off']) assert.ok(audits.some((a) => a.action === action), action);
    });

    await check('retention: the guard refuses an approval when the rule moved on, and the proposer can withdraw', async () => {
      const A = await user('dpoA');
      const out = await proposeAs('dpoA', 'recordViews', 800);
      const rule = await db.getRetentionRule('recordViews');
      await db.saveRetentionRule({ ...rule, proposedDays: 900 }, { expectedVersion: rule.version });
      await refused(decide('dpoB', out.caseId), 'rule_changed', 409);
      await w.engine.cancel(out.caseId, A);
      const after = await db.getRetentionRule('recordViews');
      assert.deepEqual([after.status, after.caseId, after.proposedDays], ['off', null, null]);
    });

    await check('retention: off = gone — every route answers 404 before rights, no session, no notices, no kinds; on again the rules are intact', async () => {
      assert.ok(w.routes.length === 7 && w.routes.every((r) => r.options.feature === 'retention'));
      off.add('retention');
      try {
        for (const r of w.routes) {
          const url = r.pattern.replace(':key', 'signIns');
          for (const who of ['student', 'admin', 'dpoA']) assert.equal((await call(r.method, url, { user: await user(who), body: { version: 0 } })).status, 404, `${r.method} ${url} ${who}`);
        }
        assert.equal(x.on(), false);
        assert.deepEqual(await x.noticesFor(await user('dpoA'), NOW - 864e5), []);
        assert.equal(await x.keepsSignIns(), true, 'the fixed 180-day prune is back while the system is off');
      } finally {
        off.delete('retention');
      }
      assert.equal((await db.getRetentionRule('signIns')).status, 'active');
      const P = require('../../server/lib/permissions');
      const M = require('../../server/lib/registration/migrate');
      assert.ok(P.PROTECTED.has('privacy.manage'));
      for (const r of P.BUILT_IN_ROLES) assert.ok(!r.permissions.includes('privacy.manage'), r.id);
      for (const [role, list] of Object.entries(M.GRANTS || {})) assert.ok(!list.includes('privacy.manage'), role);
    });

    await check('retention: demo mode — no office in the session, every office route is 403 demo_locked, the public list stays and the purge never runs', async () => {
      const was = x.ctx.siteMode;
      x.ctx.siteMode = 'demo';
      try {
        const A = await user('dpoA');
        assert.equal(x.session(A).office, false);
        for (const r of w.routes.filter((y) => y.pattern !== '/api/retention/kinds')) {
          const res = await call(r.method, r.pattern.replace(':key', 'signIns'), { user: A, body: { version: 0, days: 90 } });
          assert.deepEqual([res.status, res.code], [403, 'demo_locked'], `${r.method} ${r.pattern}`);
        }
        assert.equal((await call('GET', '/api/retention/kinds', { user: await user('student') })).status, 200);
        assert.deepEqual(await x.runPurge(), { skipped: 'mode' });
      } finally {
        x.ctx.siteMode = was;
      }
    });

    await check('retention: the office list and the dry run count in one query per kind, runs page with a limit of 200', async () => {
      const out = await x.office(await user('dpoA'), q({ key: 'signIns', days: 30 }));
      assert.deepEqual([out.dryRun.key, out.dryRun.days], ['signIns', 30]);
      assert.ok(Number.isInteger(out.dryRun.count));
      await refused(x.office(await user('dpoA'), q({ key: 'signIns', days: 10 })), 'out_of_range', 400);
      const runs = await x.runs(await user('dpoA'), q({ limit: 5000 }));
      assert.equal(runs.limit, 200);
      await refused(x.runs(await user('dpoA'), q({ key: 'nope' })), 'invalid_fields', 400);
    });
  } finally {
    w.cleanup();
  }
}

module.exports = { retentionChecks, retentionWorld };
