'use strict';

/**
 * The university's own pages (/edu/ by default) and their back office (/site):
 *   - pages are made on the server, open to everyone; drafts stay hidden; search works without JavaScript
 *   - only admins and all-faculty staff may edit; only admins move the folder or switch it off
 *   - every piece of HTML is cleaned (scripts, handlers, javascript: links, outside pictures removed)
 *   - pictures must be WebP; clips must be real WebM (right DocType, open codecs, no hidden attachments,
 *     nothing glued on); clips are sent in byte ranges so they can be played from any point
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// ---------- A tiny WebM built by hand (the checker reads structure, not pictures) ----------
const vint = (n) => {
  if (n < 0x7f) return Buffer.from([0x80 | n]);
  if (n < 0x3fff) return Buffer.from([0x40 | (n >> 8), n & 0xff]);
  const b = Buffer.alloc(4);
  b.writeUInt32BE(0x10000000 | n);
  return b;
};
const el = (id, ...parts) => {
  const data = Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : p)));
  const idBuf = Buffer.from(id.toString(16).padStart(id > 0xffffff ? 8 : id > 0xffff ? 6 : id > 0xff ? 4 : 2, '0'), 'hex');
  return Buffer.concat([idBuf, vint(data.length), data]);
};
function webm({ docType = 'webm', codec = 'V_VP9', extra = [], tail = Buffer.alloc(0) } = {}) {
  const header = el(0x1a45dfa3, el(0x4286, Buffer.from([1])), el(0x4282, docType));
  const tracks = el(0x1654ae6b, el(0xae, el(0xd7, Buffer.from([1])), el(0x83, Buffer.from([1])), el(0x86, codec)));
  const cluster = el(0x1f43b675, el(0xe7, Buffer.from([0])), el(0xa3, Buffer.from([0x81, 0, 0, 0x80, 1, 2, 3, 4])));
  return Buffer.concat([header, el(0x18538067, el(0x1549a966, el(0x2ad7b1, Buffer.from([0x0f, 0x42, 0x40]))), tracks, cluster, ...extra), tail]);
}

async function siteChecks({ check, call, upload, signIn, signOut, files, siteDir }) {
  const asAdmin = () => signIn('admin', 'scholaryx-admin');
  const both = (v) => (typeof v === 'string' ? { en: v, th: v } : v);
  const page = (over = {}) => {
    const p = { slug: 'open-house', title: 'เปิดบ้าน 2570', summary: '', blocks: [{ type: 'text', title: '', body: 'มาเที่ยวกัน' }], cover: '', published: true, pinned: false, ...over };
    return { ...p, title: both(p.title) };
  };

  await check('university pages: /edu/ is made on the server and open to everyone', async () => {
    signOut();
    const r = await call('GET', '/edu/?lang=th');
    assert.equal(r.status, 200);
    assert.match(r.data, /<header class="st-head">/);
    assert.match(r.data, /<form class="st-search" action="\/edu\/search" method="get" role="search">/);
    assert.match(r.data, /<a href="\/news">ข่าวสาร<\/a>/, 'menu from settings');
    assert.equal((await call('GET', '/edu')).headers.get('location'), '/edu/');
    assert.match((await call('GET', '/edu/search?q=x')).data, /<meta name="robots" content="noindex, follow">/);
  });

  await check('university pages: only admins and all-faculty staff may edit', async () => {
    signOut();
    assert.equal((await call('GET', '/api/site')).status, 401);
    await signIn('64000001', 'scholaryx-demo');
    assert.equal((await call('GET', '/api/site')).status, 403);
    assert.equal((await call('GET', '/site')).status, 302);
    await signIn('staff-002', 'scholaryx-staff2');
    assert.equal((await call('GET', '/api/site')).status, 403, 'staff for one faculty only');
    await signIn('staff-001', 'scholaryx-staff');
    assert.equal((await call('GET', '/api/site')).status, 200);
    assert.equal((await call('GET', '/site')).status, 200);
  });

  await check('university pages: content is ready-made blocks only, every field filtered; HTML is never taken', async () => {
    await asAdmin();
    const field = async (blocks) => (await call('POST', '/api/site/pages', { body: page({ blocks }) })).data.fields || {};
    assert.equal((await field([{ type: 'html', html: '<script>alert(1)</script>' }]))['blocks.0'], 'bad_block', 'no free-form HTML block');
    assert.equal((await field([{ type: 'map', map: 'https://evil.example/maps?q=1&output=embed' }]))['blocks.0'], 'bad_map', 'maps only from Google');
    assert.equal((await field([{ type: 'contact', website: 'javascript:alert(1)' }]))['blocks.0'], 'bad_link');
    const saved = await call('POST', '/api/site/pages', {
      body: page({
        body: '<script>alert(1)</script><p>old free-form field</p>',
        blocks: [
          { type: 'text', title: '<b>หัว</b>', body: 'ย่อหน้า <script>alert(1)</script>\n\nสอง <img src=x onerror=alert(1)>', image: 'ffffffffffffffffffff.webp' },
          { type: 'list', title: 'หลักสูตร', text: 'ปริญญาตรี | 2 สาขา\n- ปฐมวัย\n- พลศึกษา' },
          { type: 'map', title: 'แผนที่', place: 'อาคาร 1', map: 'https://www.google.com/maps?q=13.75,100.5&z=14&output=embed' },
        ],
      }),
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    const kept = saved.data.page;
    assert.equal(kept.body, undefined, 'the free-form HTML field is gone');
    assert.doesNotMatch(JSON.stringify(kept.blocks), /[<>]/, '"<" and ">" are filtered out of every field');
    assert.equal(kept.blocks[0].title.th, 'bหัว/b');
    assert.deepEqual(kept.blocks[0].body.th, ['ย่อหน้า scriptalert(1)/script', 'สอง img src=x onerror=alert(1)']);
    assert.equal(kept.blocks[0].image, '', 'a picture must be one uploaded here');
    assert.deepEqual(kept.blocks[1].groups.th, [{ title: 'ปริญญาตรี', note: '2 สาขา', items: ['ปฐมวัย', 'พลศึกษา'] }]);
    assert.equal((await call('POST', '/api/site/sanitize', { body: { html: '<p>x</p>' } })).status, 404, 'no HTML import any more');
    const at = `/edu/${kept.slug}`;
    signOut();
    const shown = await call('GET', at, { raw: true });
    const html = Buffer.from(shown.data).toString('utf8');
    assert.equal(shown.status, 200);
    assert.doesNotMatch(html, /<script(?![^>]*application\/ld\+json)/);
    assert.doesNotMatch(html.slice(html.indexOf('<main')), /<[^>]*onerror=|<img src="?x/, 'typed tags stay plain text');
    assert.match(html, /<h2 class="bk__title" id="bk-1-title">bหัว\/b<\/h2>/);
    assert.match(html, /<ul class="bk-group__items"><li>ปฐมวัย<\/li><li>พลศึกษา<\/li><\/ul>/);
    assert.match(html, /<iframe class="bk-map__frame" src="https:\/\/www\.google\.com\/maps\?q=13\.75,100\.5&amp;z=14&amp;output=embed"[^>]+sandbox=/);
    assert.match(shown.headers.get('content-security-policy'), /frame-src https:\/\/www\.google\.com$/, 'a page with a map may show Google\'s frame');
    assert.doesNotMatch((await call('GET', '/edu/', { raw: true })).headers.get('content-security-policy'), /frame-src/, 'other pages may not');
    assert.match(html, /"@type":"Article"/);
    assert.ok((await call('GET', '/edu/')).data.includes(`href="${at}"`), 'listed on the home page');
    assert.ok((await call('GET', '/edu/search?q=เปิดบ้าน')).data.includes(`href="${at}"`), 'found by search');
    await asAdmin();
    const draft = (await call('POST', '/api/site/pages', { body: page({ title: 'ร่าง', published: false }) })).data.page.slug;
    signOut();
    assert.equal((await call('GET', `/edu/${draft}`)).status, 404);
    assert.ok(!(await call('GET', '/sitemap.xml')).data.includes(`/edu/${draft}<`));
    assert.ok((await call('GET', '/sitemap.xml')).data.includes(`${at}</loc>`));
  });

  await check('university pages: a title or category cut at its limit in the middle of an emoji never breaks the post (or the server)', async () => {
    await asAdmin();
    const saved = await call('POST', '/api/site/pages', { body: page({ slug: '', title: `${'a'.repeat(149)}😀`, categories: [`${'b'.repeat(39)}😀`] }) });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(saved.data.page.title.en), 'no half character is kept');
    assert.ok(saved.data.page.title.en.startsWith('aaa'));
    signOut();
    for (let i = 0; i < 2; i += 1) assert.equal((await call('GET', `/edu/${saved.data.page.slug}`)).status, 200, 'the post opens, again and again');
    assert.equal((await call('GET', '/edu/')).status, 200, 'the server is still up');
  });

  await check('university pages: posts are numbered in order, never reused; the home page stays at /edu/', async () => {
    await asAdmin();
    const a = (await call('POST', '/api/site/pages', { body: page({ slug: 'my-own-name' }) })).data.page.slug;
    assert.match(a, /^[1-9]\d*$/, 'the address the form sends is ignored');
    const b = (await call('POST', '/api/site/pages', { body: page() })).data.page.slug;
    assert.equal(Number(b), Number(a) + 1);
    const edited = await call('POST', '/api/site/pages', { body: page({ original: b, slug: 'other', title: 'แก้ชื่อเรื่อง' }) });
    assert.equal(edited.data.page.slug, b, 'editing keeps the number');
    await call('POST', `/api/site/pages/${b}/delete`, { body: {} });
    const c = (await call('POST', '/api/site/pages', { body: page() })).data.page.slug;
    assert.equal(Number(c), Number(b) + 1, 'a deleted number is not given again');
    assert.equal((await call('POST', '/api/site/pages', { body: page({ title: ' ', original: a }) })).data.fields.title, 'required');
    assert.equal((await call('POST', '/api/site/pages', { body: page({ original: '999999' }) })).status, 404);
    const home = await call('POST', '/api/site/pages', { body: page({ slug: 'index', title: 'ยินดีต้อนรับ', blocks: [{ type: 'text', body: 'หน้าแรกมหาวิทยาลัย' }] }) });
    assert.equal(home.data.page.slug, 'index');
    signOut();
    assert.match((await call('GET', '/edu/')).data, /หน้าแรกมหาวิทยาลัย/);
    assert.equal((await call('GET', '/edu/index')).status, 404, 'the home page lives at /edu/ only');
    assert.equal((await call('GET', '/edu/my-own-name')).status, 404);

    // Posts saved under a name before numbering get numbers (oldest first) and their old links lead there.
    const { createSitePages } = require('../../server/lib/site-pages');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-site-'));
    fs.mkdirSync(path.join(dir, 'pages'));
    const old = (slug, createdAt) => fs.writeFileSync(path.join(dir, 'pages', `${slug}.json`), JSON.stringify({ title: slug, body: '<p>x</p>', createdAt }));
    old('newer-post', '2026-02-01T00:00:00.000Z');
    old('older-post', '2026-01-01T00:00:00.000Z');
    fs.writeFileSync(path.join(dir, 'views.json'), JSON.stringify({ 'older-post': 7 }));
    const moved = createSitePages(dir);
    assert.deepEqual(moved.list().map((p) => p.slug).sort(), ['1', '2']);
    assert.equal(moved.get('1').title.en, 'older-post');
    assert.equal(moved.movedTo('older-post'), '1');
    assert.equal(moved.movedTo('newer-post'), '2');
    assert.equal(moved.views.get('1'), 7, 'the count moves with the post');
    assert.equal(createSitePages(dir).nextNumber(), '3', 'numbering goes on after a restart');
    fs.rmSync(dir, { recursive: true, force: true });

    // Stopped half-way (the number written down and the copy made, the old file not yet removed):
    // the next start finishes that move instead of numbering the post a second time.
    const half = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-site-'));
    fs.mkdirSync(path.join(half, 'pages'));
    const post = { title: 'half', body: '<p>x</p>', createdAt: '2026-01-01T00:00:00.000Z' };
    fs.writeFileSync(path.join(half, 'pages', 'half-moved.json'), JSON.stringify(post));
    fs.writeFileSync(path.join(half, 'pages', '1.json'), JSON.stringify(post));
    fs.writeFileSync(path.join(half, 'ids.json'), JSON.stringify({ last: 1, moved: { 'half-moved': '1' } }));
    assert.deepEqual(createSitePages(half).list().map((p) => p.slug), ['1'], 'no second copy');
    fs.rmSync(half, { recursive: true, force: true });
  });

  await check('university pages: pictures must be WebP, clips must be real WebM', async () => {
    await asAdmin();
    const img = await upload('/api/site/media/image', await files.makeWebp(64, 48), 'pic.webp');
    assert.equal(img.status, 200, JSON.stringify(img.data));
    assert.match(img.data.url, /^\/media\/[0-9a-f]{20}\.webp$/);
    assert.equal((await upload('/api/site/media/image', files.PNG, 'pic.png')).status, 415);
    const clip = await upload('/api/site/media/video', webm(), 'clip.webm');
    assert.equal(clip.status, 200, JSON.stringify(clip.data));
    assert.match(clip.data.url, /^\/media\/[0-9a-f]{20}\.webm$/);
    assert.equal((await upload('/api/site/media/video', webm({ docType: 'matroska' }), 'clip.webm')).data.error, 'file_type_not_allowed');
    assert.equal((await upload('/api/site/media/video', webm({ codec: 'V_MPEG4/ISO/AVC' }), 'clip.webm')).data.error, 'video_codec_not_allowed');
    assert.equal((await upload('/api/site/media/video', webm({ extra: [el(0x1941a469, 'hidden.exe')] }), 'clip.webm')).data.error, 'file_unsafe', 'attachments inside');
    assert.equal((await upload('/api/site/media/video', webm({ tail: Buffer.from('PK\x03\x04 zip') }), 'clip.webm')).data.error, 'file_unsafe', 'data glued on');
    assert.equal((await upload('/api/site/media/video', files.PDF.ok, 'clip.webm')).status, 415);
    assert.equal((await upload('/api/site/media/video', webm(), 'clip.webm.js')).data.error, 'file_name_unsafe');
    const holder = await call('POST', '/api/site/pages', { body: page({ title: 'คลิป', published: true, blocks: [{ type: 'video', title: '', video: clip.data.file, caption: '' }] }) });
    assert.equal(holder.status, 200, JSON.stringify(holder.data));
    signOut();
    const whole = await call('GET', clip.data.url, { raw: true });
    assert.equal(whole.headers.get('content-type'), 'video/webm');
    assert.equal(whole.headers.get('cache-control'), 'public, max-age=300, must-revalidate');
    const part = await call('GET', clip.data.url, { raw: true, headers: { Range: 'bytes=0-9' } });
    assert.equal(part.status, 206);
    assert.equal(part.data.byteLength, 10);
    assert.equal((await call('GET', '/media/../../config/app.json')).status, 404);
    await asAdmin();
    assert.equal((await call('POST', `/api/site/pages/${holder.data.page.slug}/delete`, { body: {} })).status, 200);
    signOut();
  });

  await check('university pages: highlights, news board in fixed rows, all-news pages', async () => {
    await asAdmin();
    for (let i = 1; i <= 14; i += 1) {
      const r = await call('POST', '/api/site/pages', { body: page({ title: `ข่าวที่ ${i}`, summary: `สรุปข่าว ${i}`, categories: i % 2 ? ['ประกาศ'] : [], pinned: i === 3 || i === 5 }) });
      assert.equal(r.status, 200, JSON.stringify(r.data));
    }
    signOut();
    const home = (await call('GET', '/edu/?lang=th')).data;
    const section = (id) => (new RegExp(`<section class="st-section st-board" aria-labelledby="${id}">([\\s\\S]*?)</section>`).exec(home) || [])[1] || '';
    const highlight = section('st-highlight');
    assert.match(highlight, /<article class="st-feature">/);
    assert.match(highlight, /อ่านต่อ/);
    assert.match(highlight, /href="\/news\?pinned=1"/, 'two pinned posts: "See all" lists them');
    const featured = /<h3 class="st-feature__title"><a href="(\/edu\/[a-z0-9-]+)">/.exec(highlight)[1];
    const board = section('st-latest');
    assert.equal(board.match(/class="st-card"/g).length, 8, 'two rows of four');
    assert.ok(!board.includes(`href="${featured}"`), 'the highlighted post is not repeated on the board');
    assert.match(board, /<span class="st-card__tag">ประกาศ<\/span>/, 'category label');
    assert.match(board, /<a class="st-board__all" href="\/news">ดูทั้งหมด/);
    assert.match(board, /ดูเพิ่มเติม/);

    const first = (await call('GET', '/news')).data;
    assert.equal(first.match(/class="st-card"/g).length, 12);
    assert.match(first, /หน้า 1 จาก 2/);
    assert.match(first, /href="\/news\?page=2" rel="next"/);
    assert.match(first, /<meta name="robots" content="index, follow">/);
    const second = (await call('GET', '/news?page=2')).data;
    assert.match(second, /href="\/news" rel="prev"/);
    assert.match(second, /<meta name="robots" content="noindex, follow">/);
    assert.match((await call('GET', '/news?page=../x')).data, /หน้า 1 จาก 2/, 'odd page numbers fall back to the first');
    const pinned = (await call('GET', '/news?pinned=1')).data;
    assert.equal(pinned.match(/class="st-card"/g).length, 2);
    assert.match(pinned, /ไฮไลต์/);
    assert.match(first, /<a href="\/news" aria-current="page">/, 'the menu lights up News');
    const old = await call('GET', '/edu/posts?page=2');
    assert.equal(old.status, 301, '/edu/posts is the same list as /news');
    assert.equal(old.headers.get('location'), '/news?page=2');
    assert.match((await call('GET', '/sitemap.xml')).data, /\/news<\/loc>/);
  });

  await check('university pages: a post shows its details, categories, views, files to download and sharing', async () => {
    await asAdmin();
    const pdf = await upload('/api/site/media/file', files.PDF.ok, 'ประกาศผล.pdf');
    assert.equal(pdf.status, 200, JSON.stringify(pdf.data));
    assert.match(pdf.data.url, /^\/media\/[0-9a-f]{20}\.pdf$/);
    assert.equal(pdf.data.name, 'ประกาศผล.pdf');
    assert.equal((await upload('/api/site/media/file', files.PDF.javascript, 'x.pdf')).data.error, 'file_unsafe', 'a PDF that runs scripts');
    assert.equal((await upload('/api/site/media/file', files.PDF.launch, 'x.pdf')).data.error, 'file_unsafe', 'a PDF that opens programs');
    assert.equal((await upload('/api/site/media/file', webm(), 'x.pdf')).status, 415);
    const saved = await call('POST', '/api/site/pages', {
      body: page({
        title: 'ประกาศผลการคัดเลือก', categories: 'ข่าวรับสมัครงาน, ประกาศผลสอบ, ข่าวรับสมัครงาน',
        attachments: [{ file: pdf.data.file, name: 'ประกาศผล.pdf', size: pdf.data.size }, { file: 'ffffffffffffffffffff.pdf', name: 'ปลอม.pdf' }],
      }),
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.deepEqual(saved.data.page.categories, ['ข่าวรับสมัครงาน', 'ประกาศผลสอบ'], 'the same category once');
    assert.equal(saved.data.page.attachments.length, 1, 'only files really uploaded here');
    const post = `/edu/${saved.data.page.slug}`;
    signOut();
    const first = (await call('GET', `${post}?lang=th`)).data;
    assert.match(first, /<h1 class="st-posthead__title">ประกาศผลการคัดเลือก<\/h1>/);
    assert.match(first, /<a href="\/news\?cat=%E0[^"]+">ข่าวรับสมัครงาน<\/a>, <a href="\/news\?cat=/);
    assert.match(first, /จำนวนผู้ชม 1</);
    assert.match(first, new RegExp(`<a class="btn st-download" href="${pdf.data.url}" download="ประกาศผล\\.pdf">`));
    assert.ok(first.includes(`%2Fedu%2F${saved.data.page.slug}"`) && /href="https:\/\/www\.facebook\.com\/sharer\/sharer\.php\?u=http%3A%2F%2F/.test(first), 'share link with the full address');
    assert.match(first, /social-plugins\.line\.me\/lineit\/share\?url=/);
    assert.match((await call('GET', post)).data, /จำนวนผู้ชม 1</, 'reading again a moment later counts once');
    assert.match((await call('GET', post, { headers: { 'User-Agent': 'Googlebot/2.1' } })).data, /จำนวนผู้ชม 1</, 'robots are not counted');
    const file = await call('GET', pdf.data.url, { raw: true });
    assert.equal(file.headers.get('content-type'), 'application/pdf');
    assert.equal(file.headers.get('content-disposition'), 'attachment', 'handed over as a download');
    const inCategory = (await call('GET', `/news?cat=${encodeURIComponent('ประกาศผลสอบ')}`)).data;
    assert.equal(inCategory.match(/class="st-card"/g).length, 1);
    assert.match(inCategory, /<h1 class="st-board__title" id="st-all">ประกาศผลสอบ<\/h1>/);
    assert.match(inCategory, /<meta name="robots" content="noindex, follow">/);
    await asAdmin();
    const list = await call('GET', '/api/site');
    assert.equal(list.data.pages.find((p) => p.slug === saved.data.page.slug).views, 1, 'the back office sees the count');
  });

  await check('university pages: footer with address, contact and links, edited at /site', async () => {
    signOut();
    const shown = (await call('GET', '/edu/?lang=th')).data;
    assert.match(shown, /<footer class="st-foot">/);
    assert.match(shown, /<a href="mailto:edu@example\.edu">/, 'from the install\'s own config');
    assert.match(shown, /ถนนตัวอย่าง<br>/, 'address keeps its lines');
    assert.match(shown, /Scholaryx · Powered by <strong>ArkadianHaus<\/strong>/);
    assert.doesNotMatch((await call('GET', '/')).data, /st-foot/, 'the front page keeps its one-screen footer');
    await asAdmin();
    const bad = async (footer) => (await call('POST', '/api/site/settings', { body: { footer } })).data.fields || {};
    assert.equal((await bad({ email: 'not-an-email' }))['footer.email'], 'bad_email');
    assert.equal((await bad({ email: 'a?cc=someone@x.co' }))['footer.email'], 'bad_email', 'no extra mail headers');
    assert.equal((await bad({ email: 'a@x.co, b@x.co, c@x.co, d@x.co' }))['footer.email'], 'too_many');
    assert.equal((await bad({ links: [{ name: { th: 'x' }, url: 'javascript:alert(1)' }] }))['footer.links'], 'bad_link');
    const saved = await call('POST', '/api/site/settings', {
      body: { footer: { address: { th: 'บรรทัดหนึ่ง\n<script>alert(1)</script>', en: '' }, phone: '0 2000 0000 ต่อ 1', email: 'info@example.org', links: [{ name: { th: 'แผนที่', en: 'Map' }, url: 'https://example.org/map' }] } },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    signOut();
    const news = (await call('GET', '/news?lang=en')).data;
    assert.match(news, /0 2000 0000 ต่อ 1/);
    assert.match(news, /href="https:\/\/example\.org\/map" target="_blank" rel="noopener noreferrer">.*<span>Map<\/span>/);
    assert.match(news, /บรรทัดหนึ่ง<br>scriptalert\(1\)\/script/, 'English empty: the Thai address, with < > removed');
    assert.doesNotMatch(news, /<script>alert/);
  });

  await check('faculty pages: each faculty edits only its own page and folder; admins add and remove them', async () => {
    const eng = { code: 'engineering', faculty: { th: 'คณะวิศวกรรมศาสตร์', en: 'Faculty of Engineering' } };
    await signIn('staff-002', 'scholaryx-staff2'); // staff of the Faculty of Engineering only
    assert.equal((await call('POST', '/api/site/faculties', { body: eng })).status, 403, 'only admins and all-faculty staff add a faculty page');
    await asAdmin();
    assert.equal((await call('POST', '/api/site/faculties', { body: { ...eng, code: 'Bad!' } })).data.fields.code, 'bad_code');
    assert.equal((await call('POST', '/api/site/faculties', { body: { ...eng, code: 'news' } })).data.fields.code, 'code_taken');
    assert.equal((await call('POST', '/api/site/faculties', { body: eng })).status, 200);
    assert.equal((await call('POST', '/api/site/faculties', { body: eng })).data.fields.code, 'code_taken');
    assert.equal((await call('POST', '/api/site/faculties', { body: { code: 'business', faculty: { th: 'คณะบริหารธุรกิจ', en: 'Faculty of Business' } } })).status, 200);
    const businessPic = await upload('/api/site/faculties/business/media/image', await files.makeWebp(40, 30), 'b.webp');
    signOut();
    assert.equal((await call('GET', '/edu/engineering/')).status, 404, 'not published yet');

    await signIn('staff-002', 'scholaryx-staff2');
    const mine = (await call('GET', '/api/site/faculties')).data;
    assert.deepEqual(mine.faculties.map((f) => f.code), ['engineering'], 'only their own faculty');
    assert.equal(mine.canManage, false);
    assert.equal((await call('GET', '/site')).status, 200, 'faculty staff open the back office');
    assert.equal((await call('GET', '/api/site')).status, 403, 'but not the university pages');
    assert.equal((await call('GET', '/api/site/faculties/business')).status, 404, 'another faculty is not even found');
    assert.equal((await upload('/api/site/faculties/business/media/image', await files.makeWebp(40, 30), 'x.webp')).status, 404, 'nor its folder');
    assert.equal((await call('POST', '/api/site/faculties/engineering/delete', { body: {} })).status, 403);
    const pic = await upload('/api/site/faculties/engineering/media/image', await files.makeWebp(64, 48), 'eng.webp');
    assert.equal(pic.status, 200, JSON.stringify(pic.data));
    assert.match(pic.data.url, /^\/media\/engineering\/[0-9a-f]{20}\.webp$/);
    assert.equal((await call('POST', '/api/site/faculties/engineering', { body: { blocks: [{ type: 'map', map: 'https://evil.example/x' }] } })).data.fields['blocks.0'], 'bad_map');
    const content = {
      faculty: { th: 'ชื่ออื่น', en: 'Other' },
      intro: 'สร้างวิศวกร <script>',
      website: 'https://eng.example.ac.th',
      cover: pic.data.file,
      published: true,
      blocks: [
        { type: 'text', title: 'รู้จักคณะ', body: 'ปรัชญา\n\nวิสัยทัศน์', image: pic.data.file, side: 'right' },
        { type: 'image', title: 'รูปของคณะอื่น', image: businessPic.data.file },
        { type: 'list', title: 'หลักสูตร', text: 'ปริญญาตรี\n- วิศวกรรมคอมพิวเตอร์' },
        { type: 'map', title: 'แผนที่', place: 'อาคารวิศวะ', map: 'https://www.google.com/maps?q=13.75,100.5&output=embed' },
        { type: 'contact', title: 'ติดต่อ', phone: '0 2000 0000', email: 'eng@example.ac.th' },
      ],
      pages: [
        { title: { en: 'About the faculty', th: 'เกี่ยวกับคณะ' }, blocks: [{ type: 'text', title: 'ประวัติ', body: 'ก่อตั้งปี 2550' }] },
        { title: { en: 'Draft', th: 'ร่าง' }, published: false, blocks: [] },
      ],
    };
    const noName = await call('POST', '/api/site/faculties/engineering', { body: { ...content, pages: [...content.pages, { title: '', blocks: [] }] } });
    assert.equal(noName.data.fields['pages.2.title'], 'required', 'every page needs a name');
    const saved = await call('POST', '/api/site/faculties/engineering', { body: content });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.site.faculty.th, 'คณะวิศวกรรมศาสตร์', 'a faculty cannot rename itself');
    assert.equal(saved.data.site.intro.th, 'สร้างวิศวกร script');
    assert.equal(saved.data.site.blocks[1].image, '', 'a picture from another faculty\'s folder is not taken');
    assert.deepEqual(saved.data.site.pages.map((p) => p.id), ['1', '2'], 'pages are numbered');
    const again = await call('POST', '/api/site/faculties/engineering', { body: { ...content, pages: [saved.data.site.pages[0], { title: { en: 'Programmes', th: 'หลักสูตร' }, blocks: [] }] } });
    assert.deepEqual(again.data.site.pages.map((p) => p.id), ['1', '3'], 'a removed page\'s number is not given again');

    signOut();
    assert.equal((await call('GET', '/edu/engineering')).headers.get('location'), '/edu/engineering/');
    assert.equal((await call('GET', '/edu/engineering/index')).headers.get('location'), '/edu/engineering/');
    const shown = await call('GET', '/edu/engineering/?lang=th', { raw: true });
    const html = Buffer.from(shown.data).toString('utf8');
    assert.equal(shown.status, 200);
    assert.match(html, /<h1 class="fc-hero__name">คณะวิศวกรรมศาสตร์<\/h1>/);
    assert.match(html, /<header class="st-head fc-head">/, 'its own header, like a site of its own');
    assert.doesNotMatch(html, /action="\/edu\/search"/, 'not the university\'s menu');
    assert.match(html, /<a class="fc-top__back" href="\/edu\/">/, 'with a way back to the university');
    assert.match(html, /<li class="st-menu__item"><a href="\/edu\/engineering\/1">เกี่ยวกับคณะ<\/a><\/li>/, 'its pages make its menu');
    assert.match(html, /<a href="#bk-1">รู้จักคณะ<\/a>/, 'block headings become the page\'s own jumps');
    assert.match(html, /<a class="btn st-cta" href="https:\/\/eng\.example\.ac\.th" target="_blank"/);
    assert.match(html, /<h2 class="st-foot__title" id="fc-foot-contact">/, 'its footer shows its contact block');
    const sub = (await call('GET', '/edu/engineering/1')).data;
    assert.match(sub, /<h1 class="st-posthead__title">เกี่ยวกับคณะ<\/h1>/);
    assert.match(sub, /<a href="\/edu\/engineering\/1" aria-current="page">/);
    assert.equal((await call('GET', '/edu/engineering/3')).status, 200);
    assert.equal((await call('GET', '/edu/engineering/2')).status, 404, 'a removed page');
    assert.equal((await call('GET', '/edu/engineering/99')).status, 404);
    assert.ok(html.includes(`src="${pic.data.url}"`));
    assert.match(shown.headers.get('content-security-policy'), /frame-src https:\/\/www\.google\.com/);
    assert.doesNotMatch(html, /<script(?![^>]*application\/ld\+json)/);
    assert.equal((await call('GET', pic.data.url, { raw: true })).headers.get('content-type'), 'image/webp');
    assert.equal((await call('GET', pic.data.url.replace('/engineering/', '/business/'))).status, 404, 'each faculty\'s files are in its own folder');
    assert.equal((await call('GET', '/media/engineering/../../config/app.json')).status, 404);
    const programs = (await call('GET', '/programs?lang=th')).data;
    assert.match(programs, /<a class="st-card dir-card" href="\/edu\/engineering\/">/, 'the faculties page shows a card for each faculty website');
    assert.doesNotMatch(programs, /href="\/edu\/business\/"/, 'not one that is not published');
    assert.match((await call('GET', '/sitemap.xml')).data, /\/edu\/engineering\/<\/loc>/);

    // Offices, institutes and units get websites the same way, each kept to its own staff and folder.
    await asAdmin();
    assert.equal((await call('POST', '/api/site/faculties', { body: { code: 'registrar', kind: 'institute', faculty: { th: 'สำนักทะเบียนและประมวลผล', en: 'Office of Registration' } } })).status, 200);
    assert.equal((await call('POST', '/api/site/faculties/registrar', { body: { published: true, blocks: [{ type: 'text', title: 'บริการ', body: 'ลงทะเบียน' }] } })).status, 200);
    await signIn('staff-002', 'scholaryx-staff2');
    assert.equal((await call('GET', '/api/site/faculties/registrar')).status, 404, 'engineering staff cannot reach the registrar\'s website');
    signOut();
    const units = (await call('GET', '/units?lang=th')).data;
    assert.match(units, /<h2 class="dir-group__title" id="dir-0">สำนัก\/สถาบัน<\/h2>/);
    assert.match(units, /<a class="st-card dir-card" href="\/edu\/registrar\/">/);
    assert.doesNotMatch((await call('GET', '/programs')).data, /\/edu\/registrar\//, 'units are not listed as faculties');
    assert.equal((await call('GET', '/edu/registrar/')).status, 200);

    await asAdmin();
    assert.equal((await call('POST', '/api/site/faculties/business/delete', { body: {} })).status, 200);
    assert.equal((await call('GET', businessPic.data.url)).status, 404, 'its folder goes with it');
  });

  await check('faculty pages: contact details (phone, email, Facebook, website) are checked, kept and shown in its footer', async () => {
    await signIn('staff-002', 'scholaryx-staff2'); // the faculty's own staff may set them
    // The editor sends the whole site back, as it does here; only the contact details change.
    const { contact: before, ...rest } = (await call('GET', '/api/site/faculties/engineering')).data.site;
    assert.deepEqual(before, { phone: '', email: '', facebook: '', link: '' }, 'a site saved before has empty details');
    const save = (contact) => call('POST', '/api/site/faculties/engineering', { body: { ...rest, contact } });
    const good = { phone: '032-708621 ต่อ 1102', email: 'eng.office@example.ac.th', facebook: 'https://www.facebook.com/วิศวะตัวอย่าง', link: 'https://eng.example.ac.th/' };
    const bad = [
      ['phone', '<b>0 2000 0000</b>', 'bad_phone'],
      ['phone', 'โทรหาเราได้เลย', 'bad_phone'], // no number in it
      ['phone', '0'.repeat(61), 'bad_phone'],
      ['email', 'eng@', 'bad_email'],
      ['email', 'eng office@example.ac.th', 'bad_email'],
      ['facebook', 'https://evil.example/facebook.com', 'bad_facebook'],
      ['facebook', 'https://facebook.com.evil.example/page', 'bad_facebook'],
      ['facebook', 'http://www.facebook.com/eng', 'bad_facebook'],
      ['facebook', 'javascript:alert(1)', 'bad_facebook'],
      ['link', 'http://eng.example.ac.th', 'bad_https'],
      ['link', '/edu/engineering/', 'bad_https'],
      ['link', 'https://user:secret@eng.example.ac.th', 'bad_https'],
      ['link', 'javascript:alert(1)', 'bad_https'],
    ];
    for (const [key, value, code] of bad) {
      const r = await save({ ...good, [key]: value });
      assert.equal(r.status, 400, `${key}: ${value}`);
      assert.deepEqual(r.data.fields, { [`contact.${key}`]: code }, `${key}: ${value} is reported on its own field`);
    }
    assert.deepEqual((await call('GET', '/api/site/faculties/engineering')).data.site.contact, { phone: '', email: '', facebook: '', link: '' }, 'nothing was saved by a refused form');

    const saved = await save(good);
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.deepEqual(saved.data.site.contact, { ...good, facebook: `https://www.facebook.com/${encodeURIComponent('วิศวะตัวอย่าง')}` }, 'links are kept %-encoded, like every link');
    const kept = await call('POST', '/api/site/faculties/engineering', { body: rest });
    assert.deepEqual(kept.data.site.contact, saved.data.site.contact, 'a form without contact details keeps the saved ones');
    assert.deepEqual((await save({ phone: '', email: '', facebook: '', link: '' })).data.site.contact, { phone: '', email: '', facebook: '', link: '' }, 'empty fields clear them');
    assert.equal((await save({ phone: '0 2000 0000 "สำนักงานคณบดี" & ฝ่ายวิชาการ', email: 'Dean@Example.ac.th' })).status, 200);

    signOut();
    const html = (await call('GET', '/edu/engineering/?lang=th')).data;
    assert.match(html, /<a href="tel:020000000">0 2000 0000 &quot;สำนักงานคณบดี&quot; &amp; ฝ่ายวิชาการ<\/a>/, 'the phone is escaped, its link has digits only');
    assert.match(html, /<a href="mailto:Dean@Example\.ac\.th">Dean@Example\.ac\.th<\/a><br><a href="mailto:eng@example\.ac\.th">/, 'its own email first, then the contact block\'s');
    assert.doesNotMatch(html, /สำนักงานคณบดี"/, 'no raw quote from the phone reaches the page');
    await signIn('staff-002', 'scholaryx-staff2');
    await save(good);
    signOut();
    const shown = (await call('GET', '/edu/engineering/1?lang=en')).data;
    assert.match(shown, /<a href="tel:032708621">032-708621 ต่อ 1102<\/a>/, 'the extension is not dialled');
    assert.match(shown, /<a href="mailto:eng\.office@example\.ac\.th">eng\.office@example\.ac\.th<\/a>/);
    assert.match(shown, /<a href="https:\/\/www\.facebook\.com\/%E0%B8%A7[^"]*" target="_blank" rel="noopener noreferrer">facebook\.com\/วิศวะตัวอย่าง<\/a>/, 'Facebook opens in a new tab, readable');
    assert.match(shown, /<a href="https:\/\/eng\.example\.ac\.th\/" target="_blank" rel="noopener noreferrer">eng\.example\.ac\.th<\/a>/);

    // A site saved before contact details existed still opens, with every key an empty string.
    const old = path.join(siteDir, 'faculties', 'oldstyle');
    fs.mkdirSync(old, { recursive: true });
    fs.writeFileSync(path.join(old, 'site.json'), JSON.stringify({ code: 'oldstyle', kind: 'division', faculty: { th: 'กองเก่า <b>', en: 'Old Division' }, published: true, blocks: [{ type: 'contact', title: 'ติดต่อ', phone: '1669' }] }));
    await signIn('admin', 'scholaryx-admin');
    assert.deepEqual((await call('GET', '/api/site/faculties/oldstyle')).data.site.contact, { phone: '', email: '', facebook: '', link: '' });
    signOut();
    const page = await call('GET', '/edu/oldstyle/?lang=th');
    assert.equal(page.status, 200);
    assert.match(page.data, /<h1 class="fc-hero__name">กองเก่า b<\/h1>/);
    assert.match(page.data, /<a href="tel:1669">1669<\/a>/, 'the contact block\'s phone is a link too');
    assert.doesNotMatch(page.data, /social\.svg#facebook"\/><\/svg><span><a/, 'no Facebook row without a Facebook page');
    await signIn('admin', 'scholaryx-admin');
    assert.equal((await call('POST', '/api/site/faculties/oldstyle/delete', { body: {} })).status, 200);
  });

  await check('university pages: a menu item may open a short list; counts and links are checked', async () => {
    await asAdmin();
    const menu = [
      { name: { th: 'เกี่ยวกับ', en: 'About' }, url: '', children: [{ name: { th: 'ประวัติ', en: 'History' }, url: '/edu/1' }, { name: { th: 'ประกาศ', en: 'Notices' }, url: '/news?cat=ประกาศ' }] },
      { name: { th: 'ติดต่อเรา', en: 'Contact' }, url: '#st-foot-contact' },
    ];
    const saved = await call('POST', '/api/site/settings', { body: { menu } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.settings.menu[0].children[1].url, '/news?cat=%E0%B8%9B%E0%B8%A3%E0%B8%B0%E0%B8%81%E0%B8%B2%E0%B8%A8', 'Thai in a link is %-encoded');
    const many = (n) => Array.from({ length: n }, (_, i) => ({ name: { th: `m${i}` }, url: '/news' }));
    const field = async (m) => ((await call('POST', '/api/site/settings', { body: { menu: m } })).data.fields || {}).menu;
    assert.equal(await field(many(9)), 'too_many_menu', 'at most 8 main items');
    assert.equal(await field([{ name: { th: 'x' }, url: '', children: many(11) }]), 'too_many_sub', 'at most 10 under one item');
    assert.equal(await field([{ name: { th: 'x' }, url: '' }]), 'bad_link', 'no link and no list');
    assert.equal(await field([{ name: { th: 'x' }, url: '/a', children: [{ name: { th: 'y' }, url: 'javascript:alert(1)' }] }]), 'bad_link');
    signOut();
    const html = (await call('GET', '/edu/?lang=en')).data;
    assert.match(html, /<li class="st-menu__item st-menu__item--sub"><a href="\/edu\/1">About<\/a>/, 'a main item without its own link opens the first item of its list');
    assert.match(html, /<ul class="st-sub"><li><a href="\/edu\/1">History<\/a><\/li><li><a href="\/news\?cat=%E0/);
    assert.match(html, /<a href="#st-foot-contact">Contact<\/a>/);
    assert.match(html, /<label class="st-menu__open" for="st-menu-toggle">/, 'a Menu button for narrow windows');
  });

  await check('university pages: staff edit the menu; only admins move the folder', async () => {
    await signIn('staff-001', 'scholaryx-staff');
    const staff = await call('POST', '/api/site/settings', {
      body: { folder: 'campus', enabled: false, cta: { label: { th: 'สมัครเรียน', en: 'Apply' }, url: '/login' }, menu: [{ name: { th: 'ติดต่อ', en: 'Contact' }, url: '/edu/contact' }], slides: [] },
    });
    assert.equal(staff.status, 200, JSON.stringify(staff.data));
    assert.equal(staff.data.settings.folder, 'edu', 'staff cannot move the folder');
    assert.equal(staff.data.settings.enabled, true);
    assert.equal(staff.data.settings.menu[0].url, '/edu/contact');
    await asAdmin();
    assert.equal((await call('POST', '/api/site/settings', { body: { folder: 'admin' } })).data.fields.folder, 'folder_taken');
    assert.equal((await call('POST', '/api/site/settings', { body: { menu: [{ name: { th: 'x' }, url: 'javascript:1' }] } })).data.fields.menu, 'bad_link');
    assert.equal((await call('POST', '/api/site/settings', { body: { folder: 'campus' } })).data.error, 'proof_needed', 'moving the folder needs the password');
    assert.equal((await call('POST', '/api/site/settings', { body: { folder: 'campus', password: 'scholaryx-admin' } })).status, 200);
    signOut();
    assert.equal((await call('GET', '/campus/')).status, 200);
    assert.equal((await call('GET', '/edu/')).status, 404);
    await asAdmin();
    assert.equal((await call('POST', '/api/site/settings', { body: { folder: 'edu', password: 'scholaryx-admin' } })).status, 200);
  });

  await check('sign-in screens: the logo leads to the university website, wherever it is, or the front page when it is off', async () => {
    const logoLink = async (page) => ((await call('GET', page)).data.match(/<a class="auth__home"[^>]*>/) || [''])[0];
    signOut();
    for (const page of ['/login', '/forgot']) {
      const r = await call('GET', page);
      if (r.status !== 200) continue; // "forgot password" only exists when email is set up
      assert.match(await logoLink(page), /href="\/edu\/"/, page);
      assert.ok(!r.data.includes('data-site-home'), page);
    }
    await asAdmin();
    assert.equal((await call('POST', '/api/site/settings', { body: { folder: 'campus', password: 'scholaryx-admin' } })).status, 200);
    signOut();
    assert.match(await logoLink('/login'), /href="\/campus\/"/);
    await asAdmin();
    assert.equal((await call('POST', '/api/site/settings', { body: { folder: 'edu', password: 'scholaryx-admin' } })).status, 200);
    assert.equal((await call('POST', '/api/admin/features', { body: { changes: { website: false }, password: 'scholaryx-admin' } })).status, 200);
    signOut();
    const front = (await call('GET', '/')).status === 200;
    assert.equal(await logoLink('/login'), front ? '<a class="auth__home" href="/" data-i18n-label="error.home" aria-label="กลับหน้าแรก">' : '');
    await asAdmin();
    assert.equal((await call('POST', '/api/admin/features', { body: { changes: { website: true }, password: 'scholaryx-admin' } })).status, 200);
  });

  // ---------- Public site audit (2026-11-16) ----------

  await check('university pages: a menu item without its own link is not lit on every post', async () => {
    await asAdmin();
    const menu = [
      { name: { th: 'เกี่ยวกับ', en: 'About' }, url: '', children: [{ name: { th: 'ประวัติ', en: 'History' }, url: '/news' }] },
      { name: { th: 'ข่าว', en: 'News' }, url: '/news' },
    ];
    assert.equal((await call('POST', '/api/site/settings', { body: { menu } })).status, 200);
    const post = await call('POST', '/api/site/pages', { body: page({ slug: '', title: 'โพสต์ทดสอบเมนู' }) });
    assert.equal(post.status, 200, JSON.stringify(post.data));
    const slug = post.data.page.slug;
    signOut();
    const html = (await call('GET', `/edu/${slug}?lang=en`)).data;
    assert.doesNotMatch(html, /aria-current="page">About</, 'a post is not "About"');
    assert.doesNotMatch(html, /class="is-current"/);
    const search = (await call('GET', '/edu/search?q=x&lang=en')).data;
    assert.doesNotMatch(search, /aria-current="page">About</, 'nor is the search page');
    const news = (await call('GET', '/news?lang=en')).data;
    assert.match(news, /<a href="\/news" aria-current="page">News<\/a>/, 'the page itself is still lit');
    assert.match(news, /<a class="is-current" href="\/news">About<\/a>/, 'and so is the item whose list holds it');
    await asAdmin();
    assert.equal((await call('POST', `/api/site/pages/${slug}/delete`, { body: {} })).status, 200);
  });

  await check('university pages: robots.txt lets search engines read the sitemap and the folder', async () => {
    const robots = (await call('GET', '/robots.txt')).data;
    assert.match(robots, /^Allow: \/sitemap\.xml$/m, '"Disallow: /site" would otherwise shut out /sitemap.xml');
    assert.match(robots, /^Allow: \/edu\/$/m);
    assert.match(robots, /^Allow: \/units$/m);
  });

  await check('university pages: the folder cannot take over /verify, /forgot, /reset or /errors', async () => {
    await asAdmin();
    for (const folder of ['verify', 'forgot', 'reset', 'errors']) {
      assert.equal((await call('POST', '/api/site/settings', { body: { folder } })).data.fields.folder, 'folder_taken', folder);
    }
    signOut();
    assert.equal((await call('GET', '/verify')).status, 200, 'the QR check page still opens');
  });

  await check('university pages: a post title made only of "<" and ">" is refused as empty', async () => {
    await asAdmin();
    const res = await call('POST', '/api/site/pages', { body: page({ slug: '', title: '<<>>' }) });
    assert.equal(res.status, 400);
    assert.equal(res.data.fields.title, 'required');
  });

  await check('university pages: the language links keep the search, the category and the page number', async () => {
    signOut();
    const search = (await call('GET', '/edu/search?q=%E0%B8%82%E0%B9%88%E0%B8%B2%E0%B8%A7&lang=th')).data;
    assert.match(search, /<a href="\/edu\/search\?q=%E0%B8%82%E0%B9%88%E0%B8%B2%E0%B8%A7&amp;lang=en" hreflang="en"/);
    const news = (await call('GET', '/news?cat=x&page=2&lang=en')).data;
    assert.match(news, /<a href="\/news\?cat=x&amp;page=2&amp;lang=th" hreflang="th"/);
    const evil = (await call('GET', '/edu/search?q=%22%3E%3Cscript%3E&lang=en')).data;
    assert.doesNotMatch(evil, /"><script>/, 'still escaped');
  });

  await check('faculty pages: the footer never shows the contacts of a page that is not published', async () => {
    await asAdmin();
    assert.equal((await call('POST', '/api/site/faculties', { body: { code: 'audit-fac', faculty: { th: 'คณะตรวจ', en: 'Audit' } } })).status, 200);
    const saved = await call('POST', '/api/site/faculties/audit-fac', {
      body: {
        published: true,
        blocks: [{ type: 'text', title: 'หน้าแรก', body: 'สวัสดี' }],
        pages: [
          { title: { en: 'Open', th: 'เปิดแล้ว' }, blocks: [{ type: 'text', title: 'a', body: 'b' }] },
          { title: { en: 'Draft', th: 'ร่าง' }, published: false, blocks: [{ type: 'contact', title: 'ติดต่อลับ', phone: '0 9999 1234', address: 'ที่อยู่ลับ' }] },
        ],
      },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    signOut();
    const html = (await call('GET', '/edu/audit-fac/')).data;
    assert.doesNotMatch(html, /0 9999 1234|ที่อยู่ลับ/, 'a draft page\'s details stay hidden');
    await asAdmin();
    assert.equal((await call('POST', '/api/site/faculties/audit-fac/delete', { body: {} })).status, 200);
  });

  await check('university pages: an old post name put back after numbering never undoes edits to its numbered copy', async () => {
    const { createSitePages } = require('../../server/lib/site-pages');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-numbering-'));
    try {
      const old = { title: 'ชื่อเดิม', blocks: [{ type: 'text', title: '', body: 'เดิม' }], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
      fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'pages', 'old-name.json'), JSON.stringify(old));
      const first = createSitePages(dir);
      assert.equal(first.movedTo('old-name'), '1');
      first.save({ ...first.get('1'), title: 'แก้แล้ว' });
      // The database copy (PostgreSQL) still has the old file and writes it back at the next start.
      fs.writeFileSync(path.join(dir, 'pages', 'old-name.json'), JSON.stringify(old));
      const second = createSitePages(dir);
      assert.equal(second.get('1').title.th, 'แก้แล้ว', 'the edit stays');
      assert.equal(second.exists('old-name'), false, 'the old file is tidied away again');
      assert.equal(second.exists('2'), false, 'and not numbered a second time');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // Values no editor sends: String() of `poison` throws, and half an emoji makes encodeURIComponent throw.
  const poison = { toString: 1, valueOf: 1 };
  const lone = 'x\ud800y';
  const half = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

  await check('university pages: blocks with values that are not text are refused, never a server error', async () => {
    await asAdmin();
    const before = (await call('GET', '/api/site')).data.pages.length;
    const refused = [
      [{ type: 'contact', email: poison }, 'bad_email'],
      [{ type: 'contact', email: [poison] }, 'bad_email'],
      [{ type: 'contact', email: ['a@example.org', 5] }, 'bad_email'],
      [{ type: 'contact', website: poison }, 'bad_link'],
      [{ type: 'contact', website: [poison] }, 'bad_link'],
      [{ type: 'map', map: poison }, 'bad_map'],
    ];
    for (const [block, code] of refused) {
      const r = await call('POST', '/api/site/pages', { body: page({ slug: '', blocks: [block] }) });
      assert.equal(r.status, 400, `${JSON.stringify(block)} → ${r.status} ${JSON.stringify(r.data)}`);
      assert.equal(r.data.fields['blocks.0'], code);
    }
    assert.equal((await call('GET', '/api/site')).data.pages.length, before, 'nothing saved');
    const list = await call('POST', '/api/site/pages', { body: page({ slug: '', blocks: [{ type: 'list', title: 'หลักสูตร', groups: [{ title: poison, note: [poison], items: [poison, 'ครุศาสตรบัณฑิต'] }] }] }) });
    assert.equal(list.status, 200, JSON.stringify(list.data));
    assert.deepEqual(list.data.page.blocks[0].groups.th, [{ title: '', note: '', items: ['ครุศาสตรบัณฑิต'] }], 'what is not text is left out');
    assert.equal((await call('POST', `/api/site/pages/${list.data.page.slug}/delete`, { body: {} })).status, 200);
  });

  await check('university pages: half an emoji in a post becomes �, in its text and its links, and the post opens', async () => {
    await asAdmin();
    const r = await call('POST', '/api/site/pages', { body: page({
      slug: '', title: lone, summary: lone, categories: [lone],
      blocks: [{ type: 'text', title: lone, body: lone }, { type: 'list', title: lone, groups: [{ title: lone, note: lone, items: [lone] }] },
        { type: 'contact', title: lone, address: lone, phone: lone, email: 'a@example.org', website: `https://example.org/${lone}` }],
    }) });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok(!half.test(JSON.stringify(r.data.page)), 'no half character is kept');
    assert.equal(r.data.page.title.en, 'x�y');
    assert.equal(r.data.page.blocks[2].website, 'https://example.org/x%EF%BF%BDy');
    signOut();
    assert.equal((await call('GET', `/edu/${r.data.page.slug}`)).status, 200);
    await asAdmin();
    assert.equal((await call('POST', `/api/site/pages/${r.data.page.slug}/delete`, { body: {} })).status, 200);
  });

  await check('faculty pages: names, page numbers, links and contacts that are not text never break a save', async () => {
    await asAdmin();
    for (const en of [poison, [poison], 5]) {
      const r = await call('POST', '/api/site/faculties', { body: { code: 'odd-text', faculty: { th: 'คณะทดลอง', en } } });
      assert.equal(r.status, 400, JSON.stringify(r.data));
      assert.equal(r.data.fields['faculty.en'], 'required');
    }
    const made = await call('POST', '/api/site/faculties', { body: { code: 'odd-text', faculty: { th: poison, en: 'Odd' } } });
    assert.equal(made.status, 200, JSON.stringify(made.data));
    assert.deepEqual(made.data.site.faculty, { th: '', en: 'Odd' });
    const save = (over) => call('POST', '/api/site/faculties/odd-text', { body: { ...made.data.site, ...over } });
    const refused = [
      [{ blocks: [{ type: 'contact', email: [poison] }] }, 'blocks.0', 'bad_email'],
      [{ pages: [{ title: 'หน้า', blocks: [{ type: 'map', map: poison }] }] }, 'pages.0.blocks.0', 'bad_map'],
      [{ website: lone }, 'website', 'bad_link'],
      [{ contact: { facebook: lone } }, 'contact.facebook', 'bad_facebook'],
      [{ contact: { link: lone } }, 'contact.link', 'bad_https'],
    ];
    for (const [over, field, code] of refused) {
      const r = await save(over);
      assert.equal(r.status, 400, `${JSON.stringify(over)} → ${r.status} ${JSON.stringify(r.data)}`);
      assert.equal(r.data.fields[field], code);
    }
    const unchanged = (await call('GET', '/api/site/faculties/odd-text')).data.site;
    assert.deepEqual([unchanged.blocks, unchanged.pages, unchanged.website], [[], [], ''], 'nothing half-saved');
    const paged = await save({ pages: [{ id: poison, title: { en: 'First', th: 'หน้าแรก' } }, { id: [poison], title: { en: 'Second', th: 'หน้าสอง' } }] });
    assert.equal(paged.status, 200, JSON.stringify(paged.data));
    assert.deepEqual(paged.data.site.pages.map((p) => p.id), ['1', '2'], 'a number that is not a number gets the next one');
    const odd = await save({
      published: true, intro: lone, website: `https://example.org/${lone}`,
      contact: { phone: '02 000 0000', email: '', facebook: `https://www.facebook.com/${lone}`, link: `https://example.org/${lone}` },
      blocks: [{ type: 'text', title: lone, body: lone }], pages: [{ title: lone, blocks: [{ type: 'text', title: lone, body: lone }] }],
    });
    assert.equal(odd.status, 200, JSON.stringify(odd.data));
    assert.ok(!half.test(JSON.stringify(odd.data.site)), 'no half character is kept');
    assert.equal(odd.data.site.website, 'https://example.org/x%EF%BF%BDy');
    assert.equal(odd.data.site.contact.facebook, 'https://www.facebook.com/x%EF%BF%BDy');
    signOut();
    assert.equal((await call('GET', '/edu/odd-text/')).status, 200);
    assert.equal((await call('GET', '/units')).status, 200);
    await asAdmin();
    assert.equal((await call('POST', '/api/site/faculties/odd-text/delete', { body: {} })).status, 200);
  });

  await check('contact pages: an intro or topic that is not text is left out, never a server error', async () => {
    await signIn('staff-001', 'scholaryx-staff');
    const before = (await call('GET', '/api/site')).data.settings;
    const categories = [poison, { th: poison, en: 'General' }, { th: 'ทั่วไป', en: 'General' }];
    for (const intro of [{ th: poison, en: 'Contact us' }, { th: 'ติดต่อเรา', en: [poison] }]) {
      const r = await call('POST', '/api/site/contact', { body: { ...before.contact, intro, categories } });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.deepEqual(r.data.contact.intro, { th: typeof intro.th === 'string' ? intro.th : '', en: typeof intro.en === 'string' ? intro.en : '' });
      assert.deepEqual(r.data.contact.categories, [{ th: '', en: 'General' }, { th: 'ทั่วไป', en: 'General' }]);
      const s = await call('POST', '/api/site/settings', { body: { ...before, contact: { ...before.contact, intro } } });
      assert.equal(s.status, 200, JSON.stringify(s.data));
    }
    assert.equal((await call('POST', '/api/site/settings', { body: before })).status, 200);
    signOut();
    assert.equal((await call('GET', '/contact')).status, 200);
  });

  await check('contact and front page text: an emoji at the length limit is dropped whole, never cut in half', async () => {
    const messages = require('../../server/lib/messages');
    const landing = require('../../server/lib/landing');
    const atCut = (max) => `${'ก'.repeat(max - 1)}😀`;
    const contact = messages.normalizeContactSettings({ intro: { th: atCut(600) }, categories: [{ th: atCut(messages.LIMITS.category), en: 'x' }] });
    assert.equal(contact.intro.th, 'ก'.repeat(599));
    assert.equal(contact.categories[0].th, 'ก'.repeat(messages.LIMITS.category - 1));
    const sent = messages.validateSubmission('contact', { name: atCut(messages.LIMITS.name), email: 'a@example.com', subject: 'x', body: atCut(messages.LIMITS.body) });
    assert.equal(sent.value.name, 'ก'.repeat(messages.LIMITS.name - 1));
    assert.equal(sent.value.body, 'ก'.repeat(messages.LIMITS.body - 1));
    const front = landing.normalize({ hero: { title: { th: atCut(80), en: '' } } });
    assert.equal(front.hero.title.th, 'ก'.repeat(79));
  });
}

module.exports = { siteChecks };
