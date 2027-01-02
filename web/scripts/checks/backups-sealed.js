// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { backupsWorld, fakeSpawn, fakeClient } = require('./backups');

const newKey = () => crypto.randomBytes(32).toString('base64url');
const LURE = 'U0NYRTE6bm90IHNlYWxlZCBhdCBhbGwsIGp1c3QgdHlwZWQgYnkgYSBwZXJzb24gaW4gYSBib3g=';
const SECRET_TEXT = 'JBSWY3DPEHPK3PXP-private-text';

function spoil(b64) {
  const buf = Buffer.from(b64, 'base64');
  buf[buf.length - 1] ^= 1;
  return buf.toString('base64');
}

function put(root, rel, data) {
  const file = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return file;
}

async function sealedWorld(root) {
  const w = await backupsWorld(root);
  const vault = require('../../server/lib/vault');
  w.settings.setSecret('SCX_2FA_KEY', newKey());
  const uploads = path.join(w.tmp, 'sealed-uploads');
  const state = { now: Date.now() };
  const ctx = {
    ...w.ctx, jobs: null, uploads: { dir: uploads },
    backupsOptions: { dir: path.join(w.tmp, 'sealed-backups'), privateDir: w.settings.privateDir, modeNow: () => 'real', env: {}, clock: () => state.now },
  };
  const x = require('../../server/lib/backups').forCtx(ctx);
  const round = async () => {
    state.now += 5000;
    const row = await x.run({ by: w.ids.admin });
    assert.equal(row.ok, true, row.error);
    return { row, test: await x.test(row.id, { by: w.ids.admin }) };
  };
  return { ...w, vault, uploads, state, x, round };
}

async function backupsSealedChecks({ check, root }) {
  const S = require('../../server/lib/backups/sealed-sample');

  await check('backups (sealed): a test restore opens encrypted data with the keys on the server: the right key passes, a lost or other key fails with sealed_unreadable and names the key, and an old key still counts while it is being replaced', async () => {
    const w = await sealedWorld(root);
    try {
      const none = await w.round();
      assert.equal(none.test.ok, true, none.test.error);
      assert.deepEqual(none.test.sealed.data, { opened: 0, failed: 0, keys: [] }, 'nothing sealed: nothing is counted as opened');

      await w.db.updateUser(w.ids.student, { twoFactor: { enabled: true, secret: w.vault.sealText('twoFactor', SECRET_TEXT) } });
      const itemId = (await w.db.listItems())[0].id;
      await w.db.createRequest({ userId: w.ids.student, itemId, contact: w.vault.sealText('files', JSON.stringify({ phone: SECRET_TEXT, email: '' })) });
      const good = await w.round();
      assert.equal(good.test.ok, true, good.test.error);
      assert.deepEqual(good.test.sealed.data, { opened: 2, failed: 0, keys: [] });

      const old = w.settings.secret('SCX_2FA_KEY');
      w.settings.setSecret('SCX_2FA_KEY', newKey());
      const wrong = await w.round();
      assert.deepEqual([wrong.test.ok, wrong.test.error], [false, 'sealed_unreadable']);
      assert.deepEqual(wrong.test.sealed.data, { opened: 1, failed: 1, keys: ['twoFactor'] });
      assert.equal(w.x.health().value.lastTestOk, false);
      assert.ok(w.x.health().detail.includes('backup_test_failed'));
      assert.equal(w.x.records.get(good.row.id).test.ok, true, 'the earlier result stays');

      w.settings.setSecret('SCX_2FA_KEY_PREVIOUS', old);
      assert.equal((await w.round()).test.ok, true, 'the old key opens it during a key change');
      w.settings.setSecret('SCX_2FA_KEY_PREVIOUS', '');
      w.settings.setSecret('SCX_2FA_KEY', '');
      assert.equal((await w.round()).test.error, 'sealed_unreadable', 'a missing key');
      w.settings.setSecret('SCX_2FA_KEY', old);

      const user = await w.user('student');
      await w.db.updateUser(w.ids.student, { twoFactor: { ...user.twoFactor, secret: spoil(user.twoFactor.secret) } });
      const damaged = await w.round();
      assert.deepEqual([damaged.test.ok, damaged.test.sealed.data.failed], [false, 1], 'one changed byte');

      const view = w.x.view(await w.user('admin'));
      assert.deepEqual(view.items[0].test.sealed, damaged.test.sealed);
      const kept = [fs.readFileSync(path.join(w.settings.privateDir, 'backups.json'), 'utf8'), JSON.stringify(view), JSON.stringify(w.audits)].join('\n');
      assert.ok(!kept.includes(SECRET_TEXT) && !kept.includes('U0NYRT') && !kept.includes(old), 'no content, sealed text or key in the results, the list or the audit log');
      assert.ok(w.audits.some((a) => a.action === 'backup_tested' && a.name === `${damaged.row.id} failed sealed_unreadable`));
    } finally {
      w.cleanup();
    }
  });

  await check('backups (sealed): text a person types that looks encrypted never changes the result, and older values that are not encrypted are not counted', async () => {
    const lure = { name: LURE, title: LURE, note: LURE, message: LURE };
    const data = {
      users: [{ ...lure, faculty: LURE, twoFactor: { enabled: false } }, { twoFactor: null }, null],
      requests: [{ ...lure, contact: null }, { ...lure, contact: JSON.stringify({ phone: '1' }) }],
      announcements: [lure], studentRecords: [{ open: lure, sealed: '' }], recordChanges: [{ ...lure }], webhooks: 'none',
    };
    assert.deepEqual(S.sampleJson(data), { opened: 0, failed: 0, keys: [] });
  });

  await check('backups (sealed): every place is tried on json and PostgreSQL with its own key, a few values each, and a value cut short counts as unreadable', async () => {
    const vault = require('../../server/lib/vault');
    const secrets = { SCX_FILES_KEY: newKey(), SCX_2FA_KEY: newKey(), SCX_RECORDS_KEY: newKey() };
    vault.useSecrets({ secret: (n) => secrets[n] || '' });
    const values = (kind, n) => Array.from({ length: n }, (_, i) => vault.sealText(kind, `v${i}`));
    const jsonRow = {
      studentRecords: (v) => ({ sealed: v }), recordChanges: (v) => ({ sealed: v }), privacyRequests: (v) => ({ sealed: v }), scholarshipApplications: (v) => ({ sealed: v }),
      issuedDocuments: (v) => ({ snapshot: v }), webhooks: (v) => ({ secretSealed: v }), requests: (v) => ({ contact: v }), users: (v) => ({ twoFactor: { secret: v } }),
    };
    assert.deepEqual(S.PLACES.map((p) => p.list).sort(), Object.keys(jsonRow).sort());
    const data = Object.fromEntries(S.PLACES.map((p) => [p.list, values(p.kind, 5).map(jsonRow[p.list])]));
    const all = S.PLACES.length * S.PER_PLACE;
    assert.deepEqual(S.sampleJson(data), { opened: all, failed: 0, keys: [] });
    const cut = { ...data, webhooks: [{ secretSealed: data.webhooks[0].secretSealed.slice(0, 12) }] };
    assert.deepEqual(S.sampleJson(cut), { opened: all - S.PER_PLACE, failed: 1, keys: ['files'] });

    const schema = fs.readFileSync(path.join(root, 'server', 'db', 'schema.postgres.sql'), 'utf8');
    for (const p of S.PLACES) {
      const made = new RegExp(`CREATE TABLE IF NOT EXISTS ${p.table} \\(([\\s\\S]*?)\\n\\);`).exec(schema);
      assert.ok(made, p.table);
      const added = new RegExp(`ALTER TABLE ${p.table} ADD COLUMN IF NOT EXISTS ${p.column} `).test(schema);
      assert.ok(added || new RegExp(`^\\s*${p.column}\\s`, 'm').test(made[1]), `${p.table}.${p.column}`);
    }
    const asked = [];
    const client = (without = '') => ({
      async query(sql) {
        if (/information_schema\.columns/.test(sql)) return { rows: S.PLACES.filter((p) => p.table !== without).map((p) => ({ t: p.table, c: p.column })) };
        asked.push(sql);
        const p = S.PLACES.find((y) => sql.includes(`"${y.table}"`));
        return { rows: values(p.kind, Number(/LIMIT (\d+)$/.exec(sql)[1])).map((v) => ({ v })) };
      },
    });
    assert.deepEqual(await S.samplePg(client()), { opened: all, failed: 0, keys: [] });
    assert.ok(asked.every((s) => /^SELECT .* LIKE 'U0NYRT%' ORDER BY random\(\) LIMIT 3$/.test(s)));
    assert.equal((await S.samplePg(client('scx_webhooks'))).opened, all - S.PER_PLACE, 'a backup from before a column existed is still tested');
    const target = client();
    secrets.SCX_RECORDS_KEY = newKey();
    vault.useSecrets({ secret: (n) => (n === 'SCX_FILES_KEY' ? '' : secrets[n] || '') });
    const broken = S.sampleJson(data);
    assert.deepEqual(broken, { opened: S.PER_PLACE, failed: all - S.PER_PLACE, keys: ['files', 'records'] });
    vault.useSecrets({ secret: (n) => secrets[n] || '' });
    assert.equal((await S.samplePg(target)).failed, 0);
  });

  await check('backups (sealed): on PostgreSQL the values are read from the restored test database before it is emptied, and one that does not open fails the test', async () => {
    const vault = require('../../server/lib/vault');
    const PG = require('../../server/lib/backups/pg');
    const secrets = { SCX_RECORDS_KEY: newKey() };
    vault.useSecrets({ secret: (n) => secrets[n] || '' });
    const v = vault.sealText('records', SECRET_TEXT);
    const base = fakeClient();
    const order = [];
    const clientImpl = () => {
      const c = base.clientImpl();
      return {
        ...c,
        async query(sql) {
          if (/DROP SCHEMA/.test(sql)) order.push('empty');
          if (/information_schema\.columns/.test(sql)) return { rows: [{ t: 'scx_student_records', c: 'sealed' }] };
          if (/ORDER BY random/.test(sql)) {
            order.push('sample');
            return { rows: [{ v }] };
          }
          return c.query(sql);
        },
      };
    };
    const run = () => PG.driver.test({
      file: 'x.dump', url: 'postgres://u:p@db.example:5432/scholaryx_restore_test', spawnImpl: fakeSpawn().spawnImpl, clientImpl,
      schemaFile: path.join(root, 'server', 'db', 'schema.postgres.sql'), expectName: 'scholaryx_restore_test', env: {},
    });
    const good = await run();
    assert.deepEqual([good.ok, good.error, good.sealed], [true, null, { opened: 1, failed: 0, keys: [] }]);
    assert.deepEqual(order, ['empty', 'sample', 'empty']);
    secrets.SCX_RECORDS_KEY = newKey();
    const bad = await run();
    assert.deepEqual([bad.ok, bad.error, bad.sealed], [false, 'sealed_unreadable', { opened: 0, failed: 1, keys: ['records'] }]);
  });

  await check('backups (sealed): uploaded files are sampled with the key of their folder; one that does not open is a warning in System health and never fails the backup', async () => {
    const w = await sealedWorld(root);
    try {
      const { vault, uploads } = w;
      const files = (t) => vault.seal('files', Buffer.from(t));
      const records = (t) => vault.seal('records', Buffer.from(t));
      const hex = () => crypto.randomBytes(16).toString('hex');
      put(uploads, `64000001/profile/${hex()}.webp`, files('a'));
      put(uploads, `64000001/requests/SCX-1A2B3C4D/${hex()}.pdf`, files('b'));
      put(uploads, hex(), files('c'));
      put(uploads, `64000001/thesis/${hex()}.pdf`, records('d'));
      put(uploads, `step8/assignments/s1/${w.ids.student}/${hex()}.pdf`, records('e'));
      put(uploads, `step9/issues/${w.ids.student}/${hex()}.webp`, records('f'));
      put(uploads, `64000002/requests/SCX-1A2B3C4E/${hex()}.pdf`, '%PDF-1.4 from before encryption');
      const junk = Buffer.concat([Buffer.from('SCXE1'), crypto.randomBytes(60)]);
      put(uploads, `admissions/ap_1/${hex()}`, junk);
      put(uploads, `_unclaimed/${hex()}.pdf`, junk);
      put(uploads, `64000001/thesis/${hex()}.pdf.scx-sealing-tmp`, junk);
      const good = await w.round();
      assert.equal(good.test.ok, true);
      assert.deepEqual(good.test.sealed.files, { opened: 6, failed: 0, keys: [] });
      assert.ok(!w.x.health().detail.includes('backup_files_unreadable'));

      const old = w.settings.secret('SCX_RECORDS_KEY');
      w.settings.setSecret('SCX_RECORDS_KEY', newKey());
      const bad = await w.round();
      assert.deepEqual([bad.test.ok, bad.test.error], [true, null], 'the backup itself is good');
      assert.deepEqual(bad.test.sealed.files, { opened: 3, failed: 3, keys: ['records'] });
      const h = w.x.health();
      assert.ok(h.detail.includes('backup_files_unreadable') && !h.detail.includes('backup_test_failed'));
      assert.notEqual(h.status, 'ok');
      w.settings.setSecret('SCX_RECORDS_KEY', old);
      await w.round();
      assert.ok(!w.x.health().detail.includes('backup_files_unreadable'), 'gone after the next good test');
      assert.deepEqual(await S.sampleFiles(path.join(w.tmp, 'no-such-folder')), { opened: 0, failed: 0, keys: [] });
    } finally {
      w.cleanup();
    }
  });

  await check('backups (sealed): results from before this check still load, a stored result keeps only counts and known key names, and both languages have the texts', async () => {
    const R = require('../../server/lib/backups/records');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-bksealed-'));
    try {
      const row = { id: 'bk_20260101-020000', file: 'scholaryx-20260101-020000.json', driver: 'json', ok: true, manifest: {}, test: { at: '2026-01-01T02:00:00Z', by: 'schedule', ok: true, tables: { users: 3 }, missing: [], error: null } };
      const recs = R.createRecords(tmp);
      assert.equal(recs.add(row).test.sealed, null);
      const next = recs.update(row.id, { test: { ...row.test, sealed: { data: { opened: 2, failed: -1, keys: ['records', 'path/to/x', 'files'], text: SECRET_TEXT }, files: 'x', more: SECRET_TEXT } } });
      assert.deepEqual(next.test.sealed, { data: { opened: 2, failed: 0, keys: ['files', 'records'] }, files: { opened: 0, failed: 0, keys: [] } });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    for (const lang of ['en', 'th']) {
      const text = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'));
      for (const k of [...S.KINDS.map((y) => `backups.key.${y}`), 'backups.code.sealed_unreadable', 'health.detail.backup_files_unreadable']) assert.ok(text[k], `${lang} ${k}`);
    }
  });
}

module.exports = { backupsSealedChecks };
