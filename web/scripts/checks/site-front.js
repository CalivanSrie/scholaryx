// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { testPort } = require('../lib/ports');
const { showCheck } = require('../lib/show-site');
const { makeWebp } = require('../lib/test-files');
const { startServer, send } = require('./fuzz-server');

const FILE = (letter) => `${letter.repeat(20)}.webp`;
const BAD = '<img src=x onerror=alert(1)>"\'&';
const NOTE = 'Pictures on this site were made with AI.';
const two = (s) => ({ th: `ไทย${s}`, en: `Eng ${s}` });
const mainOf = (html) => html.slice(html.indexOf('<main>'), html.indexOf('</main>'));

function kit(root) {
  const at = (p) => require(path.join(root, 'server', 'lib', p));
  const page = at('landing-page');
  const pages = at('site-pages');
  const dict = page.createDictionaries(path.join(root, 'public'));
  const { publicView } = at('landing');
  const site = (over = {}) => pages.normalizeSettings({ enabled: true, folder: 'edu', ...over });
  const options = (lang = 'en', over = {}) => ({ view: publicView({}), branding: {}, lang, dict: dict(lang), origin: 'http://test', defaultLang: 'en', langs: ['en', 'th'], year: '2026', ...over });
  const post = (over) => pages.normalizePage({ slug: '1', title: two('post'), blocks: [], createdAt: '2026-12-01T00:00:00Z', ...over });
  const home = (over = {}, { settings = {}, posts = [], ...rest } = {}) => page.renderSiteHome({ ...options(rest.lang, rest), site: site(settings), home: post({ slug: 'index', ...over }), posts });
  return { page, pages, blocks: at('blocks'), guard: at('admin-guard'), site, options, post, home };
}

async function unitChecks({ check, root }) {
  const { page, pages, blocks: B, guard, site, options, post, home } = kit(root);

  await check('front page blocks: when fewer than half of the cards have a picture, the others show no large empty panel', () => {
    const draw = (withPicture, count) => mainOf(home({ blocks: [{ type: 'cards', title: two('c'), cards: Array.from({ length: count }, (_, i) => ({ title: two(i), image: i < withPicture ? FILE('a') : '' })) }] }));
    const drawn = (html) => (html.match(/bk-card__media--drawn/g) || []).length;
    const plain = (html) => (html.match(/bk-card--plain/g) || []).length;
    for (const [withPicture, count, panels] of [[0, 4, 0], [1, 6, 0], [1, 3, 0], [2, 5, 0], [2, 4, 2], [3, 4, 1], [4, 4, 0]]) {
      const html = draw(withPicture, count);
      assert.equal(drawn(html), panels, `${withPicture} of ${count}`);
      assert.equal(plain(html), panels ? 0 : count - withPicture, `${withPicture} of ${count}`);
      assert.equal((html.match(/<span class="bk-card__media"><img/g) || []).length, withPicture);
    }
  });

  await check('front page blocks: when only a few cards have a picture it stands beside the text, so the cards next to it are not stretched into empty boxes', () => {
    const draw = (withPicture, count) => mainOf(home({ blocks: [{ type: 'cards', title: two('c'), cards: Array.from({ length: count }, (_, i) => ({ title: two(i), image: i < withPicture ? FILE('a') : '' })) }] }));
    for (const [withPicture, count, few] of [[0, 4, false], [1, 6, true], [2, 5, true], [2, 4, false], [4, 4, false]]) assert.equal(draw(withPicture, count).includes('bk-cards--few'), few, `${withPicture} of ${count}`);
    const css = fs.readFileSync(path.join(root, 'public', 'css', 'pages', 'site-blocks.css'), 'utf8');
    assert.match(css, /\.bk-cards--few \.bk-card:not\(\.bk-card--plain\) \{ flex-direction: row; \}/);
  });

  await check('front page blocks: no single card is left over in the last row on a wide window', () => {
    const columns = (count) => Number(/bk-cols--(\d)/.exec(mainOf(home({ blocks: [{ type: 'cards', title: two('c'), cards: Array.from({ length: count }, (_, i) => ({ title: two(i) })) }] })))[1]);
    for (let count = 2; count <= 12; count += 1) assert.notEqual(count % columns(count), columns(count) > 1 && count > columns(count) ? 1 : -1, `${count} cards in ${columns(count)} columns`);
    assert.deepEqual([3, 4, 5, 6, 7, 8, 9, 10].map(columns), [3, 4, 3, 3, 4, 4, 3, 4]);
  });

  await check('news: category names follow the language of the page, first from the menu and then from the common names; posts without a cover show no empty panel', () => {
    const posts = [
      post({ slug: '2', title: two('a'), categories: ['ทุนการศึกษา'], pinned: true, published: true }),
      post({ slug: '3', title: two('b'), categories: ['ประกาศ'], published: true }),
      post({ slug: '4', title: two('c'), categories: ['หมวดของเราเอง'], published: true }),
    ];
    const menu = [{ name: { th: 'ข่าว', en: 'News' }, url: '/news', children: [{ name: { th: 'ประกาศ', en: 'Notices' }, url: '/news?cat=ประกาศ' }] }];
    const front = (lang, over = {}) => mainOf(home({}, { settings: { menu }, posts: posts.map((p) => ({ ...p, ...over })), lang }));
    const tags = (html) => [...html.matchAll(/<span class="st-card__tag">([^<]*)<\/span>/g)].map((m) => m[1]);
    const eng = tags(front('en'));
    assert.ok(['Scholarships', 'Notices', 'หมวดของเราเอง'].every((x) => eng.includes(x)) && !eng.includes('ทุนการศึกษา'), eng.join(', '));
    assert.ok(['ทุนการศึกษา', 'ประกาศ'].every((x) => tags(front('th')).includes(x)));
    assert.doesNotMatch(front('en'), /st-card__cover|st-feature__media/);
    assert.match(front('en', { cover: FILE('a') }), /<a class="st-feature__media"[^>]*><img /);
    const list = page.renderSitePosts({ ...options('en'), site: site({ menu }), posts, category: 'ทุนการศึกษา' });
    assert.match(list, /<h1[^>]*>Scholarships<\/h1>/);
    const { newsName } = require(path.join(root, 'server', 'lib', 'news-names'));
    assert.deepEqual([newsName('jobs', 'th'), newsName('', 'en'), newsName('x', 'en', { menu: [{ url: '/news?cat=%E0%', name: { en: 'bad' } }] })], ['ข่าวรับสมัครงาน', '', 'x']);
  });

  await check('clips: with a picture before it a clip is downloaded only when it is played, a background clip has no buttons and no sound, and without either the page is as before', () => {
    const clip = `${'d'.repeat(20)}.webm`;
    const draw = (over) => mainOf(home({ blocks: [{ type: 'video', title: two('v'), video: clip, ...over }] }));
    assert.match(draw({}), new RegExp(`<video src="/media/${clip}" controls preload="metadata" playsinline></video>`));
    assert.match(draw({ image: FILE('a'), alt: { en: BAD } }), new RegExp(`<video src="/media/${clip}" controls poster="/media/${FILE('a')}" width="1600" height="900" preload="none" aria-label="&lt;img src=x onerror=alert\\(1\\)&gt;&quot;&#39;&amp;" playsinline></video>`));
    const page = home({ blocks: [{ type: 'video', title: two('v'), video: clip, image: FILE('a'), background: true }] });
    const ambient = /<video data-ambient[^>]*>/.exec(page)[0];
    assert.ok(['muted', 'loop', 'playsinline', 'preload="none"', 'disablepictureinpicture'].every((x) => ambient.includes(` ${x}`)) && !/controls|autoplay/.test(ambient), ambient);
    assert.match(page, /<script type="module" src="\/js\/core\/lazy\.js\?page=site-public"><\/script>/);
    assert.doesNotMatch(home({ blocks: [{ type: 'video', title: { en: '<video data-ambient' }, video: clip }] }), /lazy\.js/);
    assert.equal('background' in B.normalizeBlocks([{ type: 'video', video: clip, background: 'yes' }])[0], false);
    const [bare] = B.normalizeBlocks([{ type: 'video', video: clip, image: 'https://example.com/a.webp' }]);
    assert.equal('image' in bare, false);
    assert.equal(B.normalizeBlocks([{ type: 'video', video: clip, image: FILE('a') }], (f) => f === clip)[0].image, undefined, 'a picture that is not in the folder');
  });

  await check('clips: a background clip plays when it is in view, also on a computer with its animation effects switched off, stops when it is passed or the tab is hidden, and is not downloaded with data saving on', () => {
    const code = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'site-public.js'), 'utf8');
    const open = ({ reduce = false, saveData = false } = {}) => {
      const seen = { watched: 0, plays: 0, hear: {} };
      const clip = { paused: true, muted: false, play() { this.paused = false; seen.plays += 1; return Promise.resolve(); }, pause() { this.paused = true; } };
      class IntersectionObserver {
        constructor(tell) { seen.tell = tell; }
        observe() { seen.watched += 1; }
      }
      const document = { hidden: false, querySelectorAll: () => [clip], querySelector: () => null, addEventListener: (name, act) => { seen.hear[name] = act; }, dispatchEvent() {} };
      const matchMedia = () => ({ matches: reduce, addEventListener() {} });
      vm.runInNewContext(code, { document, matchMedia, navigator: { connection: { saveData } }, window: { IntersectionObserver }, IntersectionObserver, Event: class {}, setInterval() {} });
      const move = (isIntersecting) => seen.tell([{ target: clip, isIntersecting, intersectionRatio: isIntersecting ? 1 : 0 }]);
      return { clip, seen, move, document };
    };
    for (const reduce of [false, true]) {
      const { clip, seen, move, document } = open({ reduce });
      assert.equal(clip.paused, true, 'before it is in view');
      move(true);
      assert.deepEqual([clip.paused, clip.muted], [false, true], `in view, less motion ${reduce}`);
      document.hidden = true;
      seen.hear.visibilitychange();
      assert.equal(clip.paused, true, 'another tab');
      document.hidden = false;
      seen.hear.visibilitychange();
      assert.equal(clip.paused, false);
      move(false);
      assert.equal(clip.paused, true, 'passed');
    }
    const saving = open({ saveData: true });
    assert.deepEqual([saving.seen.watched, saving.seen.plays], [0, 0]);
  });

  await check('front page at "/": the picture can fill the banner behind the heading and say it was made with AI; without the two switches it is drawn as before', () => {
    const { normalize, publicView, bannerInfo } = require(path.join(root, 'server', 'lib', 'landing'));
    const file = `banner-th-${'a'.repeat(16)}.webp`;
    const front = (hero) => {
      const landing = { hero: { title: two('head'), subtitle: two('words'), alt: two('alt'), link: '/edu/', banner: { th: { file, width: 1600, height: 900 } }, ...hero } };
      return mainOf(page.renderLanding({ ...options('en'), view: publicView(landing), banners: bannerInfo(landing) }));
    };
    const photo = front({ cover: true, aiPicture: true });
    assert.match(photo, /<section class="lp-hero lp-hero--default lp-hero--photo"[^>]*>\s*<img class="lp-hero__photo" src="\/api\/landing\/banner\/th\?v=a{16}" alt="Eng alt" width="1600" height="900" fetchpriority="high" decoding="async"><small class="lp-hero__made">Picture made with AI<\/small>/);
    assert.match(photo, /<h1 class="lp-hero__title" id="lp-hero-title">Eng head<\/h1>\s*<p class="lp-hero__sub">Eng words<\/p>/);
    assert.match(photo, /<a class="btn btn--ghost-light btn--lg" href="\/edu\/"/);
    assert.doesNotMatch(photo, /lp-hero__art|lp-banner/);
    assert.doesNotMatch(front({ cover: true }), /lp-hero__made/);
    assert.match(front({ aiPicture: true }), /lp-hero--banner[\s\S]*lp-banner__img[\s\S]*lp-hero__made/);
    assert.doesNotMatch(front({}), /lp-hero--photo|lp-hero__made/);
    const none = front({ cover: true, aiPicture: true, banner: {} });
    assert.match(none, /lp-hero__art/);
    assert.doesNotMatch(none, /lp-hero--photo|lp-hero__photo|lp-hero__made/);
    assert.deepEqual([normalize({ hero: { cover: 'yes', aiPicture: 1 } }).hero.cover, normalize({ hero: { cover: 'yes', aiPicture: 1 } }).hero.aiPicture], [false, false]);
    guard.rejectUnknown({ hero: { cover: true, aiPicture: true } }, guard.LANDING_SHAPE);
  });

  await showCheck(root, check)('front page at "/": the demo puts its picture there, with a description in both languages, and leaves a front page that was already changed alone', () => {
    const { writeFront } = require(path.join(root, 'scripts', 'demo-website'));
    const { bannerInfo } = require(path.join(root, 'server', 'lib', 'landing'));
    const fixture = JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'fixtures', 'site', 'site.json'), 'utf8'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-front-'));
    try {
      const store = (over) => {
        let saved = over;
        return { get: () => saved, getOverrides: () => saved, saveOverrides: (v) => { saved = v; } };
      };
      const fresh = store({ sitePages: { enabled: true } });
      writeFront(fixture, fresh, dir);
      const { hero } = fresh.get().landing;
      assert.deepEqual([hero.cover, hero.aiPicture, Boolean(hero.alt.th && hero.alt.en), fresh.get().sitePages.enabled], [true, true, true, true]);
      assert.equal(hero.link, '/edu/', 'a button into the university website');
      const moved = store({});
      writeFront(fixture, moved, dir, 'campus');
      assert.equal(moved.get().landing.hero.link, '/campus/');
      assert.deepEqual(fs.readdirSync(dir), [hero.banner.th.file]);
      assert.equal(bannerInfo(fresh.get().landing).th.width, 1600);
      const changed = store({ landing: { hero: { title: two('mine') } } });
      writeFront(fixture, changed, dir);
      assert.deepEqual(changed.get(), { landing: { hero: { title: two('mine') } } });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('slides: a slide can have a heading and a text in each language, cut at their limits and shown as escaped words; the other language stands in when one is empty', () => {
    const slides = [{ file: FILE('a'), width: 1600, height: 900, alt: 'x', link: '/news', title: two('head'), text: two('words') }, { file: FILE('b'), title: { th: 'ไทยเท่านั้น' } }, { file: FILE('c'), title: { en: BAD }, text: { en: BAD } }];
    const kept = site({ slides });
    assert.deepEqual([kept.slides[0].title, kept.slides[0].text], [two('head'), two('words')]);
    assert.equal('text' in kept.slides[1], false);
    assert.deepEqual(pages.normalizeSettings(kept), kept, 'saved again, nothing changes');
    const long = site({ slides: [{ file: FILE('a'), title: { th: 'ก'.repeat(500) }, text: { en: 'a'.repeat(500) } }] }).slides[0];
    assert.deepEqual([long.title.th.length, long.text.en.length], [120, 240]);
    for (const odd of [null, 7, 'x', [], { th: {} }, { en: ['x'] }]) assert.deepEqual(Object.keys(site({ slides: [{ file: FILE('a'), title: odd, text: odd }] }).slides[0]), ['file', 'url', 'width', 'height', 'alt', 'link'], JSON.stringify(odd));

    const html = mainOf(home({}, { settings: { slides } }));
    assert.match(html, /<li class="st-slide st-slide--words"><a class="st-slide__in" href="\/news"><img [^>]*><span class="st-slide__words"><strong class="st-slide__title">Eng head<\/strong><span class="st-slide__text">Eng words<\/span><\/span><\/a><\/li>/);
    assert.match(html, /<div class="st-slide__in"><img [^>]*><span class="st-slide__words"><strong class="st-slide__title" lang="th">ไทยเท่านั้น<\/strong><\/span><\/div>/);
    assert.doesNotMatch(html, /<img src=x| style=/);
    assert.match(mainOf(home({}, { settings: { slides }, lang: 'th' })), /<strong class="st-slide__title">ไทยhead<\/strong>/);
  });

  await check('slides: a slide without words is kept and drawn exactly as before', () => {
    const slides = [{ file: FILE('a'), width: 1920, height: 600, alt: 'One', link: '/news' }, { file: FILE('b'), width: 1200, height: 750, alt: 'Two', link: '', title: { th: '', en: ' ' }, text: {} }];
    assert.deepEqual(site({ slides }).slides, [
      { file: FILE('a'), url: `/media/${FILE('a')}`, width: 1920, height: 600, alt: 'One', link: '/news' },
      { file: FILE('b'), url: `/media/${FILE('b')}`, width: 1200, height: 750, alt: 'Two', link: '' },
    ]);
    const html = mainOf(home({}, { settings: { slides } }));
    assert.ok(html.includes(`<ul class="st-slides__track" tabindex="0"><li class="st-slide"><a href="/news"><img class="st-slide__img" src="/media/${FILE('a')}" alt="One" width="1920" height="600" fetchpriority="high" decoding="async"></a></li><li class="st-slide"><img class="st-slide__img" src="/media/${FILE('b')}" alt="Two" width="1200" height="750" loading="lazy" decoding="async"></li></ul>`));
  });

  await check('slides: the settings form changes and clears the words, a form that does not send them keeps them, an unknown language is refused, and they can be translated', async () => {
    const current = site({ slides: [{ file: FILE('a'), title: two('head'), text: { th: 'ไทยwords', en: '' } }] });
    const save = (slide) => pages.validateSettings({ slides: [{ file: FILE('a'), alt: '', link: '', ...slide }] }, current).value.slides[0];
    assert.deepEqual([save({}).title, save({}).text], [two('head'), { th: 'ไทยwords', en: '' }]);
    assert.deepEqual(save({ title: two('new') }).title, two('new'));
    assert.equal('title' in save({ title: { th: '', en: '' } }), false);
    const refused = (slide) => {
      try {
        guard.rejectUnknown({ slides: [slide] }, guard.SITE_SHAPE);
        return [];
      } catch (err) {
        return Object.keys(err.fields);
      }
    };
    assert.deepEqual(refused({ file: FILE('a'), title: two('a'), text: two('b') }), []);
    assert.deepEqual(refused({ file: FILE('a'), title: { xx: 'a' }, words: 'b' }), ['slides.0.title.xx', 'slides.0.words']);

    require(path.join(root, 'server', 'lib', 'translate', 'sources.js'));
    const translate = require(path.join(root, 'server', 'lib', 'translate'));
    let saved = { sitePages: current };
    const ctx = { settings: { get: () => saved, getOverrides: () => saved, saveOverrides: (v) => { saved = v; } } };
    const source = translate.source(ctx, 'website');
    const fields = (await translate.items(ctx, source))[0].fields.map((f) => f.path).filter((p) => p.startsWith('slides.'));
    assert.deepEqual(fields, ['slides.0.title', 'slides.0.text']);
    assert.equal(await source.save(ctx, 'settings', 'slides.0.text', 'en', 'Words'), true);
    assert.deepEqual(saved.sitePages.slides[0].text, { th: 'ไทยwords', en: 'Words' });
  });

  await check('front page blocks: a card can lead to a page; a link that is not allowed is refused, and one to a page that is off is left out', () => {
    const cards = (link) => [{ type: 'cards', title: two('c'), cards: [{ title: two('card'), link }] }];
    assert.deepEqual(B.blockErrors(cards('/edu/eng/')), {});
    for (const bad of ['javascript:alert(1)', '//evil.example', 7]) assert.deepEqual(B.blockErrors(cards(bad)), { 'blocks.0': 'bad_link' }, String(bad));
    assert.equal(B.normalizeBlocks(cards('/edu/eng/'))[0].cards[0].link, '/edu/eng/');
    for (const none of ['', undefined, 'javascript:alert(1)']) assert.equal('link' in B.normalizeBlocks(cards(none))[0].cards[0], false);
    assert.match(mainOf(home({ blocks: cards('/edu/eng/') })), /<li class="bk-card bk-card--plain bk-card--linked"><div class="bk-card__body"><h3 class="bk-card__title"><a class="bk-card__link" href="\/edu\/eng\/">Eng card<\/a><\/h3>/);
    assert.match(mainOf(home({ blocks: cards('https://example.com/') })), /href="https:\/\/example\.com\/" target="_blank" rel="noopener noreferrer"/);
    const off = mainOf(home({ blocks: cards('/edu/eng/') }, { linkLive: () => false }));
    assert.match(off, /<h3 class="bk-card__title">Eng card<\/h3>/);
    assert.doesNotMatch(off, /bk-card--linked|\/edu\/eng\//);
  });

  await check('pictures made with AI: the home page, a post, the news list and the unit cards say so when they show such pictures, and only then', () => {
    assert.equal('aiPictures' in post({ aiPictures: 'yes' }), false);
    assert.equal(post({ aiPictures: true }).aiPictures, true);
    const ai = post({ aiPictures: true, cover: FILE('a') });
    const own = post({ cover: FILE('a') });
    const bare = post({ aiPictures: true });
    assert.ok(home({ aiPictures: true }).includes(NOTE));
    assert.ok(home({}, { posts: [own, ai] }).includes(NOTE));
    for (const posts of [[], [own], [bare]]) assert.ok(!home({}, { posts }).includes(NOTE));
    const onePost = (p) => page.renderSitePost({ ...options(), site: site(), page: p });
    assert.deepEqual([onePost(ai).includes(NOTE), onePost(own).includes(NOTE)], [true, false]);
    const news = (posts) => page.renderSitePosts({ ...options(), site: site(), posts });
    assert.deepEqual([news([ai]).includes(NOTE), news([own]).includes(NOTE)], [true, false]);
    const units = (over) => page.renderUnits({ ...options(), site: site(), groups: [{ kind: 'division', sites: [{ kind: 'division', name: two('unit'), url: '/edu/pr/', cover: '', ...over }] }] });
    const shown = units({ cover: '/media/pr/x.webp', aiPictures: true });
    assert.ok(shown.includes(NOTE));
    assert.match(shown, /<img class="st-card__cover" src="\/media\/pr\/x\.webp" alt="" width="640" height="360" loading="lazy" decoding="async">/);
    assert.match(units(), /<span class="st-card__cover st-card__cover--none">/);
    assert.ok(!units().includes(NOTE));
  });

  await showCheck(root, check)('demo home page: its numbers agree with the faculties, every faculty has a card, and the home page, posts and slides take pictures by name and stop at one that is missing', () => {
    const read = (...parts) => JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'fixtures', 'site', ...parts), 'utf8'));
    const fixture = read('site.json');
    const { units } = read('units.json');
    const faculties = units.filter((u) => u.kind === 'faculty');
    const stats = fixture.home.blocks.find((b) => b.type === 'stats').stats;
    const shown = (word) => stats.find((x) => x.label.en.includes(word)).value.replace(/,/g, '');
    const every = faculties.flatMap((u) => read('faculties', `${u.code}.json`).blocks.find((b) => b.type === 'stats').stats);
    const sum = (label) => every.filter((x) => label.test(x.label.en)).reduce((n, x) => n + Number(x.value.replace(/,/g, '')), 0);
    assert.equal(Number(shown('students')), sum(/^(bachelor's and master's students|(undergraduate |mba |master's )?students\b|undergraduates\b|master of .* students)/i));
    assert.equal(Number(shown('lecturers')), sum(/\blecturers\b/i));
    assert.equal(Number(shown('faculties')), faculties.length);
    assert.equal(Number(shown('majors')), faculties.reduce((n, u) => n + u.majors.length, 0));
    assert.equal(Number(shown('offices')), units.length - faculties.length);
    const cards = fixture.home.blocks.flatMap((b) => b.cards || []);
    assert.deepEqual(cards.filter((x) => x.link).map((x) => x.link).sort(), faculties.map((u) => `/edu/${u.code}/`).sort());

    const { writePosts } = require(path.join(root, 'scripts', 'demo-website'));
    const now = Date.parse('2026-12-25T05:00:00Z');
    const words = (picture) => ({ title: two('t'), summary: two('s'), blocks: [{ type: 'cards', title: two('c'), cards: [{ title: { th: '{+1}', en: '{+1}' }, picture, link: '/edu/eng/' }] }] });
    const made = (picture, slide = 'eng-hero') => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-front-'));
      try {
        const store = pages.createSitePages(dir);
        const { slides } = writePosts(store, {
          posts: [{ ...words(picture), age: 1, views: 0, cover: 'library', categories: [] }], home: words(picture),
          slides: [{ picture: slide, post: 1, title: two('slide'), text: two('more') }, { picture: 'library', link: '/edu/eng/' }],
        }, now, 'campus');
        return { slides, home: store.get('index'), post: store.get('1') };
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    };
    const draft = process.env.SCX_SITE_DRAFT;
    try {
      delete process.env.SCX_SITE_DRAFT;
      const { slides, home: front, post: first } = made('eng-hero');
      for (const p of [front, first]) {
        const [card] = p.blocks[0].cards;
        assert.ok(card.image && card.alt.th && card.alt.en, 'a picture with its description');
        assert.deepEqual([card.title.en, card.link, p.aiPictures], ['26 December 2026', '/campus/eng/', true]);
      }
      assert.deepEqual(slides.map((s) => s.link), ['/campus/1', '/campus/eng/']);
      assert.deepEqual([slides[0].title, slides[0].text], [two('slide'), two('more')]);
      assert.throws(() => made('home-not-made-yet'), /post 1 names pictures.*home-not-made-yet/);
      assert.throws(() => made('eng-hero', 'home-not-made-yet'), /slides names pictures.*home-not-made-yet/);
      process.env.SCX_SITE_DRAFT = '1';
      const partial = made('home-not-made-yet', 'home-not-made-yet');
      assert.deepEqual([partial.slides.length, partial.home.blocks[0].cards[0].image, 'aiPictures' in partial.home], [1, '', false]);
    } finally {
      if (draft === undefined) delete process.env.SCX_SITE_DRAFT;
      else process.env.SCX_SITE_DRAFT = draft;
    }
  });
}

async function serverChecks({ check, root }) {
  const server = await startServer({ root, port: await testPort(undefined) });
  try {
    const origin = `http://127.0.0.1:${server.port}`;
    let cookie = '';
    const call = async (method, url, body, headers = {}) => {
      const r = await send(server.port, { method, path: url, body, headers: { Origin: origin, Cookie: cookie, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, timeout: 20000 });
      const set = r.headers && r.headers['set-cookie'];
      if (set) cookie = [cookie, ...set.map((c) => c.split(';')[0])].filter(Boolean).join('; ');
      return r;
    };
    assert.equal((await call('POST', '/api/auth/login', { identifier: 'admin', password: 'scholaryx-admin' })).status, 200);

    await check('slides: words saved in the settings form are on the public page, and the saved home page keeps its AI mark until it is taken off', async () => {
      const picture = await makeWebp(320, 100);
      const added = await call('POST', '/api/site/slides', picture, { 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': 'slide.webp' });
      assert.equal(added.status, 200, added.text.slice(0, 300));
      const [slide] = added.data.settings.slides;
      const saved = await call('POST', '/api/site/settings', { slides: [{ file: slide.file, alt: '', link: '/news', title: two('head'), text: two('words') }] });
      assert.equal(saved.status, 200, saved.text.slice(0, 300));
      assert.equal((await call('POST', '/api/site/settings', { slides: [{ file: slide.file, title: { xx: 'a' } }] })).status, 400);
      const front = await call('GET', '/edu/?lang=en');
      assert.match(front.text, /<strong class="st-slide__title">Eng head<\/strong><span class="st-slide__text">Eng words<\/span>/);
      assert.ok(!front.text.includes(NOTE));

      const save = async (over) => (await call('POST', '/api/site/pages', { original: '', slug: 'index', title: two('home'), blocks: [], published: true, ...over })).data;
      assert.equal((await save({ aiPictures: true })).page.aiPictures, true);
      assert.ok((await call('GET', '/edu/?lang=en')).text.includes(NOTE));
      assert.equal((await save({ original: 'index' })).page.aiPictures, true, 'a form without the box keeps it');
      assert.equal('aiPictures' in (await save({ original: 'index', aiPictures: false })).page, false);
      assert.equal((await save({ original: 'index', blocks: [{ type: 'cards', cards: [{ title: two('a'), link: 'javascript:alert(1)' }] }] })).fields['blocks.0'], 'bad_link');
    });
  } finally {
    await server.stop();
  }
}

async function siteFrontChecks({ check, root }) {
  await unitChecks({ check, root });
  await serverChecks({ check, root });
}

module.exports = { siteFrontChecks };
