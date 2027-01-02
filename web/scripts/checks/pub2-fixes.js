// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');
const { eatenFlags } = require('../lib/npm-flags');

const INSIDE = { en: 'Staff only: payroll closes on Friday', th: 'เฉพาะบุคลากร: ปิดรอบเงินเดือนวันศุกร์' };

async function inFolder(prefix, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return await fn(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

function preload(tmp, root, body) {
  const file = path.join(tmp, 'preload.js');
  fs.writeFileSync(file, `'use strict';\nconst root = ${JSON.stringify(root)};\n${body}\n`);
  return `--require "${file.replace(/\\/g, '/')}"`;
}

async function frontPageOnly(tmp, root, { sitePages = false } = {}) {
  const file = path.join(tmp, 'db.json');
  const createJson = require('../../server/db/adapters/json');
  const db = await createJson({ file, seed: SAMPLE_SEED }, { root });
  await db.createAnnouncement({ id: 'ann_inside', title: INSIDE, body: INSIDE, important: false, publishedAt: new Date().toISOString() });
  await db.close();
  const privateDir = path.join(tmp, 'private');
  fs.mkdirSync(privateDir, { recursive: true });
  useSampleConfig(privateDir);
  const appFile = path.join(privateDir, 'config', 'app.json');
  const app = JSON.parse(fs.readFileSync(appFile, 'utf8'));
  fs.writeFileSync(appFile, JSON.stringify({ ...app, sitePages: { ...(app.sitePages || {}), enabled: sitePages } }));
  return { SCX_JSON_FILE: file, SCX_PRIVATE_DIR: privateDir };
}

const BASIC_ADAPTER = `
const store = require(root + '/server/db');
const { DB_METHODS } = require(root + '/server/lib/announcements');
const open = store.createDb;
store.createDb = async (...args) => {
  const db = await open(...args);
  const list = db.listAnnouncements;
  for (const m of DB_METHODS) delete db[m];
  db.listAnnouncements = (given = {}) => list.call(db, { limit: given.limit });
  return db;
};`;

async function newsChecks({ check, root }) {
  const { startServer } = require('./bug-hunt-a');

  await check('news page: with a database adapter that keeps only the basic announcement list, /news, its front-page button and its sitemap entry are not there, so a notice for signed-in people never reaches the public', () => inFolder('scx-p2-news-', async (tmp) => {
    const s = await startServer(root, { ...(await frontPageOnly(tmp, root)), NODE_OPTIONS: preload(tmp, root, BASIC_ADAPTER) });
    try {
      const news = await s.call('GET', '/news?lang=en');
      assert.doesNotMatch(String(news.data), /payroll closes on Friday/, 'the notice for signed-in people is not on a public page');
      assert.equal(news.status, 404);
      const front = await s.call('GET', '/?lang=en');
      assert.equal(front.status, 200);
      assert.doesNotMatch(front.data, /href="\/news"/, 'no button leads to a page that is not there');
      const map = await s.call('GET', '/sitemap.xml');
      assert.doesNotMatch(String(map.data), /\/news/);
    } finally {
      s.stop();
    }
  }));

  await check('news page (guard): with the university pages on and an adapter that keeps only the basic announcement list, /news is their list of posts and shows no announcement', () => inFolder('scx-p2-news-site-', async (tmp) => {
    const s = await startServer(root, { ...(await frontPageOnly(tmp, root, { sitePages: true })), NODE_OPTIONS: preload(tmp, root, BASIC_ADAPTER) });
    try {
      const news = await s.call('GET', '/news?lang=en');
      assert.equal(news.status, 200);
      assert.doesNotMatch(news.data, /payroll closes on Friday/);
      assert.doesNotMatch(news.data, /Final exam timetable is out/);
      assert.doesNotMatch(news.data, /class="lp-news/);
      assert.match(news.data, /st-all/, 'the list of the university pages\' posts');
    } finally {
      s.stop();
    }
  }));

  await check('news page (guard): with the built-in adapter /news shows the announcements marked for the public page and leaves out the others', () => inFolder('scx-p2-news-full-', async (tmp) => {
    const s = await startServer(root, await frontPageOnly(tmp, root));
    try {
      const news = await s.call('GET', '/news?lang=en');
      assert.equal(news.status, 200);
      assert.match(news.data, /Final exam timetable is out/);
      assert.doesNotMatch(news.data, /payroll closes on Friday/);
    } finally {
      s.stop();
    }
  }));
}

async function holdsWorld(tmp, root) {
  const file = path.join(tmp, 'db.json');
  const createJson = require('../../server/db/adapters/json');
  const db = await createJson({ file, seed: SAMPLE_SEED }, { root });
  const user = await db.findUserByLogin('64000001');
  const now = Date.now();
  await db.addProtectedHold({ id: 'hold_p2', kind: 'hold', userId: user.id, reason: 'password_reset', at: new Date(now).toISOString(), until: new Date(now + 24 * 3600e3).toISOString(), by: '', byName: '' });
  await db.close();
  const privateDir = path.join(tmp, 'private');
  fs.mkdirSync(privateDir, { recursive: true });
  useSampleConfig(privateDir);
  const env = {
    ...process.env, SCX_NO_DOTENV: '1', NODE_ENV: 'development', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: file, SCX_SEED_FILE: SAMPLE_SEED,
    SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_SITE_DIR: path.join(tmp, 'site'), SCX_BACKUP_DIR: path.join(tmp, 'backups'),
  };
  for (const key of Object.keys(env)) if (/^npm_config_/i.test(key) || ['SCX_DB_URL', 'SCX_DEMO_DB_URL'].includes(key)) delete env[key];
  return { file, env };
}

async function npmFlagChecks({ check, root }) {
  await check('account-holds: "npm run account-holds lift-all --demo" (npm keeps --demo for itself) is refused and the real pauses stay as they are', () => inFolder('scx-p2-holds-', async (tmp) => {
    const { file, env } = await holdsWorld(tmp, root);
    const before = fs.readFileSync(file);
    const r = spawnSync(process.execPath, ['scripts/account-holds.js', 'lift-all'], { cwd: root, env: { ...env, npm_config_demo: 'true' }, encoding: 'utf8', timeout: 60000 });
    assert.notEqual(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /npm run account-holds -- <command> --demo/);
    assert.doesNotMatch(r.stdout, /Lifted/);
    assert.ok(fs.readFileSync(file).equals(before), 'the real data set is not touched');
    const plain = spawnSync(process.execPath, ['scripts/account-holds.js', 'status'], { cwd: root, env, encoding: 'utf8', timeout: 60000 });
    assert.equal(plain.status, 0, `${plain.stdout}${plain.stderr}`);
    assert.match(plain.stdout, /account 64000001 .*paused until/);
  }));

  await check('npm options: an option npm kept for itself is found by its npm_config_ name, and one given after "--" (also as --name=value) is not', () => {
    const flags = { '--demo': 'demo', '--dry-run': 'dry-run', '--dry': 'dry-run', '--kind': 'kind' };
    assert.deepEqual(eatenFlags(flags, { argv: ['lift-all'], env: { npm_config_demo: 'true' } }), ['--demo']);
    assert.deepEqual(eatenFlags(flags, { argv: ['lift-all', '--demo'], env: { npm_config_demo: 'true' } }), []);
    assert.deepEqual(eatenFlags(flags, { argv: ['run'], env: { npm_config_dry_run: 'true', npm_config_kind: 'files' } }), ['--dry-run', '--dry', '--kind']);
    assert.deepEqual(eatenFlags(flags, { argv: ['run', '--kind=files', '--dry-run'], env: { npm_config_dry_run: 'true', npm_config_kind: 'files' } }), ['--dry']);
    assert.deepEqual(eatenFlags(flags, { argv: [], env: {} }), []);
  });

  await check('npm options: every script that changes data and reads an option npm can keep refuses before it starts', () => inFolder('scx-p2-npmflags-', async (tmp) => {
    const { env } = await holdsWorld(tmp, root);
    const cases = [
      ['migrate-org-rbac.js', [], { npm_config_dry_run: 'true' }, /npm run migrate:org-rbac -- --dry-run/],
      ['rotate-keys.js', ['run'], { npm_config_dry_run: 'true' }, /npm run keys:rotate -- <step>/],
      ['rotate-keys.js', ['run'], { npm_config_kind: 'files' }, /npm run keys:rotate -- <step>/],
      ['sample-faculty-contacts.js', [], { npm_config_dry_run: 'true' }, /npm run sample:contacts -- --dry/],
      ['setup-postgres.js', [], { npm_config_demo_db: 'true' }, /npm run db:postgres -- --demo-db/],
      ['setup-postgres.js', [], { npm_config_demo: 'true' }, /npm run db:postgres -- --demo$/m],
      ['json-to-postgres.js', ['x.json'], { npm_config_from: 'true' }, /npm run db:from-json -- --from <file>/],
    ];
    for (const [script, args, extra, hint] of cases) {
      const r = spawnSync(process.execPath, [path.join('scripts', script), ...args], { cwd: root, env: { ...env, ...extra }, encoding: 'utf8', timeout: 60000 });
      assert.notEqual(r.status, 0, `${script}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, hint, `${script}: ${r.stderr}`);
      assert.match(r.stderr, /Nothing was changed/, script);
    }
  }));
}

async function pub2FixChecks({ check, root }) {
  await newsChecks({ check, root });
  await npmFlagChecks({ check, root });
}

module.exports = { pub2FixChecks };
