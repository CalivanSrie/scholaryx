// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const testFiles = require('../lib/test-files');

const newKey = () => crypto.randomBytes(32).toString('base64url');
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');
const digest = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const quiet = { log() {}, warn() {}, error() {} };
const SECRET = 'JBSWY3DPEHPK3PXP';
const NOW = '2026-01-02T03:04:05.000Z';
const LATER = '2026-01-02T04:04:05.000Z';
const ALL_TEXT = ['files', 'twoFactor', 'records'];

async function inFolder(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-sealed-only-'));
  try {
    return await fn(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const goodKeys = () => ({ SCX_FILES_KEY: newKey(), SCX_2FA_KEY: newKey(), SCX_RECORDS_KEY: newKey(), SCX_SIGNING_KEY: newKey() });

function settingsOf(dir, secrets) {
  const { createSettings } = require('../../server/lib/settings');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return createSettings({ appConfig: {}, envState: { dir, file: path.join(dir, 'secrets.env'), external: new Set(), fileValues: {} }, secrets: { get: (name) => secrets[name] || '' } });
}

function use(settings) {
  const vault = require('../../server/lib/vault');
  vault.useSecrets(settings);
  return vault;
}

const notes = () => {
  const lines = [];
  const say = (line) => lines.push(line);
  return { lines, log: { log: say, warn: say, error: say } };
};

const VALUES = {
  secret: b64(SECRET),
  pending: b64('OLDPENDINGSECRET'),
  contact: b64(JSON.stringify({ phone: '+66812345678', email: 'old@example.edu' })),
  snapshot: b64(JSON.stringify({ lang: 'en', words: 'an old document' })),
  hook: b64('an old webhook secret'),
  fields: b64(JSON.stringify({ purpose: 'visa' })),
  sealed: (text) => b64(JSON.stringify({ text, note: text })),
};
const TOPIC = 'ขอคุยเรื่องทุน';

function olderRows(userId, itemId) {
  const X = VALUES;
  return {
    requests: [{ id: 'r-old', reference: 'SCX-0LD1', userId, itemId, status: 'submitted', note: '', history: [], contact: X.contact, createdAt: NOW, updatedAt: NOW }],
    issuedDocuments: [{ id: 'd-old', code: 'OLDCODE1', templateKey: 't', title: {}, subjectUserId: userId, unitId: null, lang: 'en', fingerprint: 'f', snapshot: X.snapshot, issuedBy: 'x', issuedAt: NOW, source: '' }],
    webhooks: [{ id: 'wh-old', name: '', url: 'https://example.org/hook', events: [], secretSealed: X.hook, status: 'active', failures: 0, createdBy: '', createdAt: NOW, updatedAt: NOW, disabledAt: null, version: 1 }],
    cases: ['docgen.certificate', 'something.else'].map((type, i) => ({
      id: `c-old-${i}`, reference: `R${i}`, type, subjectUserId: userId, createdBy: userId, unitId: null, title: {}, payload: { templateKey: 't', fields: X.fields }, context: {}, version: 'v1', status: 'approved', round: 1, steps: [], history: [],
      participants: [], createdAt: NOW, updatedAt: NOW,
    })),
    studentRecords: [{ userId, open: {}, sealed: X.sealed('record'), version: 3, updatedAt: NOW }],
    recordChanges: [{ id: 'rc-old', userId, kind: 'change', fieldGroup: 'name', fields: [], sealed: X.sealed('change'), baseVersion: 3, baseHash: '', caseId: null, status: 'pending', createdBy: userId, createdAt: NOW, decidedAt: null }],
    advisorNotes: [{ id: 'n-old', studentId: userId, advisorId: 'a', appointmentId: null, on: '2026-01-02', kind: 'note', sealed: X.sealed('note'), shared: false, version: 2, createdAt: NOW, updatedAt: NOW }],
    advisorAppointments: [{ id: 'ap-old', advisorId: 'a', studentId: userId, on: '2026-01-02', start: '10:00', end: '11:00', startsAt: NOW, endsAt: LATER, mode: 'online', place: '', link: '', topic: `p1:${TOPIC}`, status: 'held', version: 1, createdAt: NOW }],
    absenceRequests: [{ id: 'ab-old', userId, kind: 'class', termId: 't', status: 'pending', sectionIds: [], caseIds: [], evidenceIds: [], from: '2026-01-02', to: '2026-01-02', sealed: X.sealed('absence'), version: 1, createdAt: NOW }],
    assistRequests: [{ id: 'as-old', userId, termId: null, status: 'ended', validFrom: '2026-01-02', validTo: '2026-02-02', needs: [], evidenceIds: [], sealed: X.sealed('help'), endedSealed: X.sealed('ended'), version: 4, createdAt: NOW }],
    integrityCases: [{ id: 'in-old', studentId: userId, reportedBy: 'x', reportedAt: NOW, status: 'decided', sealed: X.sealed('report'), statement: X.sealed('statement'), outcome: { code: 'warned', sealed: X.sealed('outcome') }, version: 1, createdAt: NOW, updatedAt: NOW }],
    thesisEvents: [{ id: 'te-old', thesisId: 'th', date: '2026-01-02', status: 'held', caseId: null, sealed: X.sealed('defence'), version: 1, createdAt: NOW, updatedAt: NOW }],
    privacyRequests: [{ id: 'pr-old', ref: 'P1', userId, kind: 'access', status: 'answered', dueOn: '2026-02-02', sealed: X.sealed('please'), answerSealed: X.sealed('answer'), version: 1, createdAt: NOW, updatedAt: NOW }],
    scholarshipApplications: [{
      id: 'sa-old', callId: 'call', studentId: userId, unitId: null, sealed: X.sealed('statement'), documents: [], shareGpax: false, status: 'submitted', caseId: null, awardId: null, version: 1, createdAt: NOW, updatedAt: NOW,
      reviews: [{ by: 'r1', score: 5, note: X.sealed('good') }, { by: 'r2', score: 4, note: '' }, { by: 'r3', score: 3, note: X.sealed('fair') }],
    }],
  };
}

const OLDER_VALUES = 22;

function valuesIn(rows) {
  const r = Object.fromEntries(Object.entries(rows).map(([k, list]) => [k, list[0]]));
  return {
    contact: r.requests.contact, snapshot: r.issuedDocuments.snapshot, hook: r.webhooks.secretSealed, fields: r.cases.payload.fields, record: r.studentRecords.sealed, change: r.recordChanges.sealed, note: r.advisorNotes.sealed,
    absence: r.absenceRequests.sealed, help: r.assistRequests.sealed, ended: r.assistRequests.endedSealed, report: r.integrityCases.sealed, statement: r.integrityCases.statement, outcome: r.integrityCases.outcome.sealed,
    defence: r.thesisEvents.sealed, please: r.privacyRequests.sealed, answer: r.privacyRequests.answerSealed, scholarship: r.scholarshipApplications.sealed, good: r.scholarshipApplications.reviews[0].note, fair: r.scholarshipApplications.reviews[2].note,
  };
}

const PG_COLUMNS = {
  requests: ['scx_requests', (r) => ({ id: r.id, reference: r.reference, user_id: r.userId, item_id: r.itemId, status: r.status, contact: r.contact })],
  issuedDocuments: ['scx_issued_documents', (r) => ({ id: r.id, code: r.code, template_key: r.templateKey, subject_user_id: r.subjectUserId, lang: r.lang, fingerprint: r.fingerprint, snapshot: r.snapshot })],
  webhooks: ['scx_webhooks', (r) => ({ id: r.id, url: r.url, secret_sealed: r.secretSealed, version: r.version })],
  cases: ['scx_cases', (r) => ({ id: r.id, reference: r.reference, type: r.type, subject_user_id: r.subjectUserId, created_by: r.createdBy, payload: JSON.stringify(r.payload), version: r.version, status: r.status, created_at: r.createdAt, updated_at: r.updatedAt })],
  studentRecords: ['scx_student_records', (r) => ({ user_id: r.userId, sealed: r.sealed, version: r.version })],
  recordChanges: ['scx_record_changes', (r) => ({ id: r.id, user_id: r.userId, kind: r.kind, field_group: r.fieldGroup, sealed: r.sealed, status: r.status })],
  advisorNotes: ['scx_advisor_notes', (r) => ({ id: r.id, student_id: r.studentId, advisor_id: r.advisorId, on_date: r.on, kind: r.kind, sealed: r.sealed, version: r.version })],
  advisorAppointments: ['scx_advisor_appointments', (r) => ({ id: r.id, advisor_id: r.advisorId, student_id: r.studentId, on_date: r.on, start_time: r.start, end_time: r.end, starts_at: r.startsAt, ends_at: r.endsAt, mode: r.mode, topic: r.topic, status: r.status, version: r.version })],
  absenceRequests: ['scx_absence_requests', (r) => ({ id: r.id, user_id: r.userId, kind: r.kind, term_id: r.termId, status: r.status, data: JSON.stringify({ from: r.from, to: r.to, sealed: r.sealed }), version: r.version })],
  assistRequests: ['scx_assist_requests', (r) => ({ id: r.id, user_id: r.userId, status: r.status, valid_from: r.validFrom, valid_to: r.validTo, data: JSON.stringify({ sealed: r.sealed, endedSealed: r.endedSealed }), version: r.version })],
  integrityCases: ['scx_integrity_cases', (r) => ({ id: r.id, student_id: r.studentId, reported_by: r.reportedBy, status: r.status, data: JSON.stringify({ sealed: r.sealed, statement: r.statement, outcome: r.outcome }), version: r.version })],
  thesisEvents: ['scx_thesis_events', (r) => ({ id: r.id, thesis_id: r.thesisId, date: r.date, status: r.status, data: JSON.stringify({ sealed: r.sealed }), version: r.version })],
  privacyRequests: ['scx_privacy_requests', (r) => ({ id: r.id, ref: r.ref, user_id: r.userId, kind: r.kind, sealed: r.sealed, status: r.status, due_on: r.dueOn, answer_sealed: r.answerSealed, version: r.version })],
  scholarshipApplications: ['scx_scholarship_applications', (r) => ({ id: r.id, call_id: r.callId, student_id: r.studentId, sealed: r.sealed, status: r.status, reviews: JSON.stringify(r.reviews), version: r.version })],
};

const READ_ONE = {
  requests: ['getRequestById', 'r-old'], issuedDocuments: ['getIssuedDocument', 'd-old'], webhooks: ['getWebhook', 'wh-old'], cases: ['getCase', 'c-old-0'], studentRecords: ['getStudentRecord', null], recordChanges: ['getRecordChange', 'rc-old'],
  advisorNotes: ['getAdvisorNote', 'n-old'], advisorAppointments: ['getAdvisorAppointment', 'ap-old'], absenceRequests: ['getAbsenceRequest', 'ab-old'], assistRequests: ['getAssistRequest', 'as-old'], integrityCases: ['getIntegrityCase', 'in-old'],
  thesisEvents: ['getThesisEvent', 'te-old'], privacyRequests: ['getPrivacyRequest', 'pr-old'], scholarshipApplications: ['getScholarshipApplication', 'sa-old'],
};

async function jsonWorld(root) {
  const { SAMPLE_SEED } = require('../lib/fixtures');
  const { createDb } = require('../../server/db');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-sealed-only-db-'));
  const file = path.join(tmp, 'db.json');
  const open = () => createDb({ adapter: 'json', json: { file, seed: SAMPLE_SEED } }, { root });
  return {
    name: 'json', open,
    async add(rows) {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [list, more] of Object.entries(rows)) data[list] = [...(data[list] || []), ...structuredClone(more)];
      fs.writeFileSync(file, JSON.stringify(data));
    },
    async close() {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

async function pgWorld(root) {
  const pg = require('pg');
  const { createDb } = require('../../server/db');
  const schema = `scx_only_${crypto.randomBytes(4).toString('hex')}`;
  const admin = new pg.Client({ connectionString: process.env.SCX_DB_URL });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.query(`SET search_path = ${schema}`);
  await admin.query(fs.readFileSync(path.join(root, 'server', 'db', 'schema.postgres.sql'), 'utf8'));
  await admin.query('ALTER TABLE scx_requests DROP CONSTRAINT IF EXISTS scx_requests_item_id_fkey');
  const url = new URL(process.env.SCX_DB_URL);
  url.searchParams.set('options', `-c search_path=${schema}`);
  return {
    name: 'postgres',
    open: () => createDb({ adapter: 'postgres', postgres: { url: url.toString(), ssl: false, poolSize: 2 } }, { root }),
    async add(rows) {
      for (const [list, more] of Object.entries(rows)) {
        const [table, columns] = PG_COLUMNS[list];
        for (const row of more) {
          const made = columns(row);
          const names = Object.keys(made);
          await admin.query(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(made));
        }
      }
    },
    async close() {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
      await admin.end();
    },
  };
}

async function readAll(db, userId) {
  const rows = {};
  for (const [list, [method, id]] of Object.entries(READ_ONE)) rows[list] = [await db[method](id || userId)];
  return { rows, values: valuesIn(rows), topic: rows.advisorAppointments[0].topic, twoFactor: (await db.findUserById(userId)).twoFactor };
}

function topicsOf(db) {
  const svc = { db, fail: (status, code) => Object.assign(new Error(code), { status, code }) };
  require('../../server/lib/advisors/notes')(svc);
  return svc;
}

function readsLikeBefore(vault, db, got) {
  const { openContact } = require('../../server/lib/request-contact');
  const S = require('../../server/lib/records/store');
  assert.equal(vault.openText('twoFactor', got.twoFactor.secret), SECRET);
  assert.equal(vault.openText('twoFactor', got.twoFactor.pending), 'OLDPENDINGSECRET');
  assert.deepEqual(openContact(got.values.contact), { phone: '+66812345678', email: 'old@example.edu' });
  assert.equal(JSON.parse(vault.openText('files', got.values.snapshot)).words, 'an old document');
  assert.equal(vault.openText('files', got.values.hook), 'an old webhook secret');
  assert.equal(JSON.parse(vault.openText('files', got.values.fields)).purpose, 'visa');
  const words = { record: 'record', change: 'change', note: 'note', absence: 'absence', help: 'help', ended: 'ended', report: 'report', statement: 'statement', outcome: 'outcome', defence: 'defence', please: 'please', answer: 'answer', scholarship: 'statement', good: 'good', fair: 'fair' };
  for (const [name, text] of Object.entries(words)) assert.equal(S.unseal(got.values[name]).text, text, name);
  assert.equal(topicsOf(db).openTopic(got.topic), TOPIC);
}

async function oldData(world) {
  let db = await world.open();
  const user = await db.createUser({ studentId: 'older-1', email: 'older-1@example.org', name: 'Older', faculty: '', passwordHash: 'x', role: 'student' });
  await db.updateUser(user.id, { twoFactor: { enabled: true, secret: VALUES.secret, pending: VALUES.pending, backup: [] } });
  const [item] = await db.listItems({ limit: 1 });
  await db.close();
  await world.add(olderRows(user.id, item ? item.id : 'none'));
  db = await world.open();
  return { db, userId: user.id };
}

const marksOf = (settings) => (settings.getOverrides().sealedOnly || {});
const textMarks = (settings) => Object.keys(marksOf(settings).text || {}).sort();

async function databaseChecks({ check, make }) {
  const name = make.label;
  const inWorld = (fn) => inFolder(async (tmp) => {
    const world = await make();
    let made = null;
    try {
      made = await oldData(world);
      return await fn({ tmp, world, ...made });
    } finally {
      if (made) await made.db.close().catch(() => {});
      await world.close();
    }
  });

  await check(`sealed only (${name}): older values that are not encrypted are read as before, are all encrypted at the start without changing what they say, and from then on one that is not encrypted is refused`, () => inWorld(async ({ tmp, db, userId }) => {
    const { sealOlderText, plainAfterMark } = require('../../server/lib/sealed-only');
    const settings = settingsOf(path.join(tmp, 'private'), goodKeys());
    const vault = use(settings);
    const before = await readAll(db, userId);
    readsLikeBefore(vault, db, before);
    const { lines, log } = notes();
    const did = await sealOlderText({ db, settings, log });
    assert.deepEqual([did.sealed, did.left], [OLDER_VALUES, []], lines.join('\n'));
    assert.deepEqual(textMarks(settings), [...ALL_TEXT].sort());
    const after = await readAll(db, userId);
    for (const [what, value] of Object.entries({ ...after.values, secret: after.twoFactor.secret, pending: after.twoFactor.pending, topic: after.topic.slice(3) })) assert.ok(vault.isSealed(Buffer.from(value, 'base64')), what);
    assert.ok(after.topic.startsWith('s1:'));
    readsLikeBefore(vault, db, after);
    assert.equal(after.rows.assistRequests[0].version, before.rows.assistRequests[0].version + 2, 'a save that waits with the older row is refused, not written over it');
    assert.equal(after.rows.scholarshipApplications[0].reviews[1].note, '');
    assert.equal((await db.getCase('c-old-1')).payload.fields, VALUES.fields, 'what another kind of case keeps under the same name is not ours');
    assert.deepEqual(await sealOlderText({ db, settings, log: quiet }), { sealed: 0, marked: [], left: [] });
    assert.deepEqual(await plainAfterMark({ db, settings, log: quiet }), []);

    const { openContact } = require('../../server/lib/request-contact');
    assert.throws(() => vault.openText('twoFactor', VALUES.secret), (err) => err.code === 'plain_refused');
    assert.equal(openContact(VALUES.contact), null);
    assert.throws(() => require('../../server/lib/records/store').unseal(VALUES.sealed('forged')), (err) => err.status === 503);
    assert.equal(topicsOf(db).openTopic(`p1:${TOPIC}`), '');
    await db.updateUser(userId, { twoFactor: { ...after.twoFactor, secret: VALUES.secret } });
    const said = notes();
    assert.deepEqual(await plainAfterMark({ db, settings, log: said.log }), [`users.secret ${userId}`]);
    assert.match(said.lines[0], /npm run uploads:organize -- --restored/);
    assert.ok(!said.lines[0].includes(VALUES.secret) && !said.lines[0].includes(SECRET));
    const reader = use(settingsOf(path.join(tmp, 'private'), { SCX_2FA_KEY: settings.secret('SCX_2FA_KEY') }));
    assert.throws(() => reader.openText('twoFactor', VALUES.secret), 'and after a restart');
  }));

  await check(`sealed only (${name}): without a key, with a wrong key, or with a database adapter that cannot list such values nothing is changed or refused; one value that cannot be read keeps its kind open and is left as it is`, () => inWorld(async ({ tmp, db, userId }) => {
    const { sealOlderText } = require('../../server/lib/sealed-only');
    const keys = goodKeys();
    const bare = settingsOf(path.join(tmp, 'none'), {});
    let vault = use(bare);
    const before = await readAll(db, userId);
    assert.deepEqual(await sealOlderText({ db, settings: bare, log: quiet }), { sealed: 0, marked: [], left: [] });
    const own = settingsOf(path.join(tmp, 'own'), keys);
    vault = use(own);
    const { listUnsealedValues, ...older } = db;
    assert.equal(typeof listUnsealedValues, 'function');
    const said = notes();
    assert.deepEqual((await sealOlderText({ db: older, settings: own, log: said.log })).marked, []);
    assert.match(said.lines.join('\n'), /adapter cannot list/);

    const elsewhere = settingsOf(path.join(tmp, 'wrong'), { ...keys, SCX_RECORDS_KEY: newKey() });
    await db.addVaultCheck({ name: 'records', check: vault.checkValue(keys.SCX_RECORDS_KEY), at: NOW });
    await vault.startRecordsKey({ settings: elsewhere, db, log: quiet });
    assert.equal(vault.keyProblem('records'), 'records_key_mismatch');
    const onlyRecords = { ...db, listUnsealedValues: async (q) => (/^(users|requests|documents|webhooks|cases)/.test(q.place) ? [] : db.listUnsealedValues(q)) };
    assert.ok(!(await sealOlderText({ db: onlyRecords, settings: elsewhere, log: quiet })).marked.includes('records'));
    assert.deepEqual(await readAll(db, userId), before, 'nothing in the database changed');
    use(own);
    readsLikeBefore(vault, db, before);

    const damaged = `${b64('{"phone":"+66812345678"}')}*not base64`;
    const tf = (await db.findUserById(userId)).twoFactor;
    await db.updateUser(userId, { twoFactor: { ...tf, pending: damaged } });
    const told = notes();
    const did = await sealOlderText({ db, settings: own, log: told.log });
    assert.deepEqual(did.left, [`users.pending ${userId}`]);
    assert.deepEqual(did.marked, ['files', 'records']);
    assert.match(told.lines.join('\n'), /left alone.*users\.pending/s);
    const after = (await db.findUserById(userId)).twoFactor;
    assert.equal(after.pending, damaged);
    assert.ok(vault.isSealed(Buffer.from(after.secret, 'base64')));
    assert.equal(vault.openText('twoFactor', VALUES.secret), SECRET, 'this kind is still open');
    await db.updateUser(userId, { twoFactor: { ...after, pending: '' } });
    assert.deepEqual((await sealOlderText({ db, settings: own, log: quiet })).marked, ['twoFactor'], 'and is closed once it is put right');
  }));

  await check(`sealed only (${name}): a stop half way loses nothing and the next start goes on, a value changed meanwhile is not written over, and two servers at once end with the same readable data`, () => inWorld(async ({ tmp, world, db, userId }) => {
    const { sealOlderText, forgetSealedOnly } = require('../../server/lib/sealed-only');
    const settings = settingsOf(path.join(tmp, 'private'), goodKeys());
    const vault = use(settings);
    let calls = 0;
    const failing = {
      ...db,
      async replaceUnsealedValues(q) {
        calls += 1;
        if (calls % 3 === 0) throw Object.assign(new Error('the server stopped'), { code: 'ECONNRESET' });
        return db.replaceUnsealedValues(q);
      },
    };
    await sealOlderText({ db: failing, settings, log: quiet });
    assert.ok(calls > 3);
    assert.ok(textMarks(settings).length < 3, 'a kind that was not finished is not closed');
    readsLikeBefore(vault, db, await readAll(db, userId));

    forgetSealedOnly(settings);
    const tf =(await db.findUserById(userId)).twoFactor;
    await db.updateUser(userId, { twoFactor: { ...tf, secret: VALUES.secret } });
    const newer = vault.sealText('twoFactor', 'NEWSECRETNEWSECR');
    const from = VALUES.secret;
    await db.updateUser(userId, { twoFactor: { ...tf, secret: newer } });
    assert.equal(await db.replaceUnsealedValues({ place: 'users.secret', changes: [{ id: userId, item: 0, from, to: 'written over' }, { id: 'nobody', item: 0, from, to: 'x' }] }), 0);
    assert.equal((await db.findUserById(userId)).twoFactor.secret, newer);
    await db.updateUser(userId, { twoFactor: { ...tf, secret: VALUES.secret } });

    const other = world.name === 'postgres' ? await world.open() : db;
    try {
      await Promise.all([sealOlderText({ db, settings, log: quiet }), sealOlderText({ db: other, settings, log: quiet })]);
      await sealOlderText({ db, settings, log: quiet });
    } finally {
      if (other !== db) await other.close();
    }
    assert.deepEqual(textMarks(settings), [...ALL_TEXT].sort());
    readsLikeBefore(vault, db, await readAll(db, userId));
  }));

  await check(`sealed only (${name}): more older values than one round takes are all encrypted`, () => inFolder(async (tmp) => {
    const { sealOlderText } = require('../../server/lib/sealed-only');
    const world = await make();
    try {
      let db = await world.open();
      await db.close();
      const many = Array.from({ length: 450 }, (_, i) => ({ id: `wh-${i}`, name: '', url: 'https://example.org/hook', events: [], secretSealed: b64(`secret ${i}`), status: 'active', failures: 0, createdBy: '', createdAt: NOW, updatedAt: NOW, disabledAt: null, version: 1 }));
      await world.add({ webhooks: many });
      db = await world.open();
      try {
        const settings = settingsOf(path.join(tmp, 'private'), goodKeys());
        const vault = use(settings);
        assert.equal((await sealOlderText({ db, settings, log: quiet })).sealed, 450);
        for (const i of [0, 199, 200, 449]) assert.equal(vault.openText('files', (await db.getWebhook(`wh-${i}`)).secretSealed), `secret ${i}`);
      } finally {
        await db.close();
      }
    } finally {
      await world.close();
    }
  }));
}

const FILE_BYTES = testFiles.PDF.ok;

function olderUploads(uploads) {
  const hex = () => crypto.randomBytes(16).toString('hex');
  const put = (rel, bytes) => {
    const full = path.join(uploads, ...rel.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, bytes);
    return rel;
  };
  const section = Buffer.from('sec-1').toString('base64url');
  const hand = hex();
  put(`step8/assignments/${section}/person-1/${hand}.docx`, testFiles.DOCX.ok);
  put(`step8/assignments/${section}/person-1/${hand}.json`, Buffer.from(JSON.stringify({ name: 'old.docx', size: testFiles.DOCX.ok.length, ext: 'docx', sha256: digest(testFiles.DOCX.ok), at: NOW })));
  const thesis = hex();
  put(`64000001/thesis/${thesis}.pdf`, FILE_BYTES);
  return { ids: [put(`64000001/requests/SCX-0LD1/${hex()}.pdf`, FILE_BYTES), put(`64000001/profile/${hex()}.webp`, testFiles.WEBP.lossy), put(hex(), FILE_BYTES)], hand: `af_${hand}`, thesis: `f_${thesis}` };
}

const under = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort();

async function readsFiles(uploads, old) {
  const { createFileStore } = require('../../server/lib/uploads');
  const store = createFileStore(uploads);
  assert.ok((await store.read(old.ids[0], digest(FILE_BYTES))).equals(FILE_BYTES));
  assert.ok((await store.read(old.ids[1])).equals(testFiles.WEBP.lossy));
  assert.ok((await store.read(old.ids[2])).equals(FILE_BYTES));
  const hand = await require('../../server/lib/assignments/files').createFileArea(uploads).read('sec-1', 'person-1', old.hand);
  assert.ok(hand && hand.buffer.equals(testFiles.DOCX.ok));
  const thesis = await require('../../server/lib/integrity/files').createFileStore(uploads, 'thesis', { olderPlain: true, purpose: 'thesisFile' }).read('64000001', old.thesis);
  assert.ok(thesis && thesis.buffer.equals(FILE_BYTES));
  return store;
}

async function fileChecks({ check }) {
  await check('sealed only (files): older files that are not encrypted are encrypted by the running server, each read back first; then one that is not encrypted is refused', () => inFolder(async (tmp) => {
    const { sealOlderDisk } = require('../../server/lib/sealed-only');
    const uploads = path.join(tmp, 'uploads');
    const old = olderUploads(uploads);
    const settings = settingsOf(path.join(tmp, 'private'), goodKeys());
    const vault = use(settings);
    const store = await readsFiles(uploads, old);
    const coming = path.join(uploads, '64000001', 'requests', 'SCX-0LD1', `${'c'.repeat(32)}.pdf`);
    fs.writeFileSync(coming, '');
    const half = path.join(uploads, '64000001', 'profile', `${'d'.repeat(32)}.webp.1-abc.scx-sealing-tmp`);
    fs.writeFileSync(half, 'another server writes this now');
    const did = await sealOlderDisk({ settings, uploads: store, log: quiet });
    assert.deepEqual([did.sealed, did.marked, did.problems], [6, ['files', 'records'], []]);
    assert.equal(fs.statSync(coming).size, 0, 'an upload that has only begun is left alone');
    assert.ok(fs.existsSync(half));
    fs.rmSync(coming);
    fs.utimesSync(half, new Date(0), new Date(0));
    for (const f of under(uploads)) if (f !== half) assert.ok(vault.isSealed(fs.readFileSync(f)), f);
    await readsFiles(uploads, old);

    fs.writeFileSync(path.join(uploads, ...old.ids[0].split('/')), FILE_BYTES);
    const errors = console.error;
    console.error = () => {};
    try {
      assert.equal(await store.read(old.ids[0], digest(FILE_BYTES)), null, 'refused even with the right fingerprint');
    } finally {
      console.error = errors;
    }
    const thesis = path.join(uploads, '64000001', 'thesis', `${old.thesis.slice(2)}.pdf`);
    fs.writeFileSync(thesis, FILE_BYTES);
    assert.equal(await require('../../server/lib/integrity/files').createFileStore(uploads, 'thesis', { olderPlain: true, purpose: 'thesisFile' }).read('64000001', old.thesis), null);
    assert.ok((await store.read(old.ids[1])).equals(testFiles.WEBP.lossy), 'the others still open');
  }));

  await check('sealed only (files): two servers at once, a file deleted or replaced meanwhile, a file that does not match and an empty folder never lose or bring back a file, and nothing is refused before all are encrypted', () => inFolder(async (tmp) => {
    const { sealOlderDisk } = require('../../server/lib/sealed-only');
    const { sealFileInPlace } = require('../../server/lib/seal-in-place');
    const { createFileStore } = require('../../server/lib/uploads');
    const settings = settingsOf(path.join(tmp, 'private'), goodKeys());
    const vault = use(settings);
    const uploads = path.join(tmp, 'uploads');
    fs.mkdirSync(uploads);
    assert.deepEqual((await sealOlderDisk({ settings, uploads: createFileStore(uploads), log: quiet })).marked, [], 'an empty folder may be a disk that is not there');

    const old = olderUploads(uploads);
    const hand = under(uploads).find((f) => f.endsWith('.docx'));
    fs.appendFileSync(hand, 'x');
    const changed = fs.readFileSync(hand);
    const run = () => sealOlderDisk({ settings, uploads: createFileStore(uploads), log: quiet });
    const first = await Promise.all([run(), run()]);
    assert.ok(first.some((r) => r.problems.some((p) => p.file.endsWith('.docx'))));
    await run();
    assert.ok(fs.readFileSync(hand).equals(changed), 'left as it is');
    assert.deepEqual(Object.keys(marksOf(settings).disk || {}), ['files']);
    assert.ok(!under(uploads).some((f) => f.endsWith('tmp')));
    fs.writeFileSync(hand, testFiles.DOCX.ok);
    assert.deepEqual((await run()).marked, ['records']);
    await readsFiles(uploads, old);

    const file = path.join(tmp, 'one');
    const seal = (after) => (data) => {
      after();
      return vault.seal('files', data);
    };
    fs.writeFileSync(file, 'old');
    const bare = use(settingsOf(path.join(tmp, 'other-private'), { SCX_FILES_KEY: settings.secret('SCX_FILES_KEY') }));
    assert.equal(await sealFileInPlace(file, { kind: 'files', seal: seal(() => fs.rmSync(file)) }), 'gone');
    assert.ok(!fs.existsSync(file), 'a deleted file does not come back');
    fs.writeFileSync(file, 'old');
    await assert.rejects(sealFileInPlace(file, { kind: 'files', seal: seal(() => fs.writeFileSync(file, 'newer content')) }), (err) => err.code === 'changed_meanwhile');
    assert.equal(bare.open('files', fs.readFileSync(file)).toString(), 'newer content');
    assert.deepEqual(fs.readdirSync(tmp).filter((f) => f.endsWith('tmp')), []);
  }));
}

function scriptRunner(root, tmp) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('SCX_') && k !== 'NODE_ENV' && !/^npm_config_/i.test(k)));
  const env = {
    ...base, NODE_ENV: 'development', SCX_NO_DOTENV: '1', SCX_PRIVATE_DIR: path.join(tmp, 'private'), SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_SITE_DIR: path.join(tmp, 'site'), SCX_BACKUP_DIR: path.join(tmp, 'backups'),
    SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: path.join(tmp, 'db.json'),
  };
  return (script, ...args) => {
    const r = spawnSync(process.execPath, [path.join('scripts', script), ...args], { cwd: root, env, encoding: 'utf8', timeout: 60000, windowsHide: true });
    return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
  };
}

async function restoreChecks({ check, root }) {
  await check('sealed only: older data put back by hand is not used and not touched until the owner says it is theirs (uploads:organize -- --restored); then it is encrypted and read again', () => inFolder(async (tmp) => {
    const { createDb } = require('../../server/db');
    const { SAMPLE_SEED } = require('../lib/fixtures');
    const uploads = path.join(tmp, 'uploads');
    const file = path.join(tmp, 'db.json');
    const keys = goodKeys();
    fs.mkdirSync(path.join(tmp, 'private'), { mode: 0o700 });
    fs.writeFileSync(path.join(tmp, 'private', 'secrets.env'), Object.entries(keys).map(([k, v]) => `${k}="${v}"\n`).join(''), { mode: 0o600 });
    const open = () => createDb({ adapter: 'json', json: { file, seed: SAMPLE_SEED } }, { root });
    let db = await open();
    const user = await db.createUser({ studentId: 'older-2', email: 'older-2@example.org', name: 'Older', faculty: '', passwordHash: 'x', role: 'student' });
    await db.updateUser(user.id, { twoFactor: { enabled: true, secret: VALUES.secret, backup: [] } });
    await db.close();
    const old = olderUploads(uploads);
    fs.rmSync(path.join(uploads, old.ids.pop()));
    const copy = path.join(tmp, 'copy');
    const files = () => under(uploads).map((f) => digest(fs.readFileSync(f)));
    fs.cpSync(uploads, path.join(copy, 'uploads'), { recursive: true });
    fs.cpSync(file, path.join(copy, 'db.json'));
    const older = files();
    const run = scriptRunner(root, tmp);
    const first = run('organize-uploads.js');
    assert.equal(first.code, 0, first.out);
    const secretsFile = path.join(tmp, 'private', 'secrets.env');
    const right = fs.readFileSync(secretsFile, 'utf8');
    fs.writeFileSync(secretsFile, right.replace(keys.SCX_2FA_KEY, newKey()));
    const wrong = run('organize-uploads.js', '--restored');
    assert.equal(wrong.code, 1, wrong.out);
    assert.match(wrong.out, /SCX_2FA_KEY in the private secrets .* is not the key/);
    fs.writeFileSync(secretsFile, right);
    const settings = () => JSON.parse(fs.readFileSync(path.join(tmp, 'private', 'settings.json'), 'utf8')).sealedOnly;
    assert.deepEqual([Object.keys(settings().text).sort(), Object.keys(settings().disk).sort()], [[...ALL_TEXT].sort(), ['files', 'records']]);
    assert.equal(run('organize-uploads.js').code, 0, 'a second run has nothing to do');

    fs.cpSync(path.join(copy, 'uploads'), uploads, { recursive: true });
    fs.cpSync(path.join(copy, 'db.json'), file);
    const refused = run('organize-uploads.js');
    assert.equal(refused.code, 1, refused.out);
    assert.match(refused.out, /users\.secret/);
    assert.match(refused.out, /uploads:organize -- --restored/);
    assert.deepEqual(files(), older, 'nothing is changed');
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).users.find((u) => u.id === user.id).twoFactor.secret, VALUES.secret);
    assert.equal(run('organize-uploads.js', '--anything').code, 1);
    const done = run('organize-uploads.js', '--restored');
    assert.equal(done.code, 0, done.out);
    assert.deepEqual([Object.keys(settings().text).sort(), Object.keys(settings().disk).sort()], [[...ALL_TEXT].sort(), ['files', 'records']]);
    const vault = use(settingsOf(path.join(tmp, 'private'), keys));
    db = await open();
    assert.equal(vault.openText('twoFactor', (await db.findUserById(user.id)).twoFactor.secret), SECRET);
    await db.close();
    const store = require('../../server/lib/uploads').createFileStore(uploads);
    assert.ok((await store.read(old.ids[0], digest(FILE_BYTES))).equals(FILE_BYTES));
  }));

  await check('sealed only: npm run db:restore with a backup from before encryption opens the database for older values again, so the next start encrypts them; the files stay closed', async () => {
    const { restoreWorld } = require('./backups-restore-test');
    const { sealOlderText } = require('../../server/lib/sealed-only');
    const w = await restoreWorld(root);
    try {
      const keys = goodKeys();
      w.settings.secret = (name) => keys[name] || '';
      let db = await w.open();
      const user = await db.createUser({ studentId: 'older-3', email: 'older-3@example.org', name: 'Older', faculty: '', passwordHash: 'x', role: 'student' });
      await db.updateUser(user.id, { twoFactor: { enabled: true, secret: VALUES.secret, backup: [] } });
      const made = await w.service(db).makeOne('person1');
      assert.equal(made.ok, true, made.error);
      const vault = use(w.settings);
      await sealOlderText({ db, settings: w.settings, log: quiet });
      w.settings.saveOverrides({ ...w.settings.getOverrides(), sealedOnly: { ...w.settings.getOverrides().sealedOnly, disk: { files: NOW } } });
      assert.throws(() => vault.openText('twoFactor', VALUES.secret));
      await db.close();
      await w.restore(['--file', made.file, '--yes-replace-all-data']);
      assert.deepEqual([textMarks(w.settings), Object.keys(marksOf(w.settings).disk)], [[], ['files']]);
      assert.match(w.lines.join('\n'), /uploads:organize -- --restored/);
      db = await w.open();
      const back = (await db.findUserById(user.id)).twoFactor.secret;
      assert.equal(back, VALUES.secret);
      assert.equal(vault.openText('twoFactor', back), SECRET, 'the restored secret is read');
      await sealOlderText({ db, settings: w.settings, log: quiet });
      assert.equal(vault.openText('twoFactor', (await db.findUserById(user.id)).twoFactor.secret), SECRET);
      assert.deepEqual(textMarks(w.settings), [...ALL_TEXT].sort());
      await db.close();
    } finally {
      w.cleanup();
    }
  });
}

async function modeChecks({ check }) {
  await check('sealed only: the demo data and the real data each have their own mark, and the owner who switches back is checked by the mark of the real data', () => inFolder(async (tmp) => {
    const { refusesPlain } = require('../../server/lib/vault');
    const totp = require('../../server/lib/totp');
    const { hashPassword } = require('../../server/lib/password');
    const keys = goodKeys();
    const real = settingsOf(path.join(tmp, 'private'), keys);
    const demo = settingsOf(path.join(tmp, 'private', 'demo'), keys);
    real.saveOverrides({ sealedOnly: { text: { twoFactor: NOW } } });
    assert.deepEqual([refusesPlain('twoFactor', 'text', real), refusesPlain('twoFactor', 'text', demo), refusesPlain('twoFactor', 'disk', real), refusesPlain('files', 'text', real)], [true, false, false, false]);

    const saved = process.env.SCX_2FA_KEY;
    process.env.SCX_2FA_KEY = keys.SCX_2FA_KEY;
    use(demo);
    const warn = console.warn;
    console.warn = () => {};
    try {
      const swapped = totp.newSecret();
      let owner = { id: 'owner', studentId: 'owner', active: true, passwordHash: await hashPassword('Owner-Passw0rd-77'), twoFactor: { enabled: true, secret: b64(swapped), lastStep: 0, backup: [] } };
      const db = { findUserByLogin: async () => owner, findUserById: async () => owner, updateUser: async (id, patch) => (owner = { ...owner, ...patch }) };
      const free = { begin: () => 0, take: () => 0, undo() {}, release() {}, succeed() {}, fail: () => 0 };
      const asked = [];
      const set = (more) => {
        const routes = {};
        const world = { db, access: { can: () => true } };
        require('../../server/api/site-mode').register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
          db, auth: {}, config: { app: { server: {} } }, settings: demo, access: {},
          siteHost: {
            locked: () => '', mode: () => 'demo', addressLimit: free, ownerLock: free, knownAddress: () => true, realNetwork: () => ({ adminAllowed: () => true }), withReal: (fn) => fn(world), withOwnerCode: (id, fn) => fn(world),
            auditReal() {}, request: (mode) => asked.push(mode), ...more,
          },
        });
        const code = totp.codeAt(swapped);
        return routes['POST /api/site-mode']({ req: { headers: {}, socket: { remoteAddress: '127.0.0.1' } }, res: {}, body: { task: 'real', confirm: 'REAL', identifier: 'owner', password: 'Owner-Passw0rd-77', code } });
      };
      await assert.rejects(set({ realSealedOnly: (kind) => refusesPlain(kind, 'text', real) }));
      assert.deepEqual(asked, [], 'a secret put in from outside does not open the way back');
      assert.equal((await set({ realSealedOnly: (kind) => refusesPlain(kind, 'text', demo) })).mode, 'real', 'without the mark an older secret still works');
      assert.match(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'lib', 'site-host.js'), 'utf8'), /realSealedOnly: \(kind\) => refusesPlain\(kind, 'text', liveReal\(\) \|\| savedReal\(\)\.settings\)/);
    } finally {
      console.warn = warn;
      if (saved === undefined) delete process.env.SCX_2FA_KEY;
      else process.env.SCX_2FA_KEY = saved;
    }
  }));
}

async function serverChecks({ check, root }) {
  await check('sealed only (a running server): a start on data from before encryption keeps two-step sign-in working and leaves nothing unencrypted; a secret put into the database from outside no longer signs in', async () => {
    const { startServer, send } = require('./fuzz-server');
    const { testPort } = require('../lib/ports');
    const totp = require('../../server/lib/totp');
    const port = await testPort();
    const server = await startServer({ root, port, env: { SCX_JOBS: '0', SCX_SITE_MODE_LOCK: 'real' } });
    const { db: file, uploads } = server.dirs;
    const settingsFile = path.join(server.dirs.private, 'settings.json');
    const readDb = () => JSON.parse(fs.readFileSync(file, 'utf8'));
    const setSecret = (value) => {
      const data = readDb();
      const user = data.users.find((u) => u.studentId === '64000001');
      user.twoFactor = { enabled: true, secret: value, lastStep: 0, backup: [] };
      fs.writeFileSync(file, JSON.stringify(data));
    };
    const signIn = async (secret) => {
      const headers = { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` };
      const first = await send(port, { method: 'POST', path: '/api/auth/login', body: { identifier: '64000001', password: 'scholaryx-demo' }, headers });
      assert.equal(first.data && first.data.twoFactor, true, first.text);
      const cookie = [].concat(first.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
      return (await send(port, { method: 'POST', path: '/api/auth/2fa', body: { code: totp.codeAt(secret) }, headers: { ...headers, Cookie: cookie } })).status;
    };
    const settled = async () => {
      for (let i = 0; i < 100; i += 1) {
        const kept = fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')).sealedOnly || {} : {};
        if (kept.text && kept.text.twoFactor && kept.disk && kept.disk.files) return true;
        await new Promise((r) => { setTimeout(r, 100); });
      }
      return false;
    };
    try {
      await server.halt();
      const mine = totp.newSecret();
      setSecret(b64(mine));
      const kept = fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')) : {};
      delete kept.sealedOnly;
      fs.writeFileSync(settingsFile, JSON.stringify(kept));
      const old = path.join(uploads, '64000001', 'profile', `${'e'.repeat(32)}.webp`);
      fs.mkdirSync(path.dirname(old), { recursive: true });
      fs.writeFileSync(old, testFiles.WEBP.lossy);
      await server.restart();
      assert.equal(await signIn(mine), 200, 'the older secret still signs in');
      assert.equal(await settled(), true, 'all is encrypted and noted');
      assert.equal(fs.readFileSync(old).subarray(0, 4).toString(), 'SCXE');
      await server.halt();
      const sealed = readDb().users.find((u) => u.studentId === '64000001').twoFactor.secret;
      assert.ok(Buffer.from(sealed, 'base64').toString('latin1').startsWith('SCXE'));

      const theirs = totp.newSecret();
      setSecret(b64(theirs));
      const from = server.logPos();
      await server.restart();
      assert.notEqual(await signIn(theirs), 200);
      assert.match(server.logSince(from), /not encrypted although all of them were/);
      await server.halt();
      setSecret(sealed);
      await server.restart();
      assert.equal(await signIn(mine), 200, 'the real one works');
    } finally {
      await server.stop();
    }
  });
}

async function sealedOnlyChecks({ check, root }) {
  const json = Object.assign(() => jsonWorld(root), { label: 'json' });
  await databaseChecks({ check, make: json });
  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) await databaseChecks({ check, make: Object.assign(() => pgWorld(root), { label: 'postgres' }) });
  await fileChecks({ check });
  await restoreChecks({ check, root });
  await modeChecks({ check });
  await serverChecks({ check, root });
}

module.exports = { sealedOnlyChecks };
