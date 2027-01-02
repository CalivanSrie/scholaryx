// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { SAMPLE_SEED } = require('../lib/fixtures');

const NOW = Date.parse('2027-03-01T00:00:00Z');
const KEY = crypto.randomBytes(32).toString('base64');

function listed(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else out[path.relative(dir, full)] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

async function readinessChecks({ check, root }) {
  const { checkReadiness, peopleFromJson, peopleFromPostgres, peopleFromDb } = require('../../server/lib/readiness');
  const sorted = (p) => ({ demo: [...p.demo].sort(), admins: p.admins.map((a) => `${a.id} ${a.secondStep}`).sort() });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-ready-'));
  try {
    const project = path.join(tmp, 'project');
    const paths = { privateDir: path.join(tmp, 'private'), uploads: path.join(tmp, 'uploads') };
    for (const d of [path.join(project, 'web'), paths.privateDir, paths.uploads]) fs.mkdirSync(d, { recursive: true });
    const site = {
      config: { root: path.join(project, 'web'), app: { server: { host: '127.0.0.1', trustProxy: 'cloudflare' } }, database: { adapter: 'postgres', postgres: { ssl: true } } },
      settings: { get: () => ({ site: { publicUrl: 'https://docs.example.org' }, network: { adminOnlyFromAllowlist: true }, auth: { sso: { enabled: true, allowedDomains: ['example.org'] } } }) },
      env: { SCX_DB_URL: 'postgres://u:p@127.0.0.1/db', SCX_BACKUP_KEY: KEY, SCX_SMTP_URL: 'smtps://m', SCX_MAIL_FROM: 'a@example.org' },
      paths, people: { demo: [], admins: [{ id: 'a', secondStep: true }] }, lockedMode: 'real', now: NOW, look: () => [], envFiles: [path.join(project, '.env')],
      backups: [{ ok: true, finishedAt: '2027-02-28T00:00:00.000Z', test: { ok: true } }],
    };
    const states = (more) => Object.fromEntries(checkReadiness({ ...site, ...more }).map((i) => [i.id, i.state]));

    await check('readiness: a site set up as SECURITY.md says has nothing to fix, and what a program cannot see is left for a person to confirm', () => {
      const items = checkReadiness(site);
      assert.deepEqual(items.filter((i) => ['fix', 'warn'].includes(i.state)), []);
      for (const id of ['folders', 'key-copy', 'disk', 'history', 'updates', 'outside-test']) assert.equal(items.find((i) => i.id === id).state, 'confirm', id);
    });

    await check('readiness: each unsafe point is found', () => {
      const cases = [
        ['https', 'fix', { settings: { get: () => ({}) } }],
        ['settings', 'fix', { env: { ...site.env, SCX_SMTP_INSECURE: '1' } }],
        ['database', 'fix', { config: { ...site.config, database: { adapter: 'json' } } }],
        ['database', 'fix', { env: { ...site.env, SCX_DB_URL: 'postgres://u:p@db.example.org/db' }, config: { ...site.config, database: { adapter: 'postgres', postgres: { ssl: false } } } }],
        ['demo-accounts', 'fix', { people: { demo: ['admin'], admins: site.people.admins } }],
        ['admins', 'fix', { people: { demo: [], admins: [] } }],
        ['admins', 'warn', { people: { demo: [], admins: [{ id: 'a', secondStep: true }, { id: 'b', secondStep: false }] } }],
        ['accounts', 'confirm', { people: null }],
        ['env-file', 'fix', { look: (p) => (p.endsWith('.env') ? ['open'] : []) }],
        ['upload-rights', 'fix', { look: (p) => (p === paths.uploads ? ['open'] : []) }],
        ['private-rights', 'fix', { look: (p) => { if (p === paths.privateDir) throw new Error('no answer'); return []; } }],
        ['private-folder', 'fix', { paths: { ...paths, privateDir: path.join(project, 'scholaryx-private') } }],
        ['backup-key', 'fix', { env: { ...site.env, SCX_BACKUP_KEY: '' } }],
        ['backup-key', 'fix', { env: { ...site.env, SCX_BACKUP_KEY: 'short' } }],
        ['backup', 'fix', { backups: [{ ok: false }, { ok: true, removedAt: '2027-02-28T00:00:00.000Z', finishedAt: '2027-02-28T00:00:00.000Z' }] }],
        ['backup', 'warn', { backups: [{ ok: true, finishedAt: '2027-02-01T00:00:00.000Z' }] }],
        ['backup-test', 'warn', { backups: [{ ok: true, finishedAt: '2027-02-28T00:00:00.000Z', test: { ok: false } }] }],
        ['network', 'warn', { settings: { get: () => ({ site: { publicUrl: 'https://docs.example.org' } }) } }],
        ['email', 'warn', { env: { ...site.env, SCX_SMTP_URL: '' } }],
        ['site-mode', 'fix', { lockedMode: '' }],
        ['site-mode', 'fix', { lockedMode: 'demo' }],
        ['sso', 'warn', { settings: { get: () => ({ ...site.settings.get(), auth: { sso: { enabled: true, allowedDomains: [] } } }) } }],
        ['proxy', 'confirm', { config: { ...site.config, app: { server: { host: '127.0.0.1' } } } }],
      ];
      for (const [id, state, more] of cases) assert.equal(states(more)[id], state, `${id} ${JSON.stringify(Object.keys(more))}`);
    });

    await check('readiness: demo accounts are found by their public password, admins by role or by a role given over a unit, and a passkey counts as a second step', async () => {
      const file = path.join(tmp, 'people.json');
      const db = await require('../../server/db/adapters/json')({ file, seed: SAMPLE_SEED }, { root });
      await db.close();
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      const first = await peopleFromJson(file);
      assert.ok(first.demo.includes('admin') && first.demo.includes('64000001'), first.demo.join());
      assert.deepEqual(first.admins.map((a) => a.secondStep), [false]);
      const admin = data.users.find((u) => u.studentId === 'admin');
      const staff = data.users.find((u) => u.studentId === 'staff-001');
      const off = data.users.find((u) => u.studentId === '64000001');
      staff.roles = [{ roleId: 'admin', scopeUnitId: null }];
      staff.twoFactor = { enabled: true };
      off.active = false;
      data.passkeys = [{ id: 'k', userId: admin.id }];
      fs.writeFileSync(file, JSON.stringify(data));
      const then = await peopleFromJson(file);
      assert.ok(!then.demo.includes('64000001'), 'an account that is off cannot be used');
      assert.deepEqual(then.admins.map((a) => a.secondStep), [true, true]);
      const running = await require('../../server/db/adapters/json')({ file, seed: SAMPLE_SEED }, { root });
      try {
        assert.deepEqual(sorted(await peopleFromDb(running)), sorted(then), 'System health sees the same accounts as security:check');
      } finally {
        await running.close();
      }
      assert.deepEqual(await peopleFromJson(path.join(tmp, 'none.json')), { demo: [], admins: [] });
    });

    if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) {
      await check('readiness (postgres): the accounts are read in a transaction that can only read', async () => {
        const pg = require('pg');
        const opts = require('../../server/lib/config').loadConfig().database.postgres || {};
        const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
        await client.connect();
        try {
          const sent = [];
          const people = await peopleFromPostgres({ query: (...a) => { sent.push(a[0]); return client.query(...a); } });
          assert.equal(sent[0], 'BEGIN READ ONLY');
          assert.equal(sent.at(-1), 'ROLLBACK');
          assert.ok(people.admins.length > 0 && people.admins.every((a) => typeof a.secondStep === 'boolean'));
          assert.ok(Array.isArray(people.demo));
          const db = await require('../../server/db').createDb(require('../../server/lib/config').loadConfig().database, { root });
          try {
            assert.deepEqual(sorted(await peopleFromDb(db)), sorted(people), 'System health sees the same accounts as security:check');
          } finally {
            await db.close();
          }
        } finally {
          await client.end();
        }
      });
    }

    await check('readiness: npm run security:check changes no file, makes no key or database, prints no secret and ends with 1 while something is left to fix', async () => {
      assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts['security:check'], 'node scripts/security-check.js');
      const home = path.join(tmp, 'install');
      const privateDir = path.join(home, 'private');
      fs.mkdirSync(privateDir, { recursive: true });
      fs.writeFileSync(path.join(privateDir, 'settings.json'), JSON.stringify({ site: { publicUrl: 'https://docs.example.org' } }));
      fs.writeFileSync(path.join(privateDir, 'secrets.env'), `SCX_BACKUP_KEY="${KEY}"\nSCX_SMTP_URL="smtps://m:mail-Secret-1@mail.example.org:465"\n`);
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^SCX_|^NODE_ENV$|^HOST$|^PORT$/.test(k)));
      const run = () => spawnSync(process.execPath, ['scripts/security-check.js'], {
        cwd: root, encoding: 'utf8', timeout: 60000,
        env: { ...env, SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: path.join(home, 'db.json'), SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(home, 'uploads'), SCX_BACKUP_DIR: path.join(home, 'backups') },
      });
      const before = listed(home);
      const mode = fs.statSync(privateDir).mode;
      const r = run();
      assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
      assert.match(r.stdout, /FIX before real students use it/);
      assert.match(r.stdout, /The json database is for trying Scholaryx out only/);
      assert.match(r.stdout, /The site address is https:\/\/docs\.example\.org/, 'an address saved in the back office counts');
      assert.match(r.stdout, /Backups are encrypted/, 'a key in secrets.env counts');
      assert.ok(!`${r.stdout}${r.stderr}`.includes(KEY) && !`${r.stdout}${r.stderr}`.includes('mail-Secret-1'));
      assert.deepEqual(listed(home), before);
      assert.deepEqual(fs.readdirSync(home), ['private']);
      assert.equal(fs.statSync(privateDir).mode, mode, 'the rights of the folder stay as they were');
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

module.exports = { readinessChecks };
