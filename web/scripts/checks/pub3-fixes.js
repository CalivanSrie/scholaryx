// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const FOLDERS = ['SCX_PRIVATE_DIR', 'SCX_UPLOAD_DIR', 'SCX_SITE_DIR', 'SCX_FORMS_DIR', 'SCX_BACKUP_DIR'];
const FILES = ['SCX_JSON_FILE', 'SCX_ADMISSIONS_JSON_FILE'];

async function inFolder(prefix, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return await fn(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const inside = (dir, p) => {
  const rel = path.relative(dir, p);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

const codeBlocks = (text) => [...text.matchAll(/^ *```\w*\n([\s\S]*?)^ *```/gm)].map((m) => m[1]);

async function pub3FixChecks({ check, root }) {
  const top = path.join(root, '..');
  const text = (...parts) => fs.readFileSync(path.join(top, ...parts), 'utf8').replace(/\r\n/g, '\n');

  await check('sample university: npm run sample keeps every file and folder of its own, reads no .env and takes over no database, mail, key or address of the real installation', () => {
    assert.equal(JSON.parse(text('web', 'package.json')).scripts.sample, 'node scripts/sample-university.js');
    const { SAMPLE_DIR, sampleEnv } = require('../sample-university');
    assert.equal(SAMPLE_DIR, path.join(root, 'data', 'sample'));
    const real = {
      PATH: 'x', PORT: '3456', HOST: '0.0.0.0', NODE_ENV: 'production', SCX_DB_ADAPTER: 'postgres', SCX_DB_URL: 'postgres://u:p@h/real',
      SCX_ADMISSIONS_DB_URL: 'postgres://u:p@h/real_admissions', SCX_ADMISSIONS_KEY: 'k', SCX_SMTP_URL: 'smtps://u:p@h:465', SCX_FILES_KEY: 'k',
      SCX_PUBLIC_URL: 'https://docs.example.org', SCX_DEMO_DB_URL: 'postgres://u:p@h/demo', SCX_BACKUP_KEY: 'k',
    };
    for (const name of [...FOLDERS, ...FILES]) real[name] = path.join(root, '..', 'real', name);
    const env = sampleEnv(SAMPLE_DIR, real);
    for (const name of [...FOLDERS, ...FILES]) assert.ok(inside(SAMPLE_DIR, env[name]), `${name} is inside the sample folder: ${env[name]}`);
    assert.deepEqual(Object.keys(env).filter((k) => /(_URL|_KEY|_MAIL_FROM)$/.test(k)), []);
    assert.equal(env.SCX_NO_DOTENV, '1');
    assert.equal(env.SCX_DB_ADAPTER, 'json');
    assert.equal(env.HOST, '127.0.0.1', 'public passwords answer on this computer only');
    assert.equal(env.PORT, '3456');
    assert.equal(env.PATH, 'x');
    assert.equal(env.NODE_ENV, undefined);
  });

  await check('sample university: the server starts on it, the sample accounts sign in, and all it writes is in the sample folder', () => inFolder('scx-p3-sample-', async (tmp) => {
    const { sampleEnv, prepareSample } = require('../sample-university');
    const { testPort } = require('../lib/ports');
    const dir = path.join(tmp, 'sample');
    prepareSample(dir);
    const port = await testPort();
    const server = spawn(process.execPath, ['server/index.js'], { cwd: root, env: { ...sampleEnv(dir), PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
    const exited = new Promise((resolve) => server.once('exit', resolve));
    let log = '';
    server.stdout.on('data', (d) => { log += d; });
    server.stderr.on('data', (d) => { log += d; });
    try {
      for (let i = 0; i < 300 && !/Private settings and secrets: .*\n/.test(log) && server.exitCode === null; i += 1) await new Promise((r) => setTimeout(r, 100));
      assert.match(log, /Scholaryx is running/);
      assert.ok(log.includes(`Private settings and secrets: ${path.join(dir, 'private')}`), log);
      const base = `http://127.0.0.1:${port}`;
      for (const [identifier, password] of [['64000001', 'scholaryx-demo'], ['teacher-001', 'scholaryx-teacher'], ['staff-001', 'scholaryx-staff'], ['admin', 'scholaryx-admin']]) {
        const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ identifier, password }) });
        assert.equal(r.status, 200, `${identifier}: ${await r.text()}`);
      }
      for (const name of ['db.json', 'private', 'files']) assert.ok(fs.existsSync(path.join(dir, name)), name);
      assert.ok(fs.readdirSync(path.join(dir, 'files')).some((f) => f.endsWith('.pdf')), 'the sample forms are a copy, so an upload never changes the fixtures');
      assert.deepEqual(fs.readdirSync(tmp), ['sample']);
    } finally {
      server.kill();
      await exited;
    }
  }));

  await check('sample university: an unknown word is refused before anything is made', () => {
    const had = fs.existsSync(path.join(root, 'data', 'sample'));
    for (const args of [['reset'], ['university', 'x']]) {
      const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'sample-university.js'), ...args], { encoding: 'utf8', timeout: 30000 });
      assert.equal(r.status, 1, r.stdout);
      assert.match(r.stderr, /npm run sample/);
    }
    assert.equal(fs.existsSync(path.join(root, 'data', 'sample')), had);
  });

  await check('sample university: git ignores everything in web/data/sample', () => {
    const files = ['db.json', 'private/settings.json', 'private/sessions.json', 'uploads/a.pdf', 'files/a.pdf', 'site/a.webp'].map((f) => `web/data/sample/${f}`);
    return inFolder('scx-p3-ignore-', (tmp) => {
      const made = spawnSync('git', ['init', '-q', tmp], { encoding: 'utf8', windowsHide: true });
      if (made.error || made.status !== 0) return;
      for (const f of ['.gitignore', 'web/.gitignore']) {
        fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true });
        fs.writeFileSync(path.join(tmp, f), text(...f.split('/')));
      }
      const r = spawnSync('git', ['-C', tmp, 'check-ignore', '--stdin'], { input: `${files.join('\n')}\n`, encoding: 'utf8', windowsHide: true });
      assert.deepEqual(r.stdout.trim().split(/\r?\n/).filter(Boolean), files);
    });
  });

  await check('guides: a command block that moves the json database also moves every other folder, so trying the sample never writes to the real installation', () => {
    for (const file of [['README.md'], ['docs', 'SETUP.md'], ['web', 'README.md'], ['docs', 'UPDATING.md']]) {
      for (const block of codeBlocks(text(...file))) {
        if (!/SCX_SEED_FILE\s*=/.test(block)) continue;
        for (const name of FOLDERS) assert.ok(new RegExp(`${name}\\s*=`).test(block), `${file.join('/')} sets ${name} too:\n${block}`);
      }
    }
  });

  await check('guides: every npm command they name exists', () => {
    const scripts = (dir) => Object.keys(JSON.parse(text(dir, 'package.json')).scripts);
    const web = new Set(scripts('web'));
    const app = new Set([...web, ...scripts('app')]);
    for (const [file, known] of [['README.md', web], ['docs/SETUP.md', web], ['web/README.md', web], ['SECURITY.md', app], ['docs/UPDATING.md', app], ['app/README.md', app]]) {
      const named = [...text(...file.split('/')).matchAll(/npm run ([a-z][\w:-]*)/g)].map((m) => m[1]);
      assert.deepEqual([...new Set(named)].filter((n) => !known.has(n)), [], file);
    }
  });

  await check('guides: every link between them leads to a file and a heading that exist', () => {
    const slug = (h) => h.trim().toLowerCase().replace(/`/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[^\p{L}\p{N}\p{M} _-]/gu, '').replace(/ /g, '-');
    const headings = (file) => new Set([...fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').replace(/```[\s\S]*?```/g, '').matchAll(/^#{1,6} (.+)$/gm)].map((m) => slug(m[1])));
    const broken = [];
    const guides = ['README.md', 'SECURITY.md', 'CONTRIBUTING.md', 'CHANGELOG.md', 'web/README.md', 'app/README.md', 'docs/FEATURES.md', 'docs/SETUP.md', 'docs/UPDATING.md', 'docs/DATA-INVENTORY.md', 'docs/SECURITY-DESIGN.md', 'docs/SECURITY-REVIEW.md', 'docs/FOR-DECISION-MAKERS.md', 'docs/FOR-DECISION-MAKERS.th.md'];
    for (const guide of guides) {
      for (const m of text(...guide.split('/')).replace(/```[\s\S]*?```/g, '').matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^[a-z]+:/i.test(m[1])) continue;
        const [file, hash] = m[1].split('#');
        const target = file ? path.join(top, path.dirname(guide), file) : path.join(top, guide);
        if (!fs.existsSync(target)) broken.push(`${guide}: ${m[1]}`);
        else if (hash && !headings(target).has(decodeURIComponent(hash))) broken.push(`${guide}: ${m[1]} (no such heading)`);
      }
    }
    assert.deepEqual(broken, []);
  });

  await check('settings example: every setting is empty, so a copied .env changes nothing until it is filled in', () => {
    const set = text('.env.example').split('\n').filter((l) => /^[A-Z][A-Z0-9_]*=/.test(l));
    assert.ok(set.length > 30);
    assert.deepEqual(set.filter((l) => !/^[A-Z0-9_]+=$/.test(l)), []);
  });

  await check('mobile app: a configuration made the way the guides say passes the release check, and one without the cleartext setting does not', () => {
    const { releaseProblems } = require(path.join(top, 'app', 'scripts', 'release-check.js'));
    const config = JSON.parse(text('app', 'capacitor.config.json'));
    const live = (server) => releaseProblems({ ...config, server: { ...config.server, url: 'https://docs.example.org', ...server } });
    assert.deepEqual(live({ cleartext: false }), []);
    assert.ok(live({ cleartext: undefined }).length > 0);
    for (const file of ['README.md', 'SECURITY.md', 'app/README.md']) assert.doesNotMatch(text(...file.split('/')), /remove `"cleartext": true`/, file);
  });

  await check('the checks themselves: a sender that drops its connection does not stop the made-up mail server, and with it the whole run', () => {
    const code = `
      const net = require('node:net');
      const { fakeSmtp } = require(${JSON.stringify(path.join(root, 'scripts', 'checks', 'mail.js'))});
      fakeSmtp().then(async ({ server, port }) => {
        for (let i = 0; i < 20; i += 1) {
          await new Promise((resolve) => {
            const s = net.connect(port, '127.0.0.1', () => { s.write('EHLO x\\r\\n'); s.resetAndDestroy(); });
            s.on('error', () => {});
            s.on('close', resolve);
          });
        }
        setTimeout(() => { console.log('still running'); server.close(); }, 200);
      });`;
    const r = spawnSync(process.execPath, ['-e', code], { cwd: root, encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /still running/);
  });

  await check('guides and notes: packages are installed from the lock file (npm ci), never with npm install', () => {
    for (const file of ['README.md', 'web/README.md', 'app/README.md', 'SECURITY.md', 'web/config/database.json', '.env.example',
      'web/scripts/setup-postgres.js', 'web/scripts/json-to-postgres.js', 'web/server/db/adapters/postgres.js', 'web/server/db/admissions/admissions-postgres.js']) {
      assert.doesNotMatch(text(...file.split('/')), /npm install\b/, file);
    }
  });
}

module.exports = { pub3FixChecks };
