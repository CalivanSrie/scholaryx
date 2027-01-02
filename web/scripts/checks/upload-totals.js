// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const files = require('../lib/test-files');
const { t4World, adapters } = require('./class-lists');

const DAY = 24 * 3600e3;
const MB = 1024 * 1024;
const PLACES = ['transfer', 'integrity', 'thesis', 'assistance', 'absences', 'records', 'activities', 'scholarships', 'fees', 'issues', 'assignments', 'photo'];
const hex = () => crypto.randomBytes(16).toString('hex');
const codeOf = (p) => p.then(() => 'ok', (e) => e.code || e.message);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

function webp(width, height) {
  const picture = Buffer.from(files.WEBP.lossless);
  const at = picture.indexOf(Buffer.from([0x2f]), 20) + 1;
  picture.writeUInt32LE(((width - 1) | ((height - 1) << 14)) >>> 0, at);
  return picture;
}

async function placesWorld(root) {
  const w = await t4World(root, 'ut');
  const f = w.flows;
  const issues = require('../../server/lib/issues').forCtx(w.ctx);
  const assignments = require('../../server/lib/assignments').forCtx(w.ctx);
  const photos = [];
  const { createUploadQuota, turnFor } = require('../../server/lib/upload-quota');
  const send = {
    transfer: (me) => f.transfer.saveEvidence(me, files.PDF.ok),
    integrity: (me) => f.integrity.saveFile(me, files.PDF.ok),
    thesis: (me) => f.thesis.saveFile(me, files.PDF.ok),
    assistance: (me) => f.assistance.saveEvidence(me, files.PDF.ok),
    absences: (me) => f.absences.saveEvidence(me, files.PDF.ok),
    records: (me) => f.records.saveEvidence(me, files.PDF.ok),
    activities: (me) => f.activities.saveClaimFile(me, files.PDF.ok),
    scholarships: (me) => f.scholarships.upload(me, files.PDF.ok),
    fees: (me) => f.fees.uploadSlip(me, files.PDF.ok),
    issues: (me) => issues.upload(me, files.WEBP.lossy, 'a.webp'),
    assignments: (me) => assignments.upload(me, w.section.id, files.PDF.ok, 'a.pdf'),
    photo: (me) => turnFor(w.uploads, me, 10)(async () => {
      const folder = path.join(w.uploads.dir, me.studentId, 'record-photo');
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, `${hex()}.webp`), webp(600, 800));
      photos.push(me.id);
    }),
  };
  const limit = (env) => { w.uploads.quota = createUploadQuota({ db: w.db, uploads: w.uploads, env }); };
  return { ...w, send, limit, createUploadQuota };
}

function oldFile(folder, days, ext = 'pdf') {
  const id = hex();
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `${id}.${ext}`);
  fs.writeFileSync(file, 'old');
  const then = new Date(Date.now() - days * DAY);
  fs.utimesSync(file, then, then);
  return { id: `f_${id}`, file };
}

function age(folder, id, days) {
  const file = path.join(folder, `${id.slice(2)}.pdf`);
  const then = new Date(Date.now() - days * DAY);
  fs.utimesSync(file, then, then);
  return file;
}

async function placeChecks({ check, root }) {
  const w = await placesWorld(root);
  const { user, send, limit, uploads } = w;
  try {
    await check('upload totals: a file kept in any place a student can store files counts, by number and by size', async () => {
      const me = await user('student');
      limit({ SCX_UPLOAD_TOTAL_FILES: '100' });
      for (const [i, place] of PLACES.entries()) {
        assert.equal(await codeOf(send[place](me)), 'ok', place);
        assert.equal((await uploads.quota.usage(me)).files, i + 1, `${place} is counted`);
      }
      assert.ok((await uploads.quota.usage(me)).bytes > PLACES.length * 20, 'the sizes are added up');
    });

    await check('upload totals: with the total number reached, every one of those places answers 413 and keeps nothing', async () => {
      const me = await user('student');
      limit({ SCX_UPLOAD_TOTAL_FILES: String(PLACES.length) });
      for (const place of PLACES) assert.equal(await codeOf(send[place](me)), 'upload_total_full', place);
      assert.equal((await uploads.quota.usage(me)).files, PLACES.length);
      const other = await user('student2');
      assert.equal(await codeOf(send.transfer(other)), 'ok', 'another person is not held back');
      await assert.rejects(send.transfer(me), (e) => e.status === 413);
    });

    await check('upload totals: the total size stops the next file of any place too', async () => {
      const me = await user('student2');
      limit({ SCX_UPLOAD_TOTAL_MB: '5' });
      const folder = path.join(uploads.dir, me.studentId, 'thesis');
      fs.mkdirSync(folder, { recursive: true });
      const large = path.join(folder, `${hex()}.pdf`);
      fs.writeFileSync(large, '');
      fs.truncateSync(large, 5 * MB - 100);
      for (const place of PLACES) assert.equal(await codeOf(send[place](me)), 'upload_total_full', place);
      fs.rmSync(large);
      assert.equal(await codeOf(send.integrity(me)), 'ok');
    });

    await check('upload totals: files sent to different places at the same moment stay within the total', async () => {
      const me = await user('student3');
      limit({ SCX_UPLOAD_TOTAL_FILES: '3' });
      const places = ['transfer', 'integrity', 'thesis', 'assistance', 'absences', 'scholarships', 'fees', 'issues'];
      const answers = await Promise.all(places.map((p) => codeOf(send[p](me))));
      assert.equal(answers.filter((a) => a === 'ok').length, 3, answers.join(' '));
      assert.ok(answers.every((a) => a === 'ok' || a === 'upload_total_full'), answers.join(' '));
      assert.equal((await uploads.quota.usage(me)).files, 3);
    });

    await check('upload totals: the limits are high at first and can be set', () => {
      const plain = w.createUploadQuota({ db: w.db, uploads, env: {} });
      assert.deepEqual([plain.maxBytes, plain.maxFiles], [5120 * MB, 5000]);
      const wrong = w.createUploadQuota({ db: w.db, uploads, env: { SCX_UPLOAD_TOTAL_MB: 'x', SCX_UPLOAD_TOTAL_FILES: '-3' } });
      assert.deepEqual([wrong.maxBytes, wrong.maxFiles], [5120 * MB, 5000]);
      const set = w.createUploadQuota({ db: w.db, uploads, env: { SCX_UPLOAD_TOTAL_MB: '1', SCX_UPLOAD_TOTAL_FILES: '7' } });
      assert.deepEqual([set.maxBytes, set.maxFiles], [MB, 7]);
    });

    await check('upload totals: two server processes take turns through the database', async () => {
      const me = await user('student3');
      const waiting = [];
      let held = false;
      const db = new Proxy(w.db, {
        get: (target, name) => (name !== 'withUploadTurn' ? target[name] : async (id, fn) => {
          assert.equal(id, me.id);
          while (held) await new Promise((go) => { waiting.push(go); });
          held = true;
          try {
            return await fn();
          } finally {
            held = false;
            for (const go of waiting.splice(0)) go();
          }
        }),
      });
      const kept = [];
      const one = () => w.createUploadQuota({ db, uploads: {}, env: { SCX_UPLOAD_TOTAL_FILES: '2' } });
      const put = (quota) => quota.take(me, 1, async () => { await sleep(5); kept.push(1); }, { usageOf: async () => { const n = kept.length; await sleep(5); return { files: n, bytes: 0 }; } });
      const [a, b] = [one(), one()];
      const answers = await Promise.all([a, b, a, b, a, b].map((q) => codeOf(put(q))));
      assert.equal(kept.length, 2, answers.join(' '));
    });
  } finally {
    w.close();
  }
}

async function unusedChecks({ check, root }) {
  const w = await t4World(root, 'uu');
  const { db, user, ids, flows, prove, uploads } = w;
  const folder = (me, area) => path.join(uploads.dir, me.studentId, area);
  const from = { code: 'X1', name: 'Old X1', credits: 3, letter: 'B', term: '1/2023' };
  const draft = (version, evidenceIds) => ({ version, institution: { name: 'Old University', country: 'TH' }, items: [{ from, to: 'TC101' }], evidenceIds });
  const rule = require('../../server/lib/retention/kinds').get('unusedFiles');
  const older = (days = 30) => new Date(Date.now() - days * DAY).toISOString();
  const clean = async (limit = 1000) => ({ removed: await rule.purge({ db, before: older(), limit, ctx: w.ctx }) });
  const counted = () => rule.count({ db, before: older(), ctx: w.ctx });
  try {
    await check('upload totals: nothing that is unused is deleted until an administrator turns the rule on; then the daily run deletes what is older than the days of the rule', async () => {
      const me = await user('student3');
      const old = oldFile(folder(me, 'transfer-evidence'), 400).file;
      const young = oldFile(folder(me, 'thesis'), 29).file;
      const x = require('../../server/lib/retention').forCtx({ ...w.ctx, siteMode: 'real' });
      const noon = Date.parse(`${new Date().toISOString().slice(0, 10)}T05:00:00Z`) + DAY;
      Object.assign(x, { clock: () => noon, modeNow: () => 'real' });
      assert.deepEqual([rule.defaultDays, (await x.ruleOf(rule)).status], [30, 'off']);
      assert.deepEqual(await x.runPurge(), { kinds: {} });
      for (const status of ['off', 'proposed', 'held']) {
        await db.saveRetentionRule({ ...(await x.ruleOf(rule)), status }, { expectedVersion: (await x.ruleOf(rule)).version });
        assert.deepEqual(await x.runPurge(), { kinds: {} }, status);
      }
      assert.deepEqual([old, young].map((f) => fs.existsSync(f)), [true, true]);
      assert.equal(await x.dryCount(rule, 30), 1);
      await db.saveRetentionRule({ ...(await x.ruleOf(rule)), status: 'active', effectiveOn: null }, { expectedVersion: (await x.ruleOf(rule)).version });
      assert.deepEqual(await x.runPurge(), { kinds: { unusedFiles: { removed: 1, ok: true } } });
      assert.deepEqual([old, young].map((f) => fs.existsSync(f)), [false, true]);
      fs.rmSync(young);
    });

    await check('upload totals: when a student number goes to somebody else, the files that the requests, cases and theses of the earlier person name stay', async () => {
      const before = await user('student3');
      const number = before.studentId;
      const teacher = await user('teacher');
      const sent = await flows.transfer.saveEvidence(before, files.PDF.ok);
      const reported = await flows.integrity.saveFile(before, files.PDF.ok);
      const written = await flows.thesis.saveFile(before, files.PDF.ok);
      await db.saveTransferRequest({ id: `tr_${crypto.randomBytes(9).toString('base64url')}`, userId: before.id, status: 'withdrawn', items: [], evidenceIds: [sent.id], institution: {}, source: 'student', createdBy: before.id }, { expectedVersion: 0 });
      await db.saveIntegrityCase({ id: `ic_${crypto.randomBytes(9).toString('base64url')}`, studentId: before.id, reportedBy: teacher.id, status: 'withdrawn', kind: 'other', evidence: [], statementFiles: [{ id: reported.id }], reportedAt: older() }, { expectedVersion: 0 });
      const t = await db.saveThesis({ id: `th_${crypto.randomBytes(9).toString('base64url')}`, userId: before.id, unitId: null, status: 'withdrawn', advisors: [], committee: [], caseIds: [] }, { expectedVersion: 0 });
      await db.createThesisSubmission({ id: `ts_${crypto.randomBytes(9).toString('base64url')}`, thesisId: t.id, fileId: written.id, round: 1, status: 'pending', caseId: 'wf_old' });
      const kept = [['transfer-evidence', sent], ['integrity-files', reported], ['thesis', written]].map(([area, f]) => age(folder(before, area), f.id, 400));
      const other = await user('student2');
      const others = other.studentId;
      await db.updateUser(before.id, { studentId: `${number}old` });
      await db.updateUser(other.id, { studentId: number });
      const gone = oldFile(path.join(uploads.dir, number, 'thesis'), 400).file;
      try {
        assert.equal(await counted(), 1);
        assert.deepEqual(await clean(), { removed: 1 });
        assert.deepEqual([...kept, gone].map((f) => fs.existsSync(f)), [true, true, true, false]);
      } finally {
        await db.updateUser(other.id, { studentId: others });
        await db.updateUser(before.id, { studentId: number });
        for (const f of kept) fs.rmSync(f);
      }
    });

    await check('upload totals: a file named by a row that appears between the search and the removal stays, and so do the files when the rows cannot be read again', async () => {
      const me = await user('student3');
      const area = folder(me, 'transfer-evidence');
      const real = db.listTransferRequests;
      const late = oldFile(area, 60);
      const gone = oldFile(area, 60);
      let calls = 0;
      db.listTransferRequests = async (filter) => {
        calls += 1;
        const out = await real.call(db, filter);
        return calls > 1 ? [...out, { evidenceIds: [late.id] }] : out;
      };
      try {
        assert.deepEqual(await clean(), { removed: 1 });
        assert.deepEqual([late.file, gone.file].map((f) => fs.existsSync(f)), [true, false]);
        calls = 0;
        db.listTransferRequests = async (filter) => {
          calls += 1;
          if (calls > 1) throw new Error('the database went away');
          return real.call(db, filter);
        };
        await assert.rejects(clean(), /went away/);
        assert.ok(fs.existsSync(late.file) && !fs.existsSync(`${late.file}.unused`));
      } finally {
        db.listTransferRequests = real;
        fs.rmSync(late.file, { force: true });
      }
    });

    await check('upload totals: no more files than asked are deleted in one step', async () => {
      const area = folder(await user('student3'), 'thesis');
      const made = [0, 1, 2].map(() => oldFile(area, 60).file);
      assert.deepEqual(await clean(2), { removed: 2 });
      assert.equal(made.filter((f) => fs.existsSync(f)).length, 1);
      assert.deepEqual(await clean(2), { removed: 1 });
    });

    await check('upload totals: evidence for credit transfer that nothing refers to is deleted after the days of the rule; what a request names, newer files and files of unknown accounts stay', async () => {
      const me = await user('student');
      const area = folder(me, 'transfer-evidence');
      const used = await flows.transfer.saveEvidence(me, files.PDF.ok);
      await flows.transfer.saveDraft(me, draft(0, [used.id]));
      const usedFile = age(area, used.id, 90);
      const gone = oldFile(area, 31);
      const young = oldFile(area, 29);
      const stranger = oldFile(path.join(uploads.dir, 'nobody-here', 'transfer-evidence'), 400);
      const elsewhere = oldFile(folder(me, 'record-evidence'), 400);
      assert.deepEqual(await clean(), { removed: 1 });
      assert.deepEqual([usedFile, gone.file, young.file, stranger.file, elsewhere.file].map((f) => fs.existsSync(f)), [true, false, true, true, true]);
      assert.ok(await db.getTransferRequest((await flows.transfer.me(me)).draft.id));
      assert.deepEqual(await clean(), { removed: 0 });
    });

    await check('upload totals: a file that is attached while old files are being deleted is kept, or the request is refused; never a request without its file', async () => {
      const me = await user('student');
      const area = folder(me, 'transfer-evidence');
      const real = db.listTransferRequests;
      for (const turn of [0, 1, 2]) {
        const file = await flows.transfer.saveEvidence(me, files.PDF.ok);
        const full = age(area, file.id, 60);
        const version = (await flows.transfer.me(me)).draft.version;
        let calls = 0;
        let sent = null;
        db.listTransferRequests = async (filter) => {
          const out = await real.call(db, filter);
          if (filter && filter.limit === 1000 && calls === turn) {
            calls += 1;
            sent = codeOf(flows.transfer.saveDraft(me, draft(version, [file.id])));
            await sent;
          } else if (filter && filter.limit === 1000) calls += 1;
          return out;
        };
        await clean();
        db.listTransferRequests = real;
        const answer = sent ? await sent : 'not reached';
        const named = (await flows.transfer.me(me)).draft.evidenceIds.includes(file.id);
        assert.equal(named, answer === 'ok');
        if (named) assert.ok(fs.existsSync(full), `turn ${turn}: the file of the request is there`);
      }
      assert.equal(fs.readdirSync(area).filter((n) => n.endsWith('.unused')).length, 0);
    });

    await check('upload totals: a file set aside when the server stopped in the middle can still be read, and the next run puts it back first', async () => {
      const me = await user('student');
      const area = folder(me, 'transfer-evidence');
      const file = await flows.transfer.saveEvidence(me, files.PDF.ok);
      await flows.transfer.saveDraft(me, draft((await flows.transfer.me(me)).draft.version, [file.id]));
      const full = age(area, file.id, 60);
      fs.renameSync(full, `${full}.unused`);
      assert.deepEqual((await flows.transfer.kept.files.read(me.studentId, file.id)).buffer, files.PDF.ok);
      assert.equal(await counted(), 0);
      assert.ok(fs.existsSync(`${full}.unused`), 'counting moves nothing');
      await clean();
      assert.ok(fs.existsSync(full));
      assert.ok(!fs.existsSync(`${full}.unused`));
    });

    await check('upload totals: files of an integrity case stay whether the teacher or the student sent them; the others are deleted', async () => {
      const teacher = await user('teacher');
      const student = await user('student');
      const sent = await flows.integrity.saveFile(teacher, files.PDF.ok);
      const report = await flows.integrity.report(teacher, { studentId: student.id, sectionId: w.section.id, kind: 'plagiarism', description: 'Copied', evidenceIds: [sent.id] }, { prove });
      const [k] = await db.listIntegrityCases({ studentId: ids.student, limit: 1 });
      assert.ok(report && k);
      const answer = await flows.integrity.saveFile(student, files.PDF.ok);
      await flows.integrity.statement(student, k.id, { statement: 'I did not', evidenceIds: [answer.id] });
      const kept = [age(folder(teacher, 'integrity-files'), sent.id, 90), age(folder(student, 'integrity-files'), answer.id, 90)];
      const gone = [oldFile(folder(teacher, 'integrity-files'), 31).file, oldFile(folder(student, 'integrity-files'), 31).file];
      assert.deepEqual(await clean(), { removed: 2 });
      assert.deepEqual([...kept, ...gone].map((f) => fs.existsSync(f)), [true, true, false, false]);
    });

    await check('upload totals: every thesis file that was ever sent in stays, also of an earlier round; the others are deleted', async () => {
      const me = await user('student2');
      const t = await db.saveThesis({ id: `th_${crypto.randomBytes(9).toString('base64url')}`, userId: me.id, unitId: null, status: 'defended', advisors: [], committee: [], caseIds: [] }, { expectedVersion: 0 });
      const area = folder(me, 'thesis');
      const names = [];
      for (const round of [1, 2]) {
        const f = await flows.thesis.saveFile(me, files.PDF.ok);
        const s = await db.createThesisSubmission({ id: `ts_${crypto.randomBytes(9).toString('base64url')}`, thesisId: t.id, fileId: f.id, round, status: 'pending', caseId: `wf_${round}` });
        await db.updateThesisSubmission(s.id, { status: 'returned', decidedAt: new Date().toISOString() }, { from: 'pending' });
        names.push(age(area, f.id, 400));
      }
      const gone = oldFile(area, 31).file;
      assert.deepEqual(await clean(), { removed: 1 });
      assert.deepEqual([...names, gone].map((f) => fs.existsSync(f)), [true, true, false]);
    });
  } finally {
    w.close();
  }
}

async function turnChecks({ check, root }) {
  const uploadsPostgres = require('../../server/db/adapters/uploads-postgres');
  const fakePool = ({ fail = null } = {}) => {
    const log = [];
    let open = 0;
    let most = 0;
    return {
      log,
      most: () => most,
      open: () => open,
      connect: async () => {
        open += 1;
        most = Math.max(most, open);
        return {
          query: async (sql) => {
            log.push(sql.split(' ')[0] === 'SELECT' ? 'lock' : sql.split(' ')[0]);
            if (fail && sql.includes('advisory')) throw fail;
            return { rows: [] };
          },
          release: (err) => { open -= 1; log.push(err ? 'destroyed' : 'released'); },
        };
      },
    };
  };

  await check('upload totals: the turn in PostgreSQL holds a lock in a transaction while the file is saved, ends it on every way out and never uses more than half of the connections', async () => {
    const pool = fakePool();
    const { withUploadTurn } = uploadsPostgres({ pool, poolSize: 10 });
    assert.equal(await withUploadTurn('u1', async () => { pool.log.push('work'); return 7; }), 7);
    assert.deepEqual(pool.log, ['BEGIN', 'SET', 'lock', 'work', 'ROLLBACK', 'released']);
    await assert.rejects(withUploadTurn('u1', async () => { throw new Error('disk full'); }), /disk full/);
    assert.equal(pool.open(), 0);
    await Promise.all(Array.from({ length: 40 }, () => withUploadTurn('u1', () => sleep(2))));
    assert.equal(pool.most(), 5);
    const slow = fakePool({ fail: Object.assign(new Error('lock timeout'), { code: '55P03' }) });
    await assert.rejects(uploadsPostgres({ pool: slow, poolSize: 10 }).withUploadTurn('u1', async () => {}), (e) => e.status === 503 && e.code === 'try_again');
    assert.equal(slow.open(), 0);
    const single = fakePool();
    assert.equal(await uploadsPostgres({ pool: single, poolSize: 1 }).withUploadTurn('u1', async () => 1), 1);
    assert.equal(single.most(), 0, 'one connection alone would wait for itself');
  });

  const { createUploadQuota } = require('../../server/lib/upload-quota');
  for (const { name, db, cleanup } of await adapters(root)) {
    try {
      await check(`upload totals (${name}): separate counters over one database never pass the total`, async () => {
        const id = `ut${crypto.randomBytes(4).toString('hex')}`;
        const kept = [];
        const quotas = name === 'postgres' ? [0, 1, 2].map(() => createUploadQuota({ db, uploads: {}, env: { SCX_UPLOAD_TOTAL_FILES: '4' } })) : [createUploadQuota({ db, uploads: {}, env: { SCX_UPLOAD_TOTAL_FILES: '4' } })];
        const usageOf = async () => { const files_ = kept.length; await sleep(3); return { files: files_, bytes: 0 }; };
        const answers = await Promise.all(Array.from({ length: 12 }, (_, i) => codeOf(quotas[i % quotas.length].take({ id }, 1, async () => { await sleep(3); kept.push(i); }, { usageOf }))));
        assert.equal(kept.length, 4, answers.join(' '));
        assert.equal(answers.filter((a) => a === 'upload_total_full').length, 8);
      });
    } finally {
      await cleanup();
    }
  }
}

async function serverChecks({ check, root }) {
  const { startServer, send } = require('./fuzz-server');
  const { testPort } = require('../lib/ports');
  const s = await startServer({ root, port: await testPort(), env: { SCX_UPLOAD_TOTAL_FILES: '1' } });
  try {
    await check('upload totals: the running server keeps to the total across two places', async () => {
      const { SAMPLE_SEED } = require('../lib/fixtures');
      const seed = JSON.parse(fs.readFileSync(SAMPLE_SEED, 'utf8'));
      const person = seed.users.find((u) => (u.role || 'student') === 'student' && u.active !== false && !u.mustChangePassword);
      const headers = { Origin: `http://127.0.0.1:${s.port}` };
      const inside = await send(s.port, { method: 'POST', path: '/api/auth/login', headers: { ...headers, 'Content-Type': 'application/json' }, body: { identifier: person.studentId, password: person.password } });
      assert.equal(inside.status, 200, inside.text);
      const cookie = (inside.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
      const put = (where) => send(s.port, { method: 'POST', path: where, headers: { ...headers, Cookie: cookie, 'Content-Type': 'application/octet-stream', 'X-File-Name': 'a.pdf', 'X-Scholaryx-Upload': '1' }, body: files.PDF.ok, timeout: 30000 });
      const first = await put('/api/transfer/me/evidence');
      assert.ok(first.status < 300, first.text);
      const second = await put('/api/integrity/files');
      assert.equal(second.status, 413, second.text);
      assert.equal(second.data.error.code || second.data.error, 'upload_total_full');
    });
  } finally {
    await s.stop();
  }
}

async function uploadTotalChecks({ check, root }) {
  await serverChecks({ check, root });
  await placeChecks({ check, root });
  await unusedChecks({ check, root });
  await turnChecks({ check, root });
}

module.exports = { uploadTotalChecks };
