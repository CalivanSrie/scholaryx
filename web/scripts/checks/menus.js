'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const GROUP_ORDER = ['home', 'me', 'students', 'study', 'results', 'money', 'requests', 'services', 'manage', 'account'];

async function menusChecks({ check, root }) {
  const source = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'menus.js'), 'utf8');
  const load = () => import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}#${Math.random()}`);
  const { menuFor, addMenuItem, MENU_GROUPS } = await load();
  const hrefs = (menu) => menu.items.map((i) => i.href).filter(Boolean);
  const everyone = { user: {}, canChangePassword: true };

  await check('menus: someone with several roles gets the union of their menus, once each', async () => {
    const both = { ...everyone, permissions: ['requests.own', 'sign.requests', 'staff.requests', 'staff.content', 'docgen.issue'], teaches: true };
    const menu = menuFor(both);
    for (const href of ['/teacher', '/sign', '/staff', '/staff#news', '/staff#items', '/certificates', '/teacher#teaching', '/hub', '/status', '/profile']) {
      assert.ok(hrefs(menu).includes(href), href);
    }
    const keys = menu.items.map((i) => i.id);
    assert.equal(new Set(keys).size, keys.length, 'no item twice');
    const admin = menuFor({ ...everyone, permissions: ['requests.own', 'admin.settings', 'staff.requests', 'sign.requests'] });
    assert.ok(['/console', '/console#users', '/staff', '/sign'].every((h) => hrefs(admin).includes(h)));
    assert.equal(admin.kind, 'admin');
    assert.equal(menuFor({ ...everyone, permissions: ['requests.own'] }).kind, 'student');
    assert.ok(hrefs(menuFor({ ...everyone, permissions: ['requests.own'] })).includes('/home'));
    assert.ok(!hrefs(menu).includes('/home'), 'a role with its own home page does not also get the student home');
  });

  await check('menus: groups and items come in the planned order, with no empty group', async () => {
    const menu = menuFor({ ...everyone, permissions: ['requests.own', 'sign.requests', 'staff.requests', 'academics.view'], teaches: true });
    assert.deepEqual(MENU_GROUPS.map((g) => g.id), GROUP_ORDER);
    const ids = menu.groups.map((g) => g.id);
    assert.deepEqual(ids, GROUP_ORDER.filter((g) => ids.includes(g)));
    for (const group of menu.groups) assert.ok(group.items.length > 0, `${group.id} is not empty`);
    assert.equal(menu.groups[0].id, 'home');
    assert.equal(menu.groups[menu.groups.length - 1].id, 'account');
    assert.deepEqual(menu.items, menu.groups.flatMap((g) => g.items));
    const student = { ...everyone, permissions: ['requests.own'] };
    assert.deepEqual(menuFor(student).groups.map((g) => g.id), ['home', 'me', 'study', 'requests', 'account'], 'everyone signed in finds the timetables of teachers');
    const plain = menuFor(student, { featureOn: (key) => ![].concat(key).some((k) => k === 'academics' || k === 'signInStats') });
    assert.deepEqual(plain.groups.map((g) => g.id), ['home', 'requests', 'account'], 'groups with nothing to show are left out');
  });

  await check('menus: what a teacher does for students is under "Students", not under "My information", and a page with tabs is listed once', async () => {
    const teacher = menuFor({ ...everyone, permissions: ['sign.requests'], records: { advisor: true }, advisors: { advising: true }, graduation: { advisor: true }, admissionsReview: { reviewing: true } });
    const under = (menu, id) => (menu.groups.find((g) => g.id === id) || { items: [] }).items.map((i) => i.id);
    assert.deepEqual(under(teacher, 'students').sort(), ['admissions-office', 'advisees', 'graduation-advisor', 'record-find']);
    assert.ok(!under(teacher, 'me').some((id) => ['advisees', 'record-find'].includes(id)));
    const student = menuFor({ ...everyone, permissions: ['requests.own'], records: { own: true }, fees: { own: true, graduation: true }, registration: { own: true } });
    assert.ok(!student.groups.some((g) => g.id === 'students'), 'a student does not get the group');
    for (const page of ['fees', 'registration']) assert.equal(student.items.filter((i) => i.pages && i.pages.includes(page)).length, 1, page);
    assert.deepEqual(under(menuFor({ ...everyone, permissions: ['admin.settings', 'site.edit'] }), 'manage').includes('site'), true);
  });

  await check('menus: an item whose feature is off, or that the person may not use, is not there', async () => {
    const me = { ...everyone, permissions: ['requests.own', 'staff.requests', 'staff.content'] };
    const off = (name) => (k) => (Array.isArray(k) ? k : [k]).some((x) => x !== name);
    assert.ok(hrefs(menuFor(me)).includes('/staff#news'));
    assert.ok(!hrefs(menuFor(me, { featureOn: off('announcements') })).includes('/staff#news'));
    assert.ok(!hrefs(menuFor({ ...everyone, permissions: ['requests.own'] })).includes('/staff'));
    assert.ok(!hrefs(menuFor({ ...everyone, permissions: ['requests.own'] }, { inApp: true, opensInApp: (h) => h !== '/status' })).includes('/status'));
    const nothing = menuFor({ ...everyone, permissions: ['requests.own'] }, { featureOn: () => false });
    assert.deepEqual(nothing.groups.map((g) => g.id), ['home', 'account']);
  });

  await check('menus: the account group has my account, change password (not for single sign-on accounts), and sign out last', async () => {
    const withPassword = menuFor({ ...everyone, permissions: ['requests.own'] });
    const account = withPassword.groups.find((g) => g.id === 'account').items;
    assert.deepEqual(account.map((i) => i.id), ['profile', 'password', 'signout']);
    assert.equal(account[1].href, '/profile#password-panel');
    assert.equal(account[2].action, 'signout');
    assert.equal(withPassword.items[withPassword.items.length - 1].action, 'signout');
    const sso = menuFor({ user: {}, canChangePassword: false, permissions: ['requests.own'] });
    assert.deepEqual(sso.groups.find((g) => g.id === 'account').items.map((i) => i.id), ['profile', 'signout']);
    const blank = menuFor({ user: {}, permissions: ['requests.own'] });
    assert.ok(!hrefs(blank).includes('/profile#password-panel'));
  });

  await check('menus: a later system adds its item in one place and it follows the same rules', async () => {
    const fresh = await load();
    fresh.addMenuItem({ id: 'later-system', href: '/later-system', icon: 'coins', label: 'fees.nav', group: 'money', pages: ['later-system'], feature: 'fees', show: (can) => can('requests.own') });
    fresh.addMenuItem({ id: 'later-system', href: '/later-system', icon: 'coins', label: 'fees.nav', group: 'money', pages: ['later-system'] });
    const menu = fresh.menuFor({ ...everyone, permissions: ['requests.own'] });
    assert.equal(hrefs(menu).filter((h) => h === '/later-system').length, 1);
    const ids = menu.groups.map((g) => g.id);
    assert.ok(ids.indexOf('money') > ids.indexOf('home') && ids.indexOf('money') < ids.indexOf('requests'));
    assert.ok(!hrefs(fresh.menuFor({ ...everyone, permissions: ['requests.own'] }, { featureOn: () => false })).includes('/later-system'));
    assert.ok(!hrefs(fresh.menuFor({ ...everyone, permissions: [] })).includes('/later-system'));
    assert.equal(typeof addMenuItem, 'function');
  });
}

module.exports = { menusChecks };
