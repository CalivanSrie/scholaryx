'use strict';

/**
 * Checks that the university pages (/edu) are kept in PostgreSQL (server/lib/site-sync.js):
 * the first start imports the site folder, every save is written to the database, and after a restart
 * the folder is put back from the database (lost files return, files the database does not have go away,
 * page settings come back).
 *
 * Run by `npm run check:postgres` against the test database only (SCX_DB_URL is the *_test address there).
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadConfig } = require('../server/lib/config');
const { createDb } = require('../server/db');
const { createSiteSync, supported } = require('../server/lib/site-sync');
const { createSitePages } = require('../server/lib/site-pages');
const { createFacultySites } = require('../server/lib/faculty-sites');
const { createSiteFiles } = require('../server/lib/landing');

const ROOT = path.resolve(__dirname, '..');

function fakeSettings(start = {}) {
  let overrides = JSON.parse(JSON.stringify(start));
  return {
    getOverrides: () => JSON.parse(JSON.stringify(overrides)),
    saveOverrides(next) {
      overrides = JSON.parse(JSON.stringify(next));
    },
  };
}

async function main() {
  const url = process.env.SCX_DB_URL || '';
  if (!/_test$/.test(decodeURIComponent(new URL(url).pathname.slice(1)))) throw new Error('Run this through npm run check:postgres (test database only).');
  const db = await createDb(loadConfig().database, { root: ROOT });
  assert.ok(supported(db), 'the postgres adapter can hold the site files');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-site-sync-'));
  const siteDir = path.join(tmp, 'site');
  const results = [];
  const check = async (name, fn) => {
    try {
      await fn();
      results.push(['ok', name]);
    } catch (err) {
      results.push(['fail', `${name}\n    ${err.stack || err.message}`]);
    }
  };
  const stores = () => ({ sitePages: createSitePages(siteDir), facultySites: createFacultySites(siteDir), siteFiles: createSiteFiles(siteDir) });
  const start = async (settings) => {
    const sync = createSiteSync({ db, siteDir, settings });
    const restored = await sync.restore();
    const s = stores();
    const sent = await sync.pushAll();
    sync.wrap(s);
    return { sync, restored, sent, ...s };
  };
  const stored = async () => new Map((await db.listSiteFiles()).map((f) => [f.path, f.sha256]));
  const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(siteDir, ...rel.split('/')), 'utf8'));

  try {
    for (const f of await db.listSiteFiles()) await db.deleteSiteFiles(f.path);

    // A post copied from the real site folder, so the page store reads it as a normal post.
    const realPost = path.join(ROOT, 'data', 'site', 'pages');
    const sample = fs.existsSync(realPost) ? fs.readdirSync(realPost).find((n) => /^\d+\.json$/.test(n)) : '';
    fs.mkdirSync(path.join(siteDir, 'pages'), { recursive: true });
    const post = sample ? JSON.parse(fs.readFileSync(path.join(realPost, sample), 'utf8')) : { slug: '1', title: { th: 'ทดสอบ', en: 'Test' }, createdAt: new Date().toISOString() };
    post.slug = '1';
    fs.writeFileSync(path.join(siteDir, 'pages', '1.json'), `${JSON.stringify(post, null, 2)}\n`);

    const settingsA = fakeSettings({ sitePages: { menu: ['ทดสอบ'] }, other: 'not sent' });
    const a = await start(settingsA);

    await check('first start: an empty database removes nothing and imports the site folder', async () => {
      assert.equal(a.restored.first, true);
      assert.ok(fs.existsSync(path.join(siteDir, 'pages', '1.json')));
      const s = await stored();
      assert.ok(s.has('pages/1.json'), 'the post is in the database');
      assert.ok(s.has('@settings/sitePages'), 'the page settings are in the database');
      assert.ok(!s.has('@settings/other'), 'other settings stay out');
    });

    const media = a.sitePages.saveMedia(Buffer.from('not really a picture'), 'webp');
    const banner = 'banner-th-0123456789abcdef.webp';
    a.siteFiles.save(banner, Buffer.from('banner'));
    const saved = a.sitePages.save({ ...a.sitePages.get('1'), slug: '2' });
    settingsA.saveOverrides({ ...settingsA.getOverrides(), sitePages: { menu: ['ใหม่'] } });
    await a.sync.flush();

    await check('a save in the back office is written to the database right away', async () => {
      const s = await stored();
      assert.ok(s.has(`media/${media.file}`), 'post picture');
      assert.ok(s.has(banner), 'front page banner');
      assert.ok(s.has(`pages/${saved.slug}.json`), 'new post');
      assert.deepEqual(JSON.parse((await db.readSiteFile('@settings/sitePages')).toString('utf8')), { menu: ['ใหม่'] });
      const row = JSON.parse((await db.readSiteFile('pages/2.json')).toString('utf8'));
      assert.equal(row.slug, '2', 'posts are readable JSON in the database');
    });

    a.sitePages.remove('2');
    a.siteFiles.remove(banner);
    await a.sync.flush();

    await check('a removal in the back office is removed from the database', async () => {
      const s = await stored();
      assert.ok(!s.has('pages/2.json'));
      assert.ok(!s.has(banner));
    });

    // Restart: the folder lost a post, gained a stray file, and the settings file was replaced.
    const before = readJson('pages/1.json');
    fs.rmSync(path.join(siteDir, 'pages', '1.json'));
    fs.rmSync(path.join(siteDir, 'media', media.file));
    fs.writeFileSync(path.join(siteDir, 'pages', 'stray.json'), '{}\n');
    const settingsB = fakeSettings({ other: 'kept' });
    const b = await start(settingsB);

    await check('restart: lost files come back from the database, files it does not have are removed', async () => {
      assert.equal(b.restored.first, false);
      assert.deepEqual(readJson('pages/1.json'), before);
      assert.equal(fs.readFileSync(path.join(siteDir, 'media', media.file), 'utf8'), 'not really a picture');
      assert.ok(!fs.existsSync(path.join(siteDir, 'pages', 'stray.json')));
      assert.ok(b.sitePages.get('1'), 'the restored post opens');
    });

    await check('restart: page settings come back from the database, other settings are left alone', async () => {
      const o = settingsB.getOverrides();
      assert.deepEqual(o.sitePages, { menu: ['ใหม่'] });
      assert.equal(o.other, 'kept');
    });

    await check('restart after a restore: nothing left to send (the folder equals the database)', async () => {
      const again = createSiteSync({ db, siteDir, settings: settingsB });
      assert.equal((await again.restore()).restored, 0);
      assert.equal(await again.pushAll(), 0);
    });

    // A database holding only page settings (no files sent yet) must not empty the folder on disk.
    for (const f of await db.listSiteFiles()) await db.deleteSiteFiles(f.path);
    const settingsOnly = Buffer.from(JSON.stringify({ menu: ['เฉพาะค่าตั้ง'] }), 'utf8');
    await db.writeSiteFile('@settings/sitePages', settingsOnly, require('node:crypto').createHash('sha256').update(settingsOnly).digest('hex'));
    const settingsC = fakeSettings({});
    const c = createSiteSync({ db, siteDir, settings: settingsC });
    const onlySettings = await c.restore();
    await check('a database with only page settings never empties the site folder', async () => {
      assert.equal(onlySettings.removed, 0);
      assert.ok(fs.existsSync(path.join(siteDir, 'pages', '1.json')), 'the post on disk is still there');
      assert.deepEqual(settingsC.getOverrides().sitePages, { menu: ['เฉพาะค่าตั้ง'] }, 'the settings still come back');
      assert.ok((await c.pushAll()) > 0, 'the files are then sent to the database');
    });

    for (const f of await db.listSiteFiles()) await db.deleteSiteFiles(f.path);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  for (const [mark, name] of results) console.log(`${mark === 'ok' ? '✔' : '✘'} ${name}`);
  const failed = results.filter(([m]) => m !== 'ok').length;
  console.log(`\nsite pages in the database: ${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
