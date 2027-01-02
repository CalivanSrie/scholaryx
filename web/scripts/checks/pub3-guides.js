// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { KEY } = require('./backups');

async function pub3GuidesChecks({ check, root }) {
  const doc = (name) => fs.readFileSync(path.join(root, '..', 'docs', name), 'utf8');
  const flat = (text) => text.replace(/\s+/g, ' ');

  await check('pub3 guides: an encrypted backup restores once the private folder is back, is refused without its backups.json, and a newer backup is refused with an older backups.json, as the update guide says', async () => {
    const { SAMPLE_SEED } = require('../lib/fixtures');
    const { createDb } = require('../../server/db');
    const B = require('../../server/lib/backups');
    const { restore } = require('../restore-backup');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-guides-'));
    try {
      const dbFile = path.join(tmp, 'data', 'db.json');
      const privateDir = path.join(tmp, 'private');
      const saved = path.join(tmp, 'saved-private');
      const list = path.join(privateDir, 'backups.json');
      fs.mkdirSync(path.dirname(dbFile), { recursive: true });
      const database = { adapter: 'json', json: { file: dbFile, seed: SAMPLE_SEED } };
      const settings = { audit() {}, get: () => ({}), getOverrides: () => ({}), saveOverrides() {}, privateDir };
      const paths = { mode: 'real', privateDir, backups: path.join(tmp, 'backups'), json: dbFile };
      const env = { SCX_BACKUP_KEY: KEY };
      const backup = async () => {
        const db = await createDb(database, { root: tmp });
        try {
          const row = await B.createBackups({
            db, settings, access: { tree: () => ({ rootId: 'root' }), can: () => true }, features: { on: () => true }, siteMode: 'real', modeNow: () => 'real',
            dir: paths.backups, privateDir, database, env, log: { warn() {}, log() {} },
          }).makeOne('person1');
          assert.equal(row.ok, true, row.error);
          return row;
        } finally {
          await db.close();
        }
      };
      const run = (file) => restore({
        argv: ['--file', file, '--yes-replace-all-data'], config: { database }, root: tmp, env, settings, paths, modeNow: () => 'real', refuse() {}, log: { log() {} },
      });
      const first = await backup();
      assert.match(first.file, /\.json\.enc$/);
      fs.cpSync(privateDir, saved, { recursive: true });
      const second = await backup();
      const newerList = fs.readFileSync(list);

      fs.rmSync(privateDir, { recursive: true, force: true });
      fs.rmSync(dbFile, { force: true });
      await assert.rejects(run(first.file), { code: 'not_listed' });
      assert.ok(!fs.existsSync(dbFile), 'a refusal writes no database');

      fs.rmSync(privateDir, { recursive: true, force: true });
      fs.cpSync(saved, privateDir, { recursive: true });
      assert.equal((await run(first.file)).done, true);
      assert.ok(JSON.parse(fs.readFileSync(dbFile, 'utf8')).users.length > 0);
      await assert.rejects(run(second.file), { code: 'not_listed' });

      fs.writeFileSync(list, newerList);
      assert.equal((await run(second.file)).done, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await check('pub3 guides: the update guide puts the folders back before the main database, backs up the database before the folders and keeps the current backups.json', () => {
    const text = flat(doc('UPDATING.md'));
    const inOrder = (from, ...parts) => {
      let at = text.indexOf(from);
      assert.ok(at >= 0, from);
      for (const part of parts) {
        const next = text.indexOf(part, at + 1);
        assert.ok(next > at, `${from}: ${part}`);
        at = next;
      }
    };
    inOrder('## Standard update', '`npm run db:backup`', 'Then copy the folders', '**Get the new version**');
    inOrder('## Going back', 'First the folders', 'keep the current `backups.json`', 'Then the main database', '`npm run db:restore', '## Changes since');
    inOrder('### Restoring the main database and the folders', 'Put back the folders first', 'keep the current `backups.json`', 'Restore the main database', 'npm run db:restore', '### Restoring the admissions database');
  });

  await check('pub3 guides: no system stores an uploaded file unencrypted, and both documents name exactly the older files that stay so until uploads:organize runs', () => {
    const lib = path.join(root, 'server', 'lib');
    const sources = fs.readdirSync(lib, { recursive: true }).map(String).filter((f) => f.endsWith('.js'))
      .map((f) => [f.split(path.sep).join('/'), fs.readFileSync(path.join(lib, f), 'utf8')]);
    const plain = sources.filter(([, src]) => /writeFile\([^\n]*, buffer, \{/.test(src)).map(([f]) => f).sort();
    assert.deepEqual(plain, []);
    const optional = sources.filter(([, src]) => /writeFile\([^\n]*: buffer, \{/.test(src)).map(([f]) => f);
    assert.deepEqual(optional, []);
    assert.deepEqual(sources.filter(([, src]) => /sealed: false/.test(src)).map(([f]) => f), []);
    assert.deepEqual(sources.filter(([, src]) => /olderPlain: true/.test(src)).map(([f]) => f), ['thesis/index.js']);
    const guide = flat(doc('UPDATING.md'));
    const from = guide.indexOf('**Not encrypted when version 1.0.0 stored them:**');
    assert.ok(from > 0);
    const named = guide.slice(from, guide.indexOf('They are never served', from));
    assert.deepEqual([...named.matchAll(/`([^`]+\/)`/g)].map((m) => m[1]), ['step8/assignments/', 'step9/issues/', '<person>/thesis/']);
    assert.ok(flat(doc('DATA-INVENTORY.md')).includes('**not encrypted** until `npm run uploads:organize` has run once: assignment hand-ins, photos of problem reports and final thesis files.'));
    const entry = guide.slice(guide.indexOf('## Changes since v1.0.0'), guide.indexOf('## Database changes at start-up'));
    assert.ok(entry.includes('`npm run uploads:organize`'), 'the update entry says what to run');
  });

  await check('pub3 guides: the data inventory gives every retention rule of personal data with the period the code suggests, and says the rules start off', () => {
    const { list } = require('../../server/lib/retention/kinds');
    const { WAIT_DAYS } = require('../../server/lib/retention/rules');
    const text = flat(doc('DATA-INVENTORY.md'));
    for (const kind of list()) {
      if (kind.key === 'metricSnapshots' || kind.key === 'signIns') continue;
      const m = new RegExp(`\`${kind.key}\`[^(|;]*\\(([\\d,]+) days`).exec(text);
      assert.ok(m, `${kind.key} is not in the inventory`);
      assert.equal(Number(m[1].replace(',', '')), kind.defaultDays, kind.key);
    }
    assert.ok(text.includes('Every rule starts switched off and **deletes nothing**'));
    assert.ok(text.includes(`and ${WAIT_DAYS} more days have passed`));
    const signIns = require('../../server/lib/sign-ins').RETENTION_DAYS;
    assert.ok(text.includes(`**Sign-in history:** after ${signIns} days`));
  });

  await check('pub3 guides: the security design names every key, log and record field rule of the server, with the limits the code uses', () => {
    const text = flat(doc('SECURITY-DESIGN.md'));
    const server = path.join(root, 'server');
    const code = fs.readdirSync(server, { recursive: true }).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(server, f), 'utf8')).join('\n');
    const retired = /RETIRED_SECRETS = new Set\(\[([^\]]*)\]/.exec(code)[1];
    const keys = [...new Set(code.match(/\bSCX_[A-Z0-9_]*(?:KEY|SECRET)\b/g))].filter((k) => !k.endsWith('_PREVIOUS') && !retired.includes(k));
    assert.ok(keys.length > 10, `${keys.length} keys were read`);
    assert.deepEqual(keys.filter((k) => !text.includes(`\`${k}\``)), [], 'keys that are missing in docs/SECURITY-DESIGN.md');
    const tables = [...new Set(code.match(/\bscx_(?:\w+_views|data_access|sign_ins|api_calls|webhook_deliveries|attempts)\b/g))];
    assert.ok(tables.length > 6, tables.join(' '));
    for (const log of [...tables, 'admin-audit.log', 'admin-audit.head', 'login-locks.json', 'traffic/', 'traffic.key']) assert.ok(text.includes(`\`${log}\``), `${log} is not in the list of logs`);
    const rights = fs.readFileSync(path.join(server, 'lib', 'records', 'rights.js'), 'utf8');
    for (const right of new Set(rights.match(/records\.(?:view|manage|sensitive|income)\b/g))) assert.ok(text.includes(`\`${right}\``), right);
    const { PASSWORD_HASH_PARAMS: PARAMS } = require('../../server/lib/password');
    assert.ok(text.includes(`N=${PARAMS.N} r=${PARAMS.r} p=${PARAMS.p}`), 'the settings of scrypt');
    const { LIMITS } = require('../../server/lib/file-checks/pool');
    assert.ok(text.includes(`${LIMITS.runMs / 1000} seconds and ${LIMITS.memoryMb} MB each, ${LIMITS.maxWaiting} waiting for ${LIMITS.waitMs / 1000} seconds`), 'the limits of the file checks');
  });

  await check('pub3 guides: the numbers of the security design are those of the code: what is looked at besides the right, and how the server uses other services', () => {
    const text = flat(doc('SECURITY-DESIGN.md'));
    const read = (file) => fs.readFileSync(path.join(root, 'server', file), 'utf8');
    const numberOf = (file, name) => Number(Function(`return ${new RegExp(`\\b${name}\\s*[=:]\\s*([\\d.e* ]+)`).exec(read(file))[1]}`)());
    const app = JSON.parse(fs.readFileSync(path.join(root, 'config', 'app.json'), 'utf8'));
    const { security, session } = app;
    const day = 24 * 60 * 60 * 1000;
    const lock = security.loginAccountLock;
    const { WAIT_MS } = require('../../server/db/pool');
    const turns = require('../../server/lib/hash-turns');
    const said = [
      `| ${numberOf('lib/attempts.js', 'KNOWN_MS') / day} days, ${numberOf('lib/attempts.js', 'KNOWN_PER_ACCOUNT')} addresses for each account |`,
      `| ${security.loginMaxAttempts}, ${security.loginMaxAttemptsPerAddress} and ${lock.maxFailures} in ${security.loginWindowMinutes} minutes* | Wait; for the account ${lock.firstWaitMinutes} minutes, doubling up to ${lock.maxWaitMinutes} |`,
      `| ${numberOf('lib/second-step.js', 'MAX_TRIES')}; 10 in 15 minutes, and a pause`,
      `| ${session.idleMinutes.admin} minutes; ${session.idleMinutes.teacher} minutes* |`,
      `| ${session.ttlHours} hours* |`,
      `| ${numberOf('lib/session.js', 'maxPerUser')} for each account |`,
      `| ${numberOf('lib/proof.js', 'FRESH_SIGN_IN_MS') / 60000} minutes | Asked to sign in again |`,
      `| ${numberOf('lib/protected-holds/index.js', 'HOURS')} hours | The right is paused |`,
      `Signing in after ${numberOf('lib/sign-ins.js', 'MANY_FAILURES')} wrong tries`,
      `| 10 connections for each process | ${WAIT_MS / 1000} seconds for a free connection | 503 \`try_again\``,
      `| ${numberOf('lib/mailer.js', 'AT_ONCE')} letters, ${numberOf('lib/mailer.js', 'WAITING_MOST').toLocaleString('en')} waiting;`,
      `| ${numberOf('lib/mailer.js', 'TIMEOUT_MS') / 1000} seconds of silence, ${numberOf('lib/mailer.js', 'DELIVERY_MS') / 60000} minutes for a letter |`,
      `Security notices wait in a file for ${numberOf('lib/mailer.js', 'QUEUE_DAYS')} days`,
      `| Webhooks | ${numberOf('lib/integrations/deliver.js', 'PARALLEL')} | ${numberOf('lib/integrations/egress.js', 'TIMEOUT_MS') / 1000} seconds |`,
      `After 1, 5, 30, 120 and 720 minutes. After ${numberOf('lib/integrations/deliver.js', 'DISABLE_AFTER')} failures`,
      `| Virus scan (ClamAV) | ${numberOf('lib/file-checks/virus-scan.js', 'atOnce')} | ${numberOf('lib/file-checks/virus-scan.js', 'connectMs') / 1000} seconds to connect, ${numberOf('lib/file-checks/virus-scan.js', 'scanMs') / 1000} for a file |`,
      `About 32 MB for each try, ${turns.AT_ONCE} at a time, ${turns.WAITING_MOST} waiting;`,
      `One at a time, ${numberOf('lib/static.js', 'PAGES_WAITING')} pages waiting`,
    ];
    assert.deepEqual(said.filter((s) => !text.includes(s)), []);
    assert.match(read('lib/integrations/deliver.js'), /RETRY_MINUTES = \[1, 5, 30, 120, 720\]/);
    assert.match(read('db/adapters/postgres.js'), /max: options\.poolSize \|\| 10/);
    for (const key of ['SCX_DB_URL', 'SCX_ADMISSIONS_DB_URL', 'SCX_SMTP_URL']) assert.ok(text.includes(`\`${key}\``), key);
  });

  await check('pub3 guides: the inventory of personal data names every table of both databases, and gives every activity a level', () => {
    const text = doc('DATA-INVENTORY.md');
    const db = path.join(root, 'server', 'db');
    const schema = fs.readdirSync(db).filter((f) => /^schema.*\.sql$/.test(f)).map((f) => fs.readFileSync(path.join(db, f), 'utf8')).join('\n');
    const tables = [...new Set([...schema.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]))];
    assert.ok(tables.length > 140, `${tables.length} tables were read`);
    const named = [...text.matchAll(/`((?:scx|adm)_[a-z_]+\*?)`/g)].map((m) => m[1]).filter((n) => n !== 'scx_*' && n !== 'adm_*');
    const covers = (n, table) => (n.endsWith('*') ? table.startsWith(n.slice(0, -1)) : n === table);
    assert.deepEqual(tables.filter((table) => !named.some((n) => covers(n, table))), [], 'tables that are missing in docs/DATA-INVENTORY.md');
    assert.deepEqual(named.filter((n) => !tables.some((table) => covers(n, table))), [], 'tables that do not exist');
    const levels = text.slice(text.indexOf('### The highest level in each activity'), text.indexOf('### Removed without a rule'));
    for (const level of ['Secret', 'Sensitive', 'Personal', 'Internal', 'Public']) assert.ok(levels.includes(`\n| ${level} |`), level);
  });

  await check('pub3 guides: the data rules, the kinds of uploads and the ways in are those of the code', () => {
    const rules = flat(doc('DATA-CHECKS.md'));
    const design = flat(doc('SECURITY-DESIGN.md'));
    const security = flat(fs.readFileSync(path.join(root, '..', 'SECURITY.md'), 'utf8'));
    const read = (...file) => fs.readFileSync(path.join(root, 'server', ...file), 'utf8');
    const patternOf = (name, ...file) => new RegExp(`const ${name} = /(.+)/;`).exec(read(...file))[1];
    const numberIn = (name, ...file) => Number(new RegExp(`const ${name} = (\\d+);`).exec(read(...file))[1]);
    for (const [name, ...file] of [['STUDENT_ID', 'lib', 'account-rules.js'], ['TERM_ID', 'lib', 'academics', 'rules.js'], ['COURSE_CODE', 'lib', 'academics', 'rules.js'], ['SECTION', 'lib', 'academics', 'rules.js']]) {
      assert.ok(rules.includes(`\`${patternOf(name, ...file)}\``), `${name}: ${patternOf(name, ...file)}`);
    }
    const app = JSON.parse(fs.readFileSync(path.join(root, 'config', 'app.json'), 'utf8')).security;
    const limits = app.rateLimits;
    const { DEFAULTS: bookings } = require('../../server/lib/bookings/settings');
    const { DEFAULTS: announcements } = require('../../server/lib/announcements/settings');
    const { DEFAULTS: calendar } = require('../../server/lib/calendar/settings');
    const said = [
      `| Calls | ${limits.api.perAccount} a minute* |`, `| Calls | ${limits.api.perAddress} a minute* |`,
      `| Uploads | ${limits.uploads.maxPerWindow} in ${limits.uploads.windowMinutes} minutes*;`,
      `| Downloads | ${limits.downloads.maxPerWindow} in ${limits.downloads.windowMinutes} minutes* |`,
      `| Sign-in tries | ${app.loginMaxAttemptsPerAddress} in ${app.loginWindowMinutes} minutes*`,
      `| "Forgot password" | ${limits.passwordResets.perAddress} an hour* |`,
      `| Messages from the contact pages | ${limits.messages.maxPerWindow} in ${limits.messages.windowMinutes} minutes* |`,
      `| Files of a request | ${numberIn('MAX_FILES_PER_KIND', 'api', 'files.js')} of the student`,
      `| Messages in one request | ${numberIn('MESSAGES_PER_REQUEST', 'api', 'requests.js')}, each up to ${numberIn('MESSAGE_MAX', 'api', 'requests.js').toLocaleString('en')} characters |`,
      `| Registration sent for approval or confirmed | ${numberIn('SUBMITS_PER_HOUR', 'api', 'registration.js')} an hour |`,
      `| Changes to a student record | ${numberIn('CHANGES_PER_HOUR', 'api', 'records.js')} an hour |`,
      `| Bookings under way | ${bookings.maxActivePerUser}*, a loan of ${bookings.maxLoanDays} days* at most |`,
      `| Grade appeals | ${numberIn('APPEALS_PER_HOUR', 'api', 'grades.js')} an hour |`,
      `| Class lists sent to a file | ${numberIn('EXPORTS_PER_HOUR', 'api', 'class-lists.js')} an hour |`,
      `| Announcements | ${announcements.postsPerDay} a day* |`,
      `| Calendar links | ${calendar.maxFeeds}* |`,
      `| Checking a document | ${numberIn('PER_MINUTE', 'api', 'verify.js')} a minute, ${numberIn('PER_DAY', 'api', 'verify.js')} a day |`,
      `| Rows in one import | ${numberIn('MAX_ROWS', 'lib', 'imports', 'index.js').toLocaleString('en')}, fewer for some kinds |`,
    ];
    assert.deepEqual(said.filter((s) => !rules.includes(s)), []);
    const { POLICIES } = require('../../server/lib/uploads');
    const ROWS = {
      student: 'Student\'s form or supporting document', issued: 'Document the university issues (staff)', form: 'Blank form for students (staff)', avatar: 'Profile picture', recordPhoto: 'Photo of a student record',
      banner: 'Front page banner (admin)', siteImage: 'University pages, pictures', siteVideo: 'University pages, clips', siteFile: 'Document under a news post', thesisFile: 'Final thesis', csv: 'Timetable file (admin)',
      import: 'Import', submission: 'Assignment hand-in', issuePhoto: 'Photo of a problem report',
    };
    assert.deepEqual(Object.keys(POLICIES).filter((k) => !ROWS[k]), [], 'kinds of uploads that SECURITY.md does not name');
    for (const [kind, name] of Object.entries(ROWS)) {
      const row = security.slice(security.indexOf(`| ${name}`));
      assert.ok(security.includes(`| ${name}`) && new RegExp(`^\\| [^|]+\\| [^|]+\\| ${POLICIES[kind].maxBytes / 1024 / 1024} MB`).test(row), `${kind}: ${row.slice(0, 160)}`);
    }
    const { FEATURES } = require('../../server/lib/features');
    const ways = design.slice(design.indexOf('### Every way in'), design.indexOf('### What a browser must know'));
    for (const key of ['passkey', 'sso', 'admissions', 'internships', 'integrations', 'notifications', 'calendarFeeds']) {
      assert.ok(FEATURES.some((f) => f.key === key), key);
      assert.ok(ways.includes(`\`${key}\``), `${key} is not among the ways in`);
    }
    const headers = /function applySecurityHeaders[\s\S]*?\n}/.exec(read('lib', 'security.js'))[0];
    const needs = design.slice(design.indexOf('### What a browser must know'), design.indexOf('## 3. Keys'));
    for (const name of ['Content-Security-Policy', 'Cross-Origin-Opener-Policy', 'Strict-Transport-Security']) assert.ok(headers.includes(`'${name}'`) && needs.includes(`\`${name}\``), name);
    assert.ok(security.includes('Subresource Integrity') && security.includes(new URL(/https:\/\/challenges[^'"`]*/.exec(read('lib', 'turnstile.js'))[0]).origin));
    assert.ok(security.includes('server/lib/site-words.js'));
  });

  await check('pub3 guides: every use of cryptography, every history in the databases and every place that starts another program is in the security pages', () => {
    const design = flat(doc('SECURITY-DESIGN.md'));
    const review = flat(doc('SECURITY-REVIEW.md'));
    const server = path.join(root, 'server');
    const files = fs.readdirSync(server, { recursive: true }).filter((f) => f.endsWith('.js')).map((f) => [f.replaceAll('\\', '/'), fs.readFileSync(path.join(server, f), 'utf8')]);
    const NAMES = { 'createHash sha256': 'SHA-256', 'hash sha256': 'SHA-256', 'createHash md5': 'MD5', 'createHmac sha256': 'HMAC-SHA256', 'createHmac sha1': 'HMAC-SHA1', 'createCipheriv aes-256-gcm': 'AES-256-GCM', 'createDecipheriv aes-256-gcm': 'AES-256-GCM', 'hkdfSync sha256': 'HKDF-SHA256', 'sign sha256': 'RS256' };
    const used = new Set(files.flatMap(([, src]) => [...src.matchAll(/crypto\.(createHash|hash|createHmac|createCipheriv|createDecipheriv|hkdf|hkdfSync|sign|pbkdf2|pbkdf2Sync)\(\s*'([\w-]+)'/g)].map((m) => `${m[1]} ${m[2]}`)));
    const suites = require('../../server/lib/crypto-suites');
    Object.assign(NAMES, { 'suite aes-256-gcm': 'AES-256-GCM', 'suite chacha20-poly1305': 'ChaCha20-Poly1305', 'suite hmac-sha256': 'HMAC-SHA256', 'suite hmac-sha512': 'HMAC-SHA512', 'suite hkdf-sha256': 'HKDF-SHA256', 'suite scrypt': 'scrypt' });
    for (const { name } of [...suites.CIPHERS, ...suites.MACS, ...suites.KDFS]) used.add(`suite ${name}`);
    for (const name of Object.keys(require('../../server/lib/totp').HASHES)) {
      used.add(`two-step codes ${name}`);
      NAMES[`two-step codes ${name}`] = `HMAC-${name}`;
    }
    assert.ok(used.size >= 13, [...used].join(', '));
    const uses = design.slice(design.indexOf('### Where cryptography is used'), design.indexOf('**Changing an algorithm.**'));
    assert.deepEqual([...used].filter((u) => !NAMES[u] || !uses.includes(NAMES[u])), [], 'uses that the page does not name');
    const schema = fs.readdirSync(path.join(server, 'db')).filter((f) => /^schema.*\.sql$/.test(f)).map((f) => fs.readFileSync(path.join(server, 'db', f), 'utf8')).join('\n');
    const logs = [...schema.matchAll(/CREATE TABLE IF NOT EXISTS (\w+_(?:audit|history|views|access|sign_ins|api_calls|deliveries|attempts|job_runs)|adm_audit)\b/g)].map((m) => m[1]);
    assert.ok(logs.length >= 13, logs.join(' '));
    assert.deepEqual(logs.filter((t) => !design.includes(`\`${t}\``)), [], 'histories that the page does not name');
    const starts = files.filter(([, src]) => /\b(?:spawn|spawnSync|execFile|execFileSync|fork)\(/.test(src) && /child_process/.test(src)).map(([f]) => f);
    assert.ok(starts.length >= 6, starts.join(' '));
    assert.deepEqual(starts.filter((f) => !review.includes(`\`${f}\``)), [], 'files that start a program and are not in docs/SECURITY-REVIEW.md');
    assert.deepEqual(files.filter(([, src]) => /shell:\s*true/.test(src)).map(([f]) => f), []);
  });
}

module.exports = { pub3GuidesChecks };
