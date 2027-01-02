// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { testPort, waitForServer } = require('../lib/ports');

const STUDENT = { identifier: '64000001', password: 'scholaryx-demo' };

function envFor(data, port) {
  const d = (p) => path.join(data, p);
  return {
    PATH: process.env.PATH, HOME: process.env.HOME, NODE_PATH: process.env.NODE_PATH || '',
    SCX_NO_DOTENV: '1', SCX_SITE_MODE_LOCK: 'demo', SCX_DEMO_RESET_ON_START: '1', HOST: '127.0.0.1', PORT: String(port),
    SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: d('db/db.json'), SCX_PRIVATE_DIR: d('private'), SCX_UPLOAD_DIR: d('uploads'),
    SCX_SITE_DIR: d('site'), SCX_FORMS_DIR: d('files'), SCX_BACKUP_DIR: d('backups'), SCX_SMTP_URL: '', SCX_JOBS: '0', SCX_SITE_DRAFT: process.env.SCX_SITE_DRAFT || '',
  };
}

async function startOnce(root, data) {
  const port = await testPort(undefined);
  let log = '';
  const child = spawn(process.execPath, ['server/index.js'], { cwd: root, env: envFor(data, port), stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (b) => { log += b; });
  child.stderr.on('data', (b) => { log += b; });
  const base = `http://127.0.0.1:${port}`;
  try {
    while (!log.includes(`running on http://localhost:${port} `) && child.exitCode === null && child.signalCode === null) await new Promise((r) => { setTimeout(r, 100); });
    await waitForServer(child, port, () => log, { tries: 3000 });
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(STUDENT),
    });
    if (login.status !== 200) assert.fail(`the sample student signs in: ${login.status} ${await login.text()} · ${log.slice(-1500)}`);
    const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const me = await (await fetch(`${base}/api/me`, { headers: { cookie } })).json();
    return { user: me.user || {}, log };
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((r) => child.once('exit', r));
      child.kill('SIGTERM');
      await gone;
    }
  }
}

function realFiles(data) {
  const out = {};
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      const rel = path.relative(data, full);
      const unix = rel.split(path.sep).join('/');
      if (['private/demo', 'db/demo', 'demo-backup'].includes(unix)) continue;
      if (process.platform === 'win32' && unix === 'private/site-mode.server') continue;
      if (e.isDirectory()) walk(full);
      else if (rel === path.join('private', 'site-mode.json')) {
        out[rel] = JSON.stringify({ mode: JSON.parse(fs.readFileSync(full, 'utf8')).mode });
      } else out[rel] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
    }
  };
  walk(data);
  return out;
}

async function s13cDemoRebuildChecks({ check, root }) {
  await check('demo rebuild: a demo built from the sample university gives the sample student the faculty in English, and moving the demo folder aside rebuilds it on the next start without touching the real site\'s files', async () => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-demo-rebuild-'));
    try {
      const first = await startOnce(root, data);
      assert.match(first.log, /\[site-mode\] demo data made from the sample university/);
      assert.deepEqual(first.user.facultyName, { th: 'คณะวิศวกรรมศาสตร์', en: 'Faculty of Engineering' });
      const before = realFiles(data);
      assert.ok(Object.keys(before).length > 0, 'the real site keeps files of its own beside the demo');
      fs.mkdirSync(path.join(data, 'demo-backup'));
      fs.renameSync(path.join(data, 'private', 'demo'), path.join(data, 'demo-backup', 'private-demo'));
      const again = await startOnce(root, data);
      assert.match(again.log, /\[site-mode\] demo data made from the sample university/);
      assert.match(again.log, /\[site-mode\] demo starting copy saved \(\d+ accounts\)/);
      assert.equal(again.user.facultyName && again.user.facultyName.en, 'Faculty of Engineering');
      const after = realFiles(data);
      const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((f) => before[f] !== after[f]).sort();
      assert.deepEqual(changed, [], `the real site's files are as they were: ${changed.map((f) => `${f} ${before[f]} → ${after[f]}`).join('; ')}`);
      assert.ok(fs.existsSync(path.join(data, 'demo-backup', 'private-demo', 'snapshot', 'manifest.json')), 'the moved folder keeps the old starting copy');
    } finally {
      fs.rmSync(data, { recursive: true, force: true });
    }
  });

  await check('demo rebuild: a demo that resets at each start is made again by itself when an update brings other sample data, and is only put back when the sample data is the same', async () => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-demo-newer-'));
    const made = /\[site-mode\] demo data made from the sample university/;
    try {
      await startOnce(root, data);
      const file = path.join(data, 'private', 'demo', 'snapshot', 'manifest.json');
      const { data: version, ...older } = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.match(version, /^[0-9a-f]{32}$/);
      const same = await startOnce(root, data);
      assert.doesNotMatch(same.log, made, 'the same sample data is not made again');
      fs.writeFileSync(file, JSON.stringify(older));
      const updated = await startOnce(root, data);
      assert.match(updated.log, made, 'a copy made by an earlier version is made again');
      assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).data, version);
    } finally {
      fs.rmSync(data, { recursive: true, force: true });
    }
  });
}

module.exports = { s13cDemoRebuildChecks };
