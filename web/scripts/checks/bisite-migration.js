'use strict';

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');

const root = path.resolve(__dirname, '..', '..');
const lib = (name) => require(path.join(root, 'server', 'lib', name));
const AT = '2026-01-01T00:00:00.000Z';
const PICTURE = '0123456789abcdef0123.webp';
const DATED = { createdAt: AT, updatedAt: AT };
const quiet = { error() {}, warn() {}, log() {} };
const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

const MENUS = {
  folder: 'edu',
  menu: [{ name: { en: 'Admissions', th: 'รับสมัคร' }, url: '/edu/1', children: [{ name: { en: 'Apply', th: 'สมัครเรียน' }, url: 'https://apply.example.ac.th/start?year=2570' }] }],
  cta: { label: { en: 'Apply now', th: 'สมัครเลย' }, url: 'https://apply.example.ac.th/' },
  footer: { address: { en: '1 University Road', th: '1 ถนนมหาวิทยาลัย' }, phone: '02 000 0000', email: ['info@example.ac.th'], links: [{ name: { en: 'Map', th: 'แผนที่' }, url: 'https://maps.example.org/u' }] },
};

const OLD = {
  'pages/1.json': {
    ...DATED, slug: '1', title: 'ประกาศรับสมัคร', summary: 'สรุป', categories: ['News'], author: 'Admin', cover: PICTURE, pinned: true,
    attachments: [{ file: '0123456789abcdef0123.pdf', name: 'ประกาศ.pdf', size: 1234 }],
    blocks: [
      { type: 'text', title: 'หัวข้อ', body: ['ย่อหน้าหนึ่ง https://example.ac.th/a?b=1&c=2', 'คะแนน < 50 หรือ > 80'], image: PICTURE, side: 'left' },
      { type: 'list', title: 'หลักสูตร', groups: [{ title: 'ปริญญาตรี', note: '2 สาขา', items: ['เคมี', 'ฟิสิกส์'] }] },
      { type: 'image', title: 'ภาพ', image: PICTURE, caption: 'อาคาร' },
      { type: 'map', title: 'แผนที่', place: 'อาคาร 1', address: ['ถนน 1', 'กรุงเทพฯ'], map: 'https://www.google.com/maps?q=13.75,100.5&output=embed' },
      { type: 'contact', title: 'ติดต่อ', address: ['ถนน 1'], phone: '02 000 0000 ต่อ 1', email: ['a@example.org'], website: 'https://example.org/contact' },
    ],
  },
  'pages/2.json': {
    ...DATED, slug: '2', title: 'Open day', summary: '', author: 'สมชาย', categories: ['ข่าว'], custom: { keptBy: 'an older add-on' },
    blocks: [
      { type: 'text', title: 'Welcome', body: 'Come and see.\n\nhttps://example.ac.th/open-day' },
      { type: 'list', title: 'Faculties', text: 'Science | 6 programmes\n- Chemistry' },
      { type: 'somethingElse', title: 'A block from a fork' },
      ...Array.from({ length: 22 }, (_, i) => ({ type: 'text', title: `Part ${i + 1}`, body: [`Words ${i + 1}`] })),
    ],
  },
  'pages/index.json': { ...DATED, slug: 'index', title: 'Home', body: `<h2>ยินดีต้อนรับ</h2><p>อ่าน <a href="https://example.ac.th/apply?a=1&b=2">วิธีสมัคร</a> <script>x</script></p><p><img src="/media/${PICTURE}"></p>` },
  'pages/open-house.json': { ...DATED, title: 'Open house', body: '<p>Register at <a href="https://example.ac.th/register">the desk</a>.</p>' },
  'faculties/science/site.json': {
    code: 'science', kind: 'faculty', faculty: { th: 'คณะวิทยาศาสตร์', en: 'Faculty of Science' }, published: true, intro: 'วิทยาศาสตร์เพื่อชุมชน',
    website: 'https://science.example.ac.th', contact: { phone: '02 111 1111', email: 'sci@example.ac.th', facebook: '', link: '' },
    blocks: [{ type: 'image', title: 'ภาพ', caption: 'อาคาร' }],
    pages: [
      { id: '1', title: 'About us', blocks: [{ type: 'text', title: 'History', body: ['Founded 1990.'] }] },
      { id: '2', title: 'หลักสูตร', published: false, blocks: [] },
      { id: '3', title: '', blocks: [{ type: 'text', body: 'A draft with no name yet' }] },
    ],
    lastPage: 3, updatedAt: AT,
  },
};

function folder(files = OLD) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-bisite-move-'));
  const site = path.join(dir, 'site');
  for (const [rel, data] of Object.entries(files)) {
    const to = path.join(site, ...rel.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, JSON.stringify(data));
  }
  return { dir, site, backups: path.join(dir, 'backups') };
}

function everyFile(dir) {
  const out = {};
  const walk = (at, rel) => {
    if (!fs.existsSync(at)) return;
    for (const e of fs.readdirSync(at, { withFileTypes: true })) {
      const next = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(at, e.name), next);
      else out[next] = fs.readFileSync(path.join(at, e.name), 'utf8');
    }
  };
  walk(dir, '');
  return out;
}

const textFiles = (site) => Object.fromEntries(Object.entries(everyFile(site)).filter(([rel]) => /^(pages|faculties)\//.test(rel)));
const readJson = (site, rel) => JSON.parse(fs.readFileSync(path.join(site, ...rel.split('/')), 'utf8'));

function unmoved(old, now) {
  if (isPlain(old) && isPlain(now)) return Object.fromEntries(Object.keys(now).map((k) => [k, unmoved(old[k], now[k])]));
  if (Array.isArray(old) && Array.isArray(now)) return now.map((v, i) => unmoved(old[i], v));
  if ((typeof old === 'string' || Array.isArray(old)) && isPlain(now)) {
    const keys = Object.keys(now);
    if (keys.length === 1 && ['en', 'th'].includes(keys[0])) return now[keys[0]];
  }
  return now;
}

function shown(rel, data) {
  return rel.startsWith('pages/')
    ? lib('site-pages').normalizePage({ ...data, ...DATED }, () => true)
    : lib('faculty-sites').normalizeFacultySite({ ...data, updatedAt: AT }, () => true);
}

function assertSame(rel, old, now, label = rel) {
  assert.deepEqual(unmoved(old, now), old, `${label}: every key and value is the one it had`);
  assert.deepEqual(shown(rel, now), shown(rel, old), `${label}: reads exactly as before the move`);
}

function randomSource(seed) {
  let n = seed;
  return () => {
    n = (n * 1664525 + 1013904223) % 4294967296;
    return n / 4294967296;
  };
}

function randomDocument(random) {
  const one = (list) => list[Math.floor(random() * list.length)];
  const text = () => one(['', 'Hello', 'สวัสดี', 'a < b', 'See https://example.ac.th/x?y=1', '<p>HTML <a href="/edu/1">link</a></p>', 'line 1\nline 2', 'COVID-19 ข่าว', '{{subject.name}}', '😀']);
  const field = () => one([text(), text(), [text(), text()], { en: text() }, { en: text(), th: text() }, null, undefined]);
  const block = () => JSON.parse(JSON.stringify({ type: one(['text', 'list', 'image', 'video', 'map', 'contact', 'other']), title: field(), body: field(), text: field(), caption: field(), place: field(), address: field(), phone: one(['', '02 000 0000 ต่อ 1']) }));
  const blocks = () => Array.from({ length: Math.floor(random() * 5) }, block);
  if (random() < 0.5) {
    return ['pages/9.json', JSON.parse(JSON.stringify({ ...DATED, slug: '9', title: field(), summary: field(), ...(random() < 0.3 ? { body: text() } : { blocks: blocks() }) }))];
  }
  const pages = Array.from({ length: Math.floor(random() * 4) }, (_, i) => ({ id: String(i + 1), title: field(), blocks: blocks() }));
  return ['faculties/abc/site.json', JSON.parse(JSON.stringify({ code: 'abc', faculty: { en: 'Faculty' }, intro: field(), blocks: blocks(), pages, updatedAt: AT }))];
}

function jsonbKeys(value) {
  if (Array.isArray(value)) return value.map(jsonbKeys);
  if (!isPlain(value)) return value;
  return Object.fromEntries(Object.keys(value).sort((a, b) => a.length - b.length || (a < b ? -1 : 1)).map((k) => [k, jsonbKeys(value[k])]));
}

function jsonbStore(files) {
  const rows = new Map();
  const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
  for (const [rel, data] of Object.entries(files)) rows.set(rel, { data: jsonbKeys(data), sha256: sha(JSON.stringify(data)) });
  return {
    rows,
    db: {
      listSiteFiles: async () => [...rows].map(([p, r]) => ({ path: p, sha256: r.sha256 })),
      readSiteFile: async (p) => (rows.has(p) ? Buffer.from(`${JSON.stringify(rows.get(p).data, null, 2)}\n`) : null),
      writeSiteFile: async (p, buf, sha256) => {
        rows.set(p, { data: jsonbKeys(JSON.parse(buf.toString('utf8'))), sha256 });
      },
      deleteSiteFiles: async (p) => {
        rows.delete(p);
      },
    },
  };
}

async function startLikeServer({ db, site, backupDir }) {
  let overrides = {};
  const settings = { getOverrides: () => structuredClone(overrides), saveOverrides: (next) => { overrides = structuredClone(next); } };
  const sync = lib('site-sync').createSiteSync({ db, siteDir: site, settings });
  await sync.restore();
  const result = await lib('site-migrate').migrateSiteTextAtStart({ siteDir: site, backupDir, siteSync: sync, log: quiet });
  lib('site-pages').createSitePages(site, { renumber: !result.stopped });
  await sync.pushAll();
  return { result, overrides };
}

async function moveChecks({ check }) {
  const { migrateSiteText, findLegacy, movePage, moveFaculty } = lib('site-migrate');

  await check('bilingual move: old Thai and English posts, blocks, faculty pages and links keep every key and value, after a byte-for-byte backup', async () => {
    const { dir, site, backups } = folder();
    try {
      const before = textFiles(site);
      const result = migrateSiteText({ siteDir: site, backupDir: backups, log: quiet });
      assert.equal(result.moved, Object.keys(OLD).length);
      assert.deepEqual(everyFile(result.backup), before, 'the backup holds the files as they were');
      for (const [rel, old] of Object.entries(OLD)) assertSame(rel, old, readJson(site, rel));
      const thai = readJson(site, 'pages/1.json');
      assert.deepEqual([thai.title, thai.blocks[0].title], [{ th: 'ประกาศรับสมัคร' }, { th: 'หัวข้อ' }]);
      const english = readJson(site, 'pages/2.json');
      assert.deepEqual(english.title, { en: 'Open day' }, 'a Thai author or category does not make an English post Thai');
      assert.deepEqual(english.blocks[1].text, { en: 'Science | 6 programmes\n- Chemistry' });
      assert.equal(english.blocks.length, 25, 'blocks past the display limit stay in the file');
      assert.match(readJson(site, 'pages/index.json').body.th, /href="https:\/\/example\.ac\.th\/apply\?a=1&b=2"/);
      const faculty = readJson(site, 'faculties/science/site.json');
      assert.deepEqual(faculty.pages.map((p) => p.title), [{ en: 'About us' }, { th: 'หลักสูตร' }, { en: '' }]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('bilingual move: running it twice changes no byte and makes no second backup', async () => {
    const { dir, site, backups } = folder();
    try {
      migrateSiteText({ siteDir: site, backupDir: backups, log: quiet });
      const after = [textFiles(site), everyFile(backups)];
      assert.deepEqual(findLegacy(site), []);
      assert.deepEqual(migrateSiteText({ siteDir: site, backupDir: backups, log: quiet }), { moved: 0, backup: '', stopped: false });
      assert.deepEqual([textFiles(site), everyFile(backups)], after);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('bilingual move: 3000 made-up pages of mixed old and new shapes lose nothing, read as before, and move only once', async () => {
    const random = randomSource(7);
    for (let i = 0; i < 3000; i++) {
      const [rel, old] = randomDocument(random);
      const move = rel.startsWith('pages/') ? movePage : moveFaculty;
      const now = move(old);
      assertSame(rel, old, now, `${i} ${rel}`);
      assert.equal(move(now), now, `${i}: a second move changes nothing`);
    }
  });

  await check('bilingual move: a backup that fails, at the first file or half-way, stops it before any page is rewritten', async () => {
    for (const failAt of [0, 2]) {
      const { dir, site, backups } = folder();
      const write = fs.writeFileSync;
      try {
        const before = textFiles(site);
        const errors = [];
        let copies = 0;
        fs.writeFileSync = (file, ...rest) => {
          if (String(file).startsWith(backups) && copies++ === failAt) throw new Error('disk full');
          return write(file, ...rest);
        };
        const result = migrateSiteText({ siteDir: site, backupDir: backups, log: { error: (m) => errors.push(m) } });
        fs.writeFileSync = write;
        assert.deepEqual([result.moved, result.stopped], [0, true]);
        assert.match(errors[0], /backup failed: disk full/);
        const pages = lib('site-pages').createSitePages(site, { renumber: !result.stopped });
        assert.deepEqual(textFiles(site), before, 'nothing rewritten, renumbered or removed');
        assert.deepEqual(pages.get('1').title, { en: '', th: 'ประกาศรับสมัคร' }, 'old pages still open');
        assert.equal(pages.get('open-house').title.en, 'Open house', 'at their old address too');
        assert.equal(migrateSiteText({ siteDir: site, backupDir: backups, log: quiet }).moved, Object.keys(OLD).length, 'tried again at the next start');
      } finally {
        fs.writeFileSync = write;
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  await check('bilingual move: with the backup option off (the demo) no backup folder is read or made', async () => {
    const { dir, site, backups } = folder();
    try {
      const result = migrateSiteText({ siteDir: site, backupDir: backups, backup: false, log: quiet });
      assert.deepEqual([result.moved, result.backup, result.stopped], [Object.keys(OLD).length, '', false]);
      assert.equal(fs.existsSync(backups), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('bilingual move (database copy, JSONB key order): rows get the moved pages once; menus and links stay; a failed backup leaves every row as it was', async () => {
    const good = folder({});
    const bad = folder({});
    try {
      const files = { ...OLD, '@settings/sitePages': MENUS };
      const store = jsonbStore(files);
      const first = await startLikeServer({ db: store.db, site: good.site, backupDir: good.backups });
      assert.equal(first.result.moved, Object.keys(OLD).length);
      assert.deepEqual(first.overrides.sitePages, MENUS);
      assert.deepEqual(store.rows.get('@settings/sitePages').data, jsonbKeys(MENUS));
      for (const [rel, old] of Object.entries(OLD)) {
        if (rel === 'pages/open-house.json') {
          assert.equal(store.rows.get('pages/3.json').data.body.en, old.body, 'a named post keeps its HTML and link under its number');
        }
        assertSame(rel, jsonbKeys(old), store.rows.get(rel).data);
      }
      const rows = JSON.stringify([...store.rows].map(([p, r]) => [p, r.data]).sort((a, b) => a[0].localeCompare(b[0])));
      const backupsBefore = everyFile(good.backups);
      const second = await startLikeServer({ db: store.db, site: good.site, backupDir: good.backups });
      assert.equal(second.result.moved, 0, 'the old row of a numbered post holds the moved text too');
      assert.deepEqual(everyFile(good.backups), backupsBefore, 'no second backup');
      assert.equal(JSON.stringify([...store.rows].map(([p, r]) => [p, r.data]).sort((a, b) => a[0].localeCompare(b[0]))), rows);

      const kept = jsonbStore(files);
      fs.writeFileSync(bad.backups, 'a file where the backup folder should be');
      const stopped = await startLikeServer({ db: kept.db, site: bad.site, backupDir: bad.backups });
      assert.equal(stopped.result.stopped, true);
      for (const [rel, data] of Object.entries(files)) assert.deepEqual(kept.rows.get(rel).data, jsonbKeys(data), rel);
      assert.ok(!kept.rows.has('pages/3.json'), 'nothing renumbered in the database');
    } finally {
      fs.rmSync(good.dir, { recursive: true, force: true });
      fs.rmSync(bad.dir, { recursive: true, force: true });
    }
  });
}

async function withServer(at, fn) {
  const port = await testPort('', 'bilingual move');
  const env = {
    ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: path.join(at.dir, 'db.json'), SCX_SEED_FILE: SAMPLE_SEED,
    SCX_PRIVATE_DIR: path.join(at.dir, 'private'), SCX_UPLOAD_DIR: path.join(at.dir, 'uploads'), SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'),
    SCX_SITE_DIR: at.site, SCX_BACKUP_DIR: at.backups, SCX_SITE_MODE_LOCK: '', SCX_TWO_FACTOR_ROLES: '', SCX_SMTP_URL: '', SCX_JOBS: '0',
  };
  const child = spawn(process.execPath, ['server/index.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (x) => { log += x; });
  child.stderr.on('data', (x) => { log += x; });
  try {
    await waitForServer(child, port, () => log);
    await fn({ get: async (url) => fetch(`http://127.0.0.1:${port}${url}`, { redirect: 'manual' }), log: () => log });
  } finally {
    const ended = child.exitCode !== null || child.signalCode !== null ? null : new Promise((r) => child.once('exit', r));
    child.kill();
    await ended;
  }
}

function serverFolder() {
  const at = folder();
  useSampleConfig(path.join(at.dir, 'private'));
  fs.writeFileSync(path.join(at.dir, 'private', 'settings.json'), JSON.stringify({ sitePages: MENUS }));
  return at;
}

async function serverMoveChecks({ check }) {
  await check('bilingual move (server): a start moves the old pages after a backup, menus and links show as before, and a second start changes nothing', async () => {
    const at = serverFolder();
    try {
      const before = textFiles(at.site);
      const settings = () => JSON.parse(fs.readFileSync(path.join(at.dir, 'private', 'settings.json'), 'utf8')).sitePages;
      await withServer(at, async ({ get }) => {
        const post = await (await get('/edu/1?lang=th')).text();
        assert.match(post, /ประกาศรับสมัคร/);
        assert.match(post, /href="https:\/\/example\.org\/contact"/);
        assert.match(post, /href="https:\/\/apply\.example\.ac\.th\/start\?year=2570"/, 'the menu link');
        assert.match(post, /href="https:\/\/maps\.example\.org\/u"/, 'the footer link');
        assert.equal((await get('/edu/open-house')).headers.get('location'), '/edu/3', 'the old address still leads to the post');
      });
      assert.deepEqual(settings(), MENUS);
      const backupsNow = everyFile(at.backups);
      for (const [rel, text] of Object.entries(before)) {
        const copy = Object.keys(backupsNow).filter((p) => p.endsWith(`before-bilingual/${rel}`));
        assert.equal(copy.length, 1, rel);
        assert.equal(backupsNow[copy[0]], text, `${rel}: backed up before any change`);
      }
      const named = readJson(at.site, 'pages/3.json');
      assert.deepEqual(named, { ...OLD['pages/open-house.json'], title: { en: 'Open house' }, body: { en: OLD['pages/open-house.json'].body }, slug: '3' }, 'numbering moves the file as it is');
      for (const [rel, old] of Object.entries(OLD)) if (rel !== 'pages/open-house.json') assertSame(rel, old, readJson(at.site, rel));
      const after = [textFiles(at.site), everyFile(at.backups)];
      await withServer(at, async ({ get }) => assert.equal((await get('/edu/1')).status, 200));
      assert.deepEqual([textFiles(at.site), everyFile(at.backups)], after);
      assert.deepEqual(settings(), MENUS);
    } finally {
      fs.rmSync(at.dir, { recursive: true, force: true });
    }
  });

  await check('bilingual move (server): when the JSON backup fails the move stops, says so, leaves every file as it was and the pages still open', async () => {
    const at = serverFolder();
    try {
      fs.writeFileSync(at.backups, 'a file where the backup folder should be');
      const before = textFiles(at.site);
      await withServer(at, async ({ get, log }) => {
        assert.equal((await get('/edu/1')).status, 200);
        assert.equal((await get('/edu/open-house')).status, 200);
        assert.match(log(), /move of 5 page\(s\) to text by language stopped, because the backup failed/);
      });
      assert.deepEqual(textFiles(at.site), before);
    } finally {
      fs.rmSync(at.dir, { recursive: true, force: true });
    }
  });
}

async function bisiteMigrationChecks({ check }) {
  await moveChecks({ check });
  await serverMoveChecks({ check });
}

module.exports = { bisiteMigrationChecks };
