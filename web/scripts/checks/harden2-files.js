// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const files = require('../lib/test-files');

const DAY = 24 * 3600e3;
const STEP = 150;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const codeOf = (p) => p.then(() => 'ok', (e) => e.code || e.message);
const upTo = (ms, p) => Promise.race([p, sleep(ms)]);

async function lagging(target, name, match, run) {
  const real = target[name];
  target[name] = async (...args) => {
    const out = await real.apply(target, args);
    if (match(...args)) await sleep(STEP);
    return out;
  };
  try {
    return await run();
  } finally {
    target[name] = real;
  }
}

async function meanwhile(target, name, match, { before = false, act }, run) {
  const real = target[name];
  let other = null;
  target[name] = async (...args) => {
    if (other || !match(...args)) return real.apply(target, args);
    let out;
    if (!before) out = await real.apply(target, args);
    other = codeOf(act());
    await upTo(4 * STEP, other);
    return before ? real.apply(target, args) : out;
  };
  try {
    const first = await codeOf(run());
    assert.ok(other, `${name} was reached`);
    return [first, await other];
  } finally {
    target[name] = real;
  }
}

const inFolder = (part) => (dir) => String(dir).includes(part);
const stored = (dir) => fs.readdirSync(dir).filter((n) => !n.endsWith('.json')).length;

async function holdsLimit({ limit, folder, part, upload, code = 'too_many_files' }) {
  for (let i = 0; i < limit - 1; i += 1) await upload();
  assert.equal(stored(folder), limit - 1);
  const answers = await lagging(fsp, 'readdir', inFolder(part), () => Promise.all([1, 2, 3].map(() => codeOf(upload()))));
  assert.equal(stored(folder), limit, answers.join(' '));
  assert.deepEqual(answers.sort(), ['ok', code, code]);
}

async function outlivesRemoval({ part, save, remove }) {
  const last = await save();
  const [saved, removed] = await meanwhile(fsp, 'mkdir', inFolder(part), { act: () => remove(last.id) }, save);
  assert.deepEqual([saved, removed], ['ok', 'ok']);
}

async function issueChecks({ check, root }) {
  const w = await require('./issues').issuesWorld(root);
  const { x, ids, user } = w;
  const base = path.join(w.tmp, 'uploads', 'step9', 'issues');
  try {
    await check('harden2 H5b-1: photos of a problem report sent at the same moment stay within the 20 unused ones', async () => {
      const me = await user('student');
      await holdsLimit({ limit: 20, folder: path.join(base, ids.student), part: ids.student, upload: () => x.upload(me, files.WEBP.lossy, 'a.webp') });
    });
    await check('harden2 H5b-7: a problem photo is kept when the last old one is removed at the same moment', () => outlivesRemoval({
      part: ids.student2, save: () => x.files.save(ids.student2, files.WEBP.lossy, 'a.webp'), remove: (id) => x.files.remove(ids.student2, id),
    }));
  } finally {
    w.cleanup();
  }
}

async function assignmentChecks({ check, root }) {
  const w = await require('./assignments').assignmentsWorld(root);
  const { x, ids, user, section } = w;
  const base = path.join(w.tmp, 'uploads', 'step8', 'assignments');
  const folderOf = (s, who) => path.join(base, Buffer.from(s.id, 'utf8').toString('base64url'), who);
  try {
    const s1 = await section('AS101', { students: ['student', 'student2'], teachers: ['teacher'] });
    const s2 = await section('AS102', { students: ['student', 'student2'], teachers: ['teacher'] });
    await check('harden2 H5b-2: files of assignments sent at the same moment, also to two sections, stay within the 20 unused ones', async () => {
      const me = await user('student');
      const send = (s) => x.upload(me, s.id, files.PDF.ok, 'a.pdf');
      for (let i = 0; i < 19; i += 1) await send(s1);
      await send(s2).then((r) => x.files.remove(s2.id, me.id, r.file.id));
      const answers = await lagging(fsp, 'readdir', inFolder(me.id), () => Promise.all([s1, s2, s1].map((s) => codeOf(send(s)))));
      const count = [s1, s2].map((s) => folderOf(s, me.id)).filter((d) => fs.existsSync(d)).reduce((n, d) => n + stored(d), 0);
      assert.equal(count, 20, answers.join(' '));
      assert.deepEqual(answers.sort(), ['ok', 'too_many_files', 'too_many_files']);
    });
    await check('harden2 H5b-7: a file for an assignment is kept when the last old one is removed at the same moment', () => outlivesRemoval({
      part: ids.student2, save: () => x.files.save(s1.id, ids.student2, files.PDF.ok, 'a.pdf'), remove: (id) => x.files.remove(s1.id, ids.student2, id),
    }));
  } finally {
    w.cleanup();
  }
}

async function activityChecks({ check, root }) {
  const w = await require('./activities').activityWorld(root);
  const { x, ids, user } = w;
  const base = path.join(w.tmp, 'uploads', 'step9', 'activities');
  try {
    await check('harden2 H5b-4: evidence of activity hours sent at the same moment stays within the 10 unused files', async () => {
      const me = await user('student');
      await holdsLimit({ limit: 10, folder: path.join(base, ids.student), part: ids.student, upload: () => x.saveClaimFile(me, files.PDF.ok) });
    });
    await check('harden2 H5b-7: evidence of activity hours is kept when the last old file is removed at the same moment', () => outlivesRemoval({
      part: ids.student2, save: () => x.files.save(ids.student2, files.PDF.ok), remove: (id) => x.files.remove(ids.student2, id),
    }));
  } finally {
    w.cleanup();
  }
}

async function recordChecks({ check, root }) {
  const { world, pdf } = require('./records');
  const w = await world(root);
  const { raw, db, records, access, units } = w;
  const pupil = async (label) => {
    const id = `h2${crypto.randomBytes(4).toString('hex')}`;
    const made = await db.createUser({
      studentId: id, email: `${id}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'student', orgUnitId: units.dept.id, roles: [{ roleId: 'student', scopeUnitId: units.dept.id }],
    });
    await access.reload(db);
    return db.findUserById(made.id);
  };
  const folderOf = (s) => path.join(w.tmp, 'uploads', s.studentId, 'record-evidence');
  const fill = (s, count, size) => {
    fs.mkdirSync(folderOf(s), { recursive: true });
    for (let i = 0; i < count; i += 1) {
      const file = path.join(folderOf(s), `${crypto.randomBytes(16).toString('hex')}.pdf`);
      fs.writeFileSync(file, '');
      fs.truncateSync(file, size);
    }
  };
  const evidence = async (s) => (await records.saveEvidence(s, pdf())).evidence.id;
  const ask = async (s, name, evidenceFileId) => (await records.submit(s, { group: 'education', values: { 'name.en': name }, evidenceFileId })).change;
  const makeOld = (s, id) => {
    const then = new Date(Date.now() - 2 * DAY);
    fs.utimesSync(path.join(folderOf(s), `${id.slice(3)}.pdf`), then, then);
  };
  const kept = (s, id) => fs.existsSync(path.join(folderOf(s), `${id.slice(3)}.pdf`));
  const listing = (s) => (f) => Boolean(f) && f.userId === s.id && !f.status && !f.kind;
  const threeAtOnce = (s) => lagging(raw, 'listRecordChanges', listing(s), () => Promise.all([1, 2, 3].map(() => codeOf(records.saveEvidence(s, pdf())))));
  try {
    await check('harden2 H5b-3: evidence for a change of a record sent at the same moment stays within 100 files and 50 MB', async () => {
      const many = await pupil('Evidence Many');
      fill(many, 99, 1);
      assert.deepEqual((await threeAtOnce(many)).sort(), ['ok', 'record_evidence_full', 'record_evidence_full']);
      assert.equal(stored(folderOf(many)), 100);
      const large = await pupil('Evidence Large');
      fill(large, 1, 50 * 1024 * 1024 - pdf().length - 10);
      assert.deepEqual((await threeAtOnce(large)).sort(), ['ok', 'record_evidence_quota', 'record_evidence_quota']);
      assert.equal(stored(folderOf(large)), 2);
    });

    await check('harden2 H5b-6: evidence attached while another file is being uploaded is not removed from the change that names it', async () => {
      const s = await pupil('Evidence Upload');
      const id = await evidence(s);
      makeOld(s, id);
      const [saved, sent] = await meanwhile(raw, 'listRecordChanges', listing(s), { act: () => ask(s, 'Evidence Upload Two', id) }, () => records.saveEvidence(s, pdf()));
      assert.equal(saved, 'ok');
      assert.equal(sent === 'ok', kept(s, id), `the change: ${sent}, the file kept: ${kept(s, id)}`);
    });

    await check('harden2 H5b-6: evidence attached while old files are being cleaned up is not removed from the change that names it', async () => {
      const s = await pupil('Evidence Sweep');
      const first = await ask(s, 'Evidence Sweep Two', await evidence(s));
      await records.withdraw(s, first.id);
      await db.updateRecordChange(first.id, { decidedAt: new Date(Date.now() - 30 * DAY).toISOString() });
      const id = await evidence(s);
      makeOld(s, id);
      const [swept, sent] = await meanwhile(raw, 'listRecordChanges', listing(s), { act: () => ask(s, 'Evidence Sweep Three', id) }, () => records.sweep());
      assert.equal(swept, 'ok');
      assert.equal(sent === 'ok', kept(s, id), `the change: ${sent}, the file kept: ${kept(s, id)}`);
    });
  } finally {
    fs.rmSync(w.tmp, { recursive: true, force: true });
  }
}

async function scholarshipChecks({ check, root }) {
  const w = await require('./scholarships').scholarshipWorld(root);
  const { x, db, ids, user, open, draft, refused } = w;
  const base = path.join(w.tmp, 'uploads', 'step9', 'scholarships');
  const documents = [{ key: 'id_card', name: { en: 'ID card', th: 'บัตรประชาชน' }, required: true }];
  const withFile = (fileId) => ({ documents: [{ key: 'id_card', fileId }] });
  const later = async (run) => {
    const real = x.clock;
    x.clock = () => real() + 2 * DAY;
    try {
      return await run();
    } finally {
      x.clock = real;
    }
  };
  const danglingOf = async (who) => {
    const out = [];
    for (const a of await db.listScholarshipApplications({ studentId: ids[who], limit: 500 })) {
      for (const d of a.documents) if (!(await x.files.read(ids[who], d.fileId))) out.push(d.fileId);
    }
    return out;
  };
  try {
    await check('harden2 H5a-3: scholarship documents sent at the same moment stay within the 10 unused files', async () => {
      const me = await user('student');
      await holdsLimit({ limit: 10, folder: path.join(base, ids.student), part: ids.student, upload: () => x.upload(me, files.PDF.ok) });
    });

    await check('harden2 H5a-4: a document attached to an application while old files are being cleaned up stays', async () => {
      const me = await user('student2');
      const c = await open({ documents });
      const file = (await x.upload(me, files.PDF.ok)).file;
      const listing = (f) => Boolean(f) && f.studentId === me.id && f.limit === 500 && !f.callIds;
      const [cleaned, made] = await later(() => meanwhile(db, 'listScholarshipApplications', listing, { act: () => draft('student2', c, withFile(file.id)) }, () => x.cleanup()));
      assert.deepEqual([cleaned, made], ['ok', 'ok']);
      assert.deepEqual(await danglingOf('student2'), []);
    });

    await check('harden2 H5a-4: a clean-up that starts while an application is being saved leaves its document', async () => {
      const me = await user('student2');
      const c = await open({ documents });
      const file = (await x.upload(me, files.PDF.ok)).file;
      const [made, cleaned] = await later(() => meanwhile(db, 'saveScholarshipApplication', () => true, { before: true, act: () => x.cleanup() }, () => draft('student2', c, withFile(file.id))));
      assert.deepEqual([made, cleaned], ['ok', 'ok']);
      assert.deepEqual(await danglingOf('student2'), []);

      const c2 = await open({ documents });
      const a = await draft('student2', c2);
      const other = (await x.upload(me, files.PDF.ok)).file;
      const edit = () => x.updateApplication(me, a.id, { version: a.version, ...withFile(other.id) });
      assert.deepEqual(await later(() => meanwhile(db, 'saveScholarshipApplication', () => true, { before: true, act: () => x.cleanup() }, edit)), ['ok', 'ok']);
      assert.deepEqual(await danglingOf('student2'), []);
    });

    await check('harden2 H5a-4: an application whose document is no longer stored is not sent', async () => {
      const me = await user('student3');
      const c = await open({ documents });
      const file = (await x.upload(me, files.PDF.ok)).file;
      const a = await draft('student3', c, withFile(file.id));
      const at = path.join(base, me.id, `${file.id.slice(3)}.pdf`);
      const bytes = fs.readFileSync(at);
      fs.rmSync(at);
      await refused(x.submit(me, a.id, { version: a.version }), 'documents_missing', 409);
      assert.equal((await db.getScholarshipApplication(a.id)).status, 'draft');
      fs.writeFileSync(at, bytes);
      assert.equal((await x.submit(me, a.id, { version: a.version })).application.status, 'submitted');
    });

    await check('harden2 H5a-8: a scholarship document is kept when the last old one is removed at the same moment', () => outlivesRemoval({
      part: ids.far, save: () => x.files.save(ids.far, files.PDF.ok), remove: (id) => x.files.remove(ids.far, id),
    }));
  } finally {
    w.sink.drop();
    w.cleanup();
  }
}

async function feeChecks({ check, root }) {
  const w = await require('./fees').feesWorld(root);
  const { x, ids, user } = w;
  try {
    await check('harden2 H4-2: payment slips sent at the same moment stay within the 10 unused files', async () => {
      const me = await user('student3');
      await holdsLimit({ limit: 10, folder: path.join(w.tmp, 'uploads', 'step9', 'fees', ids.student3), part: ids.student3, upload: () => x.uploadSlip(me, files.PDF.ok) });
    });
  } finally {
    w.cleanup();
  }
}

function cbor(v) {
  const head = (major, n) => (n < 24 ? Buffer.from([(major << 5) | n]) : n < 256 ? Buffer.from([(major << 5) | 24, n]) : Buffer.from([(major << 5) | 25, n >> 8, n & 255]));
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === 'string') return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)]);
  return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, y]) => [cbor(k), cbor(y)])]);
}

function newPasskey(challenge) {
  const jwk = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' });
  const id = crypto.randomBytes(32);
  const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]));
  const authData = Buffer.concat([crypto.createHash('sha256').update('localhost').digest(), Buffer.from([0x45]), Buffer.alloc(20), Buffer.from([0, id.length]), id, cose]);
  return {
    id: id.toString('base64url'),
    clientDataJSON: Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge, origin: 'http://localhost' })).toString('base64url'),
    attestationObject: cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]])).toString('base64url'),
    transports: ['internal'],
    label: 'Test device',
  };
}

async function passkeyChecks({ check, root }) {
  await check('harden2 H7a-3: passkeys added at the same moment stay within the 10 of one person', () => require('./pub1-links').withLinkWorld(root, async (w) => {
    const person = await w.person(['student'], { passwordHash: '' });
    const begin = async () => (await w.call('POST /api/passkeys/register/options', { user: person })).publicKey.challenge;
    const add = (challenge) => codeOf(w.call('POST /api/passkeys/register/verify', { user: person, body: newPasskey(challenge) }));
    for (let i = 0; i < 9; i += 1) assert.equal(await add(await begin()), 'ok');
    const starts = [await begin(), await begin(), await begin()];
    const answers = await lagging(w.db, 'listPasskeys', () => true, () => Promise.all(starts.map(add)));
    assert.equal((await w.db.listPasskeys(person.id)).length, 10, answers.join(' '));
    assert.deepEqual(answers.sort(), ['ok', 'too_many_passkeys', 'too_many_passkeys']);
  }));
}

async function webhookChecks({ check, root }) {
  const w = await require('./integrations').integrationsWorld(root);
  const { x, db, user } = w;
  try {
    await check('harden2 H7b-1: webhooks created at the same moment stay within the limit', async () => {
      const max = x.config().maxWebhooks;
      const me = await user('igA');
      const create = () => x.createHook(me, { name: 'Hook', url: `https://${require('./integrations').HOSTS.split(',')[0].trim()}/in`, events: ['case.decided'] }, { prove: w.prove });
      while (await db.countWebhooks({}) < max - 1) await create();
      const answers = await lagging(db, 'countWebhooks', () => true, () => Promise.all([1, 2, 3].map(() => codeOf(create()))));
      assert.equal(await db.countWebhooks({}), max, answers.join(' '));
      assert.deepEqual(answers.sort(), ['ok', 'too_many_webhooks', 'too_many_webhooks']);
    });
  } finally {
    w.cleanup();
  }
}

async function harden2FileChecks({ check, root }) {
  await issueChecks({ check, root });
  await assignmentChecks({ check, root });
  await activityChecks({ check, root });
  await recordChecks({ check, root });
  await scholarshipChecks({ check, root });
  await feeChecks({ check, root });
  await passkeyChecks({ check, root });
  await webhookChecks({ check, root });
}

module.exports = { harden2FileChecks };
