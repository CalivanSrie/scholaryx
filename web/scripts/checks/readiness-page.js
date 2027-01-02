// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { healthWorld, routesOf } = require('./health');

const URL_PATH = '/api/admin/health/readiness';
const MAIL_SECRET = 'mail-Secret-5150';

function codesOf(source) {
  const out = new Map();
  for (const line of source.split('\n')) {
    const m = /\badd\('(\w+)', (?:'[\w-]+'|id), (.*?), (?:\{|data|named)/.exec(line);
    if (!m) continue;
    const found = [...m[2].matchAll(/['`]([a-z$][\w${}]*)['`]/g)].map((x) => x[1]).filter((c) => !['invalid', 'demo'].includes(c));
    for (const c of found) for (const code of c.includes('${name}') ? ['private', 'uploads'].map((n) => c.replace('${name}', n)) : [c]) out.set(code, m[1]);
  }
  return out;
}

async function readinessPageChecks({ check, root }) {
  const w = await healthWorld(root);
  const { user, off, tmp } = w;
  const privateDir = path.join(tmp, 'ready-private');
  const uploads = path.join(tmp, 'ready-uploads');
  const envFile = path.join(tmp, 'project', '.env');
  for (const d of [privateDir, uploads, path.dirname(envFile)]) fs.mkdirSync(d, { recursive: true });
  const key = crypto.randomBytes(32).toString('base64');
  let now = Date.parse('2027-03-01T00:00:00Z');
  let looked = 0;
  const site = (extra = {}) => {
    const ctx = w.routeCtx({
      env: { SCX_DB_URL: 'postgres://u:db-Secret-1@127.0.0.1/db', SCX_BACKUP_KEY: key, SCX_SMTP_URL: `smtps://m:${MAIL_SECRET}@smtp.example.org`, SCX_MAIL_FROM: 'a@example.org' },
      look: () => { looked += 1; return []; }, clock: () => now, dirs: { uploads }, ...extra,
    });
    ctx.settings = { ...ctx.settings, privateDir, envFiles: [envFile] };
    ctx.config = { root: path.join(tmp, 'project', 'web'), app: { server: { host: '127.0.0.1', trustProxy: true } }, database: { adapter: 'postgres', postgres: {} } };
    return { ctx, ...routesOf(ctx) };
  };
  const codes = (got) => got.out.items.map((i) => i.code);

  try {
    await check('readiness on System health: the same list as security:check, for admin.health holders only, with no folder, account name or secret in it', async () => {
      const admin = await user('admin');
      const s = site();
      const got = await s.call('GET', URL_PATH, { user: admin });
      assert.equal(got.status, 200, got.code);
      assert.deepEqual(Object.keys(got.out).sort(), ['at', 'items']);
      for (const i of got.out.items) assert.deepEqual(Object.keys(i).sort(), ['code', 'data', 'state']);
      const { checkReadiness, peopleFromDb } = require('../../server/lib/readiness');
      const direct = checkReadiness({
        config: s.ctx.config, settings: s.ctx.settings, env: s.ctx.healthOptions.env, paths: { privateDir, uploads }, envFiles: [envFile], people: await peopleFromDb(w.db),
        lockedMode: require('../../server/lib/site-mode').lockedMode(), now, look: () => [],
      });
      assert.deepEqual(got.out.items.map((i) => [i.state, i.code, i.data]), direct.map((i) => [i.state, i.code, i.data]));
      assert.ok(codes(got).includes('env_ok') && got.out.items.find((i) => i.code === 'env_ok').data.file === '.env');
      const text = JSON.stringify(got.out);
      for (const secret of [tmp, path.basename(tmp), MAIL_SECRET, 'db-Secret-1', key, '64000001', 'smtp.example.org']) assert.ok(!text.includes(secret), secret);
      assert.ok(got.out.items.find((i) => i.code === 'demo_on').data.n > 0, 'the sample accounts are counted, not named');
      for (const who of ['officer', 'student', 'teacher']) assert.equal((await s.call('GET', URL_PATH, { user: await user(who) })).status, 403, who);
      assert.equal((await s.call('GET', URL_PATH, { user: { ...admin, active: false } })).status, 403);
    });

    await check('readiness on System health: kept for 10 minutes, made again by "check now", and reads as "confirm yourself" when the accounts cannot be read', async () => {
      const admin = await user('admin');
      const s = site();
      looked = 0;
      const first = await s.call('GET', URL_PATH, { user: admin });
      const times = looked;
      assert.ok(times > 0);
      now += 9 * 60e3;
      assert.equal((await s.call('GET', URL_PATH, { user: admin })).out.at, first.out.at);
      assert.equal(looked, times);
      assert.equal((await s.call('POST', '/api/admin/health/check', { user: admin })).status, 200);
      assert.notEqual((await s.call('GET', URL_PATH, { user: admin })).out.at, first.out.at);
      now += 11 * 60e3;
      await s.call('GET', URL_PATH, { user: admin });
      assert.equal(looked, times * 3);
      const broken = site({ db: { ...w.db, findUserByLogin: async () => { throw new Error(`password=${MAIL_SECRET}`); } } });
      const got = await broken.call('GET', URL_PATH, { user: admin });
      assert.equal(got.out.items.find((i) => i.code === 'accounts_unread').state, 'confirm');
      assert.ok(!JSON.stringify(got.out).includes(MAIL_SECRET));
    });

    await check('readiness on System health: nothing while the system is off or the site shows demo data, and no pointer to a page of a system that is off', async () => {
      const admin = await user('admin');
      assert.equal((await site({ siteMode: 'demo' }).call('GET', URL_PATH, { user: admin })).status, 404);
      const { createDemoGuard } = require('../../server/lib/demo-guard');
      const { createAccess } = require('../../server/lib/access');
      const guard = createDemoGuard({ access: createAccess({}), protectedIds: [], uploadBytes: 1, quotaBytes: 1, dirs: [] });
      assert.throws(() => guard.lockedRoute('GET', URL_PATH), (e) => e.code === 'demo_locked');
      const on = codes(await site().call('GET', URL_PATH, { user: admin }));
      for (const c of ['backup_none', 'backup_test_none', 'key_copy']) assert.ok(on.includes(c), c);
      off.add('backups');
      off.add('admissions');
      try {
        const got = codes(await site().call('GET', URL_PATH, { user: admin }));
        for (const c of ['backup_none_command', 'key_copy_main']) assert.ok(got.includes(c), c);
        for (const c of ['backup_none', 'backup_test_none', 'key_copy']) assert.ok(!got.includes(c), c);
      } finally {
        off.delete('backups');
        off.delete('admissions');
      }
      off.add('systemHealth');
      try {
        assert.equal((await site().call('GET', URL_PATH, { user: admin })).status, 404);
      } finally {
        off.delete('systemHealth');
      }
    });

    await check('readiness on System health: every point has words in Thai and English, and every point to fix or look at says how', () => {
      const all = codesOf(fs.readFileSync(path.join(root, 'server', 'lib', 'readiness.js'), 'utf8'));
      for (const [from, to] of [['backup_none', 'backup_none_command'], ['backup_old', 'backup_old_command'], ['key_copy', 'key_copy_main']]) all.set(to, all.get(from));
      assert.ok(all.size >= 45, `${all.size} points found`);
      for (const lang of ['en', 'th']) {
        const words = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'));
        assert.deepEqual(Object.keys(words).filter((k) => k.startsWith('health.ready.')).map((k) => k.slice(13)).sort(), [...all.keys()].sort(), lang);
        for (const [code, state] of all) if (['fix', 'warn'].includes(state)) assert.ok(words[`health.readyHow.${code}`], `${lang} ${code} says how`);
        for (const k of Object.keys(words)) if (k.startsWith('health.readyHow.')) assert.ok(all.has(k.slice(16)), `${lang} ${k}`);
      }
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

module.exports = { readinessPageChecks };
