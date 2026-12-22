'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');

const AT = '2030-05-05T05:05:05.005Z';
const LABELS = ['n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7'];
const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const reversed = (list) => [...list].reverse();

async function historyOrder(db, tag) {
  const out = {};
  const issue = await db.addIssue({ ref: `F2${tag}`.toUpperCase(), reporterId: `u_${tag}`, category: 'it', unitId: `ou_${tag}`, title: 'Lamp', priority: 'normal', status: 'new', dueAt: AT },
    { what: 'created', by: `u_${tag}`, at: AT });
  await db.appendIssueEvents(issue.id, { expectedVersion: issue.version, events: LABELS.slice(0, 4).map((text) => ({ what: 'comment', text, by: `u_${tag}`, at: AT })) });
  for (const text of LABELS.slice(4)) await db.appendIssueEvents(issue.id, { expectedVersion: issue.version, events: [{ what: 'comment', text, by: `u_${tag}`, at: AT }] });
  out.issue = (await db.listIssueEvents({ issueId: issue.id, what: 'comment' })).map((e) => e.text);

  const assignmentId = `as_${tag}`;
  const event = (to) => ({ assignmentId, userId: `u_${tag}`, what: 'scored', to, by: `t_${tag}`, at: AT });
  await db.addSubmissionEvents(LABELS.slice(0, 4).map(event));
  for (const l of LABELS.slice(4)) await db.addSubmissionEvents([event(l)]);
  out.submission = (await db.listSubmissionEvents({ assignmentId })).map((e) => e.to);

  const sectionId = `sec_${tag}`;
  const session = await db.saveAttendanceSession({
    sectionId, termId: `t_${tag}`, unitId: null, date: '2030-05-05', mode: 'manual', startsAt: AT, lateAfter: AT, endsAt: AT, status: 'open', secret: 's', openedBy: `t_${tag}`,
  });
  let version = 0;
  for (const reason of LABELS) {
    const [r] = await db.saveAttendanceMarks(session.id, {
      items: [{ mark: { userId: `u_${tag}`, status: version % 2 ? 'late' : 'present', at: AT }, expectedVersion: version }],
      changes: [{ userId: `u_${tag}`, from: null, to: version % 2 ? 'late' : 'present', reason, by: `t_${tag}`, at: AT }],
    });
    version = r.version;
  }
  out.attendance = (await db.listAttendanceChanges({ sectionId })).map((c) => c.reason);

  const audit = (to) => ({ sectionId, userId: `u_${tag}`, what: 'score', to, by: `t_${tag}`, at: AT });
  await db.addGradeAudit(LABELS.slice(0, 4).map(audit));
  for (const l of LABELS.slice(4)) await db.addGradeAudit([audit(l)]);
  out.grades = (await db.listGradeAudit({ sectionId })).map((a) => a.to);

  const history = (source) => ({ userId: `u_${tag}`, termId: `t_${tag}`, sectionId, courseCode: 'F2', credits: 3, action: 'add', toStatus: 'enrolled', source, at: AT, by: `u_${tag}` });
  await db.addEnrolmentHistory(LABELS.slice(0, 4).map(history));
  for (const l of LABELS.slice(4)) await db.addEnrolmentHistory([history(l)]);
  out.enrolment = (await db.listEnrolmentHistory({ userId: `u_${tag}` })).map((h) => h.source);

  for (const action of LABELS) await db.addRecordHistory({ userId: `u_${tag}`, at: AT, by: `t_${tag}`, action, fields: [] });
  out.record = (await db.listRecordHistory(`u_${tag}`)).map((h) => h.action);

  const consents = [];
  for (const [i] of LABELS.entries()) consents.push(await db.addConsent({ id: `cn_${tag}_${crypto.randomUUID()}`, userId: `u_${tag}`, purposeKey: `p_${tag}`, textVersion: 1, given: i % 2 === 0, at: AT }));
  out.consents = (await db.listConsents({ userId: `u_${tag}` })).map((c) => c.id);
  out.consentIds = consents.map((c) => c.id);
  out.current = (await db.currentConsents({ userId: `u_${tag}` })).map((c) => c.id);
  return out;
}

function assertHistory(out) {
  assert.deepEqual(out.issue, LABELS, 'issue report history in the order it was written');
  assert.deepEqual(out.submission, reversed(LABELS), 'assignment history, newest first');
  assert.deepEqual(out.attendance, reversed(LABELS), 'attendance changes, newest first');
  assert.deepEqual(out.grades, reversed(LABELS), 'grade audit, newest first');
  assert.deepEqual(out.enrolment, reversed(LABELS), 'enrolment history, newest first');
  assert.deepEqual(out.record, reversed(LABELS), 'student record history, newest first');
  assert.deepEqual(out.consents, reversed(out.consentIds), 'consent history, newest first');
  assert.deepEqual(out.current, [out.consentIds[out.consentIds.length - 1]], 'the consent given last is the one in force');
}

async function admissionsAuditOrder(adb, tag) {
  const roundId = `ar_${tag}`;
  for (const [n] of LABELS.entries()) await adb.addAdmissionsAudit({ action: 'round_saved', roundId, by: `u_${tag}`, at: AT, detail: { n } });
  return (await adb.listAdmissionsAudit({ roundId })).map((e) => e.detail.n);
}

async function historyChecks(check, root) {
  const { createDb, ConflictError } = require('../../server/db');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-followup-'));
  try {
    await check('server follow-up (json): history rows written in the same millisecond come back in the order they were written — issue reports, assignments, attendance, grades, enrolment, student records, consents and admissions', async () => {
      const db = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json') } }, { root });
      assertHistory(await historyOrder(db, crypto.randomBytes(4).toString('hex')));
      const adb = await require('../../server/db/admissions/admissions-json')({ file: path.join(tmp, 'admissions.json') }, { ConflictError });
      try {
        assert.deepEqual(await admissionsAuditOrder(adb, crypto.randomBytes(4).toString('hex')), reversed(LABELS.map((_, i) => i)));
      } finally {
        await adb.close();
      }
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) {
    const { loadConfig } = require('../../server/lib/config');
    const config = { ...loadConfig().database, adapter: 'postgres' };
    const opts = config.postgres || {};
    const tag = `f2${crypto.randomBytes(4).toString('hex')}`;
    const db = await createDb(config, { root });
    const pg = require('pg');
    const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
    await client.connect();
    try {
      await check('server follow-up (postgres): history rows written in the same millisecond come back in the order they were written, as with json', async () => {
        assertHistory(await historyOrder(db, tag));
        await client.query(fs.readFileSync(path.join(root, 'server', 'db', 'schema.postgres.sql'), 'utf8'));
        assertHistory(await historyOrder(db, `${tag}b`));
      });
    } finally {
      const like = `%${tag}%`;
      for (const [table, col] of [['scx_issue_events', 'by_id'], ['scx_issues', 'reporter_id'], ['scx_submission_events', 'assignment_id'], ['scx_attendance_changes', 'section_id'],
        ['scx_attendance_marks', 'section_id'], ['scx_attendance_sessions', 'section_id'], ['scx_grade_audit', 'section_id'], ['scx_enrollment_history', 'user_id'], ['scx_record_history', 'user_id'],
        ['scx_consents', 'user_id']]) await client.query(`DELETE FROM ${table} WHERE ${col} LIKE $1`, [like]).catch(() => {});
      await client.end();
      if (typeof db.close === 'function') await db.close();
    }
  }

  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_ADMISSIONS_DB_URL) {
    const { loadConfig } = require('../../server/lib/config');
    const opts = loadConfig().database.postgres || {};
    const adb = await require('../../server/db/admissions/admissions-postgres')({ url: process.env.SCX_ADMISSIONS_DB_URL, ssl: opts.ssl, sslRejectUnauthorized: opts.sslRejectUnauthorized }, { ConflictError });
    try {
      await check('server follow-up (postgres): admissions audit entries written in the same millisecond come back newest first, as with json', async () => {
        assert.deepEqual(await admissionsAuditOrder(adb, `f2${crypto.randomBytes(4).toString('hex')}`), reversed(LABELS.map((_, i) => i)));
      });
    } finally {
      await adb.close();
    }
  }
}

async function committeeRoundChecks(check, root) {
  const { reviewWorld } = require('./admissions-review');
  const w = await reviewWorld(root);
  try {
    await check('server follow-up: a committee member with only the review right lists exactly the rounds they sit on (open to done, their units), with only what the Review tab needs; managers see the office list as before', async () => {
      const rounds = require('../../server/lib/admissions/rounds').forCtx(w.ctx);
      const mine = await w.round({ committeeIds: [w.ids.rev1, w.ids.rev2] });
      const other = await w.round({ committeeIds: [w.ids.rev2, w.ids.rev3] });
      const draft = await w.round({ status: 'draft', committeeIds: [w.ids.rev1] });
      const done = await w.round({ status: 'done', committeeIds: [w.ids.rev1] });
      const far = await w.round({ unitId: w.units.fac2.id, committeeIds: [w.ids.rev1, w.ids.revFar] });
      const rev1 = await w.user('rev1');
      const got = await rounds.list(rev1, q({ limit: 200 }));
      assert.equal(got.committee, true);
      assert.deepEqual(got.items.map((r) => r.id).sort(), [mine.id, done.id].sort());
      assert.equal(got.total, 2);
      for (const r of got.items) assert.deepEqual(Object.keys(r).sort(), ['code', 'id', 'name', 'status']);
      assert.equal(got.units, undefined);
      assert.deepEqual((await rounds.list(rev1, q({ status: 'draft' }))).items, []);
      assert.deepEqual((await rounds.list(rev1, q({ unitId: w.units.fac2.id }))).items.map((r) => r.id).sort(), [mine.id, done.id].sort());
      assert.deepEqual((await rounds.list(await w.user('revFar'), q())).items.map((r) => r.id), [far.id]);
      assert.equal((await w.call('GET', `/api/admissions/rounds/${mine.id}/applications`, { user: 'rev1' })).status, 200);
      const mgr = await rounds.list(await w.user('mgr'), q({ limit: 200 }));
      assert.equal(mgr.committee, undefined);
      assert.ok(Array.isArray(mgr.units) && Array.isArray(mgr.kinds));
      for (const r of [mine, other, draft, done]) assert.ok(mgr.items.some((x) => x.id === r.id && x.version === r.version));
      await assert.rejects(rounds.list(await w.user('viewer'), q()), (err) => err.status === 403);
    });
  } finally {
    if (w.adb && typeof w.adb.close === 'function') await w.adb.close();
    w.cleanup();
  }
}

function pagesOf(root) {
  const text = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
  const out = [];
  for (const m of text.matchAll(/^ {2}'(\/[a-z0-9/-]+)': \{ view: '([a-z0-9-]+)', auth: true,/gm)) out.push({ path: m[1], view: m[2] });
  return out;
}

const DATA_RIGHTS = {
  '/scholarships-office': ['scholarships.review'],
  '/internships-office': ['internships.supervise'],
};
const SHARED = ['none', 'student:bus', '64000001', 'teacher-001'];
const ALSO_BY_DATA = ['/class-lists'];

async function officePageChecks(check, root) {
  const { matrixWorld } = require('./access-matrix');
  const { MENU_ITEMS, menuFor } = await import(pathToFileURL(path.join(root, 'public', 'js', 'core', 'menus.js')).href);
  const viewsInMenu = new Set(MENU_ITEMS.flatMap((i) => i.pages || []));
  const pages = pagesOf(root).filter((p) => viewsInMenu.has(p.view));
  let w = null;
  await check('server follow-up: a university with an account for every right starts (office pages)', async () => {
    w = await matrixWorld(root);
  });
  if (!w) return;
  try {
    await check('server follow-up: every page the menu offers only for a right sends people without that right to their start page, and opens for every right whose menu offers it', async () => {
      const accounts = [...SHARED, ...w.perms.map((k) => `p:${k}`)];
      const seen = new Map();
      const status = new Map();
      for (const who of accounts) {
        const a = w.as(who);
        await w.signIn(a);
        const me = w.need(await w.request(a, 'GET', '/api/me'));
        seen.set(who, new Set(menuFor(me).items.map((i) => i.id)));
        const got = new Map();
        for (const p of pages) got.set(p.path, (await w.request(a, 'GET', p.path)).status);
        status.set(who, got);
      }
      const itemsOf = (view) => MENU_ITEMS.filter((i) => (i.pages || []).includes(view));
      const offered = (who, view) => itemsOf(view).some((i) => seen.get(who).has(i.id));
      const byRight = (item) => w.perms.some((k) => seen.get(`p:${k}`).has(item.id)) && !SHARED.some((who) => seen.get(who).has(item.id));
      const gated = pages.filter((p) => !ALSO_BY_DATA.includes(p.path) && itemsOf(p.view).every(byRight));
      assert.ok(gated.length >= 20, gated.map((p) => p.path).join(' '));
      const out = [];
      for (const p of gated) {
        if (SHARED.every((who) => status.get(who).get(p.path) === 404)) continue;
        for (const who of ['none', 'student:bus']) if (status.get(who).get(p.path) !== 302) out.push(`${who} opens ${p.path} → ${status.get(who).get(p.path)}`);
        for (const key of w.perms) {
          const who = `p:${key}`;
          const s = status.get(who).get(p.path);
          if (offered(who, p.view) && s !== 200) out.push(`the menu offers ${p.path} for ${key} but the page answers ${s}`);
          if (!offered(who, p.view) && s === 200 && !(DATA_RIGHTS[p.path] || []).includes(key)) out.push(`${p.path} opens for ${key}, which the menu never offers it for`);
        }
      }
      assert.deepEqual(out, []);
    });
  } finally {
    await w.stop();
  }
}

async function serverFollowupChecks({ check, root }) {
  await historyChecks(check, root);
  await committeeRoundChecks(check, root);
  await officePageChecks(check, root);
}

module.exports = { serverFollowupChecks };
