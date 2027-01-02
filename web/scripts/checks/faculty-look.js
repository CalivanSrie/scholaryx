// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { testPort } = require('../lib/ports');
const { showCheck } = require('../lib/show-site');
const { makeWebp } = require('../lib/test-files');
const { startServer, send } = require('./fuzz-server');

const PICTURE = `${'a'.repeat(20)}.webp`;
const BAD = '<img src=x onerror=alert(1)><script>alert(2)</script>"\'&';
const two = (s) => ({ th: `ไทย${s}`, en: `Eng ${s}` });

const samples = (picture = PICTURE, word = (s) => two(s)) => [
  { type: 'stats', title: word('stats'), stats: [{ value: '1,240', label: word('label') }] },
  { type: 'cards', title: word('cards'), cards: [{ title: word('card'), text: word('text'), tag: word('tag'), image: picture, alt: word('cardalt') }, { title: word('plain') }] },
  { type: 'people', title: word('people'), people: [{ name: word('name'), role: word('role'), note: word('note'), image: picture }, { name: { th: 'ผศ.ดร.เอมอร ใจดี', en: 'Asst. Prof. Dr. Emon Jaidee' } }] },
  { type: 'table', title: word('table'), head: { th: [word('head').th, 'ข'], en: [word('head').en, 'B'] }, rows: { th: [[word('cell').th, '3'], ['', 'ว่าง']], en: [[word('cell').en, '3']] } },
  { type: 'faq', title: word('faq'), items: [{ question: word('question'), answer: word('answer') }] },
  { type: 'quote', quote: word('quote'), name: word('speaker'), role: word('post'), image: picture, alt: word('face') },
  { type: 'gallery', title: word('gallery'), pictures: [{ image: picture, caption: word('caption') }] },
];

function kit(root) {
  const at = (p) => require(path.join(root, 'server', 'lib', p));
  const page = at('landing-page');
  const dict = page.createDictionaries(path.join(root, 'public'));
  const { publicView } = at('landing');
  const render = (faculty, { lang = 'en', pageId = null } = {}) => page.renderFacultySite({
    site: { folder: 'edu', enabled: true, menu: [], footer: {}, slides: [] }, faculty, page: pageId ? faculty.pages.find((p) => p.id === pageId) : null,
    view: publicView({}), branding: {}, lang, dict: dict(lang), origin: 'http://test', defaultLang: 'en', langs: ['en', 'th'], year: '2026',
  });
  return { blocks: at('blocks'), sites: at('faculty-sites'), html: at('rich-block-html'), branding: at('branding'), render };
}

const siteOf = (sites, over) => sites.normalizeFacultySite({ code: 'eng', faculty: { th: 'คณะ', en: 'Faculty' }, published: true, blocks: samples(), ...over });
const mainOf = (html) => html.slice(html.indexOf('<main>'), html.indexOf('</main>'));

async function unitChecks({ check, root }) {
  const { blocks: B, sites, html: rich, branding, render } = kit(root);

  await check('faculty look: every new block keeps only its own fields, in both languages, cut at its limits; typed markup is kept and escaped when drawn, and a list that is too long is refused', () => {
    const kept = B.normalizeBlocks(samples());
    assert.deepEqual(kept.map((b) => b.type), B.RICH_TYPES);
    assert.deepEqual(kept[0].stats, [{ value: '1,240', label: two('label') }]);
    assert.deepEqual(kept[1].cards[0], { title: two('card'), text: two('text'), tag: two('tag'), image: PICTURE, alt: two('cardalt') });
    assert.equal('alt' in kept[1].cards[1], false);
    assert.deepEqual(kept[3].rows, { th: [['ไทยcell', '3'], ['', 'ว่าง']], en: [['Eng cell', '3']] });
    assert.deepEqual(B.normalizeBlocks(kept), kept, 'saved again, nothing changes');

    const bad = B.normalizeBlocks(samples('../secret.webp', () => ({ th: BAD, en: BAD })).map((b) => ({ ...b, evil: BAD })));
    assert.equal(bad.length, 7);
    assert.doesNotMatch(JSON.stringify(bad), /evil|secret/);
    assert.doesNotMatch(mainOf(render(siteOf(sites, { blocks: bad }))), /<script|onerror=alert\(1\)>|<img src=x/, 'what is kept is escaped when drawn');
    assert.equal(B.normalizeBlocks(samples(), () => false)[1].cards[0].image, '', 'only a file of this site');

    const long = 'ก'.repeat(5000);
    const cut = B.normalizeBlocks(samples(PICTURE, () => ({ th: long, en: long })));
    assert.equal(cut[0].stats[0].label.th.length, 80);
    assert.deepEqual(['title', 'text', 'tag', 'alt'].map((k) => cut[1].cards[0][k].th.length), [120, 400, 40, 200]);
    assert.deepEqual(['name', 'role', 'note'].map((k) => cut[2].people[0][k].th.length), [120, 120, 200]);
    assert.equal(cut[3].rows.en[0][0].length, 120);
    assert.deepEqual(['question', 'answer'].map((k) => cut[4].items[0][k].en.length), [200, 800]);
    assert.equal(cut[5].quote.th.length, 400);
    assert.equal(cut[6].pictures[0].caption.th.length, 200);
    assert.equal(B.normalizeBlocks([{ type: 'stats', stats: [{ value: '1234567890123456', label: 'x' }] }])[0].stats[0].value.length, 12);

    for (const { list, max } of Object.values(B.ITEM_BLOCKS)) {
      const type = Object.keys(B.ITEM_BLOCKS).find((k) => B.ITEM_BLOCKS[k].list === list);
      const many = (n) => [{ type, [list]: Array.from({ length: n }, () => ({ value: '1', title: 'a', name: 'a', question: 'a', caption: 'a' })) }];
      assert.deepEqual(B.blockErrors(many(max)), {}, type);
      assert.deepEqual(B.blockErrors(many(max + 1)), { 'blocks.0': 'too_many' }, type);
      assert.equal(B.normalizeBlocks(many(max + 1))[0][list].length, max, type);
    }
    const table = (columns, rows) => [{ type: 'table', head: { en: Array(columns).fill('h') }, rows: { en: Array.from({ length: rows }, () => Array(columns).fill('c')) } }];
    assert.deepEqual(B.blockErrors(table(6, 30)), {});
    assert.deepEqual(B.blockErrors(table(7, 1)), { 'blocks.0': 'too_many' });
    assert.deepEqual(B.blockErrors(table(2, 31)), { 'blocks.0': 'too_many' });
    assert.deepEqual(B.blockErrors([{ type: 'table', text: { en: Array(32).fill('a | b').join('\n') } }]), { 'blocks.0': 'too_many' });
    for (const odd of [null, 7, 'x', [], {}, [null, 7, 'x', []], [[['x']]]]) {
      const block = Object.fromEntries(['title', 'stats', 'cards', 'people', 'items', 'pictures', 'head', 'rows', 'text', 'quote', 'name', 'role', 'image', 'alt'].map((k) => [k, odd]));
      for (const type of B.RICH_TYPES) {
        B.blockErrors([{ type, ...block }]);
        const [b] = B.normalizeBlocks([{ type, ...block }]);
        assert.deepEqual(B.normalizeBlocks([b]), [b], `${type} from ${JSON.stringify(odd)}`);
      }
    }
  });

  await check('faculty look: a table typed as lines comes back the same, with empty cells, uneven rows and no column names', () => {
    for (const text of ['Code | Subject | Credits\nA1 | One | 3\nA2 |  | 3', '|\nA | 1', 'Only\nOne', '']) {
      const parts = B.tableFromText(text);
      assert.deepEqual(B.tableFromText(B.tableToText(parts)), parts, JSON.stringify(text));
    }
    assert.deepEqual(B.tableFromText('A | B | C\n1\n\n | 2'), { head: ['A', 'B', 'C'], rows: [['1', '', ''], ['', '2', '']] });
    assert.deepEqual(B.tableFromText('|\nA | 1'), { head: [], rows: [['A', '1']] });
    const [b] = B.normalizeBlocks([{ type: 'table', head: { en: ['a|b'] }, rows: { en: [['c | d'], [3]] } }]);
    assert.deepEqual([b.head.en, b.rows.en], [['a / b'], [['c / d'], ['3']]]);
  });

  await check('faculty look: the words of every new block are found, a translation reaches each of them, and a missing language shows the other', () => {
    const kept = B.normalizeBlocks(samples());
    for (const lang of ['th', 'en']) {
      const text = B.blocksText(kept, lang);
      for (const w of ['stats', 'label', 'card', 'text', 'tag', 'name', 'role', 'note', 'head', 'cell', 'question', 'answer', 'quote', 'speaker', 'post', 'caption']) assert.ok(text.includes(two(w)[lang]), `${w} in ${lang}`);
      assert.ok(text.includes('1,240'));
    }
    const thai = JSON.parse(JSON.stringify(samples(PICTURE, (s) => ({ th: `ไทย${s}`, en: '' }))));
    const html = mainOf(render(siteOf(sites, { blocks: thai })));
    for (const w of ['stats', 'label', 'card', 'question', 'quote', 'caption']) assert.ok(html.includes(`ไทย${w}`), w);
    assert.match(html, /<section class="bk bk--wide bk--cards"[^>]* lang="th">/);
  });

  await check('faculty look: a translation is written into the card, person, question, picture or table it was made for', async () => {
    require(path.join(root, 'server', 'lib', 'translate', 'sources.js'));
    const translate = require(path.join(root, 'server', 'lib', 'translate'));
    const thai = samples(PICTURE, (s) => ({ th: `ไทย${s}`, en: '' }));
    thai[3].head.en = [];
    thai[3].rows.en = [];
    let site = siteOf(sites, { blocks: thai });
    const ctx = { facultySites: { list: () => [site], get: () => site, save: (s) => { site = sites.normalizeFacultySite(s); } } };
    const source = translate.source(ctx, 'facultySites');
    const fields = (await translate.items(ctx, source))[0].fields.filter((f) => f.value.th && !f.value.en);
    assert.ok(fields.length > 20, `${fields.length} texts to translate`);
    for (const f of fields.filter((x) => !/\.table$/.test(x.path))) assert.equal(await source.save(ctx, 'eng', f.path, 'en', `EN ${f.value.th.slice(3)}`), true, f.path);
    const table = fields.find((f) => /\.table$/.test(f.path));
    assert.equal(await source.save(ctx, 'eng', table.path, 'en', 'H | B\nC | 3\n | empty'), true);
    const at = Object.fromEntries(site.blocks.map((b) => [b.type, b]));
    assert.equal(at.cards.cards[0].title.en, 'EN card');
    assert.equal(at.cards.cards[1].title.en, 'EN plain');
    assert.equal(at.people.people[0].note.en, 'EN note');
    assert.equal(at.faq.items[0].answer.en, 'EN answer');
    assert.equal(at.gallery.pictures[0].caption.en, 'EN caption');
    assert.equal(at.quote.name.en, 'EN speaker');
    assert.deepEqual([at.table.head.en, at.table.rows.en], [['H', 'B'], [['C', '3'], ['', 'empty']]]);
  });

  await check('faculty look: every new block is drawn in both languages with nothing but escaped text, sized lazy pictures, table headings and questions that open without a script', () => {
    const site = siteOf(sites, { look: { theme: 'indigo', pattern: 'circuit' }, aiPictures: true });
    for (const lang of ['th', 'en']) {
      const all = render(site, { lang });
      const html = mainOf(all);
      for (const w of ['stats', 'label', 'card', 'tag', 'name', 'role', 'note', 'head', 'cell', 'question', 'answer', 'quote', 'speaker', 'caption']) assert.ok(html.includes(`>${two(w)[lang]}<`), `${w} in ${lang}`);
      assert.match(html, /<dl class="bk-stats[^"]*"><div class="bk-stat"><dt>[^<]+<\/dt><dd>1,240<\/dd>/);
      assert.match(html, /<details class="bk-faq__item"><summary>/);
      assert.match(html, /<div class="bk-table bk-table--2" role="group" tabindex="0" aria-labelledby="bk-4-title"><table><thead><tr><th scope="col">/);
      assert.match(html, /<tbody><tr><th scope="row">/);
      assert.match(html, /<blockquote><p>[^<]+<\/p><\/blockquote><figcaption>/);
      assert.ok(html.includes(lang === 'th' ? '>อจ<' : '>EJ<'), 'initials without titles');
      const images = html.match(/<img [^>]*>/g);
      assert.ok(images.length >= 4);
      for (const img of images) assert.match(img, /alt="[^"]*" width="\d+" height="\d+" loading="lazy"/);
      assert.ok(html.includes(`alt="${two('cardalt')[lang]}"`));
      assert.ok(all.includes(lang === 'th' ? 'ภาพในเว็บนี้สร้างด้วย AI บุคคลในภาพไม่มีตัวตนจริง' : 'Pictures on this site were made with AI. The people in them are not real.'));
      assert.doesNotMatch(all, /<[a-z][^>]* style=|<style/i);
      assert.doesNotMatch(all.replace(/<script type="application\/ld\+json">/g, ''), /<script/i);
    }
    const raw = samples(PICTURE, () => ({ th: BAD, en: BAD }));
    const forced = { ...site, blocks: raw.map((b) => ({ alt: { th: BAD, en: BAD }, title: { th: BAD, en: BAD }, ...b })) };
    forced.blocks[0].stats[0].value = BAD;
    const html = mainOf(render(forced));
    assert.doesNotMatch(html, /<script|onerror=alert\(1\)>|<img src=x/, 'escaped again when drawn');
    assert.equal(rich.initialsOf('นางสาวแก้ว ใจงาม'), 'กจ');
    assert.equal(rich.initialsOf(''), '');
  });

  await check('faculty look: only a listed theme and pattern are kept, a form that does not send them keeps the saved ones, and each theme has its banner and its own files', () => {
    const look = (v) => sites.normalizeFacultySite({ code: 'eng', look: v }).look;
    assert.deepEqual(look({ theme: 'maroon', pattern: 'gears', css: 'x' }), { theme: 'maroon', pattern: 'gears' });
    assert.deepEqual(look({ theme: 'maroon', pattern: 'x" onload="' }), { theme: 'maroon', pattern: '' });
    for (const v of [undefined, null, 'maroon', [], {}, { theme: 'MAROON' }, { theme: 'black', pattern: 'gears' }, { theme: ['maroon'] }, { theme: 'constructor' }]) assert.equal(look(v), undefined, JSON.stringify(v));
    assert.equal(sites.normalizeFacultySite({ code: 'eng', aiPictures: 'yes' }).aiPictures, undefined);

    const current = siteOf(sites, { look: { theme: 'gold', pattern: 'leaves' }, aiPictures: true });
    const save = (over) => sites.validateFacultySite({ ...over }, current, () => true).value;
    assert.deepEqual([save({}).look, save({}).aiPictures], [current.look, true]);
    assert.deepEqual([save({ look: null }).look, save({ aiPictures: false }).aiPictures], [undefined, undefined]);

    const css = fs.readFileSync(path.join(root, 'public', 'css', 'pages', 'faculty-look.css'), 'utf8');
    const layouts = new Set();
    for (const theme of sites.THEMES) {
      const html = render(siteOf(sites, { cover: PICTURE, look: { theme, pattern: 'books' } }));
      assert.ok(html.includes(`<body class="landing-page site-page fc-page fl fl--${theme} fl-p--books"`), theme);
      layouts.add(/fl-hero--(split|panel|strip)/.exec(html)[1]);
      assert.ok(css.includes(`.fl--${theme} {`), theme);
    }
    assert.equal(layouts.size, 3);
    for (const pattern of sites.PATTERNS) {
      assert.ok(css.includes(`.fl-p--${pattern} { --fl-pattern: url("/assets/patterns/${pattern}.svg"); }`), pattern);
      assert.doesNotMatch(fs.readFileSync(path.join(root, 'public', 'assets', 'patterns', `${pattern}.svg`), 'utf8'), /<script|href|<image|<!--/i);
    }
    for (const lang of ['en', 'th']) {
      const dict = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'));
      for (const key of [...sites.THEMES.map((k) => `faculty.theme.${k}`), ...sites.PATTERNS.map((k) => `faculty.pattern.${k}`), ...B.TYPES.map((k) => `blocks.type.${k}`), ...Object.keys(B.ITEM_BLOCKS).flatMap((k) => [`blocks.item.${k}`, `blocks.itemAdd.${k}`])]) assert.ok(dict[key], `${lang} ${key}`);
    }
  });

  await check('faculty look: a site without a look or new blocks is drawn as before, and the new style files are loaded only where they are used', () => {
    const old = [{ type: 'text', title: two('t'), body: { th: ['ก'], en: ['a'] }, image: PICTURE, side: 'left' }, { type: 'image', title: two('i'), image: PICTURE, caption: two('c') }];
    const site = siteOf(sites, { blocks: old, cover: PICTURE, pages: [{ id: 1, title: two('p'), blocks: samples() }] });
    assert.equal('look' in site || 'aiPictures' in site || site.blocks.some((b) => 'alt' in b), false, 'the saved file keeps its shape');
    const html = render(site);
    assert.match(html, /<body class="landing-page site-page fc-page">/);
    assert.match(html, /<div class="fc-hero">\n {6}<img class="fc-hero__img" src="\/media\/eng\/a{20}\.webp" alt="" width="1920" height="600" fetchpriority="high" decoding="async">\n {6}<div class="st-wrap fc-hero__inner">/);
    assert.ok(html.includes(`<figure class="bk__media"><img src="/media/eng/${PICTURE}" alt="" width="960" height="720" loading="lazy" decoding="async"></figure>`));
    assert.doesNotMatch(html, /site-blocks\.css|faculty-look\.css|fl-hero|made with AI/);
    const other = render(site, { pageId: '1' });
    assert.match(other, /site-blocks\.css/);
    assert.doesNotMatch(other, /faculty-look\.css/);
  });

  await check('faculty look: every colour pair of the nine themes reads at 4.5:1 or better, with the pattern behind the words', () => {
    const css = fs.readFileSync(path.join(root, 'public', 'css', 'pages', 'faculty-look.css'), 'utf8');
    const tokens = fs.readFileSync(path.join(root, 'public', 'css', 'base', 'tokens.css'), 'utf8');
    const token = (name) => new RegExp(`--c-${name}: (#[0-9A-F]{6})`, 'i').exec(tokens)[1];
    const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const blend = (over, under, share) => `#${rgb(under).map((c, i) => Math.round(c + (rgb(over)[i] - c) * share).toString(16).padStart(2, '0')).join('')}`;
    const faint = Number(/\.fl :is\(\.fl-hero, \.st-posthead\)::before \{[^}]*opacity: ([.\d]+);/.exec(css)[1]);
    const low = [];
    for (const theme of sites.THEMES) {
      const rule = new RegExp(`\\.fl--${theme} \\{([^}]*)\\}`).exec(css)[1];
      const v = Object.fromEntries([...rule.matchAll(/--fl-([a-z0-9-]+): (#[0-9A-F]{6})/gi)].map((m) => [m[1], m[2]]));
      const pairs = [];
      const pair = (text, ...grounds) => grounds.forEach((g) => pairs.push([text, g]));
      for (const bg of [v.hero, v['hero-2']]) {
        pair(v['hero-on'], bg, blend(v['hero-on'], bg, faint));
        pair(v['hero-on-2'], bg, blend(v['hero-on'], bg, faint));
      }
      for (const bg of [v.band, v['band-2'], v.ink]) {
        pair(/^\.fl \{[^}]*--c-on-dark-2: (#[0-9A-F]{6});/im.exec(css)[1], bg, blend('#FFFFFF', bg, faint));
        pair('#FFFFFF', bg, blend('#FFFFFF', bg, faint));
      }
      pair('#FFFFFF', v.btn, v.head);
      for (const text of [v.ink, v.accent, token('text'), token('text-2'), token('text-3')]) pair(text, '#FFFFFF', v.page, v.soft);
      for (const [text, ground] of pairs) {
        const ratio = branding.contrast(text, ground);
        if (!(ratio >= 4.5)) low.push(`${theme}: ${text} on ${ground} is ${ratio.toFixed(2)}`);
      }
    }
    assert.deepEqual(low, []);
  });

  await showCheck(root, check)('faculty look: the demo fills in dates, pictures with their descriptions and contact details, and stops when a picture is missing or a text does not fit', () => {
    const { richSite, assertNothingLost } = require('../demo-website');
    const { common, units } = JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'fixtures', 'site', 'units.json'), 'utf8'));
    const unit = units.find((u) => u.code === 'eng');
    const now = Date.parse('2026-12-25T05:00:00Z');
    const day = { th: 'ถึง {+7}', en: 'until {+7}' };
    const content = (picture) => ({
      code: 'eng', name: unit.name, tagline: day, look: { theme: 'maroon', pattern: 'gears' }, aiPictures: true, phoneExt: '100', cover: 'library',
      blocks: [
        { type: 'cards', title: day, cards: [{ title: day, text: day, tag: { th: '{-3}', en: '{-3}' }, picture }] },
        { type: 'faq', title: day, items: [{ question: day, answer: day }] },
        { type: 'table', title: day, head: { th: ['ก'], en: ['A'] }, rows: { th: [['{sat:+7}']], en: [['{sat:+7}']] } },
        { type: 'list', title: day, groups: { th: [{ title: 'ก', note: '{+1}', items: ['{+2}'] }], en: [{ title: 'A', note: '{+1}', items: ['{+2}'] }] }, picture: '' },
        { type: 'contact', title: { th: 'ติดต่อ', en: 'Contact' } },
      ],
      pages: [{ title: { th: 'หน้า', en: 'Page' }, blocks: [{ type: 'gallery', title: day, pictures: [{ picture, caption: day }] }] }],
    });
    const files = [];
    const build = (picture) => richSite(unit, common, now, (name) => { files.push(name); return PICTURE; }, content(picture));
    const save = (site) => sites.validateFacultySite(site, { code: 'eng', kind: 'faculty', faculty: unit.name, pages: [], lastPage: 0 }, () => true);
    const made = build('robot');
    const { value, errors } = save(made);
    assert.deepEqual(errors, {});
    assertNothingLost('eng', made, value);
    assert.doesNotMatch(JSON.stringify(value), /\{(\w+:)?[+-]?\w+\}/);
    assert.deepEqual(value.blocks[0].cards[0].tag, { th: '22 ธันวาคม 2569', en: '22 December 2026' });
    assert.match(value.blocks[2].rows.en[0][0], /^2 January 2027$/, 'the Saturday on or after seven days');
    assert.deepEqual([value.blocks[4].phone.includes('100'), value.blocks[4].email, value.blocks[4].address.th.length > 0], [true, ['eng@example.edu'], true]);
    assert.ok(files.includes('robot') && files.includes('library'));
    assert.equal(value.blocks[0].cards[0].image, PICTURE);

    const draft = process.env.SCX_SITE_DRAFT;
    try {
      delete process.env.SCX_SITE_DRAFT;
      assert.throws(() => build('eng-not-made-yet'), /eng-not-made-yet/);
      assert.throws(() => build('../../../package'), /not in fixtures/);
      process.env.SCX_SITE_DRAFT = '1';
      assert.equal(save(build('eng-not-made-yet')).value.blocks[0].cards[0].image, '');
    } finally {
      if (draft === undefined) delete process.env.SCX_SITE_DRAFT;
      else process.env.SCX_SITE_DRAFT = draft;
    }
    const long = build('');
    long.blocks[0].cards[0].text = { th: 'ก'.repeat(401), en: 'a' };
    assert.throws(() => assertNothingLost('eng', long, save(long).value), /over a limit/);
    const open = build('');
    open.blocks[1].items[0].answer = { th: 'วันที่ {mun:+1}', en: 'x' };
    assert.throws(() => assertNothingLost('eng', open, save(open).value), /not filled in/);
  });
}

const EDITOR = `
class El {
  constructor(tag) { this.tag = tag; this.attrs = {}; this.children = []; this.heard = {}; this.dataset = {}; this.className = ''; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  append(...c) { this.children.push(...c.flat()); }
  replaceChildren(...c) { this.children = []; this.append(...c); }
  addEventListener(k, f) { (this.heard[k] ||= []).push(f); }
  hasAttribute(k) { return k in this.attrs; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  get lastElementChild() { return this.children.at(-1) || null; }
  focus() {}
}
globalThis.Node = El;
globalThis.document = { cookie: '', documentElement: new El('html'), body: new El('body'), createElement: (t) => new El(t), createElementNS: (n, t) => new El(t), createTextNode: (t) => String(t), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] };
globalThis.location = { pathname: '/site', origin: 'http://127.0.0.1', href: 'http://127.0.0.1/site', search: '', hash: '', protocol: 'http:' };
globalThis.window = globalThis;
const { createBlockEditor, BLOCK_TYPES } = await import(new URL('./js/components/block-editor.js', import.meta.url).href);
const { readFileSync } = await import('node:fs');
const blocks = JSON.parse(readFileSync(new URL('./blocks.json', import.meta.url), 'utf8'));
const root = new El('div');
const editor = createBlockEditor(root, { upload: async () => null });
const all = (el) => [el, ...el.children.filter((c) => c instanceof El).flatMap(all)];
const press = (cls, n = 0) => { const el = all(root).filter((e) => e.className.includes(cls))[n]; for (const f of el.heard.click || []) f({}); };
editor.set(blocks);
const plain = editor.get();
const kept = editor.get({ urls: true });
editor.set(kept);
const again = editor.get();
const pictures = JSON.stringify(editor.get({ urls: true })).match(/"imageUrl":"\\/media/g).length;
editor.set([{ type: 'stats', stats: [{ value: '1', label: { th: 'ก' } }] }]);
press('bk-ed__item-add');
all(root).filter((e) => e.className === 'field__input').at(-2).heard.input[0]({ target: { value: 'New' } });
const added = editor.get();
console.log(JSON.stringify({ BLOCK_TYPES, plain, again, pictures, added }));
process.exit(0);
`;

function inEditor(root, blocks) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-editor-'));
  try {
    fs.cpSync(path.join(root, 'public', 'js'), path.join(dir, 'js'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'js', 'package.json'), '{"type":"module"}');
    fs.writeFileSync(path.join(dir, 'blocks.json'), JSON.stringify(blocks));
    fs.writeFileSync(path.join(dir, 'try.mjs'), EDITOR);
    const r = spawnSync(process.execPath, [path.join(dir, 'try.mjs')], { encoding: 'utf8', timeout: 30000 });
    if (r.status !== 0) throw new Error(`the editor did not open: ${r.stderr || r.stdout}`);
    return JSON.parse(r.stdout.trim().split('\n').pop());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function editorChecks({ check, root }) {
  const { blocks: B } = kit(root);
  await check('faculty look: the block editor offers every type, gives every block back unchanged, also after switching between pages, and adds an item', () => {
    const contact = { type: 'contact', title: two('contact'), address: { th: ['ที่อยู่', 'สอง'], en: ['Address'] }, phone: '02', email: ['a@example.edu', 'b@example.edu'], website: 'https://example.com/' };
    const list = { type: 'list', title: two('list'), groups: { th: [{ title: 'ก', note: 'ข', items: ['ค'] }], en: [] }, image: PICTURE, alt: two('alt'), side: 'left' };
    const text = { type: 'text', title: two('text'), body: { th: ['ก\nข', 'ค'], en: ['a'] }, image: PICTURE, alt: two('alt'), side: 'left' };
    const saved = B.normalizeBlocks([...samples(), contact, list, text, { type: 'cards', cards: [{ title: two('linked'), link: '/edu/eng/' }] }]);
    const { BLOCK_TYPES, plain, again, pictures, added } = inEditor(root, B.blocksForEditor(saved, (f) => (f ? `/media/eng/${f}` : '')));
    assert.deepEqual([...BLOCK_TYPES].sort(), [...B.TYPES].sort());
    assert.deepEqual(B.normalizeBlocks(plain), saved);
    assert.deepEqual(B.normalizeBlocks(again), saved, 'after another page was opened and this one came back');
    assert.doesNotMatch(JSON.stringify(plain), /imageUrl|emailText|"rows"/);
    assert.equal(pictures, 6, 'the pictures are still shown');
    assert.deepEqual(B.normalizeBlocks(added)[0].stats, [{ value: '1', label: { th: 'ก', en: '' } }, { value: '', label: { th: '', en: 'New' } }]);
  });
}

async function serverChecks({ check, root }) {
  const { createFacultySites } = require(path.join(root, 'server', 'lib', 'faculty-sites'));
  const server = await startServer({ root, port: await testPort(undefined) });
  try {
    const origin = `http://127.0.0.1:${server.port}`;
    let cookie = '';
    const call = async (method, url, body) => {
      const r = await send(server.port, { method, path: url, body, headers: { Origin: origin, Cookie: cookie, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, timeout: 20000 });
      const set = r.headers && r.headers['set-cookie'];
      if (set) cookie = [cookie, ...set.map((c) => c.split(';')[0])].filter(Boolean).join('; ');
      return r;
    };
    assert.equal((await call('POST', '/api/auth/login', { identifier: 'admin', password: 'scholaryx-admin' })).status, 200);

    await check('faculty look: a site with new blocks, a theme and a long text is saved whole, its pictures stay and are served, and a picture no block shows is removed', async () => {
      await call('POST', '/api/site/faculties', { code: 'lookeng', faculty: { th: 'คณะทดลอง', en: 'Trial Faculty' } });
      const folder = createFacultySites(server.dirs.site);
      const pictures = await Promise.all([40, 44, 48, 52].map((width) => makeWebp(width, 30)));
      const files = pictures.map((bytes) => folder.saveMedia('lookeng', bytes, 'webp').file);
      const blocks = samples(files[0]);
      blocks[2].people[0].image = files[1];
      blocks[5].image = files[2];
      blocks[6].pictures[0].image = files[3];
      const words = { type: 'text', title: two('long'), body: { th: Array(9).fill('ก'.repeat(3000)), en: ['a'] } };
      const body = { published: true, look: { theme: 'teal', pattern: 'pulse' }, aiPictures: true, blocks, pages: [{ title: two('page'), blocks: [words] }] };
      assert.ok(Buffer.byteLength(JSON.stringify(body)) > 64 * 1024);
      const saved = await call('POST', '/api/site/faculties/lookeng', body);
      assert.equal(saved.status, 200, saved.text.slice(0, 300));
      assert.equal(saved.data.site.pages[0].blocks[0].body.th.length, 9);
      assert.deepEqual(saved.data.looks.themes.length, 9);
      const shown = await call('GET', '/edu/lookeng/?lang=en');
      assert.equal(shown.status, 200);
      assert.match(shown.text, /fl--teal fl-p--pulse/);
      for (const f of files) {
        assert.ok(shown.text.includes(`/media/lookeng/${f}`), f);
        assert.equal((await call('GET', `/media/lookeng/${f}`)).status, 200);
      }
      assert.equal((await call('GET', '/assets/patterns/pulse.svg')).status, 200);
      const { site } = (await call('GET', '/api/site/faculties/lookeng')).data;
      const again = await call('POST', '/api/site/faculties/lookeng', site);
      const plain = (s) => ({ ...s, updatedAt: '' });
      assert.deepEqual(plain(again.data.site), plain(site), 'what the editor opened is what it saves');
      for (const f of files) assert.ok(folder.mediaHas('lookeng', f), f);
      await call('POST', '/api/site/faculties/lookeng', { ...site, blocks: site.blocks.filter((b) => b.type !== 'people') });
      assert.deepEqual(files.map((f) => folder.mediaHas('lookeng', f)), [true, false, true, true]);
      assert.equal((await call('POST', '/api/site/faculties/lookeng', { blocks: [{ type: 'stats', stats: Array(9).fill({ value: '1' }) }] })).data.fields['blocks.0'], 'too_many');
      assert.equal((await call('POST', '/api/site/faculties/lookeng', { x: 'a'.repeat(1024 * 1024) })).status, 413);
      assert.equal((await call('POST', '/api/site/faculties', { code: 'zz', x: 'a'.repeat(65 * 1024) })).status, 413, 'other forms keep the usual limit');
    });

    await check('faculty look: a post with the new blocks is found by the words inside them and loads their styles', async () => {
      const made = await call('POST', '/api/site/pages', { title: two('post'), published: true, blocks: samples('', (s) => ({ th: `ค้นหา${s}`, en: `findme${s}` })) });
      assert.equal(made.status, 200, made.text.slice(0, 300));
      const { slug } = made.data.page;
      for (const word of ['findmetag', 'findmecell', 'findmeanswer', 'findmequote', 'findmerole', 'ค้นหาlabel']) {
        const found = await call('GET', `/edu/search?q=${encodeURIComponent(word)}`);
        assert.ok(found.text.includes(`/edu/${slug}`), word);
      }
      assert.match((await call('GET', `/edu/${slug}`)).text, /site-blocks\.css/);
    });
  } finally {
    await server.stop();
  }
}

async function facultyLookChecks({ check, root }) {
  await unitChecks({ check, root });
  await editorChecks({ check, root });
  await serverChecks({ check, root });
}

module.exports = { facultyLookChecks };
