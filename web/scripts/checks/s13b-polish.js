// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const read = (root, ...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const exists = (root, ...parts) => fs.existsSync(path.join(root, ...parts));

const FAKE_DOM = `
globalThis.Node = class Node {};
class ClassList {
  constructor(el) { this.el = el; }
  get set() { return new Set(String(this.el.attrs.class || '').split(/\\s+/).filter(Boolean)); }
  write(s) { this.el.attrs.class = [...s].join(' '); }
  add(...c) { const s = this.set; c.forEach((x) => s.add(x)); this.write(s); }
  remove(...c) { const s = this.set; c.forEach((x) => s.delete(x)); this.write(s); }
  toggle(c, on) { const s = this.set; const want = on === undefined ? !s.has(c) : on; if (want) s.add(c); else s.delete(c); this.write(s); return want; }
  contains(c) { return this.set.has(c); }
}
class El extends Node {
  constructor(tag) { super(); this.tagName = tag.toUpperCase(); this.nodeType = 1; this.attrs = {}; this.children = []; this.parent = null; this.listeners = {}; this.dataset = {}; this.style = {}; this.classList = new ClassList(this); this.scrollHeight = 0; this.clientHeight = 0; }
  get className() { return this.attrs.class || ''; }
  set className(v) { this.attrs.class = String(v); }
  get id() { return this.attrs.id || ''; }
  get hidden() { return 'hidden' in this.attrs; }
  set hidden(v) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden; }
  get open() { return 'open' in this.attrs; }
  set open(v) { if (v) this.attrs.open = ''; else delete this.attrs.open; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  get textContent() { return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); }
  set textContent(v) { this.children = [String(v)]; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  hasAttribute(k) { return k in this.attrs; }
  append(...c) { for (const x of c) { if (x && typeof x === 'object') { if (x.parent) x.remove(); x.parent = this; } this.children.push(x); } }
  replaceChildren(...c) { this.children = []; this.append(...c); }
  after(x) { const p = this.parent; if (!p) return; if (x.parent) x.remove(); x.parent = p; p.children.splice(p.children.indexOf(this) + 1, 0, x); }
  remove() { if (this.parent) { this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; } }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  click() { (this.listeners.click || []).forEach((fn) => fn({ target: this })); }
  focus() { globalThis.focused = this; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
}
globalThis.El = El;
globalThis.document = { cookie: '', documentElement: new El('html'), body: new El('body'), createElement: (t) => new El(t), createElementNS: (n, t) => new El(t), createTextNode: (t) => String(t), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] };
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node' }, configurable: true, writable: true });
globalThis.location = { pathname: '/', origin: 'http://127.0.0.1', href: 'http://127.0.0.1/', search: '', hash: '', protocol: 'http:' };
globalThis.window = globalThis;
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
`;

function stage(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-s13b-polish-'));
  fs.cpSync(path.join(root, 'public', 'js'), path.join(dir, 'js'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'js', 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(dir, 'fake-dom.mjs'), FAKE_DOM);
  return dir;
}

function run(dir, body) {
  const file = path.join(dir, `run-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(file, `import './fake-dom.mjs';\nconst js = (p) => import(new URL('./js/' + p, import.meta.url).href);\nconst out = await (async () => {\n${body}\n})();\nconsole.log(JSON.stringify(out));\nprocess.exit(0);\n`);
  const r = spawnSync(process.execPath, [file], { encoding: 'utf8', timeout: 30000 });
  if (r.status !== 0) throw new Error(`page script run failed: ${r.stderr || r.stdout}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tagsWith = (html, attr) => [...html.matchAll(new RegExp(`<([a-z0-9]+)\\b[^>]*\\s${attr}(?:[\\s=>])[^>]*>`, 'g'))];

function legalPage(root, kind, lang) {
  const legal = require(path.join(root, 'server', 'lib', 'legal'));
  const { legalHtml } = require(path.join(root, 'server', 'lib', 'legal', 'page'));
  const doc = legal.documentOf(kind, 'demo');
  const dict = JSON.parse(read(root, 'public', 'i18n', `${lang}.json`));
  const view = read(root, 'views', 'privacy-notice.html').replace('<body class="pn-page">', `<body class="pn-page" data-legal="${kind}">`);
  const notice = { ...doc, number: 1, publishedAt: '2026-12-19T00:00:00.000Z' };
  return { doc, dict, html: legalHtml(view, { found: { notice }, lang, dict, formatDate: () => '19/12/2026', contact: false }) };
}

function viewsUsing(root, file) {
  const pagesDir = path.join(root, 'public', 'js');
  const graph = new Map();
  const depsOf = (f) => {
    if (graph.has(f)) return graph.get(f);
    graph.set(f, []);
    let src = '';
    try {
      src = fs.readFileSync(f, 'utf8');
    } catch {
      return [];
    }
    const out = [...src.matchAll(/(?:from|import\()\s*'(\.{1,2}\/[a-z0-9/_-]+\.js)'/g)].map((m) => path.resolve(path.dirname(f), m[1]));
    graph.set(f, out);
    return out;
  };
  const reaches = (start) => {
    const seen = new Set();
    const queue = [start];
    while (queue.length) {
      const f = queue.shift();
      if (seen.has(f)) continue;
      seen.add(f);
      if (f === file) return true;
      queue.push(...depsOf(f));
    }
    return false;
  };
  const out = [];
  for (const v of fs.readdirSync(path.join(root, 'views')).filter((n) => n.endsWith('.html'))) {
    const html = read(root, 'views', v);
    const page = (/\/js\/core\/lazy\.js\?page=([a-z][a-z-]*)/.exec(html) || [])[1];
    if (page && reaches(path.join(pagesDir, 'pages', `${page}.js`))) out.push(v);
  }
  return out;
}

async function s13bPolishChecks({ check, root }) {
  await check('s13b polish: the UI standard has the reveal, lazy-loading and balance section, and its thresholds are the ones the code uses', () => {
    const std = read(root, '..', 'docs', 'UI_STANDARD.md');
    assert.match(std, /^## 9\. /m, 'section 9');
    assert.match(std, /รายการยาว/);
    assert.match(std, /prefers-reduced-motion/);
    const { LONG_CHARS, MIN_SECTIONS } = require(path.join(root, 'server', 'lib', 'reveal-html'));
    assert.match(std, new RegExp(`เกิน ${LONG_CHARS} ตัวอักษร`));
    assert.match(std, new RegExp(`ตั้งแต่ ${MIN_SECTIONS} หัวข้อ`));
  });

  await check('s13b polish: the shared reveal styles clamp with line-clamp (so nothing is cut without a marker), size the toggles for fingers and switch motion off for people who ask for less', () => {
    assert.ok(exists(root, 'public', 'css', 'components', 'reveal.css'), 'reveal.css');
    const css = read(root, 'public', 'css', 'components', 'reveal.css');
    assert.match(css, /-webkit-line-clamp: 4;/);
    assert.match(css, /line-clamp: 2;/);
    const reduced = /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/.exec(css);
    assert.ok(reduced, 'a reduced-motion block');
    assert.match(reduced[1], /\.rv-sec\[open\] > \.rv-sec__body \{ animation: none; \}|animation: none;/);
    assert.match(reduced[1], /transition: none;/);
    const coarse = /@media \(pointer: coarse\) \{([\s\S]*?)\n\}/.exec(css);
    assert.ok(coarse && /min-height: 2\.75rem/.test(coarse[1]), 'toggles are 2.75rem tall on touch screens');
    assert.doesNotMatch(css, /:hover[^{]*\{[^}]*(?:transform|width|height|padding|margin|font-weight)\s*:/, 'hover only changes colour or background');
    assert.doesNotMatch(css, /max-height:\s*[0-9.]+(?:em|rem)[^}]*overflow:\s*hidden/, 'no clipping by height, which hides text with no marker');
  });

  for (const kind of ['privacy', 'terms', 'cookies']) {
    await check(`s13b polish: the ${kind} page arrives as an accordion with a table of contents and the first section open, and every heading and every word of the document is still in the HTML (Thai and English)`, () => {
      for (const lang of ['th', 'en']) {
        const { doc, html } = legalPage(root, kind, lang);
        const article = /<article class="pn-body" id="pn-body" data-ready lang="(?:en|th)">([\s\S]*?)<\/article>/.exec(html);
        assert.ok(article, `${kind} ${lang}: the article is a sectioned document`);
        const body = article[1];
        const heads = doc.blocks.filter((b) => b.kind === 'heading');
        const sections = [...body.matchAll(/<details class="rv-sec" id="(pn-sec-\d+)"( open)?><summary><h2 class="pv-notice-heading">([^<]*)<\/h2><\/summary><div class="rv-sec__body">/g)];
        assert.equal(sections.length, heads.length, `${kind} ${lang}: one section per heading`);
        assert.deepEqual(sections.map((s) => s[2] === ' open'), heads.map((_, i) => i === 0), `${kind} ${lang}: only the first section is open`);
        heads.forEach((b, i) => assert.equal(sections[i][3], esc(b.text[lang]), `${kind} ${lang}: heading ${i + 1}`));
        for (const b of doc.blocks) {
          const text = b.text[lang];
          if (!text || b.kind === 'heading') continue;
          for (const part of text.split(b.kind === 'list' ? '\n' : /\n{2,}/).map((x) => x.trim()).filter(Boolean)) assert.ok(body.includes(esc(part)), `${kind} ${lang}: "${part.slice(0, 40)}" is in the page`);
        }
        const toc = /<details class="rv-toc" id="pn-toc"><summary>[^<]+<\/summary><ol class="rv-toc__list">([\s\S]*?)<\/ol><\/details>/.exec(html);
        assert.ok(toc, `${kind} ${lang}: a table of contents`);
        const links = [...toc[1].matchAll(/<a href="#(pn-sec-\d+)">([^<]*)<\/a>/g)];
        assert.deepEqual(links.map((l) => l[1]), sections.map((s) => s[1]), `${kind} ${lang}: the contents lead to every section`);
        assert.match(html, /<button type="button" class="rv-toggle rv-all" aria-controls="pn-body" aria-expanded="false" hidden>[^<]+<\/button>/, `${kind} ${lang}: an "open all" button that the page script shows`);
        const hiddenTags = tagsWith(html.slice(html.indexOf('<main')), 'hidden').map((m) => m[0]).filter((t) => !/class="rv-toggle rv-all"/.test(t) && !/id="pn-(?:meta|message|contact)"/.test(t));
        assert.deepEqual(hiddenTags, [], `${kind} ${lang}: no part of the document is hidden in the HTML`);
        assert.doesNotMatch(html, /style="[^"]*display:\s*none/, `${kind} ${lang}: nothing is put out of sight with an inline style`);
      }
    });
  }

  await check('s13b polish: the legal page script wires the open-all button, links to a section and printing through the shared component', () => {
    const src = read(root, 'public', 'js', 'pages', 'privacy-notice.js');
    assert.match(src, /import \{ enhanceDoc \} from '\.\.\/components\/reveal\.js';/);
    assert.match(src, /enhanceDoc\(document\);\n {2}if \(\$\('#pn-body'\)\.hasAttribute\('data-ready'\)/, 'also when the server sent the document');
    const comp = read(root, 'public', 'js', 'components', 'reveal.js');
    assert.match(comp, /addEventListener\('beforeprint'/);
    assert.match(comp, /addEventListener\('hashchange'/);
    assert.match(read(root, 'views', 'privacy-notice.html'), /<link rel="stylesheet" href="\/css\/components\/reveal\.css">/);
  });

  await check('s13b polish: /news keeps the whole text of a long item in the HTML, clamps it with CSS and gives a no-script "Read more" toggle; a short item gets none', () => {
    const landingPage = require(path.join(root, 'server', 'lib', 'landing-page'));
    const { publicView } = require(path.join(root, 'server', 'lib', 'landing'));
    const dict = JSON.parse(read(root, 'public', 'i18n', 'en.json'));
    const longText = `${'The final examination timetable is now published for every faculty. '.repeat(6)}\n\nPlease check your rooms.`;
    const html = landingPage.renderNews({
      view: publicView({}), branding: { appName: 'Scholaryx' }, lang: 'en', dict, origin: '', defaultLang: 'en', year: 2026, query: new URLSearchParams(), banners: {}, site: null,
      announcements: [
        { title: { en: 'Long' }, body: { en: longText }, publishedAt: '2026-12-18T03:00:00Z' },
        { title: { en: 'Short' }, body: { en: 'See the documents page.' }, publishedAt: '2026-12-17T03:00:00Z' },
      ],
    });
    assert.ok(html.includes(`<div class="rv-clamp rv-clamp--css"><p class="rv-clamp__text lp-news__body">${esc(longText)}</p><details class="rv-more"><summary><span class="rv-more__open">Read more</span><span class="rv-more__close">Show less</span></summary></details></div>`), 'the long item, whole, with its toggle');
    assert.ok(html.includes('<p class="lp-news__body">See the documents page.</p>'), 'the short item as it was');
    assert.equal((html.match(/class="rv-more"/g) || []).length, 1);
    assert.match(html, /<link rel="stylesheet" href="\/css\/components\/reveal\.css">/);
    const plain = landingPage.renderNews({
      view: publicView({}), branding: { appName: 'Scholaryx' }, lang: 'en', dict, origin: '', defaultLang: 'en', year: 2026, query: new URLSearchParams(), banners: {}, site: null,
      announcements: [{ title: { en: 'Short' }, body: { en: 'See the documents page.' }, publishedAt: '2026-12-17T03:00:00Z' }],
    });
    assert.doesNotMatch(plain, /reveal\.css/, 'a page with nothing long does not load the reveal styles');
  });

  const dir = stage(root);
  try {
    await check('s13b polish: clampText gives a real button with aria-expanded and aria-controls, shows it only when the text overflows, and toggles the label and state', async () => {
      const out = run(dir, `const { clampText } = await js('components/reveal.js');
        const fits = clampText('short');
        const text = fits.children[0];
        text.clientHeight = 40; text.scrollHeight = 40;
        await tick(5);
        const fitsHidden = fits.children[1].hidden;
        const long = clampText('long', { lines: 2 });
        const t2 = long.children[0];
        t2.clientHeight = 40; t2.scrollHeight = 200;
        await tick(5);
        const button = long.children[1];
        const before = { hidden: button.hidden, type: button.getAttribute('type'), tag: button.tagName, expanded: button.getAttribute('aria-expanded'), controls: button.getAttribute('aria-controls') === t2.id && Boolean(t2.id), label: button.textContent, cls: long.className };
        button.click();
        const after = { expanded: button.getAttribute('aria-expanded'), label: button.textContent, open: long.classList.contains('is-open') };
        button.click();
        return { fitsHidden, before, after, back: button.getAttribute('aria-expanded') };`);
      assert.equal(out.fitsHidden, true, 'no toggle for text that fits');
      assert.deepEqual(out.before, { hidden: false, type: 'button', tag: 'BUTTON', expanded: 'false', controls: true, label: 'reveal.more', cls: 'rv-clamp is-clamped rv-clamp--2' });
      assert.deepEqual(out.after, { expanded: 'true', label: 'reveal.less', open: true });
      assert.equal(out.back, 'false');
    });

    await check('s13b polish: showMore folds a long list after ten items, never folds the rows that need attention, counts what is left on the button and moves focus to the first item it shows', async () => {
      const out = run(dir, `const { h } = await js('core/dom.js');
        const { showMore } = await js('components/reveal.js');
        const wrap = h('div', {});
        const list = h('ul', {});
        wrap.append(list);
        for (let i = 0; i < 25; i += 1) list.append(h('li', { 'data-status': i === 17 ? 'warn' : 'ok' }, 'item ' + i));
        const button = showMore(list, { keep: (li) => li.getAttribute('data-status') !== 'ok' });
        const hiddenAt = list.children.map((li, i) => (li.hidden ? i : null)).filter((i) => i !== null);
        const first = { tag: button.tagName, type: button.getAttribute('type'), label: button.textContent, placed: wrap.children.indexOf(button) === 1 };
        button.click();
        const afterOne = { hidden: list.children.filter((li) => li.hidden).length, focus: list.children.indexOf(globalThis.focused), stillThere: wrap.children.includes(button) };
        button.click();
        const afterTwo = { hidden: list.children.filter((li) => li.hidden).length, stillThere: wrap.children.includes(button) };
        const short = h('ul', {});
        for (let i = 0; i < 12; i += 1) short.append(h('li', {}, String(i)));
        return { hiddenAt, first, afterOne, afterTwo, none: showMore(short) === null && short.children.every((li) => !li.hidden) };`);
      assert.deepEqual(out.hiddenAt, [10, 11, 12, 13, 14, 15, 16, 18, 19, 20, 21, 22, 23, 24], 'ten shown, the row with a problem kept');
      assert.deepEqual(out.first, { tag: 'BUTTON', type: 'button', label: 'reveal.showMore', placed: true });
      assert.deepEqual(out.afterOne, { hidden: 4, focus: 10, stillThere: true });
      assert.deepEqual(out.afterTwo, { hidden: 0, stillThere: false });
      assert.equal(out.none, true, 'a list of twelve is not folded');
    });

    await check('s13b polish: sectionsOf makes one details per heading with the first open, keeps text before the first heading, and leaves a short document flat', async () => {
      const out = run(dir, `const { h } = await js('core/dom.js');
        const { sectionsOf } = await js('components/reveal.js');
        const nodes = [h('p', {}, 'intro')];
        for (let i = 1; i <= 5; i += 1) nodes.push(h('h3', {}, 'Head ' + i), h('p', {}, 'Body ' + i));
        const parts = sectionsOf(nodes, { open: 1 });
        const flat = [h('h3', {}, 'A'), h('p', {}, 'a'), h('h3', {}, 'B')];
        return {
          tags: parts.map((p) => p.tagName),
          open: parts.filter((p) => p.tagName === 'DETAILS').map((p) => p.open),
          firstSummary: parts[1].children[0].tagName + '>' + parts[1].children[0].children[0].tagName,
          bodies: parts.filter((p) => p.tagName === 'DETAILS').map((p) => p.children[1].textContent),
          flat: sectionsOf(flat) === flat,
        };`);
      assert.deepEqual(out.tags, ['P', 'DETAILS', 'DETAILS', 'DETAILS', 'DETAILS', 'DETAILS']);
      assert.deepEqual(out.open, [true, false, false, false, false]);
      assert.equal(out.firstSummary, 'SUMMARY>H3');
      assert.deepEqual(out.bodies, ['Body 1', 'Body 2', 'Body 3', 'Body 4', 'Body 5']);
      assert.equal(out.flat, true);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  await check('s13b polish: every page whose scripts fold, clamp or section text links the shared reveal styles', () => {
    const comp = path.join(root, 'public', 'js', 'components', 'reveal.js');
    assert.ok(fs.existsSync(comp), 'components/reveal.js');
    const users = [];
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js') && p !== comp && /\b(?:clampText|showMore)\(|fold: true|sections: true|enhanceDoc\(/.test(fs.readFileSync(p, 'utf8'))) users.push(p);
    });
    walk(path.join(root, 'public', 'js'));
    assert.ok(users.length >= 7, `files that use the component (${users.length})`);
    const missing = [];
    for (const f of users) {
      if (f.endsWith('privacy-notice-part.js')) continue;
      for (const v of viewsUsing(root, f)) if (!read(root, 'views', v).includes('<link rel="stylesheet" href="/css/components/reveal.css">')) missing.push(`${v} (${path.basename(f)})`);
    }
    for (const v of ['privacy.html', 'privacy-notice.html']) if (!read(root, 'views', v).includes('/css/components/reveal.css')) missing.push(v);
    assert.deepEqual(missing, []);
  });

  await check('s13b polish: the reveal labels exist in Thai and English and are used', () => {
    const th = JSON.parse(read(root, 'public', 'i18n', 'th.json'));
    const en = JSON.parse(read(root, 'public', 'i18n', 'en.json'));
    const used = read(root, 'public', 'js', 'components', 'reveal.js') + read(root, 'server', 'lib', 'reveal-html.js');
    for (const k of ['reveal.more', 'reveal.less', 'reveal.showMore', 'reveal.openAll', 'reveal.closeAll', 'reveal.toc']) {
      assert.ok(th[k] && en[k], k);
      assert.ok(used.includes(`'${k}'`), `${k} is used`);
    }
    assert.match(th['reveal.showMore'], /\{n\}/);
    assert.match(en['reveal.showMore'], /\{n\}/);
  });

  await check('s13b polish: the system health page folds its long job table (rows with a problem stay), and asks for the 7-day history only when that part comes near the screen, with placeholders of the right size until then', () => {
    const src = read(root, 'public', 'js', 'pages', 'system-health.js');
    assert.match(src, /showMore\(body, \{ keep: \(tr\) => tr\.dataset\.status !== 'ok', after: body\.closest\('\.table-scroll'\) \}\);/);
    assert.match(src, /h\('tr', \{ 'data-status': j\.status \}/);
    const load = /async function load\(\) \{([\s\S]*?)\n\}/.exec(src)[1];
    assert.doesNotMatch(load, /api\('\/admin\/health\/history'\)/, 'the first load does not ask for the history');
    assert.match(src, /whenNear\(\$\('#sh-sparks'\), \(\) => \{/);
    assert.match(src, /replaceChildren\(\.\.\.skeletons\(METRICS\.length, 'spark'\)\)/);
    assert.match(read(root, 'public', 'css', 'pages', 'system-health.css'), /^\.sh-sparks > \.skeleton--spark \{ height: 7\.5rem;/m);
  });

  await check('s13b polish: cards in a row are as tall as each other with their last button at the bottom, except while one shows its details; side panels next to a long column stay in view', () => {
    const status = read(root, 'public', 'css', 'pages', 'status.css');
    assert.match(status, /@media \(min-width: 960px\) \{\n {2}\.status-list:not\(:has\(\.details:not\(\[hidden\]\)\)\) \{ align-items: stretch; \}\n {2}\.status-card \{ display: flex; flex-direction: column; \}\n {2}\.status-card > button\[aria-controls\] \{ margin-top: auto; \}\n\}/);
    assert.match(read(root, 'public', 'css', 'pages', 'site-contact.css'), /\.ct-columns > \.ct-info:first-child \{ position: sticky; top: 1\.5rem; \}/);
    const teacher = read(root, 'public', 'css', 'pages', 'teacher.css');
    assert.match(teacher, /\.home__col \{ display: contents; \}/);
    assert.match(teacher, /@media \(min-width: 960px\) \{\n {2}\.home__col \{ display: grid;[^}]*align-content: start;/);
    const columns = read(root, 'views', 'teacher.html').split('<div class="home__col">').slice(1);
    assert.deepEqual(columns.map((part) => [...part.matchAll(/<section (?:id="([\w-]+)"|aria-labelledby="([\w-]+)")/g)].map((m) => m[1] || m[2])), [['tc-shortcuts', 'teaching'], ['tc-waiting-title', 'announcements']]);
    assert.match(read(root, 'public', 'css', 'pages', 'profile.css'), /@media \(min-width: 80em\) \{\n {2}\.profile \{ display: block;[^}]*columns: 2;/);
  });

  await check('s13b polish: the record folds its groups after the first two (a group with a change waiting stays open), the in-app privacy notice is sectioned, and the overview, history and home lists clamp long lines', () => {
    const view = read(root, 'public', 'js', 'components', 'record', 'view.js');
    assert.match(view, /h\('details', \{ class: 'rec-group rec-group--fold rv-sec', open: open \|\| hasWaiting \}/);
    assert.match(view, /open: sections\.length < openFirst/);
    assert.match(read(root, 'public', 'js', 'pages', 'record.js'), /renderGroups\(S\.model, S\.data, \{ own: S\.own, fold: true \}\)/);
    assert.match(read(root, 'public', 'js', 'pages', 'privacy-notice-part.js'), /noticeBody\(n, getLang\(\), \{ sections: true \}\)/);
    assert.match(read(root, 'public', 'js', 'components', 'attention-dialog.js'), /body: \[noticeBody\(n\)\]/, 'the acknowledgement pop-up still shows the whole notice');
    assert.match(read(root, 'public', 'js', 'pages', 'admin-overview.js'), /clampText\(e\.name, \{ lines: 2, className: 'fields' \}\)/);
    assert.match(read(root, 'public', 'js', 'pages', 'admin.js'), /clampText\(detail, \{ lines: 2, className: 'fields' \}\)/);
    for (const f of ['home.js', 'teacher.js']) assert.match(read(root, 'public', 'js', 'pages', f), /clampText\(pick\(a\.body\), \{ lines: 2, className: 'ann__body' \}\)/, f);
  });

  await check('s13b polish: the privacy notice inside the app breaks long words and addresses, so no line is cut at 500% zoom', () => {
    assert.match(read(root, 'public', 'css', 'pages', 'privacy.css'), /^\.pv-notice-body \{ min-width: 0; line-height: var\(--lh-body\); overflow-wrap: anywhere; \}$/m);
  });

  await check('s13b polish: every lazy image has a width and a height, so it takes its place before it loads', () => {
    const bad = [];
    const scan = (file, text) => {
      for (const m of text.matchAll(/<img\b[^>]*>/g)) if (/loading="lazy"/.test(m[0]) && !(/\swidth="/.test(m[0]) && /\sheight="/.test(m[0]))) bad.push(`${file}: ${m[0].slice(0, 80)}`);
      for (const m of text.matchAll(/h\('img', \{[^}]*\}/g)) if (/loading: 'lazy'/.test(m[0]) && !(/\bwidth:/.test(m[0]) && /\bheight:/.test(m[0]))) bad.push(`${file}: ${m[0].slice(0, 80)}`);
    };
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(?:js|html)$/.test(e.name)) scan(path.relative(root, p), fs.readFileSync(p, 'utf8'));
    });
    for (const d of ['server', 'views', path.join('public', 'js')]) walk(path.join(root, d));
    assert.deepEqual(bad, []);
  });
}

module.exports = { s13bPolishChecks };
