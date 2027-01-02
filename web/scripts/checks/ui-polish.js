// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');

function reachable(pub, start) {
  const seen = new Set();
  const queue = [path.join(pub, 'js', 'pages', `${start}.js`)];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file) || !fs.existsSync(file)) continue;
    seen.add(file);
    const src = fs.readFileSync(file, 'utf8');
    for (const [, to] of src.matchAll(/(?:from\s+|import\s*\(?\s*)['"]([^'"]+\.js)['"]/g)) queue.push(to.startsWith('/') ? path.join(pub, to) : path.resolve(path.dirname(file), to));
  }
  return new Set([...seen].map((f) => path.basename(f)));
}

async function uiPolishChecks({ check, root }) {
  const pub = path.join(root, 'public');
  const css = (...parts) => fs.readFileSync(path.join(pub, 'css', ...parts), 'utf8');
  const js = (...parts) => fs.readFileSync(path.join(pub, 'js', ...parts), 'utf8');
  const views = fs.readdirSync(path.join(root, 'views')).filter((f) => f.endsWith('.html')).map((name) => {
    const html = fs.readFileSync(path.join(root, 'views', name), 'utf8');
    const page = (/lazy\.js\?page=([a-z-]+)/.exec(html) || [])[1];
    return { name, html, uses: page ? reachable(pub, page) : new Set() };
  });

  await check('ui: every page that shows the menu, the bell or a password box loads the style of the sheet they open in', () => {
    assert.ok(views.length > 50);
    const missing = views.filter((v) => (v.html.includes('id="app-nav"') || v.uses.has('proof-form.js')) && !v.html.includes('/css/components/dialog.css')).map((v) => v.name);
    assert.deepEqual(missing, []);
    assert.match(css('components', 'dialog.css'), /\.sheet \.tf-setup \{[^}]*gap: \.875rem/);
    assert.match(css('components', 'dialog.css'), /\.sheet \.tf-actions \{[^}]*gap: \.625rem/);
  });

  await check('ui: every page that can open the import and export panel loads its style', () => {
    const missing = views.filter((v) => v.uses.has('import-panel.js') && !v.html.includes('/css/components/import-panel.css')).map((v) => v.name);
    assert.deepEqual(missing, []);
  });

  await check('ui: a wide table does not push the cards of a registry page past the edge of a phone', () => {
    for (const file of ['registry-ui.css', 'registration.css']) assert.match(css('pages', file), /^\.rg-page \{[^}]*grid-template-columns: minmax\(0, 1fr\)/m, file);
  });

  await check('ui: the list of integrity cases does not print "null" when no record waits for an update', () => {
    const src = js('pages', 'integrity.js');
    assert.match(src, /: null;\n  box\.replaceChildren\(/);
    assert.match(src, /, follow \|\| '', detail\);/);
  });

  await check('ui: a tap anywhere in a table cell that holds only a checkbox ticks it', async () => {
    const { tapCell } = await import(pathToFileURL(path.join(pub, 'js', 'core', 'tap-cells.js')).href);
    const cell = (tag, box, text = '') => ({ tagName: tag, children: box ? [box] : [], firstElementChild: box, textContent: text });
    const box = (extra = {}) => ({ tagName: 'INPUT', type: 'checkbox', disabled: false, clicks: 0, click() { this.clicks += 1; }, ...extra });
    const [a, b, off, other, words] = [box(), box(), box({ disabled: true }), box({ type: 'text' }), box()];
    for (const target of [cell('TD', a), cell('TH', b), cell('TD', off), cell('TD', other), cell('TD', words, 'CPE101'), a, cell('TD', null)]) tapCell({ target });
    assert.deepEqual([a.clicks, b.clicks, off.clicks, other.clicks, words.clicks], [1, 1, 0, 0, 0]);
    assert.match(js('core', 'boot.js'), /setUpTapCells\(\);/);
    assert.match(css('components', 'table.css'), /:has\(> input\[type="checkbox"\]:only-child\) \{ min-width: 2\.75rem; height: 2\.75rem;/);
  });

  await check('ui: a long explanation folds to one line with "Read more"; warnings, answers of people and text in a dialog stay whole', async () => {
    const src = js('core', 'help-text.js').replace(/^import .*$/gm, '').replace(/^export /gm, '');
    const seen = [];
    const make = (tag, props = {}, kids = []) => {
      const el = { tag, ...props, kids, on: {}, set: {}, classes: new Set(), hidden: false, addEventListener(type, fn) { this.on[type] = fn; }, setAttribute(k, v) { this.set[k] = v; }, append(...more) { this.kids.push(...more); } };
      el.classList = { add: (c) => el.classes.add(c), toggle: (c) => (el.classes.has(c) ? !el.classes.delete(c) : Boolean(el.classes.add(c))) };
      return el;
    };
    const changes = [];
    const lib = new Function('h', 't', 'getComputedStyle', 'MutationObserver', `${src}\nreturn { isHelp, foldHelp };`)(
      make, (k) => k, () => ({ lineHeight: '20px', fontSize: '14px', paddingTop: '0px', paddingBottom: '0px' }), class { constructor(fn) { changes.push(fn); } observe() {} });
    const p = (cls, { lines = 4, around = null, inside = null, role = false } = {}) => ({
      tagName: 'P', classList: cls.split(' '), textContent: 'x', scrollHeight: lines * 20,
      querySelector: () => inside, matches: () => role, parentElement: { closest: () => around }, getClientRects: () => [1],
      before(box) { seen.push([cls, box]); },
    });
    assert.equal(lib.isHelp(p('card__intro')), true);
    for (const el of [p('case-decision__note'), p('form-error'), p('x-hint', { around: {} }), p('x-hint', { inside: {} }), p('x-hint', { role: true })]) assert.equal(lib.isHelp(el), false);
    const root = { querySelectorAll: () => list };
    const list = [p('card__intro'), p('field__hint', { lines: 2 }), p('gd-warn')];
    assert.equal(lib.foldHelp(root), 1, 'only the long explanation folds');
    assert.equal(lib.foldHelp(root), 0, 'once');
    const [, box] = seen[0];
    const button = box.kids[1];
    assert.equal(box.kids[0], list[0], 'the paragraph itself stays in the page');
    assert.ok(list[0].id && button['aria-controls'] === list[0].id);
    button.on.click();
    assert.deepEqual([box.classes.has('is-open'), button.set['aria-expanded'], button.textContent], [true, 'true', 'reveal.less']);
    button.on.click();
    assert.deepEqual([box.classes.has('is-open'), button.set['aria-expanded']], [false, 'false']);
    changes[0]();
    assert.deepEqual([box.classes.has('is-open'), button.hidden], [true, true], 'a text that changes later is shown whole');
    assert.match(js('core', 'boot.js'), /setUpHelpText\(\);/);
    assert.doesNotMatch(css('base', 'shell.css').match(/^\.help-fold > p \{[^}]*\}/m)[0], /nowrap/, 'one line without pushing the page sideways');
  });

  await check('app: a sheet follows the finger down from its grip and closes after a long or fast pull, unless it must be answered', async () => {
    const { setUpSheetDrag, closesSheet } = await import(pathToFileURL(path.join(pub, 'js', 'core', 'app-touch.js')).href);
    assert.deepEqual([closesSheet(40, 400), closesSheet(120, 900), closesSheet(40, 40), closesSheet(10, 5)], [false, true, true, false]);
    const kept = globalThis.matchMedia;
    globalThis.matchMedia = () => ({ matches: true });
    try {
      const on = {};
      setUpSheetDrag({ addEventListener: (type, fn) => { on[type] = fn; } });
      const pull = (sheet, start, by, ms) => {
        const target = { closest: () => sheet };
        on.touchstart({ touches: [{ clientY: start }], target, timeStamp: 0 });
        on.touchmove({ touches: [{ clientY: start + by }], cancelable: true, preventDefault() { sheet.held = true; } });
        const during = sheet.style.transform;
        on.touchend({ type: 'touchend', timeStamp: ms });
        return [during || '', sheet.closed, sheet.style.transform || ''];
      };
      const sheet = (refuses = false, scrollTop = 0) => ({ scrollTop, closed: 0, style: {}, getBoundingClientRect: () => ({ top: 300 }), dispatchEvent: () => !refuses, close() { this.closed += 1; } });
      assert.deepEqual(pull(sheet(), 320, 200, 400), ['translateY(200px)', 1, '']);
      assert.deepEqual(pull(sheet(), 320, 40, 600), ['translateY(40px)', 0, '']);
      assert.deepEqual(pull(sheet(), 500, 200, 400), ['', 0, ''], 'a pull that starts in the list scrolls the list');
      assert.deepEqual(pull(sheet(false, 30), 320, 200, 400), ['', 0, '']);
      assert.deepEqual(pull(sheet(true), 320, 200, 400), ['translateY(200px)', 0, ''], 'a notice that must be read stays');
    } finally {
      globalThis.matchMedia = kept;
    }
    assert.match(js('core', 'app-shell.js'), /m\.setUpSheetDrag\(\); m\.setUpChipRows\(\);/);
  });

  await check('ui: a group of the record keeps three or more empty fields behind one line; a field with a change waiting is always shown', async () => {
    const src = fs.readFileSync(path.join(pub, 'js', 'components', 'record', 'view.js'), 'utf8').replace(/^import .*$/gm, '').replace(/^export /gm, '');
    const make = (tag, props = {}, ...kids) => ({ tag, props, kids: kids.flat(Infinity).filter((k) => k !== null && k !== undefined) });
    const { groupSection } = new Function('h', 't', 'pick', 'formatDate', 'valueText', 'otherLanguageText', 'groupTitle', 'showsRow', 'pendingFields', 'lookupsOf', `${src}\nreturn { groupSection };`)(
      make, (k, v) => (v ? `${k}:${v.n}` : k), (x) => x, String, async (f, v) => v || '', () => '', (x) => x, () => true, () => new Set(), () => ({}));
    const fields = ['a', 'b', 'c', 'd', 'e'].map((key) => ({ key, name: key }));
    const run = async (record, waiting = []) => {
      const box = await groupSection({ id: 'study', fields }, { record }, { own: true, waiting: new Set(waiting), fold: true });
      const body = box.kids[1];
      const blank = body.kids.find((k) => k.props.class === 'rec-blank');
      const list = body.kids.find((k) => k.props.class === 'rec-rows');
      return [list ? list.kids.length : 0, blank ? blank.kids[0].kids[0] : ''];
    };
    assert.deepEqual(await run({ a: 'x', b: 'y' }), [2, 'recpage.blankFields:3']);
    assert.deepEqual(await run({ a: 'x', b: 'y', c: 'z' }), [5, ''], 'two empty fields stay in the list');
    assert.deepEqual(await run({ a: 'x' }, ['b']), [2, 'recpage.blankFields:3']);
    assert.deepEqual(await run({}), [0, 'recpage.blankFields:5']);
    assert.match(fs.readFileSync(path.join(root, 'views', 'calendar-links.html'), 'utf8'), /<details name="cal-help">/);
  });

  await check('ui: a button that only filters or searches a list is a quiet one; the filled button is left for what saves or creates', () => {
    const loud = fs.readdirSync(path.join(pub, 'js', 'pages')).filter((f) => f.endsWith('.js')).flatMap((f) => js('pages', f).split('\n')
      .filter((line) => /class: 'btn btn--primary[^']*' \}, (?:icon\('search'\), h\('span', \{\}, )?t\('[a-zA-Z.]*\.(?:filter|search|searchButton|show|find)'\)/.test(line)).map((line) => `${f}: ${line.trim().slice(0, 80)}`));
    assert.deepEqual(loud, []);
  });

  await check('ui: the parts of the dashboard used now and then (break a figure down, settings) start folded under their title', () => {
    const html = fs.readFileSync(path.join(root, 'views', 'dashboard.html'), 'utf8');
    for (const id of ['db-explore', 'db-settings']) {
      const part = html.slice(html.indexOf(`id="${id}"`), html.indexOf('</section>', html.indexOf(`id="${id}"`)));
      assert.match(part, new RegExp(`<details class="fold">\\s*<summary><h2 class="db-card__title" id="${id}-title"`), id);
      assert.ok(part.indexOf('<form') > part.indexOf('<div class="fold__body">') && part.indexOf('</details>') > part.indexOf('</form>'), id);
    }
    assert.equal((html.match(/<details/g) || []).length, (html.match(/<\/details>/g) || []).length);
  });

  await check('ui: on a phone the system health page opens only what needs a look, and puts it first', () => {
    const src = js('pages', 'system-health.js');
    const needsLook = new Function(`return ${/const needsLook = (.*);/.exec(src)[1]}`)();
    assert.deepEqual([{ status: 'ok', detail: [] }, { status: 'ok', detail: ['disk_unreadable_uploads'] }, { status: 'warn', detail: [] }].map(needsLook), [false, true, true]);
    assert.match(src, /h\('details', \{ class: 'sh-card', open: needsLook\(p\) \|\| roomy\.matches \}/);
    assert.match(src, /sort\(\(a, b\) => Number\(needsLook\(b\)\) - Number\(needsLook\(a\)\)\)/);
    assert.match(src, /#sh-jobs-more'\)\.open = roomy\.matches \|\| rows\.some\(\(j\) => j\.status !== 'ok'\);/);
  });

  await check('ui: the shortcuts of the student home are at most four, and "Track status" gives way to pages that are not on the bottom bar', () => {
    const src = js('pages', 'home.js');
    const part = src.slice(src.indexOf("  hideUnless('requests'"), src.indexOf("  $('.home__summary').hidden"));
    const shown = (me, off = []) => {
      const boxes = new Map();
      const $ = (id) => {
        if (!boxes.has(id)) boxes.set(id, { id, hidden: /go-(sign|grades|assignments|fees|status)/.test(id) });
        return boxes.get(id);
      };
      const featureOn = (k) => !off.includes(k);
      const hideUnless = (k, ...els) => els.forEach((el) => { el.hidden = el.hidden || !featureOn(k); });
      new Function('$', 'me', 'featureOn', 'hideUnless', part)($, me, featureOn, hideUnless);
      return [...boxes.values()].filter((b) => /go-/.test(b.id) && !b.hidden).map((b) => b.id.slice(4)).concat($('#shortcuts').hidden ? ['(none)'] : []);
    };
    assert.deepEqual(shown({ canAskTeacher: true, grades: { own: true }, fees: { own: true } }), ['request', 'files', 'sign', 'grades']);
    assert.deepEqual(shown({ grades: { own: true }, assignments: { own: true } }), ['request', 'files', 'grades', 'assignments']);
    assert.deepEqual(shown({}), ['request', 'files', 'status']);
    assert.deepEqual(shown({ canAskTeacher: true, grades: { own: true } }, ['requests']), ['grades']);
    assert.deepEqual(shown(null, ['requests']), ['(none)']);
  });

  await check('ui: the public pages on a phone have one header row, a bottom bar with the pages that are on, and a menu sheet with its lists folded, without a script', () => {
    const lib = (name) => require(path.join(root, 'server', 'lib', name));
    const page = lib('landing-page');
    const site = lib('site-pages').normalizeSettings({ enabled: true, menu: [
      { name: { en: 'News' }, url: '/news', children: [{ name: { en: 'Jobs' }, url: '/news?category=Jobs' }] },
      { name: { en: 'Contact' }, url: '/contact', children: [{ name: { en: 'Questions' }, url: '/qa' }] },
    ] });
    const words = { 'site.subOpen': 'Open the list under {name}', 'site.menuOpen': 'Menu', 'site.home': 'Home' };
    const render = (over = {}) => page.renderNews({ view: lib('landing').publicView({}), branding: { appName: 'Scholaryx' }, lang: 'en', dict: words, origin: '', defaultLang: 'en', year: 2026, query: new URLSearchParams(), banners: {}, site, announcements: [], ...over });
    const html = render();
    const bar = /<nav class="st-tabs"[^>]*><ul class="app-nav__bar">([\s\S]*?)<\/ul><\/nav>/.exec(html)[1];
    assert.deepEqual([...bar.matchAll(/<a class="app-nav__link" href="([^"]+)"/g)].map((m) => m[1]), ['/edu/', '/news', '/programs', '/contact']);
    assert.match(bar, /href="\/news" aria-current="page"/);
    assert.match(bar, /<label class="app-nav__link" for="st-menu-toggle">/);
    const fewer = /<ul class="app-nav__bar">([\s\S]*?)<\/ul>/.exec(render({ linkLive: (u) => u !== '/programs' && u !== '/contact' }))[1];
    assert.deepEqual([...fewer.matchAll(/<a class="app-nav__link" href="([^"]+)"/g)].map((m) => m[1]), ['/edu/', '/news'], 'a page that is off has no tab');
    const subs = [...html.matchAll(/<input class="st-sub__toggle visually-hidden" type="checkbox" id="(st-sub-\d+)" aria-label="([^"]+)"( checked)?><label class="st-sub__open" for="(st-sub-\d+)">/g)];
    assert.deepEqual(subs.map((m) => [m[2], Boolean(m[3]), m[1] === m[4]]), [['Open the list under News', true, true], ['Open the list under Contact', false, true]], 'only the list of the open page starts unfolded');
    const style = css('pages', 'site-public.css');
    const phone = style.slice(style.indexOf('@media screen and (max-width: 59.99em) {'));
    assert.match(style, /^\.st-tabs, \.st-menu__scrim, \.st-menu__head, \.st-sub__toggle, \.st-sub__open \{ display: none; \}$/m, 'nothing of it on wide windows');
    assert.match(phone, /\.st-head \{ position: sticky; top: 0;/);
    assert.match(phone, /\.st-menu__item--sub > \.st-sub__toggle:checked ~ \.st-sub \{ display: grid; \}/);
    assert.match(phone, /\.site-page \{ padding-bottom: calc\(var\(--tabbar-h\)/);
    const demo = lib('demo-banner').withDemoBanner('<html><head></head><body></body></html>', { 'sitemode.banner': 'The whole notice', 'sitemode.bannerShort': 'Short' });
    assert.match(demo, /<div class="demo-banner" role="note" tabindex="0"><p class="demo-banner__text">The whole notice<\/p><p class="demo-banner__short">Short<\/p><\/div>/);
  });

  await check('ui: a notice shows its dates in words on one line, and the icon of the page it leads to', () => {
    const src = js('components', 'notifications.js');
    const cut = (name) => { const at = src.indexOf(name); return src.slice(at, src.indexOf('\n}\n', at) + 3).replace(/^export /gm, ''); };
    const dates = /export const plainDates = ([\s\S]*?\)\);)\n/.exec(src)[1];
    const plainDates = new Function('formatDate', `return ${dates}`)((iso) => `on ${iso.slice(0, 10)}`);
    const shown = (text) => plainDates(text, (iso) => (iso === '2027-01-20T12:00:00' ? '20 Jan 2027' : 'other'));
    assert.equal(shown('IV2026-000001: invoice issued, due 2027-01-20'), 'IV2026-000001: invoice issued, due 20\u00a0Jan\u00a02027');
    assert.equal(shown('Internship 2569-2: approved'), 'Internship 2569-2: approved');
    assert.equal(shown('Ref 2027-13-40 and 2027-01-20-7'), 'Ref 2027-13-40 and 2027-01-20-7');
    const iconFor = new Function('ICON', 'MENU_ITEMS', `${cut('export function iconFor')}\nreturn iconFor;`)({ status: 'clock' }, [{ href: '/fees', icon: 'coins' }, { href: '/academics#mine', icon: 'users' }]);
    assert.deepEqual([{ kind: 'status', href: '/fees' }, { kind: 'x', href: '/fees?invoice=1' }, { kind: 'x', href: '/academics' }, { kind: 'x' }].map(iconFor), ['clock', 'coins', 'users', 'bell']);
    assert.match(js('pages', 'issues-detail.js'), /icon\('chevron-left'\), h\('span', \{\}, t\('issues\.back'\)\)/);
  });

  await check('ui: the teacher home puts grade entry and advisees in place of the shortcuts the bottom bar already has; the class lists show three filters first', () => {
    const src = js('pages', 'teacher.js');
    const from = src.indexOf("  $('#go-teaching').hidden");
    const part = src.slice(from, src.indexOf("  const list = $('#tc-waiting');", from));
    const shown = (me) => {
      const boxes = { '#go-sign-docs': { hidden: false } };
      const $ = (id) => { boxes[id] = boxes[id] || { hidden: true }; return boxes[id]; };
      new Function('$', 'me', 'featureOn', part)($, me, () => true);
      return Object.keys(boxes).filter((k) => !boxes[k].hidden).sort();
    };
    assert.deepEqual(shown({ teaches: true, grades: { teaching: true }, advisors: { advising: true } }), ['#go-advisees', '#go-grade-entry']);
    assert.deepEqual(shown({ teaches: true }), ['#go-sign-docs', '#go-teaching']);
    assert.deepEqual(shown(null), ['#go-sign-docs']);
    assert.match(js('pages', 'class-lists.js'), /\.\.\.part\(\['facultyId', 'curriculumId', 'admissionYear'\]\),\n {4}h\('details', \{ class: 'fold cl-more' \}/);
  });

  await check('app: the first page and the document library are packed for a phone, and the account page folds the password form', () => {
    const look = css('base', 'app-look.css');
    assert.match(look, /\.chips:not\(\.rg-tabs\) \{ flex-wrap: nowrap; overflow-x: auto;/);
    assert.match(look, /\.quick-tile small \{ display: none; \}/);
    assert.doesNotMatch(css('pages', 'home.css'), /\.quick-tile small \{ display: none/, 'only in the app');
    const html = fs.readFileSync(path.join(root, 'views', 'profile.html'), 'utf8');
    assert.match(html, /<details class="password__more" id="password-more">[\s\S]*id="password-form"[\s\S]*<\/details>/);
    const form = js('components', 'password-form.js');
    assert.match(form, /if \(required \|\| asked\(\)\) openForm\(\);/);
    assert.match(form, /\$\('#password-more'\)\.open = true;/);
  });

  await check('ui: the arrow of a choice box keeps clear of its edge, no two buttons of the bottom bar share an icon, and the search steps are folded', () => {
    assert.match(css('base', 'tokens.css'), /--select-arrow: url\("data:image\/svg\+xml,/);
    const field = css('components', 'field.css');
    assert.match(field, /select\.field__input:not\(\[multiple\], \[size\]\),\n[^{]*\{[^}]*appearance: none;[^}]*padding-inline-end: 2\.5rem;[^}]*background-position: right \.75rem center;/);
    assert.match(field, /html\[data-app\] \.field:has\(> \.field__input:is\(\[type="date"\][^{]*\{ min-width: 0; \}/, 'a date box shrinks with its form in the app');
    for (const name of fs.readdirSync(path.join(root, 'public', 'css', 'pages'))) assert.doesNotMatch(css('pages', name), /select[^{}]*\{[^}]*appearance: auto/, name);
    assert.match(css('pages', 'site-contact.css'), /select\.ct-input \{ appearance: none;[^}]*background-image: var\(--select-arrow\)/);
    assert.match(css('components', 'table.css'), /^\.table-scroll > \.data-table td > \[class\$="-actions"\] \{ width: max-content; max-width: min\(24rem, 75vw\); \}$/m, 'the buttons of a row stay side by side');
    const nav = js('core', 'nav.js');
    const items = [...js('core', 'menus.js').matchAll(/\{ id: '([\w-]+)', href: '[^']+', icon: '([\w-]+)'/g)];
    const icons = new Map(items.map((m) => [m[1], m[2]]));
    const order = new Function(`return ${/const BAR_ORDER = (\{[\s\S]*?\n\}|\[[\s\S]*?\]);/.exec(nav)[1]}`)();
    const own = order.teacher.filter((id) => icons.has(id)).map((id) => icons.get(id));
    assert.ok(own.length >= 4);
    assert.equal(new Set(own).size, own.length, `teacher: ${own}`);
    const html = fs.readFileSync(path.join(root, 'views', 'teaching-timetables.html'), 'utf8');
    assert.match(html, /<details class="fold tt-intro">\s*<summary data-i18n="teachtime\.howTitle"><\/summary>\s*<ol class="tt-howto">/);
  });

  await check('ui: links that stand alone are tall enough for a finger', () => {
    assert.match(js('pages', 'inbox.js'), /h\('a', \{ class: 'btn btn--outline btn--sm', href: c\.href \}/);
    assert.match(css('components', 'case-timeline.css'), /\.case-history summary \{[^}]*min-height: 2\.75rem/);
    assert.match(css('pages', 'site-public.css'), /^\.st-crumbs a \{[^}]*min-height: 2\.75rem/m);
    assert.match(css('base', 'shell.css'), /^\.notices \{[^}]*gap: var\(--sp-2\)/m);
  });
}

module.exports = { uiPolishChecks };
