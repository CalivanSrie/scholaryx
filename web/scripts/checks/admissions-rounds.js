'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { startAdmissionsServer, newKey } = require('./admissions-fixture');

const PEOPLE = {
  s1: ['staff-001', 'scholaryx-staff'],
  s2: ['staff-002', 'scholaryx-staff2'],
  t1: ['teacher-001', 'scholaryx-teacher'],
  t2: ['teacher-002', 'scholaryx-teacher2'],
  student: ['64000001', 'scholaryx-demo'],
  admin: ['admin', 'scholaryx-admin'],
};
const HOUR = 3600e3;
const at = (ms) => new Date(Date.now() + ms).toISOString();
const idem = () => crypto.randomUUID();
const csvOf = (rows) => Buffer.from(`﻿${rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n')}\r\n`, 'utf8');

function client(base) {
  const jars = new Map();
  async function call(as, method, url, { body, file = null, name = 'list.csv' } = {}) {
    const jar = jars.get(as) || '';
    const res = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: {
        Origin: base,
        ...(file ? { 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': encodeURIComponent(name) } : body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(jar ? { Cookie: jar } : {}),
      },
      body: file || (body !== undefined ? JSON.stringify(body) : undefined),
    });
    for (const line of res.headers.getSetCookie()) if (line.startsWith('scx_sid=')) jars.set(as, line.split(';')[0]);
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : await res.text();
    return { status: res.status, data };
  }
  async function signIn(...names) {
    for (const as of names) {
      jars.delete(as);
      const [identifier, password] = PEOPLE[as];
      const r = await call(as, 'POST', '/api/auth/login', { body: { identifier, password } });
      assert.equal(r.status, 200, `${as}: ${JSON.stringify(r.data)}`);
    }
  }
  return { call, signIn };
}

function roundBody(unitId, extra = {}) {
  return {
    code: `R${crypto.randomBytes(3).toString('hex').toUpperCase()}`, unitId, name: { en: 'Quota round', th: 'รอบโควตา' }, kind: 'quota',
    opensAt: at(-HOUR), closesAt: at(48 * HOUR), announceAt: at(72 * HOUR), confirmBy: at(120 * HOUR),
    scoreItems: [{ key: 'portfolio', name: { en: 'Portfolio', th: 'แฟ้มสะสมผลงาน' }, max: 100, weight: 1 }],
    privacyNotice: { en: 'We use your details only to decide on your application.', th: 'ใช้ข้อมูลเพื่อพิจารณาใบสมัครเท่านั้น' },
    documents: [{ key: 'transcript', name: { en: 'Transcript', th: 'ใบแสดงผลการเรียน' }, required: true }],
    idemKey: idem(),
    ...extra,
  };
}

async function admissionsRoundsUnitChecks({ check }) {
  const S = require('../../server/lib/admissions/settings');
  const { lockProblem, closeDue } = require('../../server/lib/admissions/rounds');

  await check('admissions rounds: settings keep their ranges, defaults and a student ID format with exactly one running number', async () => {
    assert.deepEqual(S.readSettings({}), { maxChoices: 1, codeMinutes: 10, confirmDays: 7, retentionDays: 365, publicListing: true, studentIdFormat: '{YY}{faculty:2}{seq:4}' });
    assert.deepEqual(S.getSettings({ get: () => ({}) }), S.DEFAULTS);
    assert.deepEqual(S.getSettings({ get: () => ({ admissions: { maxChoices: 99 } }) }), S.DEFAULTS, 'a broken saved value falls back to the defaults');
    const older = { maxChoices: 4, codeMinutes: 30, confirmDays: 3, retentionDays: 400, publicListing: false, studentIdFormat: 'S{YYYY}-{seq:6}' };
    assert.deepEqual(S.getSettings({ get: () => ({ admissions: older }) }), { ...older, codeMinutes: 10 }, 'a longer time saved by an older version becomes 10 minutes and nothing else changes');
    const ok = S.readSettings({ maxChoices: 5, codeMinutes: 10, confirmDays: 1, retentionDays: 1825, publicListing: false, studentIdFormat: 'S{YYYY}-{seq:6}' });
    assert.equal(ok.maxChoices, 5);
    const bad = (given) => {
      try {
        S.readSettings(given);
      } catch (err) {
        return err.fields;
      }
      return null;
    };
    assert.deepEqual(bad({ maxChoices: 6 }), { maxChoices: 'invalid' });
    for (const codeMinutes of [4, 11]) assert.deepEqual(bad({ codeMinutes }), { codeMinutes: 'invalid' });
    assert.deepEqual(bad({ confirmDays: 31 }), { confirmDays: 'invalid' });
    assert.deepEqual(bad({ retentionDays: 89 }), { retentionDays: 'invalid' });
    assert.deepEqual(bad({ publicListing: 'yes' }), { publicListing: 'invalid' });
    assert.deepEqual(bad({ extra: 1 }), { extra: 'unknown_setting' });
    for (const f of ['{YY}{faculty:2}', '{seq:4}{seq:4}', '{YY} {seq:4}', '{seq:9}', '<b>{seq:4}', 'x'.repeat(41)]) assert.deepEqual(bad({ studentIdFormat: f }), { studentIdFormat: 'invalid' }, f);
  });

  await check('admissions rounds: once an application is sent, programmes, seats, documents, score items, the notice and past dates are locked; closing may move later', async () => {
    const now = Date.now();
    const cur = {
      status: 'open', code: 'R1', kind: 'quota', scoreItems: [{ key: 'a' }], privacyNotice: { en: 'x', th: '' },
      opensAt: new Date(now - HOUR).toISOString(), closesAt: new Date(now + HOUR).toISOString(), announceAt: new Date(now + 2 * HOUR).toISOString(), confirmBy: new Date(now + 3 * HOUR).toISOString(),
      programmes: [{ id: 'p1', seats: 10 }], documents: [{ key: 'd' }],
    };
    assert.equal(lockProblem(cur, { programmes: [{ id: 'p1', seats: 11 }] }, now), 'programmes');
    assert.equal(lockProblem(cur, { documents: [] }, now), 'documents');
    assert.equal(lockProblem(cur, { scoreItems: [] }, now), 'scoreItems');
    assert.equal(lockProblem(cur, { privacyNotice: { en: 'y', th: '' } }, now), 'privacyNotice');
    assert.equal(lockProblem(cur, { opensAt: new Date(now - 2 * HOUR).toISOString() }, now), 'opensAt', 'a date already past stays');
    assert.equal(lockProblem(cur, { closesAt: new Date(now + HOUR / 2).toISOString() }, now), 'closesAt', 'closing cannot come earlier');
    assert.equal(lockProblem(cur, { closesAt: new Date(now + 5 * HOUR).toISOString() }, now), '', 'closing may move later');
    assert.equal(lockProblem(cur, { announceAt: new Date(now + 4 * HOUR).toISOString() }, now), '', 'a future date may move to another future time');
    assert.equal(lockProblem(cur, { announceAt: new Date(now - 4 * HOUR).toISOString() }, now), 'announceAt', 'but never into the past');
    assert.equal(lockProblem(cur, { name: { en: 'New' } }, now), '');
    assert.equal(lockProblem({ ...cur, status: 'done' }, { name: { en: 'New' } }, now), 'done');
  });

  await check('admissions rounds: the close job closes open rounds at their closing time and finishes announced ones after the confirmation date, once', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-admrounds-'));
    try {
      const { ConflictError } = require('../../server/db');
      const adb = await require('../../server/db/admissions/admissions-json')({ file: path.join(tmp, 'a.json') }, { ConflictError });
      const make = (code, status, extra) => adb.saveRound({ code, status, unitId: 'ou_x', ...extra });
      const due = await make('C1', 'open', { opensAt: at(-2 * HOUR), closesAt: at(-60e3) });
      const later = await make('C2', 'open', { opensAt: at(-2 * HOUR), closesAt: at(HOUR) });
      const ended = await make('C3', 'announced', { closesAt: at(-9 * HOUR), confirmBy: at(-60e3) });
      const waiting = await make('C4', 'announced', { closesAt: at(-9 * HOUR), confirmBy: at(HOUR) });
      const draft = await make('C5', 'draft', { closesAt: at(-HOUR) });
      assert.deepEqual(await closeDue(adb), { closed: 1, done: 1 });
      const status = async (r) => (await adb.getRound(r.id)).status;
      assert.deepEqual([await status(due), await status(later), await status(ended), await status(waiting), await status(draft)], ['closed', 'open', 'done', 'announced', 'draft']);
      assert.deepEqual(await closeDue(adb), { closed: 0, done: 0 }, 'a second run changes nothing');
      const log = await adb.listAdmissionsAudit({ roundId: due.id });
      assert.deepEqual(log.map((e) => [e.action, e.by, e.detail.code]), [['round.closed', 'system', 'C1']]);
      await adb.close();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await check('admissions rounds (json): the programme list of a round is replaced in one step, keeps ids, and keeps any programme an application chose', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-admrounds-'));
    try {
      const { ConflictError } = require('../../server/db');
      const file = path.join(tmp, 'a.json');
      let adb = await require('../../server/db/admissions/admissions-json')({ file }, { ConflictError });
      await replaceSemantics(adb);
      await adb.close();
      adb = await require('../../server/db/admissions/admissions-json')({ file }, { ConflictError });
      const [r] = await adb.listRounds({ code: 'P1' });
      assert.equal(r.privacyNotice.en, 'Notice', 'the notice is read back after a restart');
      await adb.close();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

async function replaceSemantics(adb) {
  const conflict = async (promise, field) => {
    await assert.rejects(promise, (e) => e.code === 'SCX_CONFLICT' && e.field === field, field);
  };
  const r = await adb.saveRound({ code: 'P1', unitId: 'ou_x', privacyNotice: { en: 'Notice', th: 'ประกาศ' } });
  assert.deepEqual(r.privacyNotice, { en: 'Notice', th: 'ประกาศ' });
  const longer = await adb.saveRound({ ...r, privacyNotice: { en: 'n'.repeat(25000), th: '' } }, { expectedVersion: r.version });
  assert.equal(longer.privacyNotice.en.length, 20000, 'the notice is cut at 20,000 characters');
  const saved = await adb.saveRound({ ...longer, privacyNotice: { en: 'Notice', th: 'ประกาศ' }, name: { en: 'x', th: '' } }, { expectedVersion: longer.version });
  assert.equal(saved.privacyNotice.en, 'Notice');
  const first = await adb.replaceProgrammes(r.id, [{ curriculumId: 'cur_a', seats: 10 }, { curriculumId: 'cur_b', seats: 5, waitlist: 2 }]);
  assert.deepEqual(first.map((p) => [p.curriculumId, p.seats, p.sort, p.version]), [['cur_a', 10, 0, 1], ['cur_b', 5, 1, 1]]);
  const second = await adb.replaceProgrammes(r.id, [{ id: first[1].id, curriculumId: 'cur_b', seats: 6 }, { curriculumId: 'cur_c', seats: 1 }]);
  assert.equal(second[0].id, first[1].id, 'a kept programme keeps its id');
  assert.deepEqual(second.map((p) => [p.curriculumId, p.seats, p.sort]), [['cur_b', 6, 0], ['cur_c', 1, 1]]);
  assert.equal(second[0].version, 2);
  assert.deepEqual((await adb.listProgrammes(r.id)).map((p) => p.id), second.map((p) => p.id), 'the removed programme is gone');
  await conflict(adb.replaceProgrammes(r.id, [{ id: first[0].id, curriculumId: 'cur_a' }]), 'programme');
  const other = await adb.saveRound({ code: 'P2', unitId: 'ou_x' });
  const [theirs] = await adb.replaceProgrammes(other.id, [{ curriculumId: 'cur_z', seats: 1 }]);
  await conflict(adb.replaceProgrammes(r.id, [{ id: theirs.id, curriculumId: 'cur_z' }]), 'programme');
  await conflict(adb.replaceProgrammes('ar_00000000-0000-0000-0000-000000000000', []), 'round');
  const who = await adb.saveApplicant({ emailHash: 'h1' });
  await adb.saveApplication({ roundId: r.id, applicantId: who.id, programmeIds: [second[1].id] });
  await conflict(adb.replaceProgrammes(r.id, [{ id: second[0].id, curriculumId: 'cur_b', seats: 6 }]), 'programme_used');
  assert.equal((await adb.listProgrammes(r.id)).length, 2, 'a refused replacement changes nothing');
  const kept = await adb.replaceProgrammes(r.id, [{ id: second[1].id, curriculumId: 'cur_c', seats: 3 }, { id: second[0].id, curriculumId: 'cur_b', seats: 6 }]);
  assert.deepEqual(kept.map((p) => [p.id, p.sort]), [[second[1].id, 0], [second[0].id, 1]], 'order follows the list');
}

async function admissionsRoundsPostgresChecks({ check }) {
  const url = process.env.SCX_ADMISSIONS_DB_TEST_URL;
  if (!url) return;
  await check('admissions rounds (postgres): the programme list is replaced in one transaction with the same rules as json, and the notice is stored', async () => {
    const pg = require('pg');
    const ssl = process.env.SCX_DB_SSL === 'off' ? false : undefined;
    const client = new pg.Client({ connectionString: url, ssl });
    await client.connect();
    await client.query('DROP TABLE IF EXISTS adm_audit, adm_results, adm_scores, adm_files, adm_codes, adm_applications, adm_counters, adm_applicants, adm_documents, adm_programmes, adm_rounds CASCADE');
    await client.end();
    const { ConflictError } = require('../../server/db');
    const adb = await require('../../server/db/admissions/admissions-postgres')({ url, ssl: false }, { ConflictError });
    try {
      await replaceSemantics(adb);
      const [r] = await adb.listRounds({ code: 'P1' });
      assert.equal(r.privacyNotice.th, 'ประกาศ');
    } finally {
      await adb.close();
    }
  });
}

async function startWith(root, dir, key, settings = {}) {
  return startAdmissionsServer(root, {
    key,
    settings,
    env: { SCX_JSON_FILE: path.join(dir, 'db.json'), SCX_ADMISSIONS_JSON_FILE: path.join(dir, 'admissions.json'), SCX_UPLOAD_DIR: path.join(dir, 'uploads') },
  });
}

function addCurricula(dir, units) {
  const file = path.join(dir, 'db.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const cur = (id, code, unitId, active = true) => ({
    id, code, unitId, name: { en: code, th: code }, degree: { en: '', th: '' }, year: 2569, totalCredits: 120, categories: [], courses: [], active,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  });
  data.academics = data.academics || {};
  data.academics.curricula = [...(data.academics.curricula || []),
    cur('cur_eng1', 'ENG-2569', units.eng), cur('cur_engoff', 'ENG-OLD', units.eng, false), cur('cur_bus1', 'BUS-2569', units.bus), cur('cur_all1', 'GEN-2569', null)];
  fs.writeFileSync(file, JSON.stringify(data));
}

async function admissionsRoundsHttpChecks({ check, root }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-admrounds-http-'));
  const key = newKey();
  const units = {};
  let s = null;
  let c = null;
  const boot = async () => {
    if (s) await s.stop();
    s = await startWith(root, dir, key);
    c = client(s.base);
    await c.signIn('s1', 's2', 't1', 't2', 'student', 'admin');
  };
  try {
    s = await startWith(root, dir, key);
    c = client(s.base);
    await c.signIn('s1');
    const list = (await c.call('s1', 'GET', '/api/admissions/rounds')).data;
    units.root = list.units.find((u) => u.kind === 'university').id;
    units.eng = list.units.find((u) => u.name.th === 'คณะวิศวกรรมศาสตร์').id;
    units.bus = list.units.find((u) => u.name.th === 'คณะบริหารธุรกิจ').id;
    await s.stop();
    s = null;
    addCurricula(dir, units);
    await boot();

    await check('admissions rounds (server): no admissions right gives 403, another unit gives 404, and admins hold no admissions right', async () => {
      for (const as of ['student', 'admin', 't1']) {
        const listed = await c.call(as, 'GET', '/api/admissions/rounds');
        if (as === 't1') assert.ok(listed.status === 200 && listed.data.committee === true && listed.data.units === undefined, 'a reviewer lists only the rounds of their committees');
        else assert.equal(listed.status, 403, as);
        assert.equal((await c.call(as, 'POST', '/api/admissions/rounds', { body: roundBody(units.eng) })).status, 403, as);
        assert.equal((await c.call(as, 'GET', '/api/admissions/settings')).status, 403, as);
      }
      assert.equal((await c.call('s2', 'GET', '/api/admissions/settings')).status, 403, 'settings belong to the root unit');
      const theirs = await c.call('s1', 'POST', '/api/admissions/rounds', { body: roundBody(units.bus) });
      assert.equal(theirs.status, 201, JSON.stringify(theirs.data));
      const id = theirs.data.round.id;
      assert.equal((await c.call('s2', 'GET', `/api/admissions/rounds/${id}`)).status, 404);
      assert.equal((await c.call('s2', 'POST', `/api/admissions/rounds/${id}`, { body: { version: 1, name: { en: 'x', th: 'x' } } })).status, 404);
      assert.equal((await c.call('s2', 'POST', `/api/admissions/rounds/${id}/publish`, { body: { version: 1 } })).status, 404);
      assert.equal((await c.call('s2', 'POST', '/api/admissions/rounds', { body: roundBody(units.bus) })).status, 404, 'creating in another unit');
      assert.equal((await c.call('s2', 'GET', `/api/admissions/rounds?unitId=${units.bus}`)).status, 404);
      assert.equal((await c.call('s2', 'GET', `/api/admissions/reviewers?unitId=${units.bus}`)).status, 404);
      assert.equal((await c.call('s2', 'GET', `/api/admissions/options?unitId=${units.bus}`)).status, 404);
      assert.ok(!(await c.call('s2', 'GET', '/api/admissions/rounds')).data.items.some((r) => r.id === id), 'not listed outside the scope');
      assert.ok((await c.call('s1', 'GET', '/api/admissions/rounds')).data.items.some((r) => r.id === id));
      assert.equal((await c.call('s1', 'GET', '/api/admissions/rounds/ar_nope')).status, 404, 'an id of the wrong shape');
      const me = (await c.call('admin', 'GET', '/api/me')).data;
      assert.equal(me.admissions.office, false);
      assert.ok(!me.permissions.some((p) => p.startsWith('admissions.')), 'the admin role holds no admissions right');
      assert.equal((await c.call('t1', 'GET', '/api/me')).data.admissions.office, true, 'a reviewer finds the office');
      assert.equal((await c.call('student', 'GET', '/api/me')).data.admissions.office, false);
    });

    await check('admissions rounds (server): settings at the root ask for the password, are checked and are written to the history', async () => {
      const got = await c.call('s1', 'GET', '/api/admissions/settings');
      assert.equal(got.status, 200);
      assert.equal(got.data.settings.maxChoices, 1);
      assert.equal((await c.call('s1', 'POST', '/api/admissions/settings', { body: { maxChoices: 3 } })).data.error, 'proof_needed');
      const bad = await c.call('s1', 'POST', '/api/admissions/settings', { body: { maxChoices: 9, studentIdFormat: '{YY}', password: PEOPLE.s1[1] } });
      assert.equal(bad.status, 400);
      assert.deepEqual(bad.data.fields, { maxChoices: 'invalid', studentIdFormat: 'invalid' });
      const ok = await c.call('s1', 'POST', '/api/admissions/settings', { body: { maxChoices: 3, retentionDays: 400, password: PEOPLE.s1[1] } });
      assert.equal(ok.status, 200, JSON.stringify(ok.data));
      assert.equal((await c.call('s1', 'GET', '/api/admissions/settings')).data.settings.maxChoices, 3);
      const audit = fs.readFileSync(path.join(s.privateDir, 'admin-audit.log'), 'utf8');
      assert.match(audit, /admissions_settings_changed/);
    });

    let draft = null;
    await check('admissions rounds (server): a draft is made once per idempotency key, with unique codes and checked fields', async () => {
      const body = roundBody(units.eng, { programmes: [{ curriculumId: 'cur_eng1', seats: 30, waitlist: 5, level: 'bachelor', programType: 'regular', minQualification: 'highSchool' }] });
      const made = await c.call('s2', 'POST', '/api/admissions/rounds', { body });
      assert.equal(made.status, 201, JSON.stringify(made.data));
      assert.equal(made.data.round.status, 'draft');
      assert.equal(made.data.programmes.length, 1);
      assert.equal(made.data.programmes[0].curriculum.code, 'ENG-2569');
      assert.equal(made.data.documents[0].key, 'transcript');
      const again = await c.call('s2', 'POST', '/api/admissions/rounds', { body });
      assert.equal(again.status, 201);
      assert.equal(again.data.round.id, made.data.round.id, 'the same key gives the same round');
      assert.equal(again.data.programmes[0].id, made.data.programmes[0].id, 'and makes no second programme');
      assert.equal((await c.call('s2', 'POST', '/api/admissions/rounds', { body: { ...body, kind: 'exam' } })).data.error, 'idempotency_mismatch');
      assert.equal((await c.call('s2', 'POST', '/api/admissions/rounds', { body: { ...body, idemKey: idem() } })).data.error, 'code_taken');
      assert.equal((await c.call('s2', 'POST', '/api/admissions/rounds', { body: { ...body, code: body.code.toLowerCase(), idemKey: idem() } })).data.error, 'code_taken', 'codes are compared in capitals');
      const bad = await c.call('s2', 'POST', '/api/admissions/rounds', {
        body: roundBody(units.eng, {
          code: 'bad code', kind: 'lottery', opensAt: at(5 * HOUR), closesAt: at(HOUR), status: 'open',
          programmes: [{ curriculumId: 'cur_eng1', seats: -1, level: 'nursery' }], documents: [{ key: 'A', name: {} }],
        }),
      });
      assert.equal(bad.status, 400);
      assert.deepEqual(bad.data.fields, { status: 'unknown_field' });
      const fields = (await c.call('s2', 'POST', '/api/admissions/rounds', {
        body: roundBody(units.eng, { code: 'bad code', kind: 'lottery', opensAt: at(5 * HOUR), closesAt: at(HOUR), programmes: [{ curriculumId: 'cur_eng1', seats: -1, level: 'nursery' }], documents: [{ key: 'A', name: {} }] }),
      })).data.fields;
      assert.deepEqual(fields, {
        code: 'invalid', kind: 'invalid', closesAt: 'order', 'programmes.0.level': 'invalid', 'programmes.0.seats': 'invalid', 'documents.0.key': 'invalid', 'documents.0.name': 'required',
      });
      const elsewhere = await c.call('s2', 'POST', '/api/admissions/rounds', { body: roundBody(units.eng, { programmes: [{ curriculumId: 'cur_bus1', seats: 1 }, { curriculumId: 'cur_nope', seats: 1 }] }) });
      assert.deepEqual(elsewhere.data.fields, { 'programmes.0.curriculumId': 'out_of_scope', 'programmes.1.curriculumId': 'out_of_scope' }, 'a curriculum of another faculty and one that does not exist get the same answer');
      assert.equal((await c.call('s2', 'POST', '/api/admissions/rounds', { body: roundBody(units.eng, { committeeIds: ['u-demo-student'] }) })).data.error, 'committee_not_allowed');
      assert.equal((await c.call('s2', 'POST', '/api/admissions/rounds', { body: roundBody(units.eng, { committeeIds: ['u-demo-teacher-bus'] }) })).data.error, 'committee_not_allowed', 'a reviewer of another unit');
      assert.equal((await c.call('s2', 'POST', '/api/admissions/rounds', { body: roundBody(units.eng, { idemKey: 'short' }) })).data.fields.idemKey, 'invalid');
      const reviewers = (await c.call('s2', 'GET', `/api/admissions/reviewers?unitId=${units.eng}`)).data.items.map((u) => u.id);
      assert.ok(reviewers.includes('u-demo-teacher-eng') && !reviewers.includes('u-demo-teacher-bus'), JSON.stringify(reviewers));
      const options = (await c.call('s2', 'GET', `/api/admissions/options?unitId=${units.eng}`)).data;
      assert.deepEqual(options.curricula.map((x) => x.id).sort(), ['cur_eng1', 'cur_engoff']);
      assert.ok(options.lists.level.some((x) => x.key === 'bachelor'));
      draft = made.data;
    });

    await check('admissions rounds (server): publishing needs an active curriculum of the unit, seats, a live reviewer on the committee, score items, a notice and dates', async () => {
      const id = draft.round.id;
      const save = async (body) => {
        const r = await c.call('s2', 'POST', `/api/admissions/rounds/${id}`, { body: { ...body, version: draft.round.version } });
        assert.equal(r.status, 200, JSON.stringify(r.data));
        draft = r.data;
      };
      const publish = (version = draft.round.version) => c.call('s2', 'POST', `/api/admissions/rounds/${id}/publish`, { body: { version } });
      let r = await publish();
      assert.equal(r.data.error, 'committee_missing');
      await save({ programmes: [], committeeIds: ['u-demo-teacher-eng'], scoreItems: [], privacyNotice: { en: '', th: '' }, confirmBy: null });
      r = await publish();
      assert.equal(r.status, 409);
      assert.deepEqual(JSON.parse(r.data.detail).problems, ['programmes_missing', 'score_items_missing', 'privacy_notice_missing', 'dates_missing']);
      await save({ programmes: [{ curriculumId: 'cur_engoff', seats: 10 }], scoreItems: [{ key: 'gpa', name: { en: 'GPA', th: 'เกรดเฉลี่ย' }, max: 4 }], privacyNotice: { en: 'Notice', th: 'ประกาศ' }, confirmBy: at(120 * HOUR) });
      assert.equal((await publish()).data.error, 'curriculum_inactive');
      await save({ programmes: [{ id: draft.programmes[0].id, curriculumId: 'cur_eng1', seats: 0 }] });
      assert.equal((await publish()).data.error, 'no_seats');
      await save({ programmes: [{ id: draft.programmes[0].id, curriculumId: 'cur_eng1', seats: 2 }] });
      assert.equal((await publish(draft.round.version - 1)).data.error, 'round_changed');
      r = await publish();
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.round.status, 'open');
      draft = r.data;
      assert.equal((await publish()).data.error, 'not_draft');
      assert.equal((await c.call('s2', 'POST', `/api/admissions/rounds/${id}`, { body: { version: draft.round.version - 1, name: { en: 'x', th: 'x' } } })).data.error, 'round_changed');
      assert.equal((await c.call('s2', 'POST', `/api/admissions/rounds/${id}`, { body: { version: draft.round.version, unitId: units.root } })).data.fields.unitId, 'unknown_field');
      assert.equal((await c.call('s2', 'POST', `/api/admissions/rounds/${id}`, { body: { version: draft.round.version, code: 'OTHER1' } })).data.error, 'round_locked', 'the code stays once published');
      assert.equal((await c.call('s2', 'POST', `/api/admissions/rounds/${id}`, { body: { version: draft.round.version, committeeIds: [] } })).data.error, 'committee_missing');
      const audit = await c.call('s2', 'GET', `/api/admissions/rounds/${id}`);
      assert.equal(audit.data.locked, false, 'nothing is locked before an application is sent');
    });

    await check('admissions rounds (server): after the first sent application the round is locked (409 round_locked) but closing may move later', async () => {
      const id = draft.round.id;
      await s.stop();
      s = null;
      const { ConflictError } = require('../../server/db');
      const adb = await require('../../server/db/admissions/admissions-json')({ file: path.join(dir, 'admissions.json') }, { ConflictError });
      const who = await adb.saveApplicant({ emailHash: 'lock-check' });
      const app = await adb.saveApplication({ roundId: id, applicantId: who.id, programmeIds: [draft.programmes[0].id], status: 'sent', sentAt: new Date().toISOString() }, { assignNumber: true });
      assert.match(app.number, /-00001$/);
      await adb.close();
      await boot();
      const got = await c.call('s2', 'GET', `/api/admissions/rounds/${id}`);
      assert.equal(got.data.locked, true);
      assert.equal(got.data.sent, 1);
      const v = got.data.round.version;
      const p = got.data.programmes[0];
      const refused = async (body, field) => {
        const r = await c.call('s2', 'POST', `/api/admissions/rounds/${id}`, { body: { ...body, version: v } });
        assert.equal(r.data.error, 'round_locked', `${field}: ${JSON.stringify(r.data)}`);
        assert.equal(JSON.parse(r.data.detail).field, field);
      };
      await refused({ programmes: [{ id: p.id, curriculumId: p.curriculumId, seats: 3 }] }, 'programmes');
      await refused({ programmes: [] }, 'programmes');
      await refused({ documents: [] }, 'documents');
      await refused({ scoreItems: [] }, 'scoreItems');
      await refused({ privacyNotice: { en: 'Changed', th: '' } }, 'privacyNotice');
      await refused({ opensAt: at(-30 * 60e3) }, 'opensAt');
      await refused({ closesAt: at(24 * HOUR) }, 'closesAt');
      const same = await c.call('s2', 'POST', `/api/admissions/rounds/${id}`, {
        body: { version: v, programmes: got.data.programmes.map(({ curriculum, ...x }) => x), documents: got.data.documents, scoreItems: got.data.round.scoreItems, name: { en: 'Quota round 1', th: 'รอบโควตา 1' } },
      });
      assert.equal(same.status, 200, `sending the same locked parts back is fine: ${JSON.stringify(same.data)}`);
      const later = await c.call('s2', 'POST', `/api/admissions/rounds/${id}`, { body: { version: same.data.round.version, closesAt: at(60 * HOUR) } });
      assert.equal(later.status, 200, JSON.stringify(later.data));
      assert.equal(Date.parse(later.data.round.closesAt) > Date.parse(got.data.round.closesAt), true);
      const committee = await c.call('s2', 'POST', `/api/admissions/rounds/${id}`, { body: { version: later.data.round.version, committeeIds: ['u-demo-teacher-eng', 'u-demo-teacher-eng2'] } });
      assert.equal(committee.status, 200, 'the committee can still change');
    });

    await check('admissions rounds (server): import admission-rounds makes drafts with row errors, inside the unit scope, and exports a round', async () => {
      const types = (await c.call('s2', 'GET', '/api/imports/types')).data.types.map((x) => x.key);
      assert.ok(types.includes('admission-rounds') && types.includes('admission-programmes'), types.join(','));
      assert.ok(!(await c.call('t1', 'GET', '/api/imports/types')).data.types.some((x) => x.key.startsWith('admission')));
      const tpl = await c.call('s2', 'GET', '/api/imports/admission-rounds/template?format=csv&lang=en');
      assert.equal(tpl.status, 200);
      assert.match(tpl.data, /code/);
      const head = ['code', 'name_en', 'name_th', 'kind', 'unit', 'opens_on', 'closes_on', 'announce_on', 'confirm_by', 'curriculum', 'seats', 'waitlist'];
      const all = (await c.call('s1', 'GET', '/api/admissions/rounds')).data.units;
      const eng = all.find((u) => u.id === units.eng).code;
      const bus = all.find((u) => u.id === units.bus).code;
      assert.ok(eng && bus, 'unit codes');
      const file = csvOf([head,
        ['IMP-1', 'Imported 1', 'นำเข้า 1', 'portfolio', eng, '2099-01-01', '2099-01-31', '2099-02-15', '2099-02-28', 'ENG-2569', '20', '5'],
        ['IMP-2', 'Imported 2', 'นำเข้า 2', 'exam', eng, '2099-03-01', '2099-02-01', '', '', '', '', ''],
        ['IMP-3', 'Imported 3', 'นำเข้า 3', 'quota', bus, '2099-01-01', '2099-01-31', '', '', '', '', ''],
        ['IMP-4', 'Imported 4', 'นำเข้า 4', 'quota', 'nowhere', '', '', '', '', '', '', ''],
        ['IMP-1', 'Again', 'อีกครั้ง', 'quota', eng, '', '', '', '', '', '', ''],
        [draft.round.code, 'Taken', 'ซ้ำ', 'quota', eng, '', '', '', '', '', '', ''],
        ['IMP-5', 'Imported 5', 'นำเข้า 5', 'quota', eng, '', '', '', '', 'BUS-2569', '', ''],
        ['IMP-6', 'Imported 6', 'นำเข้า 6', 'quota', eng, '', '', '', '', 'NOPE-2569', '', ''],
      ]);
      const pre = await c.call('s2', 'POST', '/api/imports/admission-rounds/preview', { file });
      assert.equal(pre.status, 200, JSON.stringify(pre.data));
      const errs = Object.fromEntries(pre.data.errors.map((e) => [e.line, `${e.column}:${e.code}`]));
      assert.deepEqual(errs, { 3: 'closes_on:invalid', 4: 'unit:out_of_scope', 5: 'unit:unknown_reference', 6: 'code:duplicate_in_file', 7: 'code:code_taken', 8: 'curriculum:out_of_scope', 9: 'curriculum:out_of_scope' }, JSON.stringify(pre.data.errors));
      assert.equal((await c.call('s2', 'POST', '/api/imports/admission-rounds/commit', { body: { token: pre.data.token, skipInvalid: true } })).data.error, 'proof_needed');
      const done = await c.call('s2', 'POST', '/api/imports/admission-rounds/commit', { body: { token: pre.data.token, skipInvalid: true, password: PEOPLE.s2[1] } });
      assert.equal(done.status, 200, JSON.stringify(done.data));
      assert.equal(done.data.created, 1);
      const [made] = (await c.call('s2', 'GET', '/api/admissions/rounds?code=IMP-1')).data.items;
      assert.equal(made.status, 'draft');
      assert.equal(made.kind, 'portfolio');
      const full = (await c.call('s2', 'GET', `/api/admissions/rounds/${made.id}`)).data;
      assert.deepEqual(full.programmes.map((p) => [p.curriculumId, p.seats, p.waitlist]), [['cur_eng1', 20, 5]]);
      const out = await c.call('s2', 'GET', '/api/imports/admission-rounds/export?format=csv&code=IMP-1');
      assert.equal(out.status, 200);
      assert.match(out.data, /IMP-1/);
      assert.match(out.data, /2099-01-01/);
      assert.match(out.data, /2099-01-31/, 'the closing day comes back as the last day');
      assert.doesNotMatch(out.data, /IMP-2|QUOTA/);
      const theirs = await c.call('s2', 'GET', '/api/imports/admission-rounds/export?format=csv');
      assert.doesNotMatch(theirs.data, new RegExp(bus), 'rounds outside the scope are not exported');
      const programmes = await c.call('s2', 'GET', `/api/imports/admission-programmes/export?format=csv&code=${draft.round.code}`);
      assert.match(programmes.data, /ENG-2569/);
    });
  } finally {
    if (s) await s.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function admissionsRoundsOffChecks({ check, root }) {
  await check('admissions rounds (off): switched off there is no page, menu row, session key, import type or route; on, a manager finds them', async () => {
    let s = await startAdmissionsServer(root, { features: { admissions: false } });
    try {
      let c = client(s.base);
      await c.signIn('s1');
      const me = (await c.call('s1', 'GET', '/api/me')).data;
      assert.ok(!('admissions' in me), 'no session key');
      assert.equal((await c.call('s1', 'GET', '/admissions-office')).status, 404);
      for (const [m, u] of [['GET', '/api/admissions/rounds'], ['GET', '/api/admissions/settings'], ['GET', '/api/admissions/options'], ['GET', '/api/admissions/reviewers']]) {
        assert.equal((await c.call('s1', m, u)).status, 404, u);
        assert.equal((await c.call('anon', m, u)).status, 404, `${u} signed out`);
      }
      assert.ok(!(await c.call('s1', 'GET', '/api/imports/types')).data.types.some((x) => x.key.startsWith('admission')));
      assert.equal((await c.call('s1', 'GET', '/api/imports/admission-rounds/template')).status, 404);
      await s.stop();
      s = await startAdmissionsServer(root);
      c = client(s.base);
      await c.signIn('s1');
      assert.equal((await c.call('s1', 'GET', '/api/me')).data.admissions.manage, true);
      const page = await c.call('s1', 'GET', '/admissions-office');
      assert.equal(page.status, 200);
      assert.match(page.data, /data-view="rounds"/);
      const menus = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'menus.js'), 'utf8');
      assert.match(menus, /id: 'admissions-office'[^\n]*feature: 'admissions'[^\n]*me\.admissions && me\.admissions\.office/);
    } finally {
      await s.stop();
    }
  });
}

async function admissionsRoundsScaleChecks({ check }) {
  const applicants = Math.max(1000, Number(process.env.SCX_FIXTURE_APPLICANTS) || 20000);
  const url = process.env.SCX_ADMISSIONS_DB_TEST_URL;
  const { ConflictError } = require('../../server/db');
  if (!url) {
    await check(`admissions rounds scale (json): 300 rounds and ${applicants} applications — a page of rounds and the lock count stay quick`, async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-admrounds-scale-'));
      try {
        const file = path.join(tmp, 'a.json');
        const rounds = Array.from({ length: 300 }, (_, i) => ({ id: `ar_${crypto.randomUUID()}`, code: `S${i}`, unitId: `ou_u${i % 10}`, name: { en: `R${i}`, th: '' }, kind: 'quota', status: i % 3 ? 'open' : 'draft', opensAt: at(-i * HOUR), closesAt: at(HOUR), announceAt: null, confirmBy: null, committeeIds: [], scoreItems: [], passScore: null, privacyNotice: { en: '', th: '' }, idemKey: null, idemHash: null, createdBy: null, createdAt: at(0), updatedAt: at(0), version: 1 }));
        const apps = Array.from({ length: applicants }, (_, i) => ({ id: `aa_${crypto.randomUUID()}`, number: i % 2 ? `S${i % 300}-${String(i).padStart(5, '0')}` : null, roundId: rounds[i % 300].id, programmeIds: [], applicantId: `ac_${i}`, status: i % 2 ? 'sent' : 'draft', sentAt: null, caseId: null, idemKey: null, idemHash: null, createdAt: at(0), updatedAt: at(0), version: 1 }));
        fs.writeFileSync(file, JSON.stringify({ version: 1, rounds, applications: apps }));
        const adb = await require('../../server/db/admissions/admissions-json')({ file }, { ConflictError });
        const t0 = Date.now();
        const page = await adb.listRounds({ unitIds: ['ou_u1', 'ou_u2'], status: 'open', limit: 50, offset: 0 });
        const total = await adb.countRounds({ unitIds: ['ou_u1', 'ou_u2'], status: 'open' });
        const sent = await adb.countApplications({ roundId: rounds[1].id, numbered: true });
        assert.equal(page.length, 40);
        assert.equal(total, 40);
        assert.equal(sent, apps.filter((a) => a.roundId === rounds[1].id && a.number !== null).length);
        assert.ok(sent > 0);
        assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
        await adb.close();
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });
    return;
  }
  await check(`admissions rounds scale (postgres): 300 rounds and ${applicants} applications — a page of rounds, its total and the lock count are one query each`, async () => {
    const adb = await require('../../server/db/admissions/admissions-postgres')({ url, ssl: false }, { ConflictError });
    const tag = `fx${crypto.randomBytes(4).toString('hex')}`;
    const counted = async (fn) => {
      const orig = adb.pool.query;
      let n = 0;
      adb.pool.query = function counting(...a) {
        n += 1;
        return orig.apply(this, a);
      };
      try {
        return { out: await fn(), n };
      } finally {
        adb.pool.query = orig;
      }
    };
    try {
      await adb.pool.query(`INSERT INTO adm_rounds (id, code, unit_id, name, kind, status, opens_at, closes_at)
        SELECT 'ar_' || $1 || '_' || i, upper($1) || '-' || i, 'ou_' || $1 || (i % 10), '{}'::jsonb, 'quota', CASE WHEN i % 3 = 0 THEN 'draft' ELSE 'open' END, now() - i * interval '1 hour', now() + interval '1 day'
        FROM generate_series(0, 299) i`, [tag]);
      await adb.pool.query(`INSERT INTO adm_applicants (id, email_hash) SELECT 'ac_' || $1 || '_' || i, $1 || i FROM generate_series(0, $2::int - 1) i`, [tag, applicants]);
      await adb.pool.query(`INSERT INTO adm_applications (id, number, round_id, applicant_id, status)
        SELECT 'aa_' || $1 || '_' || i, CASE WHEN i % 2 = 1 THEN $1 || '-' || i END, 'ar_' || $1 || '_' || (i % 300), 'ac_' || $1 || '_' || i, CASE WHEN i % 2 = 1 THEN 'sent' ELSE 'draft' END
        FROM generate_series(0, $2::int - 1) i`, [tag, applicants]);
      await adb.pool.query('ANALYZE adm_rounds; ANALYZE adm_applications');
      const units = [`ou_${tag}1`, `ou_${tag}2`];
      const page = await counted(() => adb.listRounds({ unitIds: units, status: 'open', limit: 50, offset: 0 }));
      assert.deepEqual([page.n, page.out.length], [1, 40]);
      const total = await counted(() => adb.countRounds({ unitIds: units, status: 'open' }));
      assert.deepEqual([total.n, total.out], [1, 40]);
      const sent = await counted(() => adb.countApplications({ roundId: `ar_${tag}_1`, numbered: true }));
      assert.equal(sent.n, 1);
      assert.ok(sent.out > 0);
    } finally {
      await adb.pool.query(`DELETE FROM adm_applications WHERE id LIKE $1`, [`aa_${tag}_%`]).catch(() => {});
      await adb.pool.query(`DELETE FROM adm_applicants WHERE id LIKE $1`, [`ac_${tag}_%`]).catch(() => {});
      await adb.pool.query(`DELETE FROM adm_rounds WHERE id LIKE $1`, [`ar_${tag}_%`]).catch(() => {});
      await adb.close();
    }
  });
}

module.exports = { admissionsRoundsUnitChecks, admissionsRoundsPostgresChecks, admissionsRoundsHttpChecks, admissionsRoundsOffChecks, admissionsRoundsScaleChecks };
