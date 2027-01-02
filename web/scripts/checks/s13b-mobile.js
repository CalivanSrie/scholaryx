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

function topRules(text) {
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, '');
  let flat = '';
  let depth = 0;
  let inMedia = false;
  for (let i = 0; i < clean.length; i++) {
    if (clean.startsWith('@media', i) && depth === 0) inMedia = true;
    const ch = clean[i];
    if (ch === '{') depth++;
    if (!inMedia) flat += ch;
    if (ch === '}') {
      depth--;
      if (depth === 0 && inMedia) inMedia = false;
    }
  }
  return rulesOf(flat);
}

const declsOf = (rules, selector) => Object.fromEntries(rules.filter((r) => r.selector.split(',').map((s) => s.trim()).includes(selector)).flatMap((r) => r.decls));

function rem(value, tokens = {}) {
  const v = String(value || '').trim();
  const token = /^var\((--[a-z0-9-]+)\)$/.exec(v);
  if (token) return rem(tokens[token[1]], tokens);
  const m = /^([0-9.]+)rem$/.exec(v);
  return m ? Number(m[1]) : NaN;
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

async function navStage(root, me) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-mobile-nav-'));
  const stubs = {
    'core/dom.js': STUB_DOM,
    'core/i18n.js': 'export const t = (k) => k;\n',
    'core/brand.js': 'export const wordmark = () => "W";\nexport const institutionName = () => "U";\n',
    'core/api.js': 'export const api = (url) => { globalThis.__scxMobile.calls.push(url); return Promise.resolve(null); };\n',
    'core/app-shell.js': 'export const inApp = false;\nexport const opensInApp = () => true;\nexport const stopPhoneNotices = async () => {};\n',
    'core/features.js': 'export const featureOn = () => true;\n',
    'core/menus.js': read(root, 'public', 'js', 'core', 'menus.js'),
    'core/credit.js': read(root, 'public', 'js', 'core', 'credit.js'),
    'core/nav.js': read(root, 'public', 'js', 'core', 'nav.js'),
    'components/notifications.js': 'export const createBell = () => ({ tag: "bell", attrs: {}, kids: [] });\n',
    'components/lang-switch.js': 'export const renderLangSwitch = (box) => { box.kids.push({ tag: "langs", attrs: {}, kids: [] }); return true; };\n',
  };
  for (const [file, src] of Object.entries(stubs)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  const nav = { kids: [], attrs: {}, replaceChildren(...k) { this.kids = k; }, setAttribute(k, v) { this.attrs[k] = v; } };
  const bodyKids = [];
  const mainKids = [];
  const stage = {
    __scxMobile: { calls: [] },
    document: {
      getElementById: () => nav,
      querySelector: (sel) => (sel === '.app-main' ? { querySelector: () => null, append: (...k) => mainKids.push(...k) } : null),
      body: { append: (...k) => bodyKids.push(...k) },
    },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    location: { hash: '' },
    window: { addEventListener() {} },
  };
  const saved = {};
  for (const [k, v] of Object.entries(stage)) {
    saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }
  try {
    const { renderNav } = await import(`${pathToFileURL(path.join(dir, 'core', 'nav.js')).href}?t=${Date.now()}`);
    renderNav('home', { logo: '' }, me);
    await new Promise((r) => setTimeout(r, 10));
    const walk = (n, out = []) => {
      if (!n || typeof n !== 'object') return out;
      out.push(n);
      (n.kids || []).forEach((k) => walk(k, out));
      return out;
    };
    const all = nav.kids.flatMap((k) => walk(k));
    const bar = all.find((n) => n.attrs && n.attrs.class === 'app-nav__bar');
    const tabs = bar ? bar.kids.map((li) => li.kids[0]) : [];
    const textOf = (n) => walk(n).flatMap((x) => (x.kids || []).filter((k) => typeof k === 'string')).join('');
    let sheet = null;
    const opener = tabs.find((n) => n && n.attrs['aria-haspopup'] === 'dialog');
    if (opener && opener.handlers.click) {
      opener.handlers.click();
      await new Promise((r) => setTimeout(r, 10));
      sheet = bodyKids.find((n) => n && n.tag === 'dialog') || null;
    }
    return { tabs, opener, sheet, walk, textOf, mainKids };
  } finally {
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const ME = {
  student: { user: {}, permissions: ['requests.own'], grades: { own: true }, academics: { enrolled: true }, announcements: { read: true }, canChangePassword: true },
  teacher: { user: {}, permissions: ['sign.requests', 'requests.own'], teaches: true, grades: { teaching: true } },
  staff: { user: {}, permissions: ['staff.requests', 'staff.content', 'requests.own'], announcements: { post: true } },
  admin: { user: {}, permissions: ['admin.settings', 'admin.users'], dashboard: { view: true } },
};

async function s13bMobileChecks({ check, root }) {
  const shell = read(root, 'public', 'css', 'base', 'shell.css');
  const tokens = declsOf(topRules(read(root, 'public', 'css', 'base', 'tokens.css')), ':root');

  await check('s13b mobile: the phone bottom bar holds at most four destinations of the role\'s own menu plus "More", most used first, each with a short one-line label', async () => {
    const want = {
      student: ['/home', '/class-timetable', '/hub', '/status'],
      teacher: ['/teacher', '/teacher#teaching', '/sign', '/grade-entry'],
      staff: ['/staff', '/staff#news', '/staff#items', '/status'],
      admin: ['/console', '/console#users', '/dashboard'],
    };
    for (const [role, me] of Object.entries(ME)) {
      const { tabs, opener, textOf } = await navStage(root, me);
      const links = tabs.filter((n) => n && n.tag === 'a');
      assert.ok(tabs.length <= 5, `${role}: ${tabs.length} tabs`);
      assert.deepEqual(links.map((n) => n.attrs.href), want[role], role);
      assert.ok(opener && tabs[tabs.length - 1] === opener, `${role}: "More" is the last tab`);
      assert.equal(textOf(opener), 'menu.more', `${role}: the last tab is called More`);
      for (const tab of tabs) {
        const label = tab.kids.find((k) => k.attrs && k.attrs.class === 'app-nav__label');
        assert.ok(label, `${role}: every tab has its own label`);
        assert.ok(tab.kids.some((k) => k.attrs && k.attrs.class === 'app-nav__pill'), `${role}: every tab has the active-state pill behind its icon`);
      }
      if (role === 'student') assert.deepEqual([textOf(links[1]), textOf(links[3])], ['nav.bar.timetable', 'nav.bar.status'], 'a long menu name has a short bar label');
    }
  });

  await check('s13b mobile: the bar and the More sheet are easy to read and tap: label at least --fs-label (12px), Thai line height, every target at least 3rem, the bar never shorter than 3rem', () => {
    const label = declsOf(topRules(shell), '.app-nav__link span');
    assert.match(String(label['font-size']), /^var\(--fs-(label|xs|sm|md)\)$/, `bar label size ${label['font-size']}`);
    assert.ok(rem(label['font-size'], tokens) >= 0.75, `bar label size ${label['font-size']} is at least .75rem`);
    const lh = /^var\((--[a-z-]+)\)$/.exec(String(label['line-height']));
    assert.ok(Number(lh ? tokens[lh[1]] : label['line-height']) >= 1.35, `bar label line height ${label['line-height']}`);
    assert.ok(rem(tokens['--tabbar-h']) >= 3, `--tabbar-h ${tokens['--tabbar-h']}`);
    const short = declsOf(blockRules(shell, '@media (max-width: 959.98px) and (max-height: 26em) {'), ':root');
    assert.ok(rem(short['--tabbar-h']) >= 3, `bar on a short window ${short['--tabbar-h']}`);
    const top = topRules(shell);
    assert.ok(rem(declsOf(top, '.menu-sheet__link')['min-height']) >= 3, 'More sheet rows');
    assert.ok(rem(declsOf(top, '.menu-sheet__langs .segmented button')['min-height']) >= 3, 'language buttons in the sheet');
    assert.ok(rem(declsOf(top, '.menu-sheet__head .btn')['min-height']) >= 3, 'the sheet close button');
    assert.ok(declsOf(top, '.app-nav__link[aria-current="page"] .app-nav__pill').background, 'the open page is marked behind its icon');
    assert.equal(declsOf(top, '.app-nav__bar')['grid-auto-columns'], 'minmax(0, 1fr)');
  });

  await check('s13b mobile: phones have no footer credit under the page; the More sheet carries every other menu item, the language switch, the published legal pages, sign-out last and the credit with its years', async () => {
    const { creditYears } = require(path.join(root, 'server', 'lib', 'credit'));
    const { sheet, walk, textOf, mainKids } = await navStage(root, { ...ME.student, legal: ['privacy', 'cookies'] });
    assert.deepEqual(mainKids, [], 'nothing is added under the page');
    assert.doesNotMatch(read(root, 'public', 'js', 'core', 'nav.js'), /app-powered/);
    assert.ok(sheet, 'More opens a dialog');
    assert.equal(sheet.open, true, 'opened with showModal()');
    assert.equal(sheet.attrs['aria-labelledby'], 'menu-sheet-title');
    const nodes = walk(sheet);
    const hrefs = nodes.filter((n) => n.attrs && n.attrs.href).map((n) => n.attrs.href);
    for (const href of ['/home', '/class-timetable', '/hub', '/status']) assert.ok(!hrefs.includes(href), `${href} is on the bar, not repeated in the sheet`);
    for (const href of ['/announcements', '/academics', '/grades', '/profile']) assert.ok(hrefs.includes(href), `${href} in the sheet`);
    assert.ok(hrefs.includes('/privacy-notice') && hrefs.includes('/cookies') && !hrefs.includes('/terms'), 'only the published legal pages');
    assert.ok(nodes.some((n) => n.tag === 'langs'), 'the language switch');
    const text = textOf(sheet);
    assert.ok(text.includes(`© ${creditYears()} Scholaryx · Powered by ArkadianHaus`), 'the credit with its years');
    const body = sheet.kids[0].kids;
    const exit = body.findIndex((n) => n.attrs && /menu-sheet__exit/.test(n.attrs.class || ''));
    assert.ok(exit > 0 && body.slice(exit + 1).every((n) => /menu-sheet__credit/.test(n.attrs.class || '')), 'sign-out comes last, only the credit under it');
    assert.match(read(root, 'server', 'api', 'auth.js'), /\{ legal: await require\('\.\.\/lib\/privacy'\)\.forCtx\(ctx\)\.legalPublished\(\)/, 'the session says which legal pages are published');
  });

  await check('s13b mobile: the acknowledgement pop-up sits above the phone bottom bar, and its text is body size', () => {
    const lifted = declsOf(blockRules(shell, '@media (max-width: 719.98px) and (min-height: 30em) {'), 'html:has(.app-nav__bar) .sheet--ack');
    assert.match(String(lifted['margin-bottom']), /var\(--tabbar-h\)/);
    const text = declsOf(topRules(read(root, 'public', 'css', 'components', 'dialog.css')), '.ack__text');
    assert.equal(text['font-size'], 'var(--fs-md)');
  });

  await check('s13b mobile: the UI standard has the phone and tablet rules (bar, More sheet, public pages, reading and tapping, tables) and checklist items for them', () => {
    const doc = read(root, '..', 'docs', 'UI_STANDARD.md');
    assert.match(doc, /^## 8\. มือถือและแท็บเล็ต/m);
    for (const part of ['### 8.1', '### 8.2', '### 8.3', '### 8.4', '### 8.5', 'BAR_ORDER', '--tabbar-h', 'pointer: coarse', 'sticky']) assert.ok(doc.includes(part), part);
    const list = doc.slice(doc.indexOf('## 7.'), doc.indexOf('## 8.'));
    assert.ok((list.match(/^- \[ \] .*(360|768)/gm) || []).length >= 2, 'checklist items at phone and tablet sizes');
    for (const part of ['ข้อ 8.1', 'ข้อ 8.3', 'ข้อ 8.4', 'ข้อ 8.5']) assert.ok(list.includes(part), `the checklist points to ${part}`);
  });

  await check('s13b mobile: shared parts are readable and tappable on phones: hints and card lines at --fs-sm, buttons, fields, chips, language buttons and ticks sized for fingers, wide tables keep their first column', () => {
    const coarse = (file) => blockRules(read(root, 'public', 'css', ...file.split('/')), '@media (pointer: coarse) {');
    const narrow = (file) => blockRules(read(root, 'public', 'css', ...file.split('/')), '@media (max-width: 959.98px) {');
    assert.ok(rem(declsOf(coarse('components/button.css'), '.btn')['min-height']) >= 3, 'buttons');
    assert.ok(rem(declsOf(coarse('components/chip.css'), '.chip')['min-height']) >= 2.75, 'chips, in chip.css so a later chip rule cannot undo it');
    assert.ok(rem(declsOf(coarse('components/chip.css'), '.segmented button')['min-height']) >= 2.75, 'language buttons');
    assert.ok(rem(declsOf(coarse('components/field.css'), '.field__input')['min-height']) >= 3, 'fields');
    const tick = coarse('components/field.css').find((r) => r.selector === 'label:has(> input:is([type="checkbox"], [type="radio"]))');
    assert.ok(tick && rem(Object.fromEntries(tick.decls)['min-height']) >= 2.75, 'ticks with their label');
    assert.equal(declsOf(narrow('components/field.css'), '.field__hint')['font-size'], 'var(--fs-sm)');
    assert.equal(declsOf(narrow('components/card.css'), '.row-card__sub')['font-size'], 'var(--fs-sm)');
    assert.equal(declsOf(narrow('components/button.css'), '.btn--sm')['font-size'], 'var(--fs-sm)');
    const first = narrow('components/table.css').find((r) => r.selector === '.table-scroll > .data-table :is(th, td):first-child');
    assert.equal(first && Object.fromEntries(first.decls).position, 'sticky', 'wide tables keep their first column in view');
    assert.equal(declsOf(topRules(shell), '.topbar__title')['line-height'], 'var(--lh-tight)', 'page titles keep Thai marks apart');
  });

  const lib = (name) => require(path.join(root, 'server', 'lib', name));
  const landingPage = lib('landing-page');
  const { publicView } = lib('landing');
  const { normalizeSettings } = lib('site-pages');
  const dict = { 'landing.copyright': '© {year} {name}. All rights reserved.', 'privacy.public.link': 'Privacy notice', 'legal.terms.link': 'Terms of use', 'legal.cookies.link': 'Cookie notice', 'menu.group.legal': 'Policies and terms' };
  const options = (over = {}) => ({ view: publicView({}), branding: { appName: 'Scholaryx' }, lang: 'en', dict, origin: '', defaultLang: 'en', year: 2026, query: new URLSearchParams(), banners: {}, ...over });
  const footOf = (html) => (/<footer class="lp-foot">([\s\S]*?)<\/footer>/.exec(html) || [])[1] || '';

  await check('s13b mobile: the public footer shows one copyright line: the institution\'s own line only when it says more than the credit', () => {
    const plain = footOf(landingPage.renderLanding(options()));
    assert.doesNotMatch(plain, /lp-foot__copy/, 'no institution name: the credit alone');
    assert.match(plain, /Powered by <strong>ArkadianHaus<\/strong>/);
    const same = footOf(landingPage.renderLanding(options({ branding: { appName: 'Scholaryx', institution: { name: 'Scholaryx', nameLocal: 'Scholaryx' } } })));
    assert.doesNotMatch(same, /All rights reserved/, 'the institution is named like the app: no second line');
    const own = footOf(landingPage.renderLanding(options({ branding: { appName: 'Scholaryx', institution: { name: 'Example University' } } })));
    assert.match(own, /<p class="lp-foot__copy">© 2026 Example University\. All rights reserved\.<\/p>/);
    const written = footOf(landingPage.renderLanding(options({ view: publicView({ footer: { copyright: { en: 'Example University, all rights kept' } } }) })));
    assert.match(written, /<p class="lp-foot__copy">Example University, all rights kept<\/p>/, 'a line the institution wrote is kept');
    const site = normalizeSettings({ enabled: true });
    const bar = /<div class="st-foot__bar">([\s\S]*?)<\/footer>/.exec(landingPage.renderNews({ ...options(), site, announcements: [] }))[1];
    assert.equal((bar.match(/©/g) || []).length, 1, 'the university pages\' footer too');
  });

  await check('s13b mobile: public pages on phones: the published legal pages are linked in every footer, and the university pages\' menu holds the language switch, the highlighted button, footer links and legal links while the long footer columns are hidden (the contact details stay, menu items jump to them)', () => {
    const legal = ['/privacy-notice', '/terms'];
    const landing = footOf(landingPage.renderLanding(options({ legal })));
    assert.match(landing, /<nav class="lp-legal" aria-label="Policies and terms"><a href="\/privacy-notice">Privacy notice<\/a><a href="\/terms">Terms of use<\/a><\/nav>/);
    assert.doesNotMatch(footOf(landingPage.renderLanding(options())), /lp-legal/, 'nothing when no legal page is published');
    const site = normalizeSettings({ enabled: true, cta: { url: '/apply', label: { en: 'Apply', th: 'สมัคร' } }, footer: { email: ['edu@example.edu'], links: [{ name: { en: 'Library' }, url: 'https://lib.example.edu' }] } });
    const news = landingPage.renderNews({ ...options({ legal, langs: ['en', 'th'] }), site, announcements: [] });
    const extra = (/<li class="st-menu__extra">([\s\S]*?)<\/li>\s*<\/ul>\s*<form class="st-search"/.exec(news) || [])[1] || '';
    assert.match(extra, /class="segmented segmented--dark st-menu__lang"/, 'language');
    assert.match(extra, /href="\/privacy-notice"/, 'legal');
    assert.match(extra, /href="https:\/\/lib\.example\.edu"/, 'the footer links');
    assert.match(extra, /class="btn st-cta"/, 'the highlighted button');
    assert.match(news, /<nav class="lp-legal st-foot__legal"/, 'legal links in the footer bar too');
    assert.match(news, /id="st-foot-contact"/, 'the contact details a menu item may jump to');
    const css = read(root, 'public', 'css', 'pages', 'site-public.css');
    const phone = blockRules(css, '@media (max-width: 59.99em) {');
    assert.equal(declsOf(phone, '.st-foot__about').display, 'none', 'the footer\'s brand column is hidden on phones');
    assert.equal(declsOf(phone, 'nav.st-foot__col').display, 'none', 'the footer\'s link column is hidden on phones');
    assert.equal(declsOf(phone, '.st-menu__extra').display, 'grid');
    assert.equal(declsOf(phone, '.st-head .st-head__side').display, 'none', 'a compact header');
    assert.equal(declsOf(topRules(css), '.st-menu__extra').display, 'none', 'wide windows keep the header and footer as they are');
    const hide = css.lastIndexOf('.st-foot__about, nav.st-foot__col { display: none; }');
    assert.ok(hide > css.indexOf('.st-foot__about { display: grid;'), 'the phone rule comes after the base rule, so it wins');
  });
}

module.exports = { s13bMobileChecks };
