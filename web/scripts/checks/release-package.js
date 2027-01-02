// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { onSite } = require('./sign-in-rules');

const ONLY_FOR_TESTS = /(^|\/)(scripts\/(checks|fixtures|demo-|sample-|smoke-test|check-|load-test|e2e-)|app\/|deploy\/|\.github\/|_scratch\/|reports\/|node_modules\/)/;

function neededBy(web, files) {
  const seen = new Set();
  const missing = [];
  const wait = files.map((f) => path.join(web, f));
  while (wait.length) {
    const file = wait.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!file.endsWith('.js')) continue;
    for (const [, name] of fs.readFileSync(file, 'utf8').matchAll(/require\('(\.{1,2}\/[^']+)'\)/g)) {
      try {
        wait.push(require.resolve(path.resolve(path.dirname(file), name)));
      } catch {
        missing.push(`${path.relative(web, file)}: ${name}`);
      }
    }
  }
  return { files: [...seen].map((f) => path.relative(web, f).split(path.sep).join('/')), missing };
}

async function releasePackageChecks({ check, root }) {
  const { makePackage, trimManifest, KEPT, KEPT_SCRIPTS } = require('../../deploy/release/make-package');

  await check('release package asvs3 15.2.3: what the server and the tools of the operator need is in it, and nothing of the checks or the sample university is asked for', () => {
    const { files, missing } = neededBy(root, ['server/index.js', ...KEPT_SCRIPTS.map((name) => `scripts/${name}`)]);
    assert.deepEqual(missing, []);
    const kept = ['web/package.json', ...KEPT].filter((name) => name.startsWith('web/')).map((name) => name.slice(4));
    const outside = files.filter((file) => !kept.some((name) => file === name || file.startsWith(`${name}/`)));
    assert.deepEqual(outside.filter((file) => file !== 'scripts/lib/demo-clock.js'), []);
    const { scripts } = trimManifest(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    for (const name of ['start', 'create-admin', 'db:postgres', 'db:backup', 'db:restore', 'keys:rotate', 'security:check', 'admin:confirm']) assert.ok(scripts[name], name);
    for (const name of ['check', 'check:postgres', 'dev', 'sample', 'demo:university', 'site-mode', 'reset-demo', 'db:view']) assert.equal(scripts[name], undefined, name);
  });

  await check('release package asvs3 15.2.3: a site made from it starts on the real data, has no way to the demo data set, and its tools run', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-package-'));
    try {
      const made = makePackage({ out: tmp, repo: root, log: () => {} });
      const unpacked = spawnSync('tar', ['-xzf', path.basename(made.file)], { cwd: tmp, encoding: 'utf8', windowsHide: true });
      assert.equal(unpacked.status, 0, unpacked.stderr);
      const top = path.join(tmp, made.name);
      const names = fs.readdirSync(top, { recursive: true }).map((name) => name.split(path.sep).join('/'));
      assert.deepEqual(names.filter((name) => ONLY_FOR_TESTS.test(`${name}/`)), []);
      for (const name of ['LICENSE', 'NOTICE', 'web/package.json', 'web/server/index.js', 'web/data/seed.json']) assert.ok(names.includes(name), name);
      const web = path.join(top, 'web');
      fs.symlinkSync(path.join(root, 'node_modules'), path.join(web, 'node_modules'), 'junction');
      const env = { SCX_SEED_FILE: null, SCX_FORMS_DIR: path.join(tmp, 'forms'), SCX_SITE_MODE_LOCK: null };
      await onSite(web, { env }, async (site) => {
        const visitor = site.browser();
        assert.equal((await visitor.call('GET', '/login', { headers: { Accept: 'text/html' } })).status, 200);
        assert.equal((await visitor.call('GET', '/site-mode', { headers: { Accept: 'text/html' } })).status, 404);
        assert.notEqual((await visitor.call('POST', '/api/site-mode', { body: { mode: 'demo' } })).status, 200);
        assert.match(site.log(), /data set: real/);
        const looked = spawnSync(process.execPath, ['scripts/security-check.js'], {
          cwd: web, encoding: 'utf8', windowsHide: true,
          env: { ...process.env, SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: path.join(site.tmp, 'db.json'), SCX_PRIVATE_DIR: site.privateDir, SCX_UPLOAD_DIR: path.join(site.tmp, 'uploads'), SCX_SITE_MODE_LOCK: '', SCX_SEED_FILE: '' },
        });
        assert.match(looked.stdout, /The site mode is fixed to the real data/, looked.stderr);
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });

  await check('strict mode asvs3 15.2.3: the demo data set cannot be switched on', () => {
    const { lockedMode } = require('../../server/lib/site-mode');
    const before = { lock: process.env.SCX_SITE_MODE_LOCK, strict: process.env.SCX_STRICT };
    const set = (name, value) => {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    };
    try {
      const seen = [['', ''], ['', '1'], ['demo', '1'], ['real', '']].map(([lock, strict]) => {
        set('SCX_SITE_MODE_LOCK', lock);
        set('SCX_STRICT', strict);
        return lockedMode();
      });
      assert.deepEqual(seen, ['', 'real', 'demo', 'real']);
    } finally {
      set('SCX_SITE_MODE_LOCK', before.lock);
      set('SCX_STRICT', before.strict);
    }
  });
}

module.exports = { releasePackageChecks };
