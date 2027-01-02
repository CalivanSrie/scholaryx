// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { sealedOnlyChecks } = require('./sealed-only');
const OLD = require('../fixtures/old-seals.json');

const madeKey = (label) => crypto.createHash('sha256').update(`old data ${label}`).digest('base64url');
const TYPED = 'a passphrase typed by hand';
const KEYS = {
  made: { SCX_FILES_KEY: madeKey('files'), SCX_2FA_KEY: madeKey('2fa'), SCX_RECORDS_KEY: madeKey('records'), SCX_SIGNING_KEY: madeKey('signing') },
  typed: { SCX_FILES_KEY: TYPED, SCX_2FA_KEY: `${TYPED} 2`, SCX_RECORDS_KEY: `${TYPED} 3`, SCX_SIGNING_KEY: `${TYPED} 4` },
};

async function inFolder(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-old-seals-'));
  try {
    return await fn(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

async function oldSealChecks({ check, root }) {
  await sealedOnlyChecks({ check, root });

  await check('old data: backup files made before per-file keys still open, a full one and an empty one', () => inFolder(async (tmp) => {
    const C = require('../../server/lib/backups/crypt');
    const { key } = C.keyFrom(madeKey('backup'));
    for (const [name, { text, sealed }] of Object.entries(OLD.backups)) {
      const src = path.join(tmp, name);
      fs.writeFileSync(src, Buffer.from(sealed, 'base64'));
      await C.decryptFile(src, `${src}-open`, key);
      assert.equal(fs.readFileSync(`${src}-open`, 'utf8'), text, name);
    }
    const spoiled = Buffer.from(OLD.backups.small.sealed, 'base64');
    spoiled[spoiled.length - 20] ^= 1;
    fs.writeFileSync(path.join(tmp, 'spoiled'), spoiled);
    await assert.rejects(C.decryptFile(path.join(tmp, 'spoiled'), path.join(tmp, 'spoiled-open'), key), (err) => err.code === 'decrypt_failed');
  }));

  await check('old data: backup codes kept with SHA-256 and with the earlier scrypt still match, each its own entry', async () => {
    const totp = require('../../server/lib/totp');
    const { plain, salted } = OLD.backupCodes;
    const stored = [...plain.hashes, ...salted.hashes];
    for (const [i, code] of [...plain.codes, ...salted.codes].entries()) assert.equal(await totp.matchBackupCode(code, stored), stored[i], code);
    assert.equal(await totp.matchBackupCode('zzzz-zzzz', stored), null);
  });

  for (const [kind, words] of [['made', 'made by the server'], ['typed', 'typed by hand']]) {
    await check(`old data: with keys ${words}, two-step secrets, contacts, files, student records and waiting record changes from before still open, and a changed byte does not`, () => {
      const vault = require('../../server/lib/vault');
      const S = require('../../server/lib/records/store');
      const { openContact } = require('../../server/lib/request-contact');
      const old = OLD[kind];
      vault.useSecrets({ secret: (name) => KEYS[kind][name] || '', setSecret() {} });
      assert.equal(vault.openText('twoFactor', old.twoFactor), 'JBSWY3DPEHPK3PXP');
      assert.deepEqual(openContact(old.contact), { phone: '+66812345678', email: 'old@example.edu' });
      assert.equal(vault.open('files', Buffer.from(old.upload, 'base64')).toString(), '%PDF-1.4 an old upload');
      assert.equal(vault.open('records', Buffer.from(old.evidence, 'base64')).toString(), 'an old evidence picture');
      const rec = S.recordOf({ ...old.record, version: 1 }, { id: 'u-old', name: '' });
      assert.deepEqual(rec.values, old.recordValues);
      assert.equal(rec.resultsAsOf, '2026-06-01');
      const fits = S.hashFits || ((id, values, fields, stored) => S.hashOf(id, values, fields) === stored);
      assert.equal(fits('u-old', rec.values, ['name.th', OLD.hiddenField], old.recordHash), true, 'a waiting change still matches its record');
      assert.equal(fits('u-old', { ...rec.values, 'name.th': 'x' }, ['name.th', OLD.hiddenField], old.recordHash), false);
      assert.ok(vault.checkMatches(KEYS[kind].SCX_FILES_KEY, old.checks.files) && vault.checkMatches(KEYS[kind].SCX_2FA_KEY, old.checks.twoFactor) && vault.checkMatches(KEYS[kind].SCX_RECORDS_KEY, old.checks.records));
      const spoiled = Buffer.from(old.upload, 'base64');
      spoiled[spoiled.length - 1] ^= 1;
      assert.throws(() => vault.open('files', spoiled));
      assert.throws(() => vault.open('records', Buffer.from(old.upload, 'base64')), 'another key does not open it');
    });

    await check(`old data: with a signing key ${words}, signed requests, signatures carried over a key change and grade approvals from before are still valid, and an edited one is not`, () => {
      const signing = require('../../server/lib/signing');
      const digest = require('../../server/lib/grades/digest');
      const old = OLD[kind];
      const files = [{ id: 'f1', kind: 'student', sha256: 'a'.repeat(64) }];
      signing.initSigning({ secret: (name) => KEYS[kind][name] || '', setSecret() {} });
      const shown = signing.describe('req-old', [old.signer, old.carried, { ...old.signer, note: 'edited' }, { ...old.carried, note: 'edited' }], files);
      assert.deepEqual(shown.map((s) => s.sealOk), [true, true, false, false]);
      const key = KEYS[kind].SCX_SIGNING_KEY;
      const where = { sectionId: 'sec-1', round: 1 };
      assert.equal(digest.sealOk(key, old.sheet, where), true);
      assert.equal(digest.sealOk(key, { ...old.sheet, by: 'someone' }, where), false);
      assert.equal(digest.sealOk(key, old.sheet, { ...where, round: 2 }), false);
    });
  }
}

module.exports = { oldSealChecks, OLD, KEYS, madeKey, inFolder };
