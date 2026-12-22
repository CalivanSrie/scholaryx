// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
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
}

module.exports = { pub3GuidesChecks };
