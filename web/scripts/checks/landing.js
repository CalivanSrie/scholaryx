'use strict';

/**
 * Public front page ("/") and its back-office settings:
 *   - "/" and GET /api/landing are open to everyone; switched-off buttons and social entries without a link are left out
 *   - only admins may read or change the settings; bad links (javascript:, data:) are refused and named
 *   - a banner must be a landscape WebP; it is served with a long cache and replaced files are removed
 *   - switching the page off (Admin → Systems) sends "/" back to sign-in at once and keeps its settings
 */

const fs = require('node:fs');
const assert = require('node:assert/strict');

async function landingChecks({ check, call, upload, signIn, signOut, files, siteDir }) {
  const asAdmin = () => signIn('admin', 'scholaryx-admin');
  const asStudent = () => signIn('64000001', 'scholaryx-demo');
  const form = (over = {}) => ({
    enabled: true,
    hero: { title: { th: 'ยินดีต้อนรับ', en: 'Welcome' }, subtitle: { th: '', en: '' }, alt: { th: '', en: '' }, link: '' },
    buttons: {
      news: { enabled: true, title: { th: 'ข่าวสาร', en: 'News' }, subtitle: { th: '', en: '' }, url: 'https://www.university.ac.th/news' },
      programs: { enabled: false, title: { th: 'คณะ', en: 'Faculties' }, subtitle: { th: '', en: '' }, url: '/hub' },
    },
    social: {
      facebook: { enabled: true, url: 'https://www.facebook.com/university' },
      x: { enabled: true, url: '' },
      youtube: { enabled: false, url: 'https://www.youtube.com/@university' },
      instagram: { enabled: false, url: '' },
      tiktok: { enabled: false, url: '' },
      line: { enabled: false, url: '' },
    },
    footer: { copyright: { th: '', en: '' } },
    news: { enabled: true },
    programs: { list: [] },
    ...over,
  });

  await check('front page: "/" and its content are open to everyone', async () => {
    signOut();
    const page = await call('GET', '/');
    assert.equal(page.status, 200);
    // The buttons point at pages on this same site, so they work on any address (localhost included).
    assert.match(page.data, /<a class="lp-card lp-card--news" href="\/news">/);
    assert.match(page.data, /<a class="lp-card lp-card--programs" href="\/programs">/);
    assert.doesNotMatch(page.data, /<script(?![^>]*application\/ld\+json)/, 'no JavaScript on the front page');
    const next = new Date().getFullYear() + 1;
    assert.match(page.data, new RegExp(`id="lp-hero-title">[^<]*ปีการศึกษา ${next + 543}<`), 'the built-in heading invites applications for next year (Buddhist era)');
    assert.match((await call('GET', '/?lang=en')).data, new RegExp(`id="lp-hero-title">[^<]*academic year ${next}<`));
    const r = await call('GET', '/api/landing');
    assert.equal(r.status, 200);
    assert.equal(r.data.enabled, true);
    assert.deepEqual(r.data.buttons.map((b) => b.key), ['news', 'programs']);
    assert.deepEqual(r.data.social, [], 'social entries without a link are not shown');
  });

  await check('front page: search-engine ready (description, hreflang, canonical, robots.txt, sitemap)', async () => {
    signOut();
    const th = await call('GET', '/');
    assert.match(th.data, /<html lang="th"/);
    assert.match(th.data, /<meta name="description" content="[^"]{20,}">/);
    assert.match(th.data, /<link rel="canonical" href="http:\/\/127\.0\.0\.1:\d+\/">/);
    assert.match(th.data, /<link rel="alternate" hreflang="en" href="http:\/\/127\.0\.0\.1:\d+\/\?lang=en">/);
    assert.match(th.data, /<script type="application\/ld\+json">\{"@context":"https:\/\/schema\.org","@type":"CollegeOrUniversity"/);
    const en = await call('GET', '/?lang=en');
    assert.match(en.data, /<html lang="en"/);
    assert.match(en.data, /<a href="\/\?lang=en" hreflang="en" lang="en" aria-label="EN English" aria-current="page">EN<\/a>/);
    const langCookie = en.headers.getSetCookie().find((c) => c.startsWith('scx_lang=')) || '';
    assert.match(langCookie, /^scx_lang=en; Path=\/; /);
    assert.doesNotMatch(langCookie, /HttpOnly/, 'the app pages read the same choice');
    const robots = await call('GET', '/robots.txt');
    assert.match(robots.data, /Disallow: \/api\//);
    assert.match(robots.data, /Sitemap: http:\/\/127\.0\.0\.1:\d+\/sitemap\.xml/);
    const map = await call('GET', '/sitemap.xml');
    assert.match(map.headers.get('content-type'), /application\/xml/);
    assert.match(map.data, /<loc>http:\/\/127\.0\.0\.1:\d+\/\?lang=en<\/loc>/);
    const home = await call('GET', '/login');
    assert.match(home.data, /<script type="module" src="\/js\/core\/lazy\.js\?page=login&amp;v=[A-Za-z0-9_-]{16}" data-modules="\/js\/core\/boot\.js(?: \/js\/[a-z0-9/_-]+\.js)+"><\/script>/, 'page scripts load late');
    assert.match(home.data, /<button class="alt-btn alt-btn--wide" type="button" id="btn-university" hidden>/, 'university sign-in stays hidden until it is set up');
  });

  await check('news and faculties pages: made on the server, open to everyone, both languages', async () => {
    signOut();
    const news = await call('GET', '/news?lang=th');
    assert.equal(news.status, 200);
    assert.match(news.data, /<h1 class="st-board__title" id="st-all">ข่าวสาร<\/h1>/, 'named like the News button');
    assert.match(news.data, /<header class="st-head">/, 'same header and menu as the university pages');
    assert.match(news.data, /<a href="\/news" aria-current="page">ข่าวสาร<\/a>/, 'menu shows where you are');
    assert.match(news.data, /<ul class="st-feed">|<p class="lp-empty">/, 'with the university pages on, /news is their list of posts');
    assert.match(news.data, /<link rel="alternate" hreflang="en" href="http:\/\/127\.0\.0\.1:\d+\/news\?lang=en">/);
    assert.doesNotMatch(news.data, /<script(?![^>]*application\/ld\+json)/);
    const programs = await call('GET', '/programs?lang=en');
    assert.equal(programs.status, 200);
    assert.match(programs.data, /<strong>Faculty of Engineering<\/strong><small>คณะวิศวกรรมศาสตร์<\/small>/);
    const map = await call('GET', '/sitemap.xml');
    assert.match(map.data, /\/news\?lang=en<\/loc>/);
    assert.match(map.data, /\/programs<\/loc>/);
  });

  await check('news and faculties pages: the admin can hide /news and edit the faculty list', async () => {
    await asAdmin();
    const bad = await call('POST', '/api/admin/landing', { body: form({ programs: { list: [{ name: { th: 'ก', en: 'A' }, url: 'javascript:x' }] } }) });
    assert.equal(bad.status, 400);
    assert.equal(bad.data.fields['programs.list'], 'bad_link');
    const saved = await call('POST', '/api/admin/landing', {
      body: form({ news: { enabled: false }, programs: { list: [{ name: { th: 'คณะทดลอง', en: 'Test Faculty' }, url: '/programs/test' }, { name: { th: '', en: '' }, url: '' }] } }),
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.programs.list.length, 1, 'empty lines are dropped');
    signOut();
    assert.equal((await call('GET', '/news')).status, 200, 'with the university pages on, /news is their list of posts, where "See all" leads');
    assert.match((await call('GET', '/programs?lang=th')).data, /<a class="lp-programs__card" href="\/programs\/test">/);
    await asAdmin();
    assert.equal((await call('POST', '/api/admin/landing', { body: form() })).status, 200);
  });

  await check('tab titles: every page names itself in the visitor\'s language before any script runs', async () => {
    signOut();
    assert.match((await call('GET', '/login?lang=th')).data, /<title>เข้าสู่ระบบ · Scholaryx<\/title>/);
    const en = await call('GET', '/login?lang=en');
    assert.match(en.data, /<title>Sign in · Scholaryx<\/title>/);
    assert.match(en.data, /<html lang="en"/);
    await asAdmin();
    assert.match((await call('GET', '/console?lang=th')).data, /<title>[^<·]+ · Scholaryx<\/title>/);
    signOut();
    assert.match((await call('GET', '/edu/?lang=th')).data, /<title>หน้าแรก · มหาวิทยาลัยตัวอย่าง<\/title>/, 'home pages say "Home · University"');
    assert.match((await call('GET', '/?lang=th')).data, /<title>มหาวิทยาลัยตัวอย่าง<\/title>/, 'the front page is just the university name');
    assert.match((await call('GET', '/?lang=en')).data, /<title>Example University<\/title>/);
    assert.match((await call('GET', '/edu/?lang=en')).data, /<title>Home · Example University<\/title>/);
    assert.match((await call('GET', '/news?lang=en')).data, /<title>News · Example University<\/title>/);
  });

  await check('front page: text from settings cannot break out of the page', async () => {
    await asAdmin();
    const r = await call('POST', '/api/admin/landing', { body: form({ hero: { title: { th: '" onmouseover="alert(1)', en: '' }, subtitle: { th: '</p><script>x</script>', en: '' }, alt: {}, link: '' } }) });
    assert.equal(r.status, 200);
    signOut();
    const page = await call('GET', '/?lang=th');
    assert.match(page.data, /&quot; onmouseover=&quot;alert\(1\)/);
    assert.doesNotMatch(page.data, /<script>x/);
    assert.doesNotMatch(page.data, /" onmouseover="/);
  });

  await check('front page: only admins can read or change its settings', async () => {
    await asStudent();
    assert.equal((await call('GET', '/api/admin/landing')).status, 403);
    assert.equal((await call('POST', '/api/admin/landing', { body: form() })).status, 403);
    assert.equal((await upload('/api/admin/landing/banner/th', await files.makeWebp(64, 32), 'b.webp')).status, 403);
    signOut();
    assert.equal((await call('GET', '/api/admin/landing')).status, 401);
  });

  await check('front page: bad links are refused and named', async () => {
    await asAdmin();
    const r = await call('POST', '/api/admin/landing', {
      body: form({
        hero: { link: 'javascript:alert(1)' },
        buttons: { news: { enabled: true, title: { th: 'x' }, url: 'data:text/html,hi' }, programs: { enabled: true, title: { th: '', en: '' }, url: '' } },
        social: { facebook: { enabled: true, url: '//evil.example' } },
      }),
    });
    assert.equal(r.status, 400);
    assert.equal(r.data.fields['hero.link'], 'bad_link');
    assert.equal(r.data.fields['buttons.news.url'], 'bad_link');
    assert.equal(r.data.fields['buttons.programs.url'], 'link_required');
    assert.equal(r.data.fields['buttons.programs.title'], 'title_required');
    assert.equal(r.data.fields['social.facebook.url'], 'bad_link');
  });

  await check('front page: saved settings show at once; switched-off items are left out; markup is stripped', async () => {
    await asAdmin();
    const saved = await call('POST', '/api/admin/landing', { body: form({ footer: { copyright: { th: '<b>สงวนลิขสิทธิ์</b>', en: '' } } }) });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    const r = await call('GET', '/api/landing');
    assert.deepEqual(r.data.buttons.map((b) => b.key), ['news']);
    assert.deepEqual(r.data.social, [{ key: 'facebook', url: 'https://www.facebook.com/university' }]);
    assert.equal(r.data.hero.title.en, 'Welcome');
    assert.equal(r.data.footer.copyright.th, '<b>สงวนลิขสิทธิ์</b>', 'what was typed is kept');
    const history = await call('GET', '/api/admin/audit');
    assert.ok(history.data.entries.some((e) => e.action === 'landing_saved'));
    assert.match((await call('GET', '/')).data, /&lt;b&gt;สงวนลิขสิทธิ์&lt;\/b&gt;/, 'and shown as words, not as markup');
  });

  await check('front page: banner must be a landscape WebP; replacing removes the old file', async () => {
    await asAdmin();
    assert.equal((await upload('/api/admin/landing/banner/th', files.PDF.ok, 'b.pdf')).status, 415);
    assert.equal((await upload('/api/admin/landing/banner/th', await files.makeWebp(40, 80), 'tall.webp')).status, 422);
    assert.equal((await upload('/api/admin/landing/banner/xx', await files.makeWebp(80, 40), 'b.webp')).status, 404);
    const first = await upload('/api/admin/landing/banner/th', await files.makeWebp(80, 40), 'b.webp');
    assert.equal(first.status, 200);
    const url = first.data.hero.banner.th;
    assert.match(url, /^\/api\/landing\/banner\/th\?v=[0-9a-f]{16}$/);
    signOut();
    const img = await call('GET', url, { raw: true });
    assert.equal(img.status, 200);
    assert.equal(img.headers.get('content-type'), 'image/webp');
    assert.equal(img.headers.get('cache-control'), 'public, max-age=300, must-revalidate');
    assert.equal((await call('GET', '/api/landing')).data.hero.banner.th, url);
    await asAdmin();
    const second = await upload('/api/admin/landing/banner/th', await files.makeWebp(96, 40), 'b2.webp');
    assert.equal(second.status, 200);
    assert.notEqual(second.data.hero.banner.th, url);
    assert.equal(fs.readdirSync(siteDir).filter((f) => f.endsWith('.webp')).length, 1, 'the old banner file is gone');
    const removed = await call('POST', '/api/admin/landing/banner/th/delete', { body: {} });
    assert.equal(removed.data.hero.banner.th, '');
    assert.equal(fs.readdirSync(siteDir).filter((f) => f.endsWith('.webp')).length, 0);
    assert.equal((await call('GET', '/api/landing/banner/th')).status, 404);
  });

  await check('front page: switching it off in Systems sends "/" to sign-in at once; its own switch is gone from its settings', async () => {
    await asAdmin();
    assert.equal((await call('POST', '/api/admin/landing', { body: form({ enabled: false }) })).data.enabled, true, 'the old switch is not taken');
    const kept = (await call('GET', '/api/admin/landing')).data;
    const switchTo = async (on) => {
      await asAdmin();
      const r = await call('POST', '/api/admin/features', { body: { changes: { landing: on }, password: 'scholaryx-admin' } });
      assert.equal(r.status, 200, JSON.stringify(r.data));
    };
    await switchTo(false);
    assert.equal((await call('GET', '/api/admin/landing')).status, 404);
    signOut();
    const off = await call('GET', '/');
    assert.equal(off.status, 302);
    assert.equal(off.headers.get('location'), '/login');
    assert.equal((await call('GET', '/api/landing')).status, 404);
    await switchTo(true);
    assert.deepEqual((await call('GET', '/api/admin/landing')).data, kept, 'its settings were kept');
    signOut();
    assert.equal((await call('GET', '/')).status, 200);
  });
}

module.exports = { landingChecks };
