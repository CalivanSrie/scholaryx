// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { rulesOf } = require('./s13-ui');

const read = (root, ...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const exists = (root, ...parts) => fs.existsSync(path.join(root, ...parts));
const PHONE = '@media (max-width: 959.98px) {';

function blockRules(text, head) {
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  for (let at = clean.indexOf(head); at >= 0; at = clean.indexOf(head, at + 1)) {
    let depth = 0;
    let end = at + head.length - 1;
    for (; end < clean.length; end++) {
      if (clean[end] === '{') depth++;
      else if (clean[end] === '}' && --depth === 0) break;
    }
    out.push(...rulesOf(clean.slice(at + head.length, end)));
  }
  return out;
}

const declsOf = (rules, selector) => Object.fromEntries(rules.filter((r) => r.selector.split(',').map((s) => s.trim()).includes(selector)).flatMap((r) => r.decls));

const TOKEN_FILES = ['base/shell.css', 'components/tabs.css', 'components/card.css', 'components/button.css'];
const TOKEN_RULES = [
  ['pages/admin.css', /^(\.ov-grid|\.ov-tile|a\.ov-tile)/],
  ['pages/admin-users.css', /^\.user-row(\s|$|,)/],
];
const COLOUR = /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\b(white|black|red|blue|green|gray|grey|navy)\b/i;
const SPACING = /^(padding|margin|gap|row-gap|column-gap|padding-[a-z-]+|margin-[a-z-]+)$/;

function badSpacing(value) {
  const rest = value
    .replace(/calc\(-1 \* var\(--sp-[0-7]\)\)/g, '')
    .replace(/var\(--[a-z0-9-]+\)/g, '')
    .replace(/env\([a-z-]+\)/g, '')
    .replace(/\b(calc|auto|inherit)\b/g, '')
    .replace(/[()+\-*/\s]/g, ' ')
    .trim();
  return rest.split(/\s+/).filter((x) => x && x !== '0' && x !== '0rem');
}

function tokenProblems(file, rules) {
  const bad = [];
  for (const r of rules) {
    for (const [prop, value] of r.decls) {
      if (prop.startsWith('--') || prop.startsWith('mask')) continue;
      if (COLOUR.test(value.replace(/var\(--[a-z0-9-]+/g, 'var('))) bad.push(`${file} ${r.selector} { ${prop}: ${value} } colour outside the tokens`);
      if (SPACING.test(prop) && badSpacing(value).length) bad.push(`${file} ${r.selector} { ${prop}: ${value} } spacing outside the tokens`);
      if (prop === 'transition' && /\d(ms|s)\b/.test(value.replace(/var\([^)]*\)/g, ''))) bad.push(`${file} ${r.selector} { ${prop}: ${value} } a duration outside the tokens`);
    }
  }
  return bad;
}

const STUB_DOM = `
const kids = (list) => list.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false);
export const h = (tag, attrs, ...children) => {
  const node = { tag, attrs: attrs || {}, kids: kids(children), handlers: {}, removed: false };
  node.addEventListener = (type, fn) => { node.handlers[type] = fn; };
  node.setAttribute = (k, v) => { node.attrs[k] = v; };
  node.querySelector = () => null;
  node.append = (...more) => { node.kids.push(...kids(more)); };
  node.replaceChildren = (...more) => { node.kids = kids(more); };
  node.remove = () => { node.removed = true; };
  node.showModal = () => { node.open = true; };
  node.close = () => { node.open = false; };
  node.focus = () => {};
  return node;
};
export const icon = (name) => ({ tag: 'icon', attrs: { name }, kids: [] });
`;

function consoleSections(root) {
  const html = read(root, 'views', 'admin.html');
  const at = html.indexOf('id="admin-tabs"');
  const open = html.lastIndexOf('<nav', at);
  const bar = html.slice(open, html.indexOf('</nav>', at));
  const head = bar.slice(0, bar.indexOf('>'));
  const anchors = [...bar.matchAll(/<a ([^>]*)>/g)].map((m) => Object.fromEntries([...m[1].matchAll(/([a-z-]+)(?:="([^"]*)")?/g)].map((x) => [x[1], x[2] === undefined ? '' : x[2]])));
  return { head, anchors };
}

async function navStage(root, me, { hash = '', sections = null, page = 'admin', pathname = '/console' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-design-nav-'));
  const stubs = {
    'core/dom.js': STUB_DOM,
    'core/i18n.js': 'export const t = (k) => k;\n',
    'core/brand.js': 'export const wordmark = () => "W";\nexport const institutionName = () => "U";\n',
    'core/api.js': 'export const api = () => Promise.resolve(null);\n',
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
  const nav = { kids: [], attrs: {}, replaceChildren(...k) { this.kids = k; }, setAttribute(k, v) { this.attrs[k] = v; } };
  const bodyKids = [];
  const fakeLinks = (sections || []).map((s) => ({ hidden: Boolean(s.hidden), dataset: { view: s.text }, textContent: ` ${s.text} `, getAttribute: (k) => (k === 'href' ? s.href : null) }));
  const iconList = (sections || []).map((s) => `${s.text}:${s.icon}`).join(' ');
  const list = sections ? { dataset: { sections: iconList }, querySelectorAll: (sel) => (sel === ':scope > a[href]' ? fakeLinks : []), getAttribute: () => 'admin.pageTitle' } : null;
  const title = { textContent: ' Administration ' };
  const stage = {
    document: {
      getElementById: () => nav,
      querySelector: (sel) => {
        if (sel === '.app-main') return { querySelector: () => null, append: () => {} };
        if (sel === '.topbar [data-sections]') return list;
        if (sel === '.topbar__title') return sections ? title : null;
        return null;
      },
      body: { append: (...k) => bodyKids.push(...k) },
    },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    location: { hash, pathname, href: `https://scx.test${pathname}${hash}` },
    window: { addEventListener() {} },
  };
  const saved = {};
  for (const [k, v] of Object.entries(stage)) {
    saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }
  try {
    const { renderNav } = await import(`${pathToFileURL(path.join(dir, 'core', 'nav.js')).href}?t=${Date.now()}`);
    renderNav(page, { logo: '' }, me);
    await new Promise((r) => setTimeout(r, 10));
    const walk = (n, out = []) => {
      if (!n || typeof n !== 'object') return out;
      out.push(n);
      (n.kids || []).forEach((k) => walk(k, out));
      return out;
    };
    const textOf = (n) => walk(n).flatMap((x) => (x.kids || []).filter((k) => typeof k === 'string')).join('');
    const all = nav.kids.flatMap((k) => walk(k));
    const bar = all.find((n) => n.attrs && n.attrs.class === 'app-nav__bar');
    const tabs = bar ? bar.kids.map((li) => li.kids[0]) : [];
    const opener = tabs.find((n) => n && n.attrs['aria-haspopup'] === 'dialog');
    let sheet = null;
    if (opener && opener.handlers.click) {
      opener.handlers.click();
      await new Promise((r) => setTimeout(r, 10));
      sheet = bodyKids.find((n) => n && n.tag === 'dialog') || null;
    }
    const groups = sheet ? walk(sheet).filter((n) => n.attrs && n.attrs.class === 'menu-sheet__group').map((g) => ({
      id: g.attrs['aria-labelledby'],
      heading: textOf(g.kids[0]),
      links: walk(g).filter((n) => n.tag === 'a').map((a) => ({ href: a.attrs.href, current: a.attrs['aria-current'] === 'page', text: textOf(a) })),
    })) : [];
    return { tabs, opener, groups };
  } finally {
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const ME = {
  student: { user: {}, permissions: ['requests.own'], grades: { own: true }, academics: { enrolled: true }, announcements: { read: true } },
  teacher: { user: {}, permissions: ['sign.requests', 'requests.own'], teaches: true, grades: { teaching: true } },
  staff: { user: {}, permissions: ['staff.requests', 'staff.content', 'requests.own'], announcements: { post: true } },
  admin: { user: {}, permissions: ['admin.settings', 'admin.users'], dashboard: { view: true }, health: { view: true } },
};

function fakeTab(left, width) {
  return { getBoundingClientRect: () => ({ left, right: left + width, width }) };
}

async function s13bDesignChecks({ check, root }) {
  const css = (file) => read(root, 'public', 'css', ...file.split('/'));

  await check('s13b design: the UI standard has the phone app-bar rule, the view-switch rule (2-4 segmented, more scrolls in one line, back-office sections in More) and the uplifted tokens', () => {
    const doc = read(root, '..', 'docs', 'UI_STANDARD.md');
    for (const part of ['### 3.1', '### 3.2', 'data-sections', 'core/tab-row.js', 'segmented control', '--dur-1', '--sp-0', 'ช่องสถิติ', 'ลำดับชั้นตัวอักษร']) assert.ok(doc.includes(part), part);
    const list = doc.slice(doc.indexOf('## 7.'), doc.indexOf('## 8.'));
    assert.ok(list.includes('ข้อ 3.1') && list.includes('ข้อ 3.2'), 'the per-page checklist points to the header and tab rules');
  });

  await check('s13b design: on phones and tablets no page header holds a wrapped block of tab pills: every tab bar sits in the header, is one line that scrolls inside itself, and back-office section bars are hidden there', () => {
    const phone = blockRules(css('components/tabs.css'), PHONE);
    const row = declsOf(phone, '.topbar .staff-tabs');
    assert.equal(row['flex-wrap'], 'nowrap');
    assert.equal(row['overflow-x'], 'auto');
    const tab = declsOf(phone, '.topbar .staff-tabs > a');
    assert.equal(tab['white-space'], 'nowrap');
    assert.equal(tab['min-width'], 'max-content');
    assert.equal(tab.flex, '1 0 0', 'two to four options share the line equally, more options scroll');
    assert.equal(declsOf(phone, '.topbar .staff-tabs[data-sections]').display, 'none');
    const pick = declsOf(phone, '.topbar .staff-tabs > a[aria-current="page"]');
    assert.equal(pick.background, 'var(--c-surface)');
    assert.equal(pick.color, 'var(--c-primary-strong)');
    const outside = [];
    for (const v of fs.readdirSync(path.join(root, 'views')).filter((f) => f.endsWith('.html'))) {
      const html = read(root, 'views', v);
      let inHeader = false;
      for (const line of html.split('\n')) {
        if (/<header class="topbar/.test(line)) inHeader = true;
        if (/class="staff-tabs/.test(line) && !inHeader) outside.push(v);
        if (/<\/header>/.test(line)) inHeader = false;
      }
    }
    assert.deepEqual(outside, [], 'every tab bar is inside the page header, where the phone rule applies');
  });

  await check('s13b design: on phones and tablets the page header is a compact light app bar (no gradient band, no rounded block), its focus ring and the bottom bar\'s are dark enough to see on white', () => {
    const phone = blockRules(css('base/shell.css'), PHONE);
    const bar = declsOf(phone, '.topbar:not(.topbar--home)');
    assert.equal(bar.background, 'var(--c-surface)');
    assert.equal(bar['border-radius'], '0');
    assert.equal(bar['--c-on-dark'], 'var(--c-text)', 'header parts written for the dark band read on the light bar');
    assert.equal(bar['--c-on-dark-2'], 'var(--c-text-2)');
    assert.equal(declsOf(phone, '.topbar:not(.topbar--home) .topbar__row')['min-height'], '3rem');
    assert.equal(declsOf(phone, '.app-nav :focus-visible')['outline-color'], 'var(--c-primary-strong)');
    assert.equal(declsOf(phone, '.topbar:not(.topbar--home) :focus-visible')['outline-color'], 'var(--c-primary-strong)');
    const bell = declsOf(phone, '.app:not(:has(.topbar--home)) .app-bell');
    assert.equal(bell.background, 'transparent', 'the bell is a plain icon button in the app bar');
    assert.equal(bell['box-shadow'], 'none');
  });

  await check('s13b design: the console\'s sections are in the More sheet on phones as the first group, titled with the page name, without the ones already on the bar, with the open one marked and the bar\'s Overview not marked', async () => {
    const { head, anchors } = consoleSections(root);
    const marked = /\bdata-sections="([^"]*)"/.exec(head);
    assert.ok(marked, 'the console tab bar is marked as sections');
    const icons = new Map(marked[1].split(/\s+/).filter(Boolean).map((p) => p.split(':')));
    const known = new Set([...read(root, 'public', 'assets', 'icons.svg').matchAll(/symbol id="([^"]+)"/g)].map((m) => m[1]));
    assert.ok(anchors.length >= 12);
    for (const a of anchors) assert.ok(known.has(icons.get(a['data-view'])), `${a.href} has an icon of the shared set for the sheet`);
    const sections = anchors.map((a) => ({ href: a.href, icon: icons.get(a['data-view']), text: a['data-view'] }));
    const { tabs, opener, groups } = await navStage(root, ME.admin, { hash: '#org', sections });
    const links = tabs.filter((n) => n && n.tag === 'a');
    assert.ok(links.length <= 4 && tabs[tabs.length - 1] === opener, 'at most four destinations plus More');
    assert.ok(links.every((n) => n.attrs['aria-current'] !== 'page'), 'no bar destination is marked while a section in the sheet is open');
    assert.equal(opener.attrs['data-holds-current'], 'true', 'More is marked');
    const first = groups[0];
    assert.ok(first, 'the sheet has groups');
    assert.equal(first.heading, 'Administration');
    const hrefs = first.links.map((l) => l.href);
    for (const want of ['/console#org', '/console#roles', '/console#security', '/console#history']) assert.ok(hrefs.includes(want), want);
    for (const onBar of links.map((n) => n.attrs.href)) assert.ok(!hrefs.includes(onBar), `${onBar} is on the bar, not repeated in the sheet`);
    assert.deepEqual(first.links.filter((l) => l.current).map((l) => l.href), ['/console#org']);
    const later = groups.slice(1).flatMap((g) => g.links.map((l) => l.href));
    assert.ok(!later.includes('/console#timetable'), 'a menu item that is a console section is not listed twice');
    assert.ok(!later.some((h) => hrefs.includes(h)), 'no section is listed twice');
    const hidden = await navStage(root, ME.admin, { hash: '', sections: sections.map((s) => ({ ...s, hidden: s.href === '#org' })) });
    assert.ok(!hidden.groups[0].links.some((l) => l.href === '/console#org'), 'a section the page removed or hid is not offered');
    assert.equal(hidden.tabs.find((n) => n && n.attrs.href === '/console').attrs['aria-current'], 'page', 'Overview stays marked on the overview');
  });

  await check('s13b design: every role\'s bottom bar keeps at most four destinations plus More, with and without page sections', async () => {
    for (const [role, me] of Object.entries(ME)) {
      for (const sections of [null, [{ href: '#a', icon: 'grid', text: 'A' }, { href: '#b', icon: 'grid', text: 'B' }]]) {
        const { tabs, opener } = await navStage(root, me, { sections, page: role === 'admin' ? 'admin' : 'home', pathname: role === 'admin' ? '/console' : '/home' });
        assert.ok(tabs.length <= 5, `${role}: ${tabs.length}`);
        assert.ok(opener && tabs[tabs.length - 1] === opener, `${role}: More is last`);
      }
    }
  });

  await check('s13b design: a scrolling tab row brings the selected tab into view and marks the edges that still hide tabs; every page sets it up', async () => {
    assert.ok(exists(root, 'public', 'js', 'core', 'tab-row.js'), 'core/tab-row.js');
    const boot = read(root, 'public', 'js', 'core', 'boot.js');
    assert.match(boot, /import \{ setUpTabRows \} from '\.\/tab-row\.js';/);
    assert.match(boot, /setUpTabRows\(\);/);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-design-row-'));
    let mod;
    try {
      fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
      fs.writeFileSync(path.join(dir, 'tab-row.js'), read(root, 'public', 'js', 'core', 'tab-row.js'));
      mod = await import(`${pathToFileURL(path.join(dir, 'tab-row.js')).href}?t=${Date.now()}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    const { showCurrentTab, markEdges } = mod;
    const attrs = new Set();
    const row = {
      scrollLeft: 0, scrollWidth: 900, clientWidth: 300,
      getBoundingClientRect: () => ({ left: 0, right: 300, width: 300 }),
      toggleAttribute: (name, on) => (on ? attrs.add(name) : attrs.delete(name)),
      querySelector: () => fakeTab(600, 100),
    };
    showCurrentTab(row);
    assert.equal(row.scrollLeft, 500, 'the selected tab is centred in the row');
    assert.ok(attrs.has('data-more-start') && attrs.has('data-more-end'), 'both edges still hide tabs');
    row.scrollLeft = 600;
    markEdges(row);
    assert.ok(attrs.has('data-more-start') && !attrs.has('data-more-end'), 'at the end only the start is marked');
    const fits = { ...row, scrollLeft: 0, scrollWidth: 300, toggleAttribute: row.toggleAttribute };
    attrs.clear();
    showCurrentTab(fits);
    assert.equal(fits.scrollLeft, 0);
    assert.equal(attrs.size, 0, 'a row that fits has no faded edge');
  });

  await check('s13b design: spacing is a 4/8 scale, corners 8/12/16/24 px, motion at most 200 ms, and the colours the shared parts need are tokens', () => {
    const tokens = Object.fromEntries(rulesOf(css('base/tokens.css')).filter((r) => r.selector === ':root').flatMap((r) => r.decls));
    const px = (v) => Number(String(v).replace('rem', '')) * 16;
    assert.equal(px(tokens['--sp-0']), 2);
    for (const n of [1, 2, 3, 4, 5, 6, 7]) assert.equal(px(tokens[`--sp-${n}`]) % 4, 0, `--sp-${n} is on the 4 px grid`);
    assert.deepEqual(['--r-sm', '--r-md', '--r-lg', '--r-xl'].map((k) => px(tokens[k])), [8, 12, 16, 24]);
    for (const k of ['--dur-1', '--dur-2']) assert.ok(parseInt(tokens[k], 10) <= 200, k);
    for (const k of ['--c-on-accent', '--c-on-dark-fill-1', '--c-on-dark-fill-2', '--c-info-bg-2', '--c-danger-bg-2']) assert.ok(tokens[k], k);
  });

  await check('s13b design: the shared shell, tab, card and button styles and the restyled back-office tiles and user rows take colours, spacing and durations only from tokens', () => {
    const bad = [];
    for (const file of TOKEN_FILES) bad.push(...tokenProblems(file, rulesOf(css(file))));
    for (const [file, pick] of TOKEN_RULES) bad.push(...tokenProblems(file, rulesOf(css(file)).filter((r) => pick.test(r.selector))));
    assert.deepEqual(bad, []);
  });

  await check('s13b design: cards, list rows and stat tiles share one anatomy: hairline border, light shadow, token padding; stat tiles carry status as a dot beside the label, not a coloured top stripe', () => {
    const card = rulesOf(css('components/card.css'));
    for (const sel of ['.card', '.row-card']) {
      const d = declsOf(card, sel);
      assert.equal(d.border, '1px solid var(--c-line)', sel);
      assert.equal(d['box-shadow'], 'var(--shadow-1)', sel);
    }
    const admin = rulesOf(css('pages/admin.css'));
    const tile = declsOf(admin, '.ov-tile');
    assert.ok(!('border-top' in tile), 'no coloured top stripe');
    assert.equal(tile.border, '1px solid var(--c-line)');
    for (const tone of ['warn', 'danger', 'ok']) assert.ok(!('border-top-color' in declsOf(admin, `.ov-tile--${tone}`)), tone);
    assert.equal(declsOf(admin, '.ov-tile--danger .ov-tile__label::before').background, 'var(--c-danger)');
    assert.equal(declsOf(admin, '.ov-tile__value')['font-size'], 'var(--fs-2xl)');
  });

  await check('s13b design: a user row in the back office puts its actions under the name until the window is wide (1280 px), so the name and e-mail are not squeezed into a narrow column on tablets', () => {
    const text = css('pages/admin-users.css');
    assert.ok(!/@media \(min-width: 720px\) \{ \.user-row \{ grid-template-columns/.test(text), 'no side-by-side row from 720 px');
    assert.equal(declsOf(blockRules(text, '@media (min-width: 80em) {'), '.user-row')['grid-template-columns'], 'minmax(0, 1fr) auto');
  });

  await check('s13b design: on phones the sign-in history table keeps each cell on one line and scrolls inside its box (a focusable, named region) instead of squeezing words into one-word columns', () => {
    const phone = blockRules(css('pages/sign-ins.css'), PHONE);
    assert.equal(declsOf(phone, '.signins__table td')['white-space'], 'nowrap');
    assert.equal(declsOf(phone, '.signins__table th')['white-space'], 'nowrap');
    assert.equal(declsOf(rulesOf(css('pages/sign-ins.css')), '.signins__wrap')['overflow-x'], 'auto');
    assert.match(read(root, 'public', 'js', 'pages', 'sign-ins.js'), /h\('div', \{ class: 'signins__wrap', role: 'region', tabindex: '0', 'aria-label': t\('signins\.pageTitle'\) \}/);
  });

  await check('s13b design: the page title is bigger than section titles on desktops, so the hierarchy reads page → section → card', () => {
    const desktop = blockRules(css('base/shell.css'), '@media (min-width: 960px) {');
    assert.equal(declsOf(desktop, '.topbar__title')['font-size'], 'var(--fs-xl)');
    assert.equal(declsOf(rulesOf(css('base/shell.css')), '.section-title')['font-size'], 'var(--fs-lg)');
  });
}

module.exports = { s13bDesignChecks };
