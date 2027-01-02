// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');

const read = (root, ...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

const STUB_DOM = `
const kids = (list) => list.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false);
export const h = (tag, attrs, ...children) => {
  const node = { tag, attrs: { ...(attrs || {}) }, kids: kids(children), handlers: {}, removed: false };
  node.hidden = Boolean(node.attrs.hidden);
  node.addEventListener = (type, fn) => { node.handlers[type] = fn; };
  node.setAttribute = (k, v) => { node.attrs[k] = v; };
  node.querySelector = () => null;
  node.querySelectorAll = () => [];
  node.getBoundingClientRect = () => ({ top: 0, bottom: 0, height: 0 });
  node.append = (...more) => { node.kids.push(...kids(more)); };
  node.replaceChildren = (...more) => { node.kids = kids(more); };
  node.remove = () => { node.removed = true; };
  node.showModal = () => { node.open = true; };
  node.close = () => { node.open = false; if (node.handlers.close) node.handlers.close(); };
  node.focus = () => { globalThis.__scxNav.focused = node; };
  return node;
};
export const icon = (name, extra = '') => ({ tag: 'icon', attrs: { name, class: extra }, kids: [] });
`;

const FLAGS = {
  student: { siteOn: true, records: { own: true }, academics: { enrolled: true }, grades: { own: true }, registration: { own: true }, exams: { own: true }, assist: { own: true }, absences: { own: true }, graduation: { own: true }, standing: { own: true }, competency: { own: true }, transfer: { own: true }, thesis: { own: true }, attendance: { own: true }, assignments: { own: true }, advisors: { own: true }, feedback: { send: true }, issues: { report: true }, activities: { hours: true }, internships: { student: true }, accessLog: { own: true }, announcements: { read: true }, calendarFeeds: { use: true }, privacy: { requests: true }, dataExport: { use: true }, fees: { own: true, graduation: true }, scholarships: { apply: true }, bookings: { book: true }, evaluation: { own: true }, classLists: { own: true } },
  teacher: { teaches: true, siteOn: true, records: { advisor: true }, academics: { teaching: true }, grades: { teaching: true }, absences: { teacher: true }, graduation: { advisor: true }, integrity: { reporter: true }, attendance: { teaching: true }, assignments: { teaching: true }, advisors: { advising: true, times: true }, feedback: { send: true }, issues: { report: true }, accessLog: { own: true }, announcements: { read: true }, calendarFeeds: { use: true }, privacy: { requests: true }, dataExport: { use: true }, admissions: { office: true }, evaluation: { teaching: true }, thesis: { supervising: true }, classLists: { staff: true } },
  staff: { siteOn: true, feedback: { send: true, office: true }, issues: { report: true, handling: true, office: true }, bookings: { managing: true }, scholarships: { office: true }, activities: { checkin: true, office: true }, internships: { office: true }, accessLog: { own: true }, announcements: { read: true, post: true }, calendarFeeds: { use: true }, quality: { view: true }, privacy: { requests: true }, dataExport: { use: true }, admissions: { office: true, manage: true } },
  admin: { siteOn: true, feedback: { send: true }, issues: { report: true }, accessLog: { own: true, audit: true }, announcements: { read: true }, calendarFeeds: { use: true }, quality: { view: true }, health: { view: true }, dashboard: { settings: true }, privacy: { requests: true }, dataExport: { use: true }, backups: { manage: true }, stats: { manage: true }, integrations: { manage: true } },
};

const DEMO = {
  student: { ...FLAGS.student, permissions: ['requests.own'] },
  teacher: { ...FLAGS.teacher, permissions: ['requests.own', 'sign.requests', 'grades.enter', 'integrity.report', 'attendance.take', 'assignments.teach', 'advisors.advise'] },
  staff: { ...FLAGS.staff, permissions: ['requests.own', 'staff.requests', 'staff.content', 'site.edit', 'faculty.site', 'docgen.issue', 'announcements.post', 'quality.view'] },
  admin: { ...FLAGS.admin, permissions: ['requests.own', 'site.edit', 'faculty.site', 'admin.settings', 'admin.users', 'admin.audit', 'admin.roles', 'admin.org', 'workflow.manage', 'docgen.manage', 'quality.view', 'admin.health', 'admin.backups', 'system.mode'] },
};

function everything(permissions) {
  const yes = new Proxy(() => true, { get: (target, key) => (key === Symbol.toPrimitive ? () => 1 : key === 'then' ? undefined : yes) });
  return new Proxy({}, { get: (target, key) => (key === 'permissions' ? permissions : key === 'canChangePassword' ? true : key === 'then' ? undefined : yes) });
}

function roleMenus(root) {
  const { BUILT_IN_ROLES } = require(path.join(root, 'server', 'lib', 'permissions'));
  const flagsFor = (perms) => (perms.includes('admin.settings') ? FLAGS.admin : perms.some((p) => p.startsWith('staff.')) ? FLAGS.staff : perms.includes('sign.requests') ? FLAGS.teacher : FLAGS.student);
  const out = Object.fromEntries(Object.entries(DEMO).map(([k, me]) => [`demo ${k}`, me]));
  for (const role of BUILT_IN_ROLES) out[`role ${role.id}`] = { ...flagsFor(role.permissions), permissions: role.permissions };
  out['role executive'] = { ...FLAGS.teacher, dashboard: { view: true }, permissions: ['requests.own', 'sign.requests', 'academics.view', 'dashboard.view'] };
  out['every office at once'] = { ...FLAGS.student, ...FLAGS.teacher, ...FLAGS.staff, ...FLAGS.admin, permissions: [...new Set(BUILT_IN_ROLES.flatMap((r) => r.permissions))] };
  return out;
}

async function stage(root, me, { wide = true, page = 'home', hash = '', summary = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-nav-drill-'));
  const stubs = {
    'core/dom.js': STUB_DOM,
    'core/i18n.js': 'export const t = (k) => k;\n',
    'core/brand.js': 'export const wordmark = () => "W";\nexport const institutionName = () => "U";\n',
    'core/api.js': 'export const api = () => Promise.resolve(globalThis.__scxNav.summary);\n',
    'core/app-shell.js': 'export const inApp = false;\nexport const opensInApp = () => true;\nexport const stopPhoneNotices = async () => {};\n',
    'core/features.js': 'export const featureOn = () => true;\n',
    'core/menus.js': read(root, 'public', 'js', 'core', 'menus.js'),
    'core/credit.js': read(root, 'public', 'js', 'core', 'credit.js'),
    'core/nav.js': read(root, 'public', 'js', 'core', 'nav.js'),
    'components/notifications.js': 'export const createBell = () => ({ tag: "bell", attrs: {}, kids: [] });\n',
    'components/lang-switch.js': 'export const renderLangSwitch = () => true;\n',
  };
  for (const [file, src] of Object.entries(stubs)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  const nav = { kids: [], attrs: {}, replaceChildren(...k) { this.kids = k; }, setAttribute(k, v) { this.attrs[k] = v; }, querySelector: () => null, querySelectorAll: () => [], getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0 }) };
  const bodyKids = [];
  const g = {
    __scxNav: { focused: null, summary },
    document: { getElementById: () => nav, querySelector: () => null, body: { append: (...k) => bodyKids.push(...k) } },
    matchMedia: () => ({ matches: wide, addEventListener() {} }),
    location: { hash, pathname: '/' },
    window: { addEventListener() {} },
  };
  const saved = {};
  for (const [k, v] of Object.entries(g)) {
    saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }
  const restore = () => {
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  };
  try {
    const mod = await import(`${pathToFileURL(path.join(dir, 'core', 'nav.js')).href}?t=${Date.now()}${Math.random()}`);
    const menus = await import(`${pathToFileURL(path.join(dir, 'core', 'menus.js')).href}?t=${Date.now()}${Math.random()}`);
    if (me) mod.renderNav(page, { logo: '' }, me);
    await new Promise((r) => setTimeout(r, 10));
    const walk = (n, out = []) => {
      if (!n || typeof n !== 'object') return out;
      out.push(n);
      (n.kids || []).forEach((k) => walk(k, out));
      return out;
    };
    const textOf = (n) => walk(n).flatMap((x) => (x.kids || []).filter((k) => typeof k === 'string')).join('');
    const has = (n, cls) => n && n.attrs && String(n.attrs.class || '').split(/\s+/).includes(cls);
    const all = () => nav.kids.flatMap((k) => walk(k));
    let sheet = null;
    const openSheet = async () => {
      const opener = all().find((n) => n.attrs && n.attrs['aria-haspopup'] === 'dialog');
      opener.handlers.click();
      await new Promise((r) => setTimeout(r, 10));
      sheet = bodyKids.find((n) => n && n.tag === 'dialog') || null;
      return sheet;
    };
    return { mod, menus, nav, all, walk, textOf, has, openSheet, focused: () => g.__scxNav.focused, restore };
  } catch (err) {
    restore();
    throw err;
  }
}

async function s13bNavChecks({ check, root }) {
  const th = JSON.parse(read(root, 'public', 'i18n', 'th.json'));
  const en = JSON.parse(read(root, 'public', 'i18n', 'en.json'));
  const inbox = { id: 'inbox', href: '/inbox', icon: 'check-square', label: 'inbox.nav', group: 'requests', pages: ['inbox'] };

  await check('s13b nav: the first level of the menu shows at most 10 entries for every role (demo accounts, every built-in role, and one person holding every office at once), from the real menu data', async () => {
    const s = await stage(root, null);
    try {
      assert.equal(typeof s.mod.navLevels, 'function', 'nav.js splits the menu into levels');
      const over = [];
      const menus = Object.entries(roleMenus(root)).map(([who, me]) => [who, { user: {}, ...me }]);
      menus.push(['every page shown', everything(['requests.own', 'sign.requests', 'staff.requests', 'staff.content', 'admin.settings', 'admin.users', 'docgen.issue', 'academics.view', 'site.edit', 'faculty.site'])]);
      for (const [who, me] of menus) {
        const { groups } = s.menus.menuFor(me, { extra: [inbox] });
        const levels = s.mod.navLevels(groups);
        if (levels.top.length > 10) over.push(`${who}: ${levels.top.length}`);
        if (who === 'every page shown') {
          const flat = groups.filter((g) => g.id !== 'home').length + groups.filter((g) => g.id === 'home').flatMap((g) => g.items).length;
          assert.ok(flat > 10, `the case where the home links would make it more than 10 is covered (${flat})`);
          assert.ok(levels.top.some((e) => !e.item && e.group.id === 'home'), 'then the home links fold into their own category');
        }
        const shown = new Set([...levels.top.filter((e) => e.item).map((e) => e.item.id), ...levels.panels.flatMap((g) => g.items.map((i) => i.id))]);
        assert.deepEqual([...shown].sort(), groups.flatMap((g) => g.items.map((i) => i.id)).sort(), `${who}: every item is reachable once`);
        assert.ok(levels.panels.every((g) => g.items.length > 1), `${who}: no category opens a list of one`);
      }
      assert.deepEqual(over, []);
    } finally {
      s.restore();
    }
  });

  await check('s13b nav: inside one role\'s menu no two entries share a name, and no page is named like its category, in Thai and in English (the staff menu had "ประกาศ" and "เอกสาร" twice); the phone bar\'s short names do not repeat a name in the More sheet', async () => {
    const s = await stage(root, null);
    const dupes = [];
    try {
      for (const [who, me] of Object.entries(roleMenus(root))) {
        const { groups } = s.menus.menuFor({ user: {}, ...me }, { extra: [inbox] });
        for (const [lang, dict] of [['th', th], ['en', en]]) {
          const names = groups.flatMap((g) => g.items.map((i) => dict[i.label]));
          const twice = names.filter((n, i) => names.indexOf(n) !== i);
          if (twice.length) dupes.push(`${who} ${lang}: ${[...new Set(twice)].join(', ')}`);
          for (const g of groups) {
            if (g.id !== 'home' && g.items.some((i) => dict[i.label] === dict[g.label])) dupes.push(`${who} ${lang}: a page named like its category ${dict[g.label]}`);
          }
        }
      }
    } finally {
      s.restore();
    }
    for (const role of Object.keys(DEMO)) {
      const p = await stage(root, { user: {}, ...DEMO[role] }, { wide: false });
      try {
        const bar = p.all().find((n) => n.attrs && n.attrs.class === 'app-nav__bar');
        const barKeys = bar.kids.map((li) => li.kids[0]).filter((n) => n.tag === 'a').map((a) => p.textOf(a.kids.find((k) => p.has(k, 'app-nav__label'))));
        const sheet = await p.openSheet();
        const sheetKeys = p.walk(sheet).filter((n) => n.tag === 'a').map((a) => p.textOf(a.kids.find((k) => k.tag === 'span')));
        for (const [lang, dict] of [['th', th], ['en', en]]) {
          const onBar = new Set(barKeys.map((k) => dict[k]));
          const both = sheetKeys.map((k) => dict[k]).filter((n) => onBar.has(n));
          if (both.length) dupes.push(`${role} ${lang}: on the bar and in More: ${both.join(', ')}`);
        }
      } finally {
        p.restore();
      }
    }
    assert.deepEqual(dupes, []);
  });

  await check('s13b nav: categories carry the drill-down markup: a category is a button with aria-expanded and aria-controls naming its own section, the section is named by its heading and starts with a Back button; one-page categories are plain links; Back and Escape return to the list with focus on the category', async () => {
    const s = await stage(root, { user: {}, ...DEMO.student }, { page: 'home', summary: { waiting: 4, mineTotal: 1 } });
    try {
      const all = s.all();
      const cats = all.filter((n) => s.has(n, 'app-nav__cat'));
      assert.ok(cats.length >= 3, 'the student menu has categories');
      const top = all.find((n) => s.has(n, 'app-nav__cats'));
      assert.ok(top && !top.hidden, 'the first level shows on the home page');
      assert.ok(top.kids.length <= 10);
      for (const cat of cats) {
        assert.equal(cat.tag, 'button');
        assert.equal(cat.attrs.type, 'button');
        assert.equal(cat.attrs['aria-expanded'], 'false');
        const box = all.find((n) => n.attrs && n.attrs.id === cat.attrs['aria-controls']);
        assert.ok(box && box.tag === 'section', `${cat.attrs['aria-controls']} is a section`);
        assert.ok(box.hidden, 'a closed category\'s section is hidden');
        const title = all.find((n) => n.attrs && n.attrs.id === box.attrs['aria-labelledby']);
        assert.ok(title && /^h[23]$/.test(title.tag), 'the section is named by its heading');
        assert.ok(s.has(box.kids[0], 'app-nav__back') && box.kids[0].tag === 'button', 'the section starts with Back');
        assert.ok(cat.kids.some((k) => k.tag === 'icon' && /chev/.test(k.attrs.class)), 'a category shows it opens more');
      }
      const pinned = top.kids.map((li) => li.kids[0]).filter((n) => n.tag === 'a').map((a) => a.attrs.href);
      assert.ok(pinned.includes('/home') && pinned.includes('/announcements'), 'the role\'s home and announcements are direct links');
      const requests = cats.find((c) => c.attrs['aria-controls'] === 'nav-panel-requests');
      assert.ok(s.textOf(requests).includes('4'), 'the waiting count shows on the category that holds Approvals');
      const study = cats.find((c) => c.attrs['aria-controls'] === 'nav-panel-study');
      study.handlers.click();
      const box = all.find((n) => n.attrs && n.attrs.id === 'nav-panel-study');
      assert.ok(top.hidden && !box.hidden, 'the category\'s pages replace the list');
      assert.equal(study.attrs['aria-expanded'], 'true');
      assert.equal(s.focused(), box.kids[0], 'focus moves to Back');
      box.kids[0].handlers.click();
      assert.ok(!top.hidden && box.hidden, 'Back shows the list again');
      assert.equal(s.focused(), study, 'focus returns to the category it came from');
      study.handlers.click();
      let stopped = false;
      box.handlers.keydown({ key: 'Escape', preventDefault: () => { stopped = true; } });
      assert.ok(stopped && !top.hidden && box.hidden && s.focused() === study, 'Escape goes up one level');
    } finally {
      s.restore();
    }
  });

  await check('s13b nav: on load the menu opens at the level holding the current page: its category\'s pages are shown with the page marked, and the category is marked on the first level', async () => {
    const cases = [
      ['student', 'grades', '', 'nav-panel-results', '/grades'],
      ['staff', 'staff', '#news', 'nav-panel-requests', '/staff#news'],
      ['admin', 'system-health', '', 'nav-panel-manage', '/system-health'],
      ['teacher', 'grade-entry', '', 'nav-panel-study', '/grade-entry'],
    ];
    for (const [role, page, hash, panel, href] of cases) {
      const s = await stage(root, { user: {}, ...DEMO[role] }, { page, hash });
      try {
        const all = s.all();
        const top = all.find((n) => s.has(n, 'app-nav__cats'));
        const box = all.find((n) => n.attrs && n.attrs.id === panel);
        assert.ok(top && top.hidden, `${role} ${page}: the first level gives way`);
        assert.ok(box && !box.hidden, `${role} ${page}: ${panel} is open`);
        const current = s.walk(box).filter((n) => n.attrs && n.attrs['aria-current'] === 'page').map((n) => n.attrs.href);
        assert.deepEqual(current, [href], `${role} ${page}: the open page is marked`);
        const cat = all.find((n) => n.attrs && n.attrs['aria-controls'] === panel);
        assert.equal(cat.attrs['data-holds-current'], 'true', `${role} ${page}: its category is marked`);
        assert.equal(cat.attrs['aria-expanded'], 'true');
      } finally {
        s.restore();
      }
    }
    const home = await stage(root, { user: {}, ...DEMO.student }, { page: 'home' });
    try {
      const all = home.all();
      assert.ok(!all.find((n) => home.has(n, 'app-nav__cats')).hidden, 'a page that is a direct link keeps the first level');
      assert.ok(all.filter((n) => home.has(n, 'app-nav__panel')).every((n) => n.hidden));
    } finally {
      home.restore();
    }
  });

  await check('s13b nav: on phones the More sheet uses the same categories: a list of direct links and categories that drill into their pages, Back and Escape return to the list (Escape on the list closes the sheet), the page sections of the console stay the first group', async () => {
    const s = await stage(root, { user: {}, ...DEMO.student }, { wide: false, page: 'graduation' });
    try {
      const sheet = await s.openSheet();
      const nodes = s.walk(sheet);
      const main = nodes.find((n) => s.has(n, 'menu-sheet__main'));
      const cats = nodes.filter((n) => s.has(n, 'menu-sheet__cat'));
      assert.ok(main && cats.length >= 3, 'the sheet lists categories');
      const list = nodes.find((n) => s.has(n, 'menu-sheet__cats'));
      assert.ok(list.kids.length <= 10, 'at most 10 entries');
      for (const cat of cats) {
        assert.equal(cat.attrs['aria-expanded'], 'false');
        const box = nodes.find((n) => n.attrs && n.attrs.id === cat.attrs['aria-controls']);
        assert.ok(box && box.tag === 'section' && box.hidden, 'each category has its own hidden section');
        assert.ok(s.has(box.kids[0], 'menu-sheet__back'));
      }
      const results = cats.find((c) => c.attrs['aria-controls'] === 'menu-sheet-cat-results');
      assert.equal(results.attrs['data-holds-current'], 'true', 'the category of the open page is marked');
      results.handlers.click();
      const box = nodes.find((n) => n.attrs && n.attrs.id === 'menu-sheet-cat-results');
      assert.ok(main.hidden && !box.hidden, 'the category\'s pages replace the list');
      assert.equal(s.focused(), box.kids[0]);
      assert.ok(s.walk(box).some((n) => n.attrs && n.attrs['aria-current'] === 'page'), 'the open page is marked inside');
      let prevented = false;
      sheet.handlers.cancel({ preventDefault: () => { prevented = true; } });
      assert.ok(prevented && !main.hidden && box.hidden && s.focused() === results, 'Escape goes back first');
      prevented = false;
      sheet.handlers.cancel({ preventDefault: () => { prevented = true; } });
      assert.equal(prevented, false, 'Escape on the list closes the sheet');
    } finally {
      s.restore();
    }
    const nav = read(root, 'public', 'js', 'core', 'nav.js');
    assert.match(nav, /openSheet\(own, rest,/, 'the page sections go in as their own first group');
  });

  await check('s13b nav: the menu data groups pages by what they are (grades under results, users under administration, the staff requests page and announcements as direct links, Approvals with documents and requests), every category has an icon of the shared set, and the standard has the navigation rules', () => {
    const menus = read(root, 'public', 'js', 'core', 'menus.js');
    const group = (id) => (new RegExp(`\\{ id: '${id}',[^\\n]*group: '([a-z]+)'`).exec(menus) || [])[1];
    assert.equal(group('grades'), 'results');
    assert.equal(group('admin-users'), 'manage');
    assert.equal(group('staff-requests'), 'home');
    assert.equal(group('announcements'), 'home');
    assert.match(read(root, 'public', 'js', 'core', 'nav.js'), /label: 'inbox\.nav', group: 'requests'/);
    const known = new Set([...read(root, 'public', 'assets', 'icons.svg').matchAll(/symbol id="([^"]+)"/g)].map((m) => m[1]));
    const icons = [...menus.matchAll(/\{ id: '[a-z]+', label: 'menu\.group\.[a-z]+', icon: '([a-z-]+)' \}/g)].map((m) => m[1]);
    assert.equal(icons.length, 10, 'every category has an icon');
    for (const name of [...icons, 'chevron-right', 'chevron-left']) assert.ok(known.has(name), name);
    const doc = read(root, '..', 'docs', 'UI_STANDARD.md');
    assert.match(doc, /^### 2\.1 /m);
    for (const part of ['navLevels', 'aria-expanded', 'aria-controls', 'data-holds-current', 'ไม่เกิน 10']) assert.ok(doc.includes(part), part);
  });

  await check('s13b nav: changing level fades the new level in within 200 ms and not at all with reduced motion; marked categories look like the open page on desktops', () => {
    const css = read(root, 'public', 'css', 'base', 'shell.css');
    assert.match(css, /^\.app-nav \[data-enter\], \.sheet--menu \[data-enter\] \{ animation: nav-level-in var\(--dur-2\) var\(--ease\); \}$/m);
    assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.app-nav \[data-enter\], \.sheet--menu \[data-enter\] \{ animation: none; \}/);
    const desktop = css.slice(css.indexOf('@media (min-width: 960px) {\n  .app {'));
    assert.match(desktop.slice(0, desktop.indexOf('\n}\n')), /\.app-nav__link\[data-holds-current="true"\] \{ background: var\(--c-on-dark-fill-1\); color: var\(--c-on-accent\); \}/);
    assert.match(css, /\.menu-sheet__link\[data-holds-current="true"\] \{[^}]*background: var\(--c-info-bg\)/);
  });
}

module.exports = { s13bNavChecks };
