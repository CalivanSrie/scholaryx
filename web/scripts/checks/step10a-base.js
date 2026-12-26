'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const NEW_FEATURES = ['calendarFeeds', 'dataQuality', 'systemHealth', 'execDashboard', 'accessLog'];
const NEW_RIGHTS = {
  'announcements.post': { group: 'content', feature: 'announcements', rootOnly: false, protected: false },
  'quality.view': { group: 'manage', feature: 'dataQuality', rootOnly: false, protected: false },
  'admin.health': { group: 'admin', feature: 'systemHealth', rootOnly: true, protected: false },
  'dashboard.view': { group: 'manage', feature: 'execDashboard', rootOnly: false, protected: false },
  'access.audit': { group: 'manage', feature: 'accessLog', rootOnly: false, protected: true },
};
const STEP10_GRANTS = {
  staff: ['announcements.post', 'quality.view'],
  registrar: ['announcements.post', 'quality.view', 'dashboard.view'],
  dean: ['dashboard.view'],
  department_head: ['dashboard.view'],
  admin: ['admin.health', 'quality.view'],
};

function fakeRegistry(roles, handled) {
  const store = new Map(roles.map((r) => [r.id, { ...r, permissions: [...r.permissions] }]));
  let overrides = { registrySetup: { handled } };
  const audits = [];
  const db = {
    listRoles: async () => [...store.values()].map((r) => ({ ...r, permissions: [...r.permissions] })),
    updateRole: async (id, patch) => store.set(id, { ...store.get(id), ...patch }),
    listUsers: async () => [],
  };
  const settings = {
    getOverrides: () => overrides,
    saveOverrides: (next) => { overrides = next; },
    audit: (a) => audits.push(a),
  };
  const access = { reload: async () => {}, assignmentsOf: () => [], holdsAdminRights: () => false };
  return { db, settings, access, store, audits, overrides: () => overrides };
}

async function step10aBaseChecks({ check, root, call = null, signIn = null }) {
  const F = require('../../server/lib/features');
  const P = require('../../server/lib/permissions');
  const M = require('../../server/lib/registration/migrate');
  const { createAccess } = require('../../server/lib/access');
  const attention = require('../../server/lib/attention');
  const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');

  await check('step 10a base: the manage group follows services and holds the five new systems, on by default, in contract order', async () => {
    assert.deepEqual(F.GROUPS, ['basics', 'registry', 'teaching', 'services', 'manage', 'website']);
    const manage = F.FEATURES.filter((f) => f.group === 'manage').slice(0, NEW_FEATURES.length);
    assert.deepEqual(manage.map((f) => f.key), NEW_FEATURES);
    for (const f of manage) {
      assert.equal(f.defaultOn, true, f.key);
      assert.equal(f.core, false, f.key);
      assert.ok(F.SWITCHABLE.includes(f.key), f.key);
    }
    assert.deepEqual(F.byKey.get('calendarFeeds').requires, ['academics']);
    assert.deepEqual(F.byKey.get('execDashboard').requires, ['academics']);
    for (const k of ['dataQuality', 'systemHealth', 'accessLog']) assert.deepEqual(F.byKey.get(k).requires, [], k);
    const ann = F.byKey.get('announcements');
    assert.equal(ann.description.en, 'Announcements to everyone or to chosen groups, with read status and acknowledgement.');
    assert.equal(ann.description.th, 'ประกาศถึงทุกคนหรือกลุ่มที่เลือก พร้อมสถานะการอ่านและการรับทราบ');
  });

  await check('step 10a base: the five rights exist with their groups, systems and scope, access.audit is protected and the admin list is unchanged', async () => {
    assert.equal(P.GROUPS[P.GROUPS.length - 1], 'manage');
    for (const [key, want] of Object.entries(NEW_RIGHTS)) {
      const p = P.byKey.get(key);
      assert.ok(p, key);
      assert.deepEqual({ group: p.group, feature: p.feature, rootOnly: p.rootOnly, protected: P.PROTECTED.has(key) }, want, key);
      for (const lang of ['en', 'th']) assert.ok(p.name[lang], `${key} ${lang}`);
    }
    assert.ok(P.PRIVILEGED.has('admin.health'), 'system health is an admin right');
    assert.equal(P.PERMISSIONS[P.PERMISSIONS.length - 1].key, 'system.mode');
    assert.deepEqual(P.BUILT_IN_ROLES.find((r) => r.id === 'admin').permissions, ['requests.own', 'admin.settings', 'admin.users', 'admin.audit', 'admin.roles', 'admin.org', 'workflow.manage', 'site.edit', 'faculty.site', 'translate.use', 'docgen.manage', 'system.mode']);
    for (const r of P.BUILT_IN_ROLES) for (const key of Object.keys(NEW_RIGHTS)) assert.ok(!r.permissions.includes(key), `${r.id} built-in list keeps ${key} out`);
    assert.deepEqual(P.ADMIN_GRANTS.slice(0, STEP10_GRANTS.admin.length), STEP10_GRANTS.admin);
  });

  await check('step 10a base: GRANTS give the step 10a rights to the right built-in roles and nobody gets access.audit', async () => {
    for (const [roleId, rights] of Object.entries(STEP10_GRANTS)) for (const k of rights) assert.ok(M.GRANTS[roleId].includes(k), `${roleId} +${k}`);
    for (const [roleId, rights] of Object.entries(M.GRANTS)) {
      assert.ok(!rights.includes('access.audit'), roleId);
      for (const k of rights) if (k in NEW_RIGHTS) assert.ok((STEP10_GRANTS[roleId] || []).includes(k), `${roleId} gets no other step 10a right (${k})`);
    }
  });

  await check('step 10a base: an install that handled every older right gives the step 10a rights once, and an owner-added announcements right does not stop the grant', async () => {
    const step10 = new Set(Object.values(STEP10_GRANTS).flat());
    const older = [...new Set(Object.values(M.GRANTS).flat())].filter((k) => !step10.has(k)).sort();
    const defaults = P.defaultRoles({}).map((r) => {
      const extra = r.id === 'teacher' ? ['announcements.post'] : [];
      return { ...r, permissions: P.cleanPermissions([...r.permissions, ...(M.GRANTS[r.id] || []).filter((k) => !step10.has(k)), ...extra]) };
    });
    const reg = fakeRegistry(defaults, older);
    await M.grantRoles(reg);
    for (const [roleId, rights] of Object.entries(STEP10_GRANTS)) {
      const have = reg.store.get(roleId).permissions;
      for (const k of rights) assert.ok(have.includes(k), `${roleId} has ${k}`);
    }
    assert.ok(!reg.store.get('teacher').permissions.includes('quality.view'));
    assert.ok([...reg.store.values()].every((r) => !r.permissions.includes('access.audit')));
    assert.ok(reg.audits.some((a) => a.action === 'registry_roles_granted'));
    const handled = reg.overrides().registrySetup.handled;
    for (const k of step10) assert.ok(handled.includes(k), `${k} handled`);
    const before = JSON.stringify([...reg.store.values()]);
    await M.grantRoles(reg);
    assert.equal(JSON.stringify([...reg.store.values()]), before, 'a second start changes nothing');

    const custom = fakeRegistry(defaults.map((r) => (r.id === 'staff' ? { ...r, permissions: P.cleanPermissions([...r.permissions, 'announcements.post']) } : r)), older);
    await M.grantRoles(custom);
    assert.ok(custom.store.get('staff').permissions.includes('quality.view'), 'announcements.post is a later right, so the role still counts as unchanged');
    const edited = fakeRegistry(defaults.map((r) => (r.id === 'staff' ? { ...r, permissions: r.permissions.filter((k) => k !== 'site.edit') } : r)), older);
    await M.grantRoles(edited);
    assert.ok(!edited.store.get('staff').permissions.includes('quality.view'), 'a role the owner changed is left alone');
  });

  await check('step 10a base: an admin over the whole university holds system health and data quality; other roles hold only what GRANTS gave them', async () => {
    const units = [
      { id: 'ou_uni', kind: 'university', parentId: null, code: 'uni', name: { en: 'U' }, active: true },
      { id: 'ou_fa', kind: 'faculty', parentId: 'ou_uni', code: 'fa', name: { en: 'Faculty A' }, active: true },
    ];
    const roles = P.defaultRoles({}).map((r) => ({ ...r, permissions: P.cleanPermissions([...r.permissions, ...(M.GRANTS[r.id] || [])]) }));
    const access = createAccess({});
    access.useOrg({ units, roles });
    const person = (roleId, scopeUnitId) => ({ id: `p-${roleId}`, role: roleId, orgUnitId: 'ou_fa', roles: [{ roleId, scopeUnitId }] });
    const admin = person('admin', 'ou_uni');
    assert.ok(access.can(admin, 'admin.health', { unitId: 'ou_uni' }));
    assert.ok(access.can(admin, 'quality.view', { unitId: 'ou_fa' }));
    assert.ok(!access.can(admin, 'access.audit'));
    assert.ok(!access.can(admin, 'dashboard.view'));
    assert.ok(!access.can(person('admin', 'ou_fa'), 'admin.health'), 'system health is root only');
    assert.ok(access.can(person('dean', 'ou_fa'), 'dashboard.view', { unitId: 'ou_fa' }));
    assert.ok(!access.can(person('dean', 'ou_fa'), 'dashboard.view', { unitId: 'ou_uni' }));
    assert.ok(access.can(person('staff', 'ou_fa'), 'announcements.post', { unitId: 'ou_fa' }));
    assert.ok(!access.can(person('teacher', 'ou_fa'), 'announcements.post'));
    for (const r of P.BUILT_IN_ROLES) assert.ok(!access.rolePermissions(r.id).has('access.audit'), r.id);
    const off = createAccess({}, { features: { on: (k) => ![].concat(k).includes('systemHealth') } });
    off.useOrg({ units, roles });
    assert.ok(!off.can(admin, 'admin.health'), 'system health off = the right is gone');
  });

  await check('step 10a base: the menu, roles editor and systems page name the manage group in both languages, and its rows keep the final order', async () => {
    const en = JSON.parse(read('public', 'i18n', 'en.json'));
    const th = JSON.parse(read('public', 'i18n', 'th.json'));
    const want = {
      'features.group.manage': ['Administration and connections', 'บริหารและเชื่อมต่อ'],
      'admin.roles.group.manage': ['Administration and connections', 'บริหารและเชื่อมต่อ'],
      'menu.group.manage': ['Administration', 'บริหารและดูแลระบบ'],
      'attention.label': ['Needs your attention', 'เรื่องที่ต้องดำเนินการ'],
    };
    for (const [k, [e, t]] of Object.entries(want)) {
      assert.equal(en[k], e, k);
      assert.equal(th[k], t, k);
    }
    const source = read('public', 'js', 'core', 'menus.js');
    const { MENU_GROUPS, MENU_ITEMS } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}#${Math.random()}`);
    const ids = MENU_GROUPS.map((g) => g.id);
    assert.equal(ids.indexOf('manage'), ids.indexOf('services') + 1);
    const order = ['admin-users', 'dashboard', 'data-quality', 'system-health', 'access-log', 'stats-export', 'privacy-office', 'integrations', 'backups', 'site', 'faculty-site'];
    const manage = MENU_ITEMS.filter((i) => i.group === 'manage').map((i) => i.id);
    assert.deepEqual(manage, order.filter((id) => manage.includes(id)), 'manage items keep the final order and use only its ids');
    assert.ok(MENU_ITEMS.filter((i) => i.group === 'manage').every((i) => order.includes(i.id)));
  });

  await check('step 10a base: attention items are cleaned, at most 3 per source and 5 in all, newest first, and a failing source is skipped and logged once a minute', async () => {
    let clock = Date.parse('2026-11-28T03:00:00Z');
    const logs = [];
    const a = attention.createAttention({ log: { error: (...x) => logs.push(x.join(' ')) }, now: () => clock });
    const user = { id: 'u_1' };
    assert.deepEqual(await a.session(undefined, user), {}, 'no sources: no attention key');
    assert.deepEqual(await a.session([], user), {});
    assert.deepEqual(await a.session([async () => []], user), {}, 'no item: no attention key');
    a.forget('u_1');
    const at = (m) => new Date(Date.parse('2026-11-20T00:00:00Z') + m * 60000).toISOString();
    const item = (n, extra = {}) => ({ kind: 'announcement_ack', id: `an_${n}`, title: { en: `Read ${n}`, th: `อ่าน ${n}` }, href: `/announcements?id=an_${n}`, since: at(n), ...extra });
    let calls = 0;
    const many = async () => {
      calls += 1;
      return [item(1), item(2), item(3), item(4)];
    };
    const other = async () => [
      item(10, { kind: 'privacy_notice' }),
      item(11, { kind: 'Bad Kind' }),
      item(12, { href: 'https://evil.example/' }),
      item(13, { href: '//evil.example/' }),
      item(14, { since: 'yesterday' }),
      item(15, { title: { en: '', th: '' } }),
      item(16, { kind: 'privacy_notice', title: { en: '  Notice\u0007  ' } }),
    ];
    const broken = async () => { throw new Error('boom'); };
    const out = await a.session([broken, many, other], user);
    assert.equal(out.attention.length, 5);
    assert.deepEqual(out.attention.map((i) => i.id), ['an_16', 'an_10', 'an_4', 'an_3', 'an_2']);
    assert.deepEqual(out.attention[0].title, { en: 'Notice', th: 'Notice' });
    assert.ok(!out.attention.some((i) => i.id === 'an_1'), 'only three from one source');
    assert.equal(logs.length, 1);
    assert.ok(!logs[0].includes('an_'), 'the log names no item');
    await a.session([broken, many, other], user);
    assert.equal(calls, 1, 'cached for 60 seconds');
    a.forget('u_1');
    await a.session([broken, many, other], user);
    assert.equal(calls, 2);
    assert.equal(logs.length, 1, 'a failing source is logged once a minute');
    clock += attention.CACHE_MS + 1000;
    await a.session([broken, many, other], user);
    assert.equal(calls, 3, 'asked again after 60 seconds');
    assert.equal(logs.length, 2);
    assert.deepEqual(await a.session([broken], { id: 'u_2' }), {}, 'only failing sources: still answers, without the key');
    assert.deepEqual(await a.session([many], null), {});
  });

  await check('step 10a base: /api/me carries attention only through the hook, and every app page opens it as an acknowledgement pop-up (owner decision 13B, no inline box)', async () => {
    const auth = read('server', 'api', 'auth.js');
    assert.ok(auth.includes('...(await attention(ctx).session(user)),'));
    const shell = read('public', 'js', 'core', 'app-shell.js');
    assert.ok(!/renderAttention/.test(shell), 'the inline box is gone');
    assert.ok(!/^import /m.test(shell), 'app-shell stays free of imports');
    const popup = read('public', 'js', 'components', 'attention-dialog.js');
    assert.ok(/export async function showAttention/.test(popup));
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(popup));
    assert.ok(read('public', 'js', 'core', 'boot.js').includes("import('../components/attention-dialog.js').then((m) => m.showAttention(me))"));
    assert.ok(!read('public', 'css', 'base', 'shell.css').includes('.attention {'));
    const ctx = {};
    const hook = attention.forCtx(ctx);
    assert.equal(attention.forCtx(ctx), hook);
    assert.deepEqual(await hook.session({ id: 'u_x' }), {});
    ctx.attentionSources = [async () => [{ kind: 'privacy_notice', id: 'pn_1', title: { en: 'New notice', th: 'ประกาศใหม่' }, href: '/privacy', since: '2026-11-28T00:00:00Z' }]];
    hook.forget('u_x');
    assert.equal((await hook.session({ id: 'u_x' })).attention[0].href, '/privacy');
  });

  if (call && signIn) {
    await check('step 10a base: on the running server /api/me has no attention key without a source, and the built-in roles carry their step 10a rights', async () => {
      await signIn('64000001', 'scholaryx-demo');
      const student = (await call('GET', '/api/me')).data;
      assert.ok(!('attention' in student));
      await signIn('admin', 'scholaryx-admin');
      const admin = (await call('GET', '/api/me')).data;
      assert.ok(!('attention' in admin));
      assert.ok(admin.permissions.includes('admin.health') && admin.permissions.includes('quality.view'));
      assert.ok(!admin.permissions.includes('access.audit') && !admin.permissions.includes('dashboard.view'));
      await signIn('staff-001', 'scholaryx-staff');
      const staff = (await call('GET', '/api/me')).data.permissions;
      assert.ok(staff.includes('announcements.post') && staff.includes('quality.view') && !staff.includes('access.audit'));
    });
  }
}

module.exports = { step10aBaseChecks };
