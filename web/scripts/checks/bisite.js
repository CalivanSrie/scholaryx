'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { bisiteMigrationChecks } = require('./bisite-migration');
const { assertLinear } = require('../lib/growth');

const root = path.resolve(__dirname, '..', '..');
const lib = (name) => require(path.join(root, 'server', 'lib', name));

async function bisiteUnitChecks({ check }) {
  const { normalizePage } = lib('site-pages');
  const { normalizeFacultySite, validateFacultySite } = lib('faculty-sites');
  const { localPage, detectLang } = lib('site-text');

  await check('bilingual site: text with Thai letters is Thai, anything else English; sanitising stays as strict in both languages', async () => {
    assert.equal(detectLang(['Hello', 'world']), 'en');
    assert.equal(detectLang(['Hello', 'สวัสดี']), 'th');
    const p = normalizePage({ title: { en: 'A <b>x</b>', th: 'ก <script>' }, summary: { en: '', th: 'สรุป' }, blocks: [{ type: 'text', title: { en: '<i>T</i>', th: 'หัว<>' }, body: { en: 'one\n\ntwo <img src=x>', th: ['หนึ่ง'] } }, { type: 'list', text: { en: 'BSc | 4 years\n- Chemistry', th: 'ปริญญาตรี\n- เคมี' } }] });
    assert.deepEqual(p.title, { en: 'A <b>x</b>', th: 'ก <script>' });
    assert.deepEqual(p.blocks[0].title, { en: '<i>T</i>', th: 'หัว<>' });
    assert.deepEqual(p.blocks[0].body, { en: ['one', 'two <img src=x>'], th: ['หนึ่ง'] });
    assert.deepEqual(p.blocks[1].groups.en, [{ title: 'BSc', note: '4 years', items: ['Chemistry'] }]);
    assert.deepEqual(p.blocks[1].groups.th, [{ title: 'ปริญญาตรี', note: '', items: ['เคมี'] }]);
    assert.equal(p.summary.th, 'สรุป');
    assert.match(p.summary.en, /^<i>T<\/i> one two/, 'an empty summary comes from the blocks of the same language');
    const legacy = normalizePage({ title: 'ข่าว', blocks: [{ type: 'text', title: 'Heading', body: 'เนื้อหา' }] });
    assert.deepEqual([legacy.title, legacy.blocks[0].title], [{ en: '', th: 'ข่าว' }, { en: '', th: 'Heading' }], 'one post, one language');
    const html = normalizePage({ title: 'Old', body: '<h2>Hello</h2><p>World <script>alert(1)</script></p><img src="https://evil.example/x.webp">' });
    assert.deepEqual(html.title, { en: 'Old', th: '' });
    assert.deepEqual(html.blocks[0].body.en, ['World']);
    assert.doesNotMatch(JSON.stringify(html), /evil|script/);
  });

  await check('bilingual site: a visitor reads their language, falls back to the other one, and the fallback is marked with its language', async () => {
    const p = normalizePage({ title: { en: '', th: 'ข่าว' }, blocks: [{ type: 'text', title: { en: 'Intro', th: 'แนะนำ' }, body: { en: 'Hello', th: 'สวัสดี' } }, { type: 'text', body: { th: 'ไทยเท่านั้น' } }] });
    const en = localPage(p, 'en', 'en');
    assert.equal(en.title, 'ข่าว');
    assert.equal(en.titleLang, 'th');
    assert.deepEqual([en.blocks[0].title, en.blocks[0].body, en.blocks[0].lang], ['Intro', ['Hello'], 'en']);
    assert.deepEqual([en.blocks[1].body, en.blocks[1].lang], [['ไทยเท่านั้น'], 'th']);
    const th = localPage(p, 'th', 'en');
    assert.deepEqual([th.title, th.titleLang, th.blocks[0].body], ['ข่าว', 'th', ['สวัสดี']]);
  });

  await check('bilingual site: faculty page names need English, Thai is optional; the intro and blocks keep both languages', async () => {
    const current = normalizeFacultySite({ code: 'sci', faculty: { en: 'Science', th: 'วิทย์' } });
    const thaiOnly = validateFacultySite({ pages: [{ title: 'เกี่ยวกับ' }] }, current);
    assert.equal(thaiOnly.errors['pages.0.title'], 'required');
    const mixed = validateFacultySite({ pages: [{ title: 'About', blocks: [{ type: 'text', body: 'เนื้อหาภาษาไทย' }] }] }, current);
    assert.equal(mixed.errors['pages.0.title'], 'required', 'judged in the language it would be kept in');
    const ok = validateFacultySite({ intro: { en: 'Science <b>', th: 'วิทย์' }, pages: [{ title: { en: 'About', th: '' }, blocks: [{ type: 'image', caption: { en: 'Hall', th: 'อาคาร' } }] }] }, current);
    assert.deepEqual(ok.errors, {});
    assert.deepEqual(ok.value.intro, { en: 'Science <b>', th: 'วิทย์' });
    assert.deepEqual(ok.value.pages[0].title, { en: 'About', th: '' });
    assert.deepEqual(ok.value.pages[0].blocks[0].caption, { en: 'Hall', th: 'อาคาร' });
    const thOff = { get: () => ({ languages: { enabled: ['th'], default: 'th' } }) };
    assert.deepEqual(validateFacultySite({ pages: [{ title: 'เกี่ยวกับ' }] }, current, () => false, thOff).errors, {}, 'with English off, Thai is enough');
  });

  await bisiteMigrationChecks({ check });

  await check('page blocks: the time to read a table cell grows only with its length, also for long runs of spaces, and a "|" in a cell still becomes " / "', async () => {
    const { normalizeBlocks, blockErrors } = lib('blocks');
    const table = (cell) => [{ type: 'table', head: { en: ['A', 'B'] }, rows: { en: [[cell, 'b']] } }];
    await assertLinear('spaces when checked', (n) => `x${' '.repeat(n)}x`, (cell) => blockErrors(table(cell)));
    await assertLinear('spaces and line ends when kept', (n) => `x${' \n'.repeat(n / 2)}x`, (cell) => normalizeBlocks(table(cell)));
    const kept = (cell) => normalizeBlocks(table(cell))[0].rows.en[0][0];
    const cells = { 'a|b': 'a / b', ' a \t|\n b ': 'a / b', 'a||b': 'a /  / b', 'a| |b': 'a /  / b', '| a |': '/ a /', 'a  b': 'a  b', '|': '/' };
    for (const [typed, expected] of Object.entries(cells)) assert.equal(kept(typed), expected, JSON.stringify(typed));
  });

  await check('document categories: updateCategory changes only what it is given (json adapter)', async () => {
    const { createDb } = require(path.join(root, 'server', 'db'));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-bisite-db-'));
    try {
      const db = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root });
      const first = (await db.listCategories())[0];
      const r = await db.updateCategory(first.id, { name: { en: 'Records', th: 'ผลการเรียน' } });
      assert.deepEqual(r, { ...first, name: { en: 'Records', th: 'ผลการเรียน' } });
      assert.deepEqual((await db.listCategories())[0], r);
      assert.equal(await db.updateCategory('nope', { name: { en: 'x' } }), null);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

async function bisiteHttpChecks({ check, call, signIn, signOut, siteDir }) {
  const asAdmin = () => signIn('admin', 'scholaryx-admin');
  const h1 = (html) => (/<h1 class="st-posthead__title"[^>]*>[^<]*<\/h1>/.exec(html) || [''])[0];

  await check('bilingual site: posts are written in English and Thai; English is required while it is on', async () => {
    await asAdmin();
    const thaiOnly = await call('POST', '/api/site/pages', { body: { title: { en: '', th: 'ข่าวภาษาไทย' }, blocks: [] } });
    assert.equal(thaiOnly.status, 400);
    assert.equal(thaiOnly.data.fields.title, 'required');
    const legacy = await call('POST', '/api/site/pages', { body: { title: 'ข่าวแบบเก่า', blocks: [] } });
    assert.equal(legacy.data.fields.title, 'required', 'a plain Thai title is Thai only');
    const mixed = await call('POST', '/api/site/pages', { body: { title: 'Open day', blocks: [{ type: 'text', body: 'เนื้อหาภาษาไทย' }] } });
    assert.equal(mixed.status, 400, 'an English-looking title that would be kept as Thai does not count as English');
    const saved = await call('POST', '/api/site/pages', {
      body: {
        title: { en: 'Open day 2027', th: 'วันเปิดบ้าน 2570' }, summary: { en: 'Come and visit', th: 'มาเยี่ยมชม' },
        blocks: [{ type: 'text', title: { en: 'Welcome', th: 'ยินดีต้อนรับ' }, body: { en: 'See the labs.', th: 'ชมห้องปฏิบัติการ' } }, { type: 'text', title: { en: '', th: 'เฉพาะภาษาไทย' }, body: { th: 'ย่อหน้าไทย' } }],
        published: true,
      },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    const { page } = saved.data;
    assert.deepEqual(page.title, { en: 'Open day 2027', th: 'วันเปิดบ้าน 2570' });
    assert.deepEqual(page.blocks[1].body, { en: [], th: ['ย่อหน้าไทย'] });
    const opened = await call('GET', `/api/site/pages/${page.slug}`);
    assert.deepEqual(opened.data.page.blocks[0].title, { en: 'Welcome', th: 'ยินดีต้อนรับ' });
    signOut();
    const en = (await call('GET', `/edu/${page.slug}?lang=en`)).data;
    assert.match(en, /<html lang="en"/);
    assert.equal(h1(en), '<h1 class="st-posthead__title">Open day 2027</h1>');
    assert.match(en, /<section class="bk bk--text" id="bk-1" aria-labelledby="bk-1-title"><div class="bk-split">\s*<div class="bk__text"><h2 class="bk__title" id="bk-1-title">Welcome<\/h2><p>See the labs\.<\/p>/);
    assert.match(en, /<section class="bk bk--text" id="bk-2" aria-labelledby="bk-2-title" lang="th">/, 'a block only in Thai is marked as Thai');
    assert.doesNotMatch(en, /ชมห้องปฏิบัติการ/);
    const th = (await call('GET', `/edu/${page.slug}?lang=th`)).data;
    assert.match(th, /<html lang="th"/);
    assert.equal(h1(th), '<h1 class="st-posthead__title">วันเปิดบ้าน 2570</h1>');
    assert.match(th, /ชมห้องปฏิบัติการ/);
    assert.doesNotMatch(th, /See the labs/);
    assert.ok((await call('GET', '/edu/search?q=labs&lang=th')).data.includes(`href="/edu/${page.slug}"`), 'search finds either language');
    assert.ok((await call('GET', `/edu/search?q=${encodeURIComponent('ห้องปฏิบัติ')}&lang=en`)).data.includes(`href="/edu/${page.slug}"`));
    const news = (await call('GET', '/news?lang=en')).data;
    assert.match(news, /<strong class="st-card__title">Open day 2027<\/strong>/);
    await asAdmin();
    assert.equal((await call('POST', `/api/site/pages/${page.slug}/delete`, { body: {} })).status, 200);
  });

  await check('bilingual site: a post with no English yet shows its Thai text to English readers, marked lang="th", in a page that stays English', async () => {
    await asAdmin();
    const r = await call('POST', '/api/site/pages', { body: { title: { en: 'Results', th: 'ผลสอบ' }, blocks: [{ type: 'text', title: 'ประกาศ', body: 'ข้อความภาษาไทยล้วน' }], published: true } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    fs.writeFileSync(path.join(siteDir, 'pages', `${r.data.page.slug}.json`), JSON.stringify({ ...r.data.page, title: { en: '', th: 'ผลสอบ' } }));
    signOut();
    const en = (await call('GET', `/edu/${r.data.page.slug}?lang=en`)).data;
    assert.match(en, /<html lang="en"/);
    assert.equal(h1(en), '<h1 class="st-posthead__title" lang="th">ผลสอบ</h1>');
    assert.match(en, /id="bk-1" aria-labelledby="bk-1-title" lang="th">/);
    assert.match(en, /<a href="\/edu\/">Home<\/a>/, 'the page around it stays English');
    assert.match((await call('GET', '/news?lang=en')).data, /<strong class="st-card__title" lang="th">ผลสอบ<\/strong>/);
    await asAdmin();
    assert.equal((await call('POST', `/api/site/pages/${r.data.page.slug}/delete`, { body: {} })).status, 200);
  });

  await check('bilingual site: faculty pages show their intro, page names and blocks in the visitor\'s language', async () => {
    await asAdmin();
    assert.equal((await call('POST', '/api/site/faculties', { body: { code: 'bisci', faculty: { en: 'Faculty of Science', th: 'คณะวิทยาศาสตร์' } } })).status, 200);
    const saved = await call('POST', '/api/site/faculties/bisci', {
      body: {
        published: true, intro: { en: 'Science for all', th: 'วิทยาศาสตร์เพื่อทุกคน' },
        blocks: [{ type: 'text', title: { en: 'About', th: 'เกี่ยวกับ' }, body: { en: 'We teach.', th: 'เราสอน' } }],
        pages: [{ title: { en: 'Programmes', th: 'หลักสูตร' }, blocks: [{ type: 'list', title: { en: 'Degrees', th: 'ปริญญา' }, text: { en: 'BSc\n- Physics', th: 'ปริญญาตรี\n- ฟิสิกส์' } }] }],
      },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.deepEqual(saved.data.site.pages[0].blocks[0].text, { en: 'BSc\n- Physics', th: 'ปริญญาตรี\n- ฟิสิกส์' }, 'the editor gets each language\'s lines back');
    signOut();
    const en = (await call('GET', '/edu/bisci/?lang=en')).data;
    assert.match(en, /<p class="fc-hero__intro">Science for all<\/p>/);
    assert.match(en, /<a href="\/edu\/bisci\/1">Programmes<\/a>/);
    assert.match(en, /<a href="#bk-1">About<\/a>/);
    const th = (await call('GET', '/edu/bisci/1?lang=th')).data;
    assert.match(th, /<h1 class="st-posthead__title">หลักสูตร<\/h1>/);
    assert.match(th, /<li>ฟิสิกส์<\/li>/);
    assert.doesNotMatch(th, /Physics/);
    await asAdmin();
    assert.equal((await call('POST', '/api/site/faculties/bisci/delete', { body: {} })).status, 200);
  });

  await check('document categories: staff rename a category in both languages; unknown keys, empty English and students are refused; the change is in the history', async () => {
    await signIn('64000001', 'scholaryx-demo');
    assert.equal((await call('POST', '/api/staff/categories/academic', { body: { name: { en: 'x' } } })).status, 403);
    await signIn('staff-001', 'scholaryx-staff');
    const unknown = await call('POST', '/api/staff/categories/academic', { body: { name: { en: 'x', fr: 'y' } } });
    assert.deepEqual([unknown.status, unknown.data.fields && unknown.data.fields['name.fr']], [400, 'unknown_setting']);
    assert.equal((await call('POST', '/api/staff/categories/academic', { body: { name: { en: 'x' }, icon: 'evil' } })).status, 400);
    assert.equal((await call('POST', '/api/staff/categories/academic', { body: { name: { en: ' <> ', th: 'ไทย' } } })).data.fields.name, 'required');
    assert.equal((await call('POST', '/api/staff/categories/nope', { body: { name: { en: 'x' } } })).status, 404);
    const before = (await call('GET', '/api/categories')).data.categories.find((c) => c.id === 'academic');
    const r = await call('POST', '/api/staff/categories/academic', { body: { name: { en: 'Academic <b>records</b>' } } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual(r.data.category.name, { ...before.name, en: 'Academic brecords/b' }, 'Thai stays when only English is sent');
    assert.deepEqual((await call('GET', '/api/categories')).data.categories.find((c) => c.id === 'academic').name, r.data.category.name);
    assert.equal((await call('POST', '/api/staff/categories/academic', { body: { name: before.name } })).status, 200);
    await asAdmin();
    const audit = await call('GET', '/api/admin/audit/search?action=category_updated&limit=5');
    assert.ok(audit.data.entries.some((e) => e.action === 'category_updated' && e.name === 'academic'));
  });
}

module.exports = { bisiteUnitChecks, bisiteHttpChecks };
