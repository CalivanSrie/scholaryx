// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { startAdmissionsServer } = require('./admissions-fixture');
const { SAMPLE_SEED } = require('../lib/fixtures');

const MODES = ['demo', 'real'];
const PROVIDERS = ['cloudflare', 'google', 'amazon', 'aws', 'azure', 'microsoft', 'digitalocean', 'hetzner', 'vultr', 'linode', 'oracle', 'vercel', 'netlify', 'heroku',
  'sendgrid', 'mailgun', 'postmark', 'resend', 'sentry', 'algolia', 'turnstile', 'anthropic', 'openai', 'gmail', 'outlook', 'arkadianguard'];
const DOMAIN = /\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|co|th|dev|app|ai|cloud|info|biz|me|us|uk|eu|asia)\b/gi;
const TOPICS = {
  privacy: [
    [/Personal Data Protection Act B\.E\. 2562/, /พ\.ศ\. 2562/],
    [/data controller/, /ผู้ควบคุมข้อมูลส่วนบุคคล/],
    [/legal bases|legal basis/, /ฐาน/],
    [/sections 28 and 29 of the PDPA/, /มาตรา 28 และมาตรา 29/],
    [/within 30 days/, /ภายใน 30 วัน/],
    [/complaint with the Office of the Personal Data Protection Committee \(PDPC\)/, /ร้องเรียนต่อสำนักงานคณะกรรมการคุ้มครองข้อมูลส่วนบุคคล \(PDPC\)/],
    [/Cookie Notice/, /ประกาศเกี่ยวกับคุกกี้/],
    [/edition/, /ฉบับ/],
  ],
  terms: [
    [/laws of Thailand/, /กฎหมายไทย/],
    [/Computer-Related Crime Act B\.E\. 2550/, /คอมพิวเตอร์ พ\.ศ\. 2550/],
    [/Privacy Notice/, /ประกาศความเป็นส่วนตัว/],
    [/Cookie Notice/, /ประกาศเกี่ยวกับคุกกี้/],
    [/edition/, /ฉบับ/],
  ],
  cookies: [
    [/scx_lang/, /scx_lang/],
    [/session storage/, /session storage/],
    [/__Host-/, /__Host-/],
    [/Privacy Notice/, /ประกาศความเป็นส่วนตัว/],
  ],
};
const OLD_NOTICE = {
  title: { en: 'Privacy notice for students and staff', th: 'ประกาศความเป็นส่วนตัวสำหรับนักศึกษาและบุคลากร' },
  blocks: [
    { kind: 'heading', text: { en: 'Who we are', th: 'เราคือใคร' } },
    { kind: 'paragraph', text: { en: 'The university keeps the personal data it needs.', th: 'มหาวิทยาลัยเก็บข้อมูลส่วนบุคคลเท่าที่จำเป็น' } },
    { kind: 'heading', text: { en: 'What we keep', th: 'ข้อมูลที่เราเก็บ' } },
    { kind: 'list', text: { en: 'Name\nCourses', th: 'ชื่อ\nรายวิชา' } },
    { kind: 'heading', text: { en: 'Your rights', th: 'สิทธิของท่าน' } },
    { kind: 'paragraph', text: { en: 'You can ask for a copy of your data.', th: 'ท่านขอสำเนาข้อมูลได้' } },
  ],
};
const READER = 'u_legal_reader';

const textOf = (doc, lang) => [doc.title[lang], ...doc.blocks.map((b) => b.text[lang])].join('\n');
const headsOf = (doc) => doc.blocks.filter((b) => b.kind === 'heading').map((b) => b.text);
const editionOf = (L, kind, templates = 1) => (L.documentOf(kind, 'demo').edition || { number: templates }).number;

function ownerWords(root) {
  const line = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8').split('\n')[0].replace(/^\/\/\s*/, '');
  const m = /Copyright\s+[\d–-]+\s+(.+?)\s*(?:\(|$)/.exec(line);
  return m ? m[1].split(/\s+/).filter((w) => w.length > 2).map((w) => w.toLowerCase()) : [];
}

function cleanText(text, root, where) {
  const lower = String(text).toLowerCase();
  const words = ownerWords(root);
  assert.ok(words.length, 'the owner name was read from the copyright line');
  for (const w of words) assert.ok(!lower.includes(w), `${where}: a word of the owner's name`);
  for (const bad of ['github', 'linkedin', 'http://', 'https://']) assert.ok(!lower.includes(bad), `${where}: ${bad}`);
  for (const p of PROVIDERS) assert.ok(!new RegExp(`\\b${p}\\b`).test(lower), `${where}: names the outside service ${p}`);
  assert.deepEqual(lower.match(DOMAIN) || [], [], `${where}: names a domain or an e-mail address`);
}

function filesUnder(dir, skip = () => false) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (skip(full)) continue;
    if (e.isDirectory()) out.push(...filesUnder(full, skip));
    else if (e.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function cookiesInCode(root) {
  const dbDir = path.join(root, 'server', 'db');
  const files = [...filesUnder(path.join(root, 'server'), (f) => f === dbDir), ...filesUnder(path.join(root, 'public', 'js'), (f) => f.endsWith(`${path.sep}vendor`))];
  const names = new Set();
  for (const f of files) for (const m of fs.readFileSync(f, 'utf8').matchAll(/['"`]((?:scx|scholaryx)_[a-z0-9]+)['"`]/g)) names.add(m[1]);
  return [...names].sort();
}

function storageInCode(root) {
  const uses = { local: [], session: [] };
  for (const f of filesUnder(path.join(root, 'public', 'js'), (x) => x.endsWith(`${path.sep}vendor`))) {
    const src = fs.readFileSync(f, 'utf8');
    if (/\blocalStorage\b/.test(src)) uses.local.push(f);
    for (const m of src.matchAll(/sessionStorage\.(?:get|set)Item\(`([a-z]+:(?:[a-z-]+(?=`))?)/g)) uses.session.push(m[1]);
    if (/\bsessionStorage\b/.test(src) && !/sessionStorage\.(?:get|set)Item\(`[a-z]+:/.test(src)) uses.session.push(`${path.basename(f)}: an unnamed key`);
  }
  return uses;
}

async function jsonDb(root, file) {
  return require(path.join(root, 'server', 'db', 'adapters', 'json'))({ file, seed: SAMPLE_SEED }, { root });
}

async function publishOld(db, at) {
  const made = await db.savePrivacyNotice({
    id: `pn_${crypto.randomUUID()}`, audience: 'everyone', status: 'draft', ...OLD_NOTICE, number: null, publishedAt: null, publishedBy: null, createdBy: 'u', createdAt: at, updatedAt: at,
  }, { expectedVersion: 0 });
  const n = await db.publishPrivacyNotice({ id: made.id, expectedVersion: made.version, by: 'u', at });
  await db.savePrivacyAck({ noticeId: n.id, userId: READER, at });
  return n;
}

async function everything(db) {
  return db.listPrivacyNotices({ limit: 5000 });
}

const snapshot = (list) => JSON.stringify(list.map((n) => [n.id, n.kind, n.status, n.number, n.version, n.template]).sort());

async function upgradeScenario(db, legal, old) {
  const real1 = await legal.migrateLegalAtStart({ db, mode: 'real', log: { log() {} } });
  assert.deepEqual(real1.published, [], 'normal mode publishes nothing');
  assert.deepEqual(real1.drafted.sort(), ['cookies', 'privacy', 'terms'], 'normal mode offers a draft of each document');
  const published = await db.listPrivacyNotices({ status: 'published', limit: 50 });
  assert.deepEqual(published.map((n) => n.id), [old.id], 'normal mode keeps the institution\'s own notice as the published one');
  const drafts = await db.listPrivacyNotices({ status: 'draft', limit: 50 });
  assert.equal(drafts.length, 3);
  for (const d of drafts) {
    assert.equal(d.createdBy, legal.SYSTEM);
    assert.equal(d.audience, 'everyone');
    assert.match(String(d.template), new RegExp(`^real:${d.kind}:[0-9a-f]{32}$`));
    assert.equal(legal.contentOf(d), legal.contentOf(legal.documentOf(d.kind, 'real')), `${d.kind}: the draft is the current template`);
  }
  const afterReal = snapshot(await everything(db));
  const real2 = await legal.migrateLegalAtStart({ db, mode: 'real', log: { log() {} } });
  assert.deepEqual([real2.published, real2.drafted], [[], []], 'a second start in normal mode changes nothing');
  assert.equal(snapshot(await everything(db)), afterReal, 'no row changed on the second start');

  const demo1 = await legal.migrateLegalAtStart({ db, mode: 'demo', log: { log() {} } });
  const number = { cookies: editionOf(legal, 'cookies'), privacy: editionOf(legal, 'privacy', 2), terms: editionOf(legal, 'terms') };
  assert.deepEqual(Object.fromEntries(demo1.published.map((p) => [p.kind, p.number])), number);
  const was = await db.getPrivacyNotice(old.id);
  assert.equal(was.status, 'retired', 'the old edition is kept, retired');
  assert.equal(was.number, 1);
  assert.equal(legal.contentOf(was), legal.contentOf(OLD_NOTICE), 'the old edition keeps its text');
  assert.ok(await db.getPrivacyAck({ noticeId: old.id, userId: READER }), 'the acknowledgement of the old edition is kept');
  const current = (await db.listPrivacyNotices({ kind: 'privacy', audience: 'everyone', status: 'published', limit: 5 }));
  assert.equal(current.length, 1);
  assert.equal(current[0].number, number.privacy);
  assert.equal(legal.contentOf(current[0]), legal.contentOf(legal.documentOf('privacy', 'demo')));
  const pending = await db.unackedNotice({ userId: READER, audiences: ['everyone', 'students'] });
  assert.ok(pending && pending.id === current[0].id, 'the reader of the old edition is asked to read the new one');
  for (const kind of ['terms', 'cookies']) {
    const n = (await db.listPrivacyNotices({ kind, status: 'published', limit: 5 }));
    assert.equal(n.length, 1, kind);
    assert.equal(legal.contentOf(n[0]), legal.contentOf(legal.documentOf(kind, 'demo')), kind);
  }
  const afterDemo = snapshot(await everything(db));
  const demo2 = await legal.migrateLegalAtStart({ db, mode: 'demo', log: { log() {} } });
  assert.deepEqual([demo2.published, demo2.drafted], [[], []], 'a second start in demo mode changes nothing');
  assert.equal(snapshot(await everything(db)), afterDemo, 'no row changed on the second demo start');
  assert.equal((await db.listPrivacyNotices({ kind: 'privacy', status: 'published', limit: 5 }))[0].id, current[0].id);
}

function pgTestUrl() {
  if (process.env.SCX_LEGAL_PG_URL) return process.env.SCX_LEGAL_PG_URL;
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return '';
  const u = new URL(process.env.SCX_DB_URL);
  u.pathname = '/scx_legal_test';
  return u.href;
}

async function ensurePgDatabase(url) {
  const pg = require('pg');
  const u = new URL(url);
  const name = decodeURIComponent(u.pathname.slice(1));
  assert.match(name, /^scx_legal_test$/, 'the check only uses its own database');
  const admin = new URL(url);
  admin.pathname = '/postgres';
  const client = new pg.Client({ connectionString: admin.href });
  await client.connect();
  try {
    const { rows } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (!rows.length) await client.query(`CREATE DATABASE "${name}"`);
  } finally {
    await client.end();
  }
}

async function s13bLegalChecks({ check, root }) {
  const legal = () => require(path.join(root, 'server', 'lib', 'legal'));

  await check('s13b legal: the privacy notice, terms of use and cookie notice have every section in order, in English and Thai, in demo and normal mode, and pass the server\'s own notice check unchanged', async () => {
    const L = legal();
    const { createPrivacy } = require(path.join(root, 'server', 'lib', 'privacy'));
    const svc = createPrivacy({ db: {}, settings: null, access: {} });
    assert.deepEqual(L.KINDS, ['privacy', 'terms', 'cookies']);
    for (const mode of MODES) {
      for (const kind of L.KINDS) {
        const doc = L.standardText(kind, mode);
        const where = `${mode} ${kind}`;
        const read = svc.readNotice({ kind, audience: 'everyone', title: doc.title, blocks: doc.blocks });
        assert.deepEqual(read.title, doc.title, `${where}: the title was changed by the check`);
        assert.deepEqual(read.blocks, doc.blocks, `${where}: a block was changed by the check`);
        assert.equal(read.kind, kind);
        for (const t of [doc.title, ...doc.blocks.map((b) => b.text)]) {
          assert.ok(t.en.trim() && t.th.trim(), `${where}: a text without both languages`);
          assert.ok(/[\u0E00-\u0E7F]/.test(t.th), `${where}: Thai text without Thai: ${t.th.slice(0, 40)}`);
        }
        for (const b of doc.blocks.filter((x) => x.kind === 'list')) assert.equal(b.text.en.split('\n').length, b.text.th.split('\n').length, `${where}: list lengths`);
        const heads = doc.blocks.filter((b) => b.kind === 'heading');
        const want = L.SECTIONS[kind];
        assert.equal(doc.blocks[0].kind, 'heading', `${where}: starts with a section`);
        assert.deepEqual(heads.map((h) => h.text.en), want.map((s) => `${s.number}. ${s.en}`), `${where}: English sections`);
        assert.deepEqual(heads.map((h) => h.text.th), want.map((s) => `${s.number}. ${s.th}`), `${where}: Thai sections`);
        for (const [en, th] of TOPICS[kind]) {
          assert.match(textOf(doc, 'en'), en, `${where} (en): ${en}`);
          assert.match(textOf(doc, 'th'), th, `${where} (th): ${th}`);
        }
      }
      assert.ok(L.standardText('privacy', mode).blocks.length > 30, `${mode}: the privacy notice is the full one, not the short first edition`);
      if (mode === 'real') for (const kind of L.KINDS) assert.equal(L.contentOf(L.documentOf(kind, mode)), L.contentOf(L.standardText(kind, mode)), `${kind}: an institution always gets the template`);
    }
    const { NOTICE } = require(path.join(root, 'scripts', 'lib', 'demo-privacy-notice.js'));
    assert.equal(L.contentOf(NOTICE), L.contentOf(L.documentOf('privacy', 'demo')), 'the demo data script publishes the same notice as the server');
  });

  await check('s13b legal: the texts that every installation gets, in normal and in demo mode, name no person, profile, outside service, domain or e-mail address, so nobody publishes a notice in the name of someone else', async () => {
    const L = legal();
    for (const mode of MODES) for (const kind of L.KINDS) for (const lang of ['en', 'th']) cleanText(textOf(L.standardText(kind, mode), lang), root, `${mode} ${kind} ${lang}`);
  });

  await check('s13b legal: a demo that brings its own texts publishes them with the number and the date of their last edition, its sections and editions numbered for it; without them a demo publishes the templates, and normal mode always does', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-legal-own-'));
    try {
      const place = (name, texts) => {
        const folder = path.join(tmp, name, 'server', 'lib', 'legal');
        fs.cpSync(path.join(root, 'server', 'lib', 'legal'), folder, { recursive: true });
        const file = path.join(tmp, name, 'scripts', 'fixtures', 'site', 'legal.json');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        if (texts) fs.writeFileSync(file, JSON.stringify(texts));
        return require(path.join(folder, 'index.js'));
      };
      const text = (name) => ({
        title: { en: `${name} of a demo`, th: `${name} ของเดโม` },
        editions: [{ date: '2026-03-01', en: 'the first edition.', th: 'ฉบับแรก' }, { date: '2026-05-09', mark: 'x', en: 'a second part.', th: 'ส่วนที่สอง' }],
        sections: [{ en: 'First', th: 'แรก', parts: [{ en: 'One.', th: 'หนึ่ง' }, [{ en: 'a', th: 'ก' }, { en: 'b', th: 'ข' }]] }, { en: 'Changes', th: 'การเปลี่ยนแปลง', parts: ['editions'] }],
      });
      const bare = place('bare', null);
      const own = place('own', { privacy: text('Privacy'), terms: text('Terms') });
      for (const kind of own.KINDS) {
        assert.equal(bare.contentOf(bare.documentOf(kind, 'demo')), bare.contentOf(bare.standardText(kind, 'demo')), `${kind}: a demo without its own texts`);
        assert.equal(own.contentOf(own.documentOf(kind, 'real')), own.contentOf(own.standardText(kind, 'real')), `${kind}: normal mode`);
      }
      assert.equal(own.contentOf(own.documentOf('cookies', 'demo')), own.contentOf(own.standardText('cookies', 'demo')), 'a document it does not bring is the template');
      const terms = own.documentOf('terms', 'demo');
      assert.deepEqual(headsOf(terms), [{ en: '1. First', th: '1. แรก' }, { en: '2. Changes', th: '2. การเปลี่ยนแปลง' }]);
      assert.deepEqual(terms.blocks.filter((b) => b.kind === 'list').map((b) => b.text), [
        { en: 'a\nb', th: 'ก\nข' },
        { en: 'Edition 1, 1 March 2026: the first edition.\nEdition 2, 9 May 2026: a second part.', th: 'ฉบับที่ 1, 1 มีนาคม 2569: ฉบับแรก\nฉบับที่ 2, 9 พฤษภาคม 2569: ส่วนที่สอง' },
      ]);
      const db = await jsonDb(root, path.join(tmp, 'db.json'));
      try {
        const quiet = { log() {} };
        const first = await own.migrateLegalAtStart({ db, mode: 'demo', log: quiet });
        assert.deepEqual(Object.fromEntries(first.published.map((p) => [p.kind, p.number])), { privacy: 2, terms: 2, cookies: 1 });
        const kept = await db.listPrivacyNotices({ kind: 'terms', status: 'published', limit: 5 });
        assert.deepEqual(kept.map((n) => [n.number, n.publishedAt.slice(0, 10), n.title.en]), [[2, '2026-05-09', 'Terms of a demo']], 'a database made anew does not start again at edition 1');
        assert.deepEqual((await own.migrateLegalAtStart({ db, mode: 'demo', log: quiet })).published, [], 'a second start changes nothing');
      } finally {
        await db.close();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await check('s13b legal: the cookie notice names every cookie the code sets and the browser storage it uses (read from the code)', async () => {
    const L = legal();
    const names = cookiesInCode(root);
    for (const must of ['scx_sid', 'scx_lang', 'scx_2fa', 'scx_att']) assert.ok(names.includes(must), `the code scan found ${must}`);
    for (const lang of ['en', 'th']) {
      const real = textOf(L.documentOf('cookies', 'real'), lang);
      const demo = textOf(L.standardText('cookies', 'demo'), lang);
      for (const n of names) {
        assert.ok(real.includes(n), `normal-mode cookie notice (${lang}) does not name ${n}`);
        const spaced = n.startsWith('scx_') ? `scx_demo_${n.slice(4)}` : n;
        assert.ok(demo.includes(n) || demo.includes(spaced), `demo cookie notice (${lang}) does not name ${n}`);
      }
      const uses = storageInCode(root);
      assert.deepEqual(uses.local, [], 'the pages use no local storage, as the notice says');
      for (const key of uses.session) assert.ok(real.includes(`"${key}"`), `the normal-mode cookie notice (${lang}) explains the session storage key ${key}`);
    }
    const listed = L.documentOf('cookies', 'real').blocks.find((b) => b.kind === 'list').text.en.split('\n');
    for (const n of names) assert.ok(listed.some((l) => l.startsWith(`${n}:`) && /Kept /.test(l) && /necessary|Functional/i.test(l)), `${n} has its purpose, lifetime and whether it is necessary`);
  });

  await check('s13b legal: json: an existing database with the old three-section edition gets the full one on a demo start, keeping the old edition and its acknowledgement; normal mode only offers drafts; a second start changes nothing', async () => {
    const L = legal();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-legal-json-'));
    try {
      const file = path.join(tmp, 'db.json');
      let db = await jsonDb(root, file);
      const old = await publishOld(db, new Date(Date.now() - 864e5).toISOString());
      await db.close();
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const n of raw.privacyNotices) {
        delete n.kind;
        delete n.template;
      }
      fs.writeFileSync(file, JSON.stringify(raw));
      db = await jsonDb(root, file);
      assert.equal((await db.getPrivacyNotice(old.id)).kind, 'privacy', 'a stored notice without a kind is a privacy notice');
      await upgradeScenario(db, L, old);
      await db.close();
      const again = await jsonDb(root, file);
      assert.deepEqual((await again.listPrivacyNotices({ status: 'published', limit: 9 })).map((n) => n.kind).sort(), ['cookies', 'privacy', 'terms'], 'kept in the file');
      await again.close();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  const pgUrl = pgTestUrl();
  if (pgUrl) {
    await check('s13b legal: postgres: the old table and its first edition are upgraded on start (kind column, numbers per document), then the same upgrade as json, idempotent', async () => {
      const L = legal();
      const pg = require('pg');
      await ensurePgDatabase(pgUrl);
      const { createDb } = require(path.join(root, 'server', 'db'));
      const open = () => createDb({ adapter: 'postgres', postgres: { url: pgUrl } }, { root });
      let db = await open();
      await db.close();
      const client = new pg.Client({ connectionString: pgUrl });
      await client.connect();
      let old;
      try {
        await client.query('DELETE FROM scx_privacy_acks');
        await client.query('DELETE FROM scx_privacy_notices');
        await client.query('DROP INDEX IF EXISTS scx_privacy_notices_kind_number_key');
        await client.query('DROP INDEX IF EXISTS scx_privacy_notices_kind_published_key');
        await client.query('ALTER TABLE scx_privacy_notices DROP COLUMN IF EXISTS kind, DROP COLUMN IF EXISTS template');
        await client.query('CREATE UNIQUE INDEX IF NOT EXISTS scx_privacy_notices_number_key ON scx_privacy_notices (audience, number) WHERE number IS NOT NULL');
        await client.query('CREATE UNIQUE INDEX IF NOT EXISTS scx_privacy_notices_published_key ON scx_privacy_notices (audience) WHERE status = \'published\'');
        const at = new Date(Date.now() - 864e5).toISOString();
        old = { id: `pn_${crypto.randomUUID()}` };
        await client.query(`INSERT INTO scx_privacy_notices (id, audience, number, title, blocks, status, published_at, published_by, created_by, created_at, updated_at, version)
          VALUES ($1, 'everyone', 1, $2::jsonb, $3::jsonb, 'published', $4, 'u', 'u', $4, $4, 2)`, [old.id, JSON.stringify(OLD_NOTICE.title), JSON.stringify(OLD_NOTICE.blocks), at]);
        await client.query('INSERT INTO scx_privacy_acks (notice_id, user_id, at) VALUES ($1, $2, $3)', [old.id, READER, at]);
      } finally {
        await client.end();
      }
      db = await open();
      try {
        assert.equal((await db.getPrivacyNotice(old.id)).kind, 'privacy', 'the new column gives old rows the privacy kind');
        await upgradeScenario(db, L, old);
      } finally {
        await db.close();
      }
      const check2 = new pg.Client({ connectionString: pgUrl });
      await check2.connect();
      try {
        const { rows } = await check2.query("SELECT indexname FROM pg_indexes WHERE tablename = 'scx_privacy_notices' AND indexname LIKE '%_key' ORDER BY indexname");
        assert.deepEqual(rows.map((r) => r.indexname), ['scx_privacy_notices_kind_number_key', 'scx_privacy_notices_kind_published_key', 'scx_privacy_notices_pkey']);
      } finally {
        await check2.end();
      }
    });
  }

  let s = null;
  let tmp = null;
  try {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-legal-http-'));
    fs.mkdirSync(path.join(tmp, 'admissions'), { recursive: true });
    const dbFile = path.join(tmp, 'db.json');
    const seeded = await jsonDb(root, dbFile);
    await legal().migrateLegalAtStart({ db: seeded, mode: 'demo', log: { log() {} } });
    await seeded.close();
    s = await startAdmissionsServer(root, {
      features: { privacy: true, landing: true, website: true },
      env: { SCX_JSON_FILE: dbFile, SCX_ADMISSIONS_JSON_FILE: path.join(tmp, 'admissions', 'admissions.json') },
    });
    const { call } = s;
    const HTML = { Accept: 'text/html' };
    const L = legal();
    const article = (html) => {
      const m = /<article class="pn-body" id="pn-body" data-ready lang="(?:en|th)">([\s\S]*?)<\/article>/.exec(html);
      assert.ok(m, 'the document is in the page as it arrives');
      return m[1];
    };

    await check('s13b legal: /terms, /cookies and /privacy-notice arrive with their title and every section already in the page, in Thai and English, with nothing to load', async () => {
      for (const [p, kind] of [['/terms', 'terms'], ['/cookies', 'cookies'], ['/privacy-notice', 'privacy']]) {
        const doc = L.documentOf(kind, 'demo');
        for (const lang of ['th', 'en']) {
          const r = await call('GET', `${p}?lang=${lang}`, { headers: HTML });
          assert.equal(r.status, 200, `${p} ${lang}`);
          const html = String(r.data);
          assert.match(html, new RegExp(`<html lang="${lang}"`));
          assert.ok(html.includes(`<h1 class="pn-title" id="pn-title">${doc.title[lang]}</h1>`), `${p} ${lang}: the heading`);
          assert.ok(html.includes(`<title>${doc.title[lang]} · `), `${p} ${lang}: the tab title`);
          assert.match(html, new RegExp(`<p class="pn-meta" id="pn-meta">[^<\\d]*${editionOf(L, kind)}\\b[^<]*</p>`), `${p} ${lang}: edition and date`);
          const body = article(html);
          for (const head of headsOf(doc)) assert.ok(body.includes(`<h2 class="pv-notice-heading">${head[lang]}</h2>`), `${p} ${lang}: section ${head[lang]}`);
          if (!doc.edition) cleanText(body.replace(/<[^>]+>/g, ' '), root, `${p} ${lang}`);
          assert.ok(!/<p class="pn-message" id="pn-message" role="status">/.test(html), `${p} ${lang}: no "not published" message`);
        }
      }
      assert.deepEqual((await call('GET', '/api/privacy/notice?kind=terms')).data.notice.title, L.documentOf('terms', 'demo').title);
      assert.deepEqual((await call('GET', '/api/privacy/notice')).data.notice.title, L.documentOf('privacy', 'demo').title, 'the old address still gives the privacy notice');
    });

    await check('s13b legal: the sign-in page, /sitemap, robots.txt and sitemap.xml link the published terms of use and cookie notice', async () => {
      const login = String((await call('GET', '/login', { headers: HTML })).data);
      assert.match(login, /<p class="auth__forgot auth__legal" id="legal-links"><a href="\/terms" data-i18n="legal\.terms\.link">[^<]+<\/a><a href="\/cookies" data-i18n="legal\.cookies\.link">[^<]+<\/a><\/p>/);
      assert.match(login, /<p class="auth__forgot" id="privacy-notice-link"><a href="\/privacy-notice"/);
      const map = String((await call('GET', '/sitemap?lang=en')).data);
      for (const [p, label] of [['/terms', 'Terms of use'], ['/cookies', 'Cookie notice'], ['/privacy-notice', 'Privacy notice']]) assert.ok(map.includes(`href="${p}"`) && map.includes(label), `/sitemap lists ${p}`);
      const robots = String((await call('GET', '/robots.txt')).data);
      const xml = String((await call('GET', '/sitemap.xml')).data);
      for (const p of ['/terms', '/cookies', '/privacy-notice']) {
        assert.match(robots, new RegExp(`^Allow: ${p}$`, 'm'), `robots.txt allows ${p}`);
        assert.match(xml, new RegExp(`<loc>https?://[^<]+${p}</loc>`), `sitemap.xml lists ${p}`);
      }
    });

    await s.stop();
    s = null;
    const after = await jsonDb(root, dbFile);
    try {
      const published = await after.listPrivacyNotices({ status: 'published', limit: 9 });
      const drafts = await after.listPrivacyNotices({ status: 'draft', limit: 9 });
      await check('s13b legal: a normal-mode server start leaves the published documents alone and offers the current templates to the privacy office as drafts', async () => {
        assert.deepEqual(published.map((n) => `${n.kind}:${n.number}:${n.createdBy}`).sort(), ['cookies', 'privacy', 'terms'].map((kind) => `${kind}:${editionOf(legal(), kind)}:system`));
        assert.deepEqual(drafts.map((n) => n.kind).sort(), ['cookies', 'privacy', 'terms']);
        for (const d of drafts) assert.equal(legal().contentOf(d), legal().contentOf(legal().documentOf(d.kind, 'real')));
      });
    } finally {
      await after.close();
    }

    fs.rmSync(dbFile, { force: true });
    s = await startAdmissionsServer(root, {
      features: { privacy: true, landing: true, website: true },
      env: { SCX_JSON_FILE: dbFile, SCX_ADMISSIONS_JSON_FILE: path.join(tmp, 'admissions', 'admissions.json') },
    });
    await check('s13b legal: with nothing published (a fresh normal install), /terms and /cookies are not found and nothing links them', async () => {
      for (const p of ['/terms', '/cookies']) assert.equal((await s.call('GET', p, { headers: HTML })).status, 404, p);
      const login = String((await s.call('GET', '/login', { headers: HTML })).data);
      assert.ok(!/legal-links|href="\/terms"|href="\/cookies"/.test(login), 'the sign-in page links neither');
      const robots = String((await s.call('GET', '/robots.txt')).data);
      assert.ok(!/\/terms|\/cookies/.test(robots));
      assert.equal((await s.call('GET', '/api/privacy/notice?kind=cookies')).status, 404);
    });
  } finally {
    if (s) await s.stop();
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { s13bLegalChecks, TOPICS, PROVIDERS, DOMAIN, textOf, headsOf, ownerWords, cookiesInCode, storageInCode };
