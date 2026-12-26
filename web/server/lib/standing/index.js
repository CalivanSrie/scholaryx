'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('../http');
const AR = require('../academics/rules');
const { createAcademics } = require('../academics');
const S = require('../grades/scale');
const { rowsFor } = require('../grades/summary');
const { sha256 } = require('../grades/digest');
const { createApprover } = require('../graduation/approver');
const GR = require('../graduation/rules');
const { yearOfStudy, curriculaOf } = require('../graduation');
const SR = require('./rules');

const TYPE = 'standing.term';
const MANAGE = 'standing.manage';
const FEATURE = 'academicStanding';
const BATCH_ID = /^sb_[A-Za-z0-9_-]{8,40}$/;
const PAGE_MAX = 200;
const CHUNK = 200;
const OPEN_BATCH = ['draft', 'returned', 'stale'];

const newId = (prefix) => `${prefix}_${crypto.randomBytes(12).toString('base64url')}`;
const same = (a, b) => Boolean(a) && Boolean(b) && a.status === b.status && Number(a.gpax) === Number(b.gpax) && Number(a.ca) === Number(b.ca)
  && JSON.stringify(a.reasonCodes || []) === JSON.stringify(b.reasonCodes || []) && (a.unitId || null) === (b.unitId || null);

function createStandingService({ db, settings, access, features = null, engine = () => null, mail = null, log = console }) {
  const approver = createApprover({ db, access });
  const academics = createAcademics({ db, settings, access });
  const featureOn = (key) => !features || typeof features.on !== 'function' || features.on(key);
  const svc = {};
  const ctxOf = () => ({ db, settings, features, log });
  const fail = (status, code, extra = null) => {
    const err = new HttpError(status, code);
    if (extra) Object.assign(err, extra);
    return err;
  };
  const get = (query, k) => (query && typeof query.get === 'function' ? query.get(k) || '' : '');
  const pageOf = (query) => ({
    limit: Math.max(1, Math.min(PAGE_MAX, Math.floor(Number(get(query, 'limit')) || 50))),
    offset: Math.max(0, Math.floor(Number(get(query, 'offset')) || 0)),
  });
  const audit = (entry, by) => settings.audit({ ...entry, by: by ? by.id : 'system', byName: by ? by.name || '' : 'system' });
  const requireEngine = () => {
    const e = engine();
    if (!e || typeof e.ready !== 'function' || !e.ready()) throw fail(409, 'approval_unavailable');
    return e;
  };
  let running = null;
  const locks = new Map();
  const serial = async (key, fn) => {
    const before = locks.get(key) || Promise.resolve();
    let release;
    const mine = new Promise((r) => { release = r; });
    const chain = before.then(() => mine);
    locks.set(key, chain);
    await before;
    try {
      return await fn();
    } finally {
      release();
      if (locks.get(key) === chain) locks.delete(key);
    }
  };

  svc.supported = () => ['getStanding', 'listStanding', 'countStanding', 'saveStandingRows', 'setStandingBatch', 'publishStanding', 'createStandingBatch', 'getStandingBatch',
    'updateStandingBatch', 'listStandingBatches', 'countStandingBatches', 'listGrades'].every((m) => typeof db[m] === 'function');
  svc.on = () => svc.supported() && featureOn(FEATURE);
  svc.can = (user, target) => approver.can(user, MANAGE, target);
  svc.config = () => SR.settingsOf(settings);
  const rootId = () => access.tree().rootId;

  function scopeOf(user) {
    if (!svc.can(user)) return [];
    return access.scopeUnits(user, MANAGE);
  }

  function unitScope(user, unitId) {
    const scope = scopeOf(user);
    if (!unitId) return scope;
    const tree = access.tree();
    if (!tree.byId.has(unitId)) throw fail(404, 'not_found');
    const below = [...tree.descendants(unitId)];
    if (scope === null) return below;
    if (!scope.includes(unitId)) throw fail(404, 'not_found');
    return below.filter((u) => scope.includes(u));
  }

  async function namesOf(ids) {
    const list = ids.length ? await db.listUsers({ ids, limit: ids.length }) : [];
    return new Map(list.map((u) => [u.id, u]));
  }

  svc.settingsView = (user) => {
    if (!svc.can(user, { unitId: rootId() })) throw fail(403, 'forbidden');
    return { settings: svc.config() };
  };

  svc.settingsSave = async (user, body, { prove }) => {
    if (!svc.can(user, { unitId: rootId() })) throw fail(403, 'forbidden');
    const { password, code, ...given } = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const maxPoints = (await S.loadMath()).maxPointsOf(S.settingsOf(settings).scale);
    const next = SR.readSettings(given, { maxPoints });
    await prove();
    SR.saveSettings(settings, next);
    audit({ action: 'standing_settings_changed', name: `retire ${next.retireBelow} low ${next.lowProbationBelow} probation ${next.probationBelow}` }, user);
    return { settings: next };
  };

  async function maxYearsOf(open) {
    const id = typeof open.curriculumId === 'string' ? open.curriculumId : '';
    const c = id && typeof db.getCurriculum === 'function' ? await db.getCurriculum(id) : null;
    if (!c) return null;
    const saved = typeof db.getCurriculumRules === 'function' ? await db.getCurriculumRules(c.id) : null;
    return GR.rulesFor(c, saved).maxYears;
  }

  async function assessOne(student, terms, cfg) {
    const { per } = await rowsFor(ctxOf(), null, student);
    const rec = typeof db.getStudentRecord === 'function' ? await db.getStudentRecord(student.id) : null;
    const open = rec && rec.open ? rec.open : {};
    const maxYears = await maxYearsOf(open);
    return SR.assess({ terms, per, settings: cfg, maxYears, yearOf: (t) => yearOfStudy(open['admission.year'], t) });
  }

  async function studentsOf(termId) {
    const ids = new Set();
    for (let offset = 0; ; offset += 1000) {
      const list = await db.listGrades({ termId, status: 'current', limit: 1000, offset });
      list.forEach((g) => ids.add(g.userId));
      if (list.length < 1000) break;
    }
    return [...ids].sort();
  }

  async function markStale(batchIds) {
    const e = engine();
    for (const id of batchIds) {
      const b = await db.getStandingBatch(id);
      if (!b || b.status !== 'pending') continue;
      await db.updateStandingBatch(id, { status: 'stale' }, { from: 'pending' }).catch(() => null);
      if (e && b.caseId && typeof db.getCase === 'function') {
        const c = await db.getCase(b.caseId);
        if (c && c.status === 'pending') await e.cancel(c.id, b.createdBy, { authorised: true }).catch((err) => log.warn(`[standing] could not close case ${c.id}: ${err.message}`));
      }
      audit({ action: 'standing_batch_stale', name: `${id} ${b.termId}` }, null);
    }
  }

  svc.computeTerm = async (termId) => {
    const terms = await db.listTerms();
    const term = terms.find((t) => t.id === termId);
    const cfg = svc.config();
    if (!term || (term.kind === 'summer' && !cfg.countSummer)) return { termId, computed: 0, changed: 0 };
    const upTo = terms.slice(0, terms.indexOf(term) + 1);
    const ids = await studentsOf(termId);
    let changed = 0;
    const stale = new Set();
    for (let i = 0; i < ids.length; i += CHUNK) {
      const users = await namesOf(ids.slice(i, i + CHUNK));
      const out = [];
      for (const id of ids.slice(i, i + CHUNK)) {
        const student = users.get(id);
        if (!student) continue;
        const found = (await assessOne(student, upTo, cfg)).get(termId);
        if (!found) continue;
        const row = { userId: id, termId, unitId: student.orgUnitId || rootId(), ...found, computedAt: new Date().toISOString() };
        const cur = await db.getStanding(id, termId);
        if (cur && cur.published) continue;
        if (cur && same(cur, row)) continue;
        if (cur && cur.batchId) stale.add(cur.batchId);
        out.push({ ...row, batchId: null });
      }
      if (out.length) changed += await db.saveStandingRows(out);
    }
    if (stale.size) await markStale([...stale]);
    return { termId, computed: ids.length, changed };
  };

  async function readyTerms() {
    const terms = await db.listTerms();
    const cfg = svc.config();
    const today = AR.today(AR.settingsOf(settings).timezone);
    const out = [];
    for (const t of terms) {
      if (t.kind === 'summer' && !cfg.countSummer) continue;
      let ready = t.status === 'closed';
      if (!ready) {
        const w = await academics.window(t.id, 'grade_release', null).catch(() => null);
        ready = Boolean(w && w.endsOn && w.endsOn < today);
      }
      if (!ready) continue;
      const counts = await db.countStanding({ termId: t.id });
      const total = Object.values(counts).reduce((a, b) => a + b, 0);
      const drafts = Object.values(await db.countStanding({ termId: t.id, published: false })).reduce((a, b) => a + b, 0);
      if (total === 0 || drafts > 0) out.push(t.id);
    }
    return out;
  }

  svc.computeDue = async () => {
    if (!svc.on()) return { skipped: 'off' };
    if (running) return running;
    running = (async () => {
      const done = [];
      for (const termId of await readyTerms()) done.push(await svc.computeTerm(termId));
      return { terms: done };
    })();
    try {
      return await running;
    } finally {
      running = null;
    }
  };

  async function lockedFrom(student, order) {
    const { rows } = await rowsFor(ctxOf(), student, student);
    const at = rows.filter((r) => r.locked).map((r) => (order.has(r.termId) ? order.get(r.termId) : -1));
    if (!at.length) return () => false;
    const from = Math.min(...at);
    return (termId) => !order.has(termId) || order.get(termId) >= from;
  }

  svc.me = async (user) => {
    if (!access.is.student(user)) throw fail(403, 'forbidden');
    const rows = await db.listStanding({ userId: user.id, published: true, limit: 200 });
    const terms = await db.listTerms();
    const names = new Map(terms.map((t) => [t.id, t.name]));
    const locked = rows.length ? await lockedFrom(user, new Map(terms.map((t, i) => [t.id, i]))) : () => false;
    return {
      items: rows.map((r) => (locked(r.termId)
        ? { termId: r.termId, name: names.get(r.termId) || { en: r.termId, th: r.termId }, status: 'pending' }
        : { termId: r.termId, name: names.get(r.termId) || { en: r.termId, th: r.termId }, status: r.status, gpax: r.gpax })),
    };
  };

  svc.latestFor = async (viewer, student) => {
    const rows = await db.listStanding({ userId: student.id, published: true, limit: 200 });
    if (!rows.length) return null;
    const order = new Map((await db.listTerms()).map((t, i) => [t.id, i]));
    const last = rows.sort((a, b) => (order.get(a.termId) || 0) - (order.get(b.termId) || 0))[rows.length - 1];
    if (viewer && viewer.id === student.id && (await lockedFrom(student, order))(last.termId)) return { termId: last.termId, status: 'pending' };
    return { termId: last.termId, status: last.status };
  };

  svc.retired = async (studentId) => {
    const rows = await db.listStanding({ userId: studentId, published: true, limit: 200 });
    if (!rows.length) return false;
    const order = new Map((await db.listTerms()).map((t, i) => [t.id, i]));
    const last = rows.sort((a, b) => (order.get(a.termId) || 0) - (order.get(b.termId) || 0))[rows.length - 1];
    return last.status === 'retire';
  };

  const termOf = (query, required) => {
    const t = get(query, 'termId');
    if (!t && !required) return '';
    if (!AR.TERM_ID.test(t)) throw fail(400, 'invalid_fields', { fields: { termId: t ? 'invalid' : 'required' } });
    return t;
  };

  svc.office = async (user, query) => {
    if (!svc.can(user)) throw fail(403, 'forbidden');
    const termId = termOf(query, true);
    const status = get(query, 'status');
    if (status && !SR.STATUSES.includes(status)) throw fail(400, 'invalid_fields', { fields: { status: 'invalid' } });
    const unitIds = unitScope(user, get(query, 'unitId'));
    const { limit, offset } = pageOf(query);
    const filter = { termId, ...(unitIds ? { unitIds } : {}) };
    const list = await db.listStanding({ ...filter, ...(status ? { status } : {}), limit, offset });
    const users = await namesOf([...new Set(list.map((r) => r.userId))]);
    if (list.length && typeof db.addGradeViews === 'function') await db.addGradeViews([...new Set(list.map((r) => r.userId))].map((studentId) => ({ studentId, viewerId: user.id, what: 'standing' })));
    const counts = await db.countStanding(filter);
    return {
      termId,
      items: list.map((r) => {
        const u = users.get(r.userId);
        return { userId: r.userId, studentId: u ? u.studentId : '', name: u ? u.name : '', status: r.status, gpax: r.gpax, ca: r.ca, reasonCodes: r.reasonCodes, published: r.published, batchId: r.batchId };
      }),
      total: Object.entries(counts).filter(([k]) => !status || k === status).reduce((a, [, n]) => a + n, 0),
      counts,
      batches: (await db.listStandingBatches({ termId, ...(unitIds ? { unitIds } : {}), limit: 50 })).map((b) => ({ id: b.id, unitId: b.unitId, counts: b.counts, status: b.status, caseId: b.caseId, createdAt: b.createdAt, mine: b.createdBy === user.id })),
    };
  };

  async function draftRows(termId, unitIds) {
    const out = [];
    for (let offset = 0; ; offset += 5000) {
      const list = await db.listStanding({ termId, published: false, unitIds, limit: 5000, offset });
      out.push(...list);
      if (list.length < 5000) break;
    }
    const batches = new Map();
    const keep = [];
    for (const r of out) {
      if (r.batchId) {
        if (!batches.has(r.batchId)) batches.set(r.batchId, await db.getStandingBatch(r.batchId));
        const b = batches.get(r.batchId);
        if (b && !OPEN_BATCH.includes(b.status)) continue;
      }
      keep.push(r);
    }
    return keep;
  }

  const digestOf = (termId, unitId, rows) => sha256({
    termId, unitId, rows: rows.map((r) => [r.userId, r.status, r.gpax === null ? null : Number(r.gpax), Number(r.ca) || 0, r.reasonCodes || []]).sort((a, b) => (a[0] < b[0] ? -1 : 1)),
  });

  svc.submit = async (user, body, { prove }) => {
    if (!svc.can(user)) throw fail(403, 'forbidden');
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, 'invalid_fields', { fields: { body: 'invalid' } });
    for (const k of Object.keys(body)) if (!['termId', 'unitId', 'password', 'code'].includes(k)) throw fail(400, 'invalid_fields', { fields: { [k]: 'unknown_setting' } });
    const termId = typeof body.termId === 'string' && AR.TERM_ID.test(body.termId) ? body.termId : '';
    if (!termId) throw fail(400, 'invalid_fields', { fields: { termId: 'invalid' } });
    const unitId = typeof body.unitId === 'string' ? body.unitId : '';
    if (!unitId || !access.tree().byId.has(unitId)) throw fail(400, 'invalid_fields', { fields: { unitId: 'invalid' } });
    if (!svc.can(user, { unitId })) throw fail(404, 'not_found');
    const unitIds = [...access.tree().descendants(unitId)];
    if (!(await draftRows(termId, unitIds)).length) throw fail(409, 'nothing_to_submit');
    const e = requireEngine();
    await prove();
    return serial(`submit:${termId}`, async () => {
      const rows = await draftRows(termId, unitIds);
      if (!rows.length) throw fail(409, 'nothing_to_submit');
      const counts = {};
      for (const r of rows) counts[r.status] = (counts[r.status] || 0) + 1;
      const batch = { id: newId('sb'), termId, unitId, counts, digest: digestOf(termId, unitId, rows), status: 'pending', caseId: newId('wf'), createdBy: user.id, createdAt: new Date().toISOString() };
      await db.createStandingBatch(batch);
      const attached = await db.setStandingBatch({ termId, userIds: rows.map((r) => r.userId), batchId: batch.id });
      if (attached !== rows.length) {
        await db.updateStandingBatch(batch.id, { status: 'draft' }).catch(() => {});
        throw fail(409, 'standing_changed');
      }
      try {
        await e.start({
          id: batch.caseId, type: TYPE, subjectUserId: user.id, createdBy: user.id, unitId,
          title: { en: `Academic standing ${termId} (${rows.length})`, th: `สถานภาพทางวิชาการ ${termId} (${rows.length})` },
          payload: { batchId: batch.id, termId, count: rows.length, digest: batch.digest },
        });
      } catch (err) {
        await db.updateStandingBatch(batch.id, { status: 'draft' }).catch(() => {});
        throw err;
      }
      audit({ action: 'standing_batch_submitted', name: `${batch.id} ${termId}: ${rows.length}` }, user);
      return { batch: { id: batch.id, status: batch.status, counts, caseId: batch.caseId } };
    });
  };

  svc.withdraw = async (user, id) => {
    const b = typeof id === 'string' && BATCH_ID.test(id) ? await db.getStandingBatch(id) : null;
    if (!b || !svc.can(user, { unitId: b.unitId })) throw fail(404, 'not_found');
    if (b.status !== 'pending') throw fail(409, 'case_closed');
    const e = requireEngine();
    const c = b.caseId && typeof db.getCase === 'function' ? await db.getCase(b.caseId) : null;
    if (c && c.status === 'pending') await e.cancel(c.id, user, { authorised: true });
    const saved = await db.updateStandingBatch(b.id, { status: 'draft' }, { from: 'pending' }).catch(() => db.getStandingBatch(b.id));
    return { batch: { id: saved.id, status: saved.status } };
  };

  async function batchFor(c) {
    const p = c.payload || {};
    const b = typeof p.batchId === 'string' && BATCH_ID.test(p.batchId) ? await db.getStandingBatch(p.batchId) : null;
    return b && b.caseId === c.id ? b : null;
  }

  async function batchRows(b) {
    const out = [];
    for (let offset = 0; ; offset += 5000) {
      const list = await db.listStanding({ termId: b.termId, batchId: b.id, limit: 5000, offset });
      out.push(...list);
      if (list.length < 5000) break;
    }
    return out;
  }

  svc.eligible = async (c, user, step) => {
    const b = await batchFor(c);
    if (!b) return false;
    return approver.eligible(c, user, step, {
      exclude: async (u) => u.id === b.createdBy,
      extraOf: (stepId, spec) => (spec.kind === 'role' ? ['graduation.view'] : spec.kind === 'permission' && String(spec.permission).startsWith('standing.') ? [] : [MANAGE]),
    });
  };

  svc.guard = async (c, { action }) => {
    const b = await batchFor(c);
    if (!b) throw fail(409, 'standing_changed');
    if (action === 'cancel') return;
    const rows = (await batchRows(b)).filter((r) => !r.published);
    if (b.status !== 'pending' || digestOf(b.termId, b.unitId, rows) !== (c.payload || {}).digest) throw fail(409, 'standing_changed');
    if (action !== 'approve') return;
    const terms = await db.listTerms();
    const term = terms.find((t) => t.id === b.termId);
    const upTo = term ? terms.slice(0, terms.indexOf(term) + 1) : [];
    const cfg = svc.config();
    const changed = [];
    for (let i = 0; i < rows.length; i += CHUNK) {
      const part = rows.slice(i, i + CHUNK);
      const users = await namesOf(part.map((r) => r.userId));
      for (const r of part) {
        const student = users.get(r.userId);
        const found = student && term ? (await assessOne(student, upTo, cfg)).get(b.termId) : null;
        const fresh = found ? { userId: r.userId, termId: b.termId, unitId: student.orgUnitId || rootId(), ...found, computedAt: new Date().toISOString() } : null;
        if (!fresh || !same(r, fresh)) changed.push(fresh || { ...r });
      }
    }
    if (!changed.length) return;
    await db.saveStandingRows(changed.map((r) => ({ ...r, batchId: null })));
    await markStale([b.id]);
    throw fail(409, 'standing_changed');
  };

  function tell(person, termId, termName) {
    if (!mail || typeof mail.letter !== 'function' || !person || person.active === false) return;
    try {
      mail.letter(person, { en: `Academic standing for ${termName.en || termId}`, th: `สถานภาพทางวิชาการ ${termName.th || termId}` }, {
        heading: { en: 'Your academic standing is available', th: 'ประกาศสถานภาพทางวิชาการแล้ว' },
        body: { en: [`Your academic standing for ${termName.en || termId} is available. See it in the system.`], th: [`สถานภาพทางวิชาการ ${termName.th || termId} ประกาศแล้ว ดูได้ในระบบ`] },
        rows: [{ en: 'Term', th: 'ภาคเรียน', value: termId }],
        path: '/graduation', button: { en: 'Open the graduation check', th: 'เปิดหน้าตรวจสอบจบ' },
      });
    } catch (err) {
      log.warn(`[standing] could not send a mail: ${err.message}`);
    }
  }

  svc.onDecided = async (c) => {
    const b = await batchFor(c);
    if (!b || b.status !== 'pending') return;
    if (c.status === 'approved') {
      const rows = await batchRows(b);
      await db.publishStanding(b.id);
      await db.updateStandingBatch(b.id, { status: 'published' }, { from: 'pending' }).catch(() => null);
      audit({ action: 'standing_published', name: `${b.id} ${b.termId}: ${rows.length}` }, null);
      const term = (await db.listTerms()).find((t) => t.id === b.termId);
      const name = term && term.name ? term.name : { en: b.termId, th: b.termId };
      const users = await namesOf(rows.map((r) => r.userId));
      for (const r of rows) tell(users.get(r.userId), b.termId, name);
      return;
    }
    const next = c.status === 'returned' || c.status === 'rejected' ? 'returned' : c.status === 'cancelled' ? 'draft' : null;
    if (next) await db.updateStandingBatch(b.id, { status: next }, { from: 'pending' }).catch(() => null);
  };

  svc.hiddenFrom = (c, user) => Boolean(user) && (user.id === c.subjectUserId || user.id === c.createdBy) && approver.held(user);

  svc.honours = async (user, query) => {
    const g = require('../approvals').flowFor(db).graduation;
    if (!g || !g.on()) throw fail(404, 'not_found');
    if (!g.can(user, 'graduation.manage')) throw fail(403, 'forbidden');
    const termId = termOf(query, false);
    const unitIds = g.unitScope(user, ['graduation.manage'], get(query, 'unitId'));
    const { limit, offset } = pageOf(query);
    const withHonours = [];
    for (let from = 0; ; from += 500) {
      const list = await db.listGraduationApplications({ status: ['pending', 'approved'], ...(termId ? { termId } : {}), ...(unitIds ? { unitIds } : {}), limit: 500, offset: from });
      withHonours.push(...list.filter((a) => a.honours));
      if (list.length < 500) break;
    }
    const list = withHonours.slice(offset, offset + limit);
    const curricula = await curriculaOf(db, list);
    const users = await namesOf([...new Set(list.map((a) => a.userId))]);
    return {
      items: list.map((a) => {
        const u = users.get(a.userId);
        return { applicationId: a.id, userId: a.userId, studentId: u ? u.studentId : '', name: u ? u.name : '', curriculumId: a.curriculumId, curriculum: curricula.get(a.curriculumId) || null, termId: a.termId, status: a.status, honours: a.honours };
      }),
      total: withHonours.length,
    };
  };

  svc.recordStatus = async (user, query) => {
    if (!svc.can(user)) throw fail(403, 'forbidden');
    if (!featureOn('studentRecords') || typeof db.getStudentRecord !== 'function') return { items: [], total: 0 };
    const unitIds = scopeOf(user);
    const { limit, offset } = pageOf(query);
    const order = new Map((await db.listTerms()).map((t, i) => [t.id, i]));
    const filter = { published: true, ...(unitIds ? { unitIds } : {}) };
    const retired = new Set();
    for (let from = 0; ; from += 5000) {
      const list = await db.listStanding({ ...filter, status: 'retire', limit: 5000, offset: from });
      for (const r of list) retired.add(r.userId);
      if (list.length < 5000) break;
    }
    const latest = new Map();
    const people = [...retired];
    for (let i = 0; i < people.length; i += CHUNK) {
      const userIds = people.slice(i, i + CHUNK);
      for (let from = 0; ; from += 5000) {
        const list = await db.listStanding({ ...filter, userIds, limit: 5000, offset: from });
        for (const r of list) {
          const cur = latest.get(r.userId);
          if (!cur || (order.get(r.termId) || 0) > (order.get(cur.termId) || 0)) latest.set(r.userId, r);
        }
        if (list.length < 5000) break;
      }
    }
    const out = [];
    const last = [...latest.values()].filter((r) => r.status === 'retire');
    for (let i = 0; i < last.length; i += CHUNK) {
      const part = last.slice(i, i + CHUNK);
      const records = new Map((await db.listStudentRecords({ userIds: part.map((r) => r.userId), limit: part.length })).map((x) => [x.userId, x]));
      for (const r of part) {
        const open = (records.get(r.userId) || {}).open || {};
        if (open.status !== 'dismissed') out.push({ r, status: open.status || null });
      }
    }
    const pageRows = out.slice(offset, offset + limit);
    const users = await namesOf(pageRows.map((x) => x.r.userId));
    return {
      items: pageRows.map(({ r, status }) => {
        const u = users.get(r.userId);
        return { userId: r.userId, studentId: u ? u.studentId : '', name: u ? u.name : '', termId: r.termId, current: status, want: 'dismissed' };
      }),
      total: out.length,
    };
  };

  svc.exportRows = async (user, query) => {
    const scope = scopeOf(user);
    if (scope && !scope.length) return [];
    const termId = get(query, 'termId');
    const rows = [];
    const seen = new Set();
    for (let offset = 0; ; offset += 1000) {
      const list = await db.listStanding({ ...(AR.TERM_ID.test(termId) ? { termId } : {}), ...(scope ? { unitIds: scope } : {}), limit: 1000, offset });
      const users = await namesOf([...new Set(list.map((r) => r.userId))]);
      for (const r of list) {
        const u = users.get(r.userId);
        if (!u || u.id === user.id) continue;
        rows.push({ term_id: r.termId, student_id: u.studentId || '', status: r.status, gpax: r.gpax === null ? '' : r.gpax, ca: r.ca === null ? '' : r.ca, published: r.published });
        seen.add(u.id);
      }
      if (list.length < 1000 || offset >= 20000) break;
    }
    if (seen.size && typeof db.addGradeViews === 'function') await db.addGradeViews([...seen].map((studentId) => ({ studentId, viewerId: user.id, what: 'standing' })));
    return rows;
  };

  svc.scope = async (user) => {
    if (!svc.can(user)) throw fail(403, 'forbidden');
    const scope = scopeOf(user);
    const units = access.tree().list.filter((u) => u.active !== false && (scope === null || scope.includes(u.id)));
    return {
      terms: await db.listTerms(), currentTermId: await academics.currentTermId(),
      units: units.map((u) => ({ id: u.id, code: u.code, kind: u.kind, name: u.name, parentId: u.parentId || null })),
    };
  };

  svc.session = async (user) => ({ own: access.is.student(user), office: svc.can(user), settings: svc.can(user, { unitId: rootId() }) });

  return svc;
}

function describe(c) {
  const p = c.payload || {};
  return [
    { key: 'batchId', label: { en: 'Batch', th: 'ชุด' }, value: String(p.batchId || '') },
    { label: { en: 'Term', th: 'ภาคเรียน' }, value: String(p.termId || '') },
    { label: { en: 'Students', th: 'จำนวนนักศึกษา' }, value: String(p.count || 0) },
  ];
}

const href = (c) => `/standing?case=${encodeURIComponent(c.id)}`;

module.exports = { createStandingService, describe, href, TYPE, MANAGE, FEATURE };
