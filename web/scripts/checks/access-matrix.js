'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { startServer, send } = require('./fuzz-server');
const { testPort } = require('../lib/ports');
const { ROUTES, listRoutes } = require('./fuzz-routes');

const ENG = 'คณะวิศวกรรมศาสตร์';
const BUS = 'คณะบริหารธุรกิจ';
const PASSWORD = 'access-matrix-password-1';
const ADMIN = ['admin', 'scholaryx-admin'];
const UNKNOWN = 'mx_00000000-0000-4000-8000-000000000000';
const BUILT_IN = ['department_head', 'dean', 'registrar', 'finance', 'staff'];

async function matrixWorld(root) {
  const port = await testPort(undefined, 'access matrix');
  const admissions = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-matrix-adm-'));
  const server = await startServer({ root, port, env: { SCX_JOBS: '0', SCX_SITE_MODE_LOCK: 'real', SCX_ADMISSIONS_JSON_FILE: path.join(admissions, 'admissions.json'), SCX_ADMISSIONS_KEY: crypto.randomBytes(32).toString('base64url') } });
  const cookies = new Map();
  const logins = new Map([['admin', ADMIN[1]], ['64000001', 'scholaryx-demo'], ['teacher-001', 'scholaryx-teacher'], ['teacher-002', 'scholaryx-teacher2'], ['staff-001', 'scholaryx-staff'], ['staff-002', 'scholaryx-staff2']]);

  async function request(who, method, url, body) {
    const res = await send(port, {
      method,
      path: url,
      body,
      timeout: 30000,
      headers: {
        Host: `localhost:${port}`,
        Accept: 'application/json',
        ...(method !== 'GET' ? { Origin: `http://localhost:${port}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(who && cookies.has(who) ? { Cookie: cookies.get(who) } : {}),
      },
    });
    for (const line of [].concat(res.headers['set-cookie'] || [])) if (who && line.startsWith('scx_sid=')) cookies.set(who, line.split(';')[0]);
    return { status: res.status, data: res.data || {}, text: res.text || '' };
  }
  const need = (res, status = 200) => {
    assert.equal(res.status, status, `${res.status} ${JSON.stringify(res.data).slice(0, 500)} ${server.log ? String(server.log()).slice(-600) : ''}`);
    return res.data;
  };
  async function signIn(who) {
    cookies.delete(who);
    need(await request(who, 'POST', '/api/auth/login', { identifier: who, password: logins.get(who) }));
  }

  await signIn('admin');
  const net = need(await request('admin', 'GET', '/api/admin/network'));
  const limits = { apiPerAccount: 30000, apiPerAddress: 60000, uploads: 6000, downloads: 30000, loginPerAccount: 100, loginPerAddress: 10000 };
  need(await request('admin', 'POST', '/api/admin/network', { allowlist: net.allowlist, adminOnlyFromAllowlist: false, listedLimits: { apiPerAddress: 600000, loginPerAddress: 100000 }, limits, password: ADMIN[1] }));
  const registry = need(await request('admin', 'GET', '/api/admin/features'));
  const optional = (registry.features || registry.systems || []).filter((f) => !f.core && !f.forcedOff && !f.locked).map((f) => f.key);
  const turnOn = Object.fromEntries(optional.filter((k) => !['sso', 'dirSync', 'translator', 'integrations'].includes(k)).map((k) => [k, true]));
  const on = await request('admin', 'POST', '/api/admin/features', { changes: turnOn, password: ADMIN[1] });
  const units = need(await request('admin', 'GET', '/api/admin/org-units')).units;
  const unitNamed = (th) => {
    const u = units.find((x) => x.name && x.name.th === th);
    assert.ok(u, `unit ${th}`);
    return u.id;
  };
  const top = units.find((u) => u.kind === 'university' && !u.parentId).id;
  const eng = unitNamed(ENG);
  const bus = unitNamed(BUS);

  await server.halt();
  const { createDb } = require('../../server/db');
  const P = require('../../server/lib/permissions');
  const { hashPassword } = require('../../server/lib/password');
  const db = await createDb({ adapter: 'json', json: { file: server.dirs.db } }, { root });
  const hash = await hashPassword(PASSWORD);
  for (const r of await db.listRoles()) if (r.requireTwoFactor) await db.updateRole(r.id, { requireTwoFactor: false, idleMinutes: 0 });
  const roleOf = new Map();
  const makeRole = async (id, permissions) => {
    await db.createRole({ id, name: { en: id, th: id }, permissions, builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
    roleOf.set(id, permissions);
  };
  const people = {};
  const confirmLater = [];
  const person = async (key, roles, home, { confirm = true, role = 'staff' } = {}) => {
    const u = await db.createUser({ studentId: `mx-${key}`, email: `mx.${key.replace(/[^a-z0-9]/gi, '')}@example.org`, name: `Matrix ${key}`, faculty: '', passwordHash: hash, role, orgUnitId: home, roles });
    people[key] = u.id;
    logins.set(`mx-${key}`, PASSWORD);
    if (confirm) confirmLater.push(u.id);
    return u.id;
  };
  await makeRole('mx_none', []);
  await person('none', [{ roleId: 'mx_none', scopeUnitId: top }], top);
  const perms = P.PERMISSIONS.filter((p) => !p.adminRoleOnly).map((p) => p.key);
  for (const key of perms) {
    const id = `mx_${key.replace(/\./g, '_')}`;
    await makeRole(id, [key]);
    await person(`p:${key}`, [{ roleId: id, scopeUnitId: top }], top);
    await person(`b:${key}`, [{ roleId: id, scopeUnitId: bus }], bus);
    if (P.PROTECTED.has(key)) await person(`u:${key}`, [{ roleId: id, scopeUnitId: top }], top, { confirm: false });
  }
  for (const r of BUILT_IN) {
    await person(`${r}:eng`, [{ roleId: r, scopeUnitId: eng }], eng);
    await person(`${r}:bus`, [{ roleId: r, scopeUnitId: bus }], bus);
  }
  await person('student:bus', [], bus, { role: 'student' });
  await require('../lib/grant-keeper').confirmHolders(db, confirmLater);
  if (typeof db.close === 'function') await db.close();
  await server.restart();

  const as = (key) => (people[key] ? `mx-${key}` : key);
  return { server, port, request, need, signIn, as, people, units: { top, eng, bus }, perms, optional, featuresOn: on.status, stop: async () => { await server.stop(); fs.rmSync(admissions, { recursive: true, force: true }); } };
}

function sample(p, values = {}) {
  return p.replace(/:(\w+)/g, (_, k) => encodeURIComponent(values[k] || UNKNOWN));
}

const ENG_STUDENT = 'u-demo-student';
const ID = /^[a-z]{1,8}_[0-9a-zA-Z_-]{12,}$|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REFUSED = new Set([401, 403, 404, 405]);
const ok = (s) => s >= 200 && s < 300;
const systemOf = (p) => p.split('/')[2];
const ON_ITS_OWN = new Set(['GET /api/health/live']);
const CORE = /^\/api\/(me|auth|admin\/(users|confirmations|roles|org-units|grants|permissions|audit|workflow|docgen|secrets|settings|network|features|overview|site-mode|languages)|workflow|docgen|imports|proof|branding|home|site-mode|geo)(\/|\.|$)/;

function harvest(data, into, source) {
  const walk = (v, k) => {
    if (typeof v === 'string') {
      if (ID.test(v) || (/(^id$|Id$)/.test(k) && v.length > 3 && v.length < 80)) into.set(v, source);
    } else if (Array.isArray(v)) v.forEach((x) => walk(x, k));
    else if (v && typeof v === 'object') for (const [kk, vv] of Object.entries(v)) walk(vv, kk);
  };
  walk(data, '');
}

const passwordOf = (w, who) => (w.as(who).startsWith('mx-') ? PASSWORD : { admin: ADMIN[1], '64000001': 'scholaryx-demo', 'teacher-001': 'scholaryx-teacher', 'teacher-002': 'scholaryx-teacher2', 'staff-001': 'scholaryx-staff', 'staff-002': 'scholaryx-staff2' }[who]);

async function sweepReads(w, who, routes) {
  const a = w.as(who);
  await w.signIn(a);
  const out = {};
  for (const r of routes) {
    const res = await w.request(a, 'GET', sample(r.p, { userId: ENG_STUDENT, studentId: ENG_STUDENT }));
    out[r.p] = res.status;
  }
  return out;
}

const opened = (map, base) => new Set(Object.keys(map).filter((k) => ok(map[k]) && !ok(base[k]) && base[k] !== 429 && map[k] !== 429));

async function permissionMatrix(w) {
  const reads = ROUTES.filter((r) => r.m === 'GET' && !ON_ITS_OWN.has(`GET ${r.p}`));
  const P = require('../../server/lib/permissions');
  const m = { none: await sweepReads(w, 'none', reads) };
  for (const key of w.perms) {
    m[`p:${key}`] = await sweepReads(w, `p:${key}`, reads);
    m[`b:${key}`] = await sweepReads(w, `b:${key}`, reads);
    if (P.PROTECTED.has(key)) m[`u:${key}`] = await sweepReads(w, `u:${key}`, reads);
  }
  for (const r of BUILT_IN) for (const u of ['eng', 'bus']) m[`${r}:${u}`] = await sweepReads(w, `${r}:${u}`, reads);
  m.admin = await sweepReads(w, 'admin', reads);
  m['student:bus'] = await sweepReads(w, 'student:bus', reads);
  return { m, reads, base: m.none };
}

async function crossOwners(w, pairs, { create = true, perRoute = 2 } = {}) {
  const posts = ROUTES.filter((r) => r.m === 'POST' && !/:/.test(r.p) && !r.session && r.body && typeof r.body !== 'function' && !r.upload && !/^\/api\/(admin|auth|me)\//.test(r.p));
  const lists = ROUTES.filter((r) => r.m === 'GET' && !/:/.test(r.p) && !ON_ITS_OWN.has(`GET ${r.p}`));
  const targets = ROUTES.filter((r) => /:/.test(r.p) && !r.session && !r.upload && r.m !== 'DELETE');
  const everyone = [...new Set(pairs.flat())];
  const ids = new Map();
  const me = new Map();
  for (const who of everyone) {
    const a = w.as(who);
    await w.signIn(a);
    const got = w.need(await w.request(a, 'GET', '/api/me'));
    me.set(who, (got.user || got).id);
    ids.set(who, new Map());
    if (create) for (const r of posts) await w.request(a, 'POST', r.p, { ...r.body, password: passwordOf(w, who) });
    for (const r of lists) {
      const res = await w.request(a, 'GET', r.p);
      if (ok(res.status)) harvest(res.data, ids.get(who), r.p);
    }
  }
  const leaks = [];
  let tried = 0;
  for (const [x, y] of pairs) {
    const only = [...ids.get(x)].filter(([id]) => !ids.get(y).has(id) && id !== me.get(y) && id !== w.as(y));
    const a = w.as(y);
    for (const r of targets) {
      const names = (r.p.match(/:(\w+)/g) || []).map((n) => n.slice(1));
      for (const n of names) {
        const picks = /user|student/i.test(n) ? [[me.get(x), 'account']] : only.filter(([, src]) => systemOf(src) === systemOf(r.p)).slice(0, perRoute);
        for (const [id, src] of picks) {
          const url = sample(r.p, Object.fromEntries(names.map((k) => [k, k === n ? id : UNKNOWN])));
          const body = r.m === 'GET' ? undefined : { ...(r.body && typeof r.body !== 'function' ? r.body : {}), password: passwordOf(w, y) };
          const res = await w.request(a, r.m, url, body);
          tried += 1;
          if (res.status === 429 || REFUSED.has(res.status)) continue;
          const stranger = await w.request(a, r.m, sample(r.p, Object.fromEntries(names.map((k) => [k, UNKNOWN]))), body);
          if (ok(res.status) || stranger.status !== res.status || stranger.data.error !== res.data.error) leaks.push(`${y} ${r.m} ${r.p} with ${n} of ${x} (from ${src}) → ${res.status} ${res.data.error || ''}, an unknown id → ${stranger.status} ${stranger.data.error || ''}`);
        }
      }
    }
  }
  return { leaks, tried, ids };
}

function proofRoutes(root) {
  return new Set(JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'fixtures', 'back-office-routes.json'), 'utf8')).alwaysProof);
}

async function accessMatrixChecks({ check, root }) {
  await check('access matrix: every route the server registers is described in fuzz-routes.js, and every description still has its route', async () => {
    const registered = new Set(listRoutes(root).map((r) => r.key));
    const described = new Set(ROUTES.map((r) => `${r.m} ${r.p}`));
    assert.deepEqual([...registered].filter((k) => !described.has(k)), [], 'routes with no entry in fuzz-routes.js');
    assert.deepEqual([...described].filter((k) => !registered.has(k)), [], 'entries whose route is gone');
  });

  let w = null;
  await check('access matrix: a university with an account for every right (all units, one faculty, not yet confirmed), every built-in role in two faculties, two students and every optional system on starts', async () => {
    w = await matrixWorld(root);
    assert.equal(w.featuresOn, 200);
  });
  if (!w) return;
  try {
    let pm = null;
    await check('access matrix: no role reaches a page beyond the sum of its rights — the admin and every built-in role included', async () => {
      pm = await permissionMatrix(w);
      const { m, base } = pm;
      const byRight = new Map(w.perms.map((k) => [k, opened(m[`p:${k}`], base)]));
      const beyond = [];
      for (const who of [...BUILT_IN.flatMap((r) => [`${r}:eng`, `${r}:bus`]), 'admin', 'student:bus']) {
        const a = w.as(who);
        await w.signIn(a);
        const rights = w.need(await w.request(a, 'GET', '/api/me')).permissions || [];
        const sum = new Set(rights.flatMap((k) => [...(byRight.get(k) || [])]));
        if (rights.includes('system.mode')) sum.add('/api/admin/site-mode');
        for (const p of opened(m[who], base)) if (!sum.has(p)) beyond.push(`${who} GET ${p} → ${m[who][p]}`);
      }
      assert.deepEqual(beyond, []);
      assert.ok(byRight.get('fees.view').size > 3 && byRight.get('admin.audit').size >= 3, 'the rights open their pages');
    });

    await check('access matrix: a protected right does nothing until its holder is confirmed, and a root-only right given in one faculty does nothing', async () => {
      const P = require('../../server/lib/permissions');
      const { m, base } = pm;
      const early = [];
      for (const key of [...P.PROTECTED].filter((k) => m[`u:${k}`])) for (const p of opened(m[`u:${key}`], base)) early.push(`unconfirmed ${key} GET ${p} → ${m[`u:${key}`][p]}`);
      for (const key of P.PERMISSIONS.filter((x) => x.rootOnly && m[`b:${x.key}`]).map((x) => x.key)) for (const p of opened(m[`b:${key}`], base)) early.push(`${key} in one faculty GET ${p}`);
      const writes = ROUTES.filter((r) => r.m !== 'GET' && !r.session && !r.upload && typeof r.body !== 'function' && !/^\/api\/(auth|me|passkeys)\b/.test(r.p));
      const tryAll = async (who) => {
        const a = w.as(who);
        await w.signIn(a);
        const got = {};
        for (const r of writes) got[`${r.m} ${r.p}`] = (await w.request(a, r.m, sample(r.p, { userId: ENG_STUDENT }), { ...(r.body || {}), password: PASSWORD })).status;
        return got;
      };
      const none = await tryAll('none');
      for (const key of [...P.PROTECTED].filter((k) => w.people[`u:${k}`])) {
        const got = await tryAll(`u:${key}`);
        for (const [k, s] of Object.entries(got)) if (ok(s) && !ok(none[k])) early.push(`unconfirmed ${key} ${k} → ${s}`);
      }
      assert.deepEqual(early, []);
    });

    await check('access matrix: rights given in one faculty reach nothing of another — no page beyond the same right for the whole university, no student of the other faculty, no other unit by unitId', async () => {
      const { m, base } = pm;
      const out = [];
      for (const key of w.perms) {
        const all = opened(m[`p:${key}`], base);
        for (const p of opened(m[`b:${key}`], base)) {
          if (!all.has(p)) out.push(`${key} in Business GET ${p} but not for the whole university`);
          if (/:(userId|studentId)/.test(p)) out.push(`${key} in Business GET ${p} for an Engineering student → ${m[`b:${key}`][p]}`);
        }
      }
      for (const r of BUILT_IN) for (const p of opened(m[`${r}:bus`], base)) if (/:(userId|studentId)/.test(p)) out.push(`${r} of Business GET ${p} for an Engineering student`);
      const busStudent = w.people['student:bus'];
      const studentPages = ROUTES.filter((r) => r.m === 'GET' && /:(userId|studentId)/.test(r.p));
      for (const r of BUILT_IN) {
        const a = w.as(`${r}:eng`);
        await w.signIn(a);
        for (const route of studentPages) {
          const res = await w.request(a, 'GET', sample(route.p, { userId: busStudent, studentId: busStudent }));
          if (ok(res.status)) out.push(`${r} of Engineering GET ${route.p} for a Business student → ${res.status}`);
        }
      }
      const scoped = ROUTES.filter((r) => r.m === 'GET' && (r.query || []).includes('unitId'));
      for (const who of [...w.perms.map((k) => `b:${k}`), ...BUILT_IN.map((r) => `${r}:bus`)]) {
        const a = w.as(who);
        await w.signIn(a);
        for (const r of scoped) {
          const url = sample(r.p, { userId: ENG_STUDENT });
          if (!ok(m[who] ? m[who][r.p] : 0)) continue;
          for (const unit of [w.units.eng, w.units.top]) {
            const res = await w.request(a, 'GET', `${url}${url.includes('?') ? '&' : '?'}unitId=${unit}`);
            if (ok(res.status) && !(res.data && res.data.committee === true)) out.push(`${who} GET ${r.p}?unitId=${unit === w.units.eng ? 'Engineering' : 'university'} → ${res.status}`);
          }
        }
      }
      assert.deepEqual(out, []);
    });

    await check('access matrix: the admissions round list is the office list for managers, a committee list with only what the Review tab needs for review-only holders, and refused to other admissions rights', async () => {
      const out = [];
      for (const who of ['p:admissions.review', 'b:admissions.review']) {
        const a = w.as(who);
        await w.signIn(a);
        for (const url of ['/api/admissions/rounds?limit=200', `/api/admissions/rounds?unitId=${w.units.eng}`]) {
          const res = await w.request(a, 'GET', url);
          if (res.status !== 200 || res.data.committee !== true || res.data.units !== undefined || !Array.isArray(res.data.items)) out.push(`${who} GET ${url} → ${res.status} ${JSON.stringify(res.data).slice(0, 200)}`);
          for (const r of res.data.items || []) if (Object.keys(r).sort().join() !== 'code,id,name,status') out.push(`${who} sees ${Object.keys(r).join(',')}`);
        }
      }
      for (const who of ['none', 'p:admissions.view', 'p:admissions.decide', 'p:admissions.enrol', 'student:bus']) {
        const a = w.as(who);
        await w.signIn(a);
        const res = await w.request(a, 'GET', '/api/admissions/rounds');
        if (ok(res.status)) out.push(`${who} GET /api/admissions/rounds → ${res.status}`);
      }
      const m = w.as('p:admissions.manage');
      await w.signIn(m);
      const office = await w.request(m, 'GET', '/api/admissions/rounds');
      if (office.status !== 200 || office.data.committee !== undefined || !Array.isArray(office.data.units)) out.push(`manager GET /api/admissions/rounds → ${office.status}`);
      assert.deepEqual(out, []);
    });

    await check('access matrix: another student\'s, teacher\'s or unit\'s objects answer 403 or 404 on every route that takes an id, read or write', async () => {
      const pairs = [['64000001', 'student:bus'], ['teacher-001', 'teacher-002'], ['staff-002', 'staff:bus'], ...BUILT_IN.filter((r) => r !== 'staff').map((r) => [`${r}:eng`, `${r}:bus`])];
      const { leaks, tried } = await crossOwners(w, pairs.flatMap(([x, y]) => [[x, y], [y, x]]));
      assert.deepEqual(leaks, []);
      assert.ok(tried > 300, `${tried} tries`);
      const unit = await crossOwners(w, w.perms.map((k) => [`p:${k}`, `b:${k}`]), { perRoute: 1 });
      assert.deepEqual(unit.leaks, []);
      assert.ok(unit.tried > 1000, `${unit.tried} tries`);
    });

    await check('access matrix: every settings change and every route the C6 table marks with proof refuses without a password or code, for every holder', async () => {
      const holders = ['admin', 'staff-001', ...w.perms.map((k) => `p:${k}`)];
      for (const who of holders) await w.signIn(w.as(who));
      const out = [];
      let proven = 0;
      for (const r of ROUTES.filter((x) => x.m === 'POST' && /\/settings$/.test(x.p) && ROUTES.some((g) => g.m === 'GET' && g.p === x.p))) {
        for (const who of holders) {
          const a = w.as(who);
          const g = await w.request(a, 'GET', r.p);
          if (g.status !== 200) continue;
          const now = g.data.settings !== undefined ? g.data.settings : g.data;
          const tries = [await w.request(a, 'POST', r.p, { ...now }), await w.request(a, 'POST', r.p, { settings: now })];
          if (tries.some((t) => ok(t.status))) out.push(`${who} POST ${r.p} without proof → ${tries.map((t) => t.status).join('/')}`);
          if (tries.some((t) => t.data.error === 'proof_needed')) proven += 1;
          else if (!tries.some((t) => /need_all_rights/.test(t.data.error || ''))) out.push(`${who} POST ${r.p} without proof: ${tries.map((t) => `${t.status} ${t.data.error}`).join(' / ')}`);
        }
      }
      for (const key of proofRoutes(root)) {
        const r = ROUTES.find((x) => `${x.m} ${x.p}` === key);
        assert.ok(r, `${key} from the C6 table is a route`);
        if (r.upload || typeof r.body === 'function' || /:/.test(r.p)) continue;
        const body = { ...(r.body || {}) };
        delete body.password;
        for (const who of holders) {
          const res = await w.request(w.as(who), r.m, r.p, body);
          if (ok(res.status)) out.push(`${who} ${key} without proof → ${res.status}`);
        }
      }
      assert.deepEqual(out, []);
      assert.ok(proven >= 25, `${proven} settings asked for proof`);
    });

    await check('access matrix: staff, teacher, executive and student sessions get 404 on every /api/apply route', async () => {
      const apply = ROUTES.filter((r) => r.p.startsWith('/api/apply/') && !r.upload);
      assert.ok(apply.length >= 14);
      const out = [];
      for (const who of ['admin', 'staff-001', 'teacher-001', '64000001', 'p:dashboard.view', 'p:admissions.manage', 'p:admissions.enrol', 'registrar:eng', 'finance:bus']) {
        const a = w.as(who);
        await w.signIn(a);
        for (const r of apply) {
          const res = await w.request(a, r.m, sample(r.p), r.m === 'GET' ? undefined : { email: 'mx.applicant@example.org' });
          if (res.status !== 404) out.push(`${who} ${r.m} ${r.p} → ${res.status}`);
        }
      }
      assert.deepEqual(out, []);
    });

    await check('access matrix: with every optional system switched off, every route outside the core answers 404 for every method to the signed out, a student and the admin', async () => {
      await w.signIn('admin');
      const list = w.need(await w.request('admin', 'GET', '/api/admin/features'));
      const off = Object.fromEntries((list.features || []).filter((f) => !f.core).map((f) => [f.key, false]));
      w.need(await w.request('admin', 'POST', '/api/admin/features', { changes: off, password: ADMIN[1] }));
      await w.signIn('admin');
      await w.signIn('64000001');
      const out = [];
      for (const r of ROUTES.filter((x) => !x.session)) {
        if (CORE.test(r.p) || r.p === '/api/health/live') continue;
        for (const who of [null, '64000001', 'admin']) {
          const res = await w.request(who, r.m, sample(r.p), r.m === 'GET' ? undefined : {});
          if (res.status !== 404) out.push(`${who || 'signed out'} ${r.m} ${r.p} → ${res.status}`);
        }
      }
      assert.deepEqual(out, []);
    });
  } finally {
    await w.stop();
  }
}

module.exports = { accessMatrixChecks, matrixWorld, sample, UNKNOWN };
