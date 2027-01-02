'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('../http');
const AR = require('../academics/rules');
const { sha256 } = require('../grades/digest');
const { createApprover } = require('../graduation/approver');
const T = require('./types');

const TYPE = 'competency.results';
const MANAGE = 'competency.manage';
const APPROVE = 'competency.approve';
const FEATURE = 'competency';
const BATCH_ID = /^cb_[A-Za-z0-9_-]{8,40}$/;
const RESULT_ID = /^cr_[A-Za-z0-9_-]{8,40}$/;
const USER_ID = /^[A-Za-z0-9._:-]{1,80}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const STATUSES = ['open', 'pending', 'approved', 'returned', 'rejected', 'withdrawn'];
const EDITABLE = ['open', 'returned'];
const MAX_ITEMS = 200;
const MAX_BATCH = 5000;
const PAGE_MAX = 200;

const newId = (prefix) => `${prefix}_${crypto.randomBytes(12).toString('base64url')}`;
const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const validDate = (s) => typeof s === 'string' && DATE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

function createCompetencyService({ db, settings, access, features = null, engine = () => null, log = console }) {
  const approver = createApprover({ db, access });
  const featureOn = (key) => !features || typeof features.on !== 'function' || features.on(key);
  const svc = {};
  const fail = (status, code, extra = null) => {
    const err = new HttpError(status, code);
    if (extra) Object.assign(err, extra);
    return err;
  };
  const invalid = (fields) => fail(400, 'invalid_fields', { fields });
  const get = (query, k) => (query && typeof query.get === 'function' ? query.get(k) || '' : '');
  const audit = (entry, by) => settings.audit({ ...entry, by: by ? by.id : 'system', byName: by ? by.name || '' : 'system' });
  const requireEngine = () => {
    const e = engine();
    if (!e || typeof e.ready !== 'function' || !e.ready()) throw fail(409, 'approval_unavailable');
    return e;
  };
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

  svc.supported = () => ['listCompetencyTypes', 'getCompetencyType', 'saveCompetencyType', 'getCompetencyBatch', 'listCompetencyBatches', 'countCompetencyBatches', 'saveCompetencyBatch',
    'replaceCompetencyResults', 'listCompetencyResults', 'settleCompetencyResults'].every((m) => typeof db[m] === 'function');
  svc.on = () => svc.supported() && featureOn(FEATURE);
  svc.can = (user, right, target) => approver.can(user, right, target);
  svc.anyStaff = (user) => svc.can(user, MANAGE) || svc.can(user, APPROVE);
  const rootId = () => access.tree().rootId;

  function scopeOf(user, rights) {
    const sets = rights.filter((k) => svc.can(user, k)).map((k) => access.scopeUnits(user, k));
    if (!sets.length) return [];
    if (sets.some((s) => s === null)) return null;
    return [...new Set(sets.flat())];
  }

  async function namesOf(ids) {
    const list = ids.length ? await db.listUsers({ ids, limit: ids.length }) : [];
    return new Map(list.map((u) => [u.id, u]));
  }

  const typeOut = (t) => ({ key: t.key, name: t.name, parts: t.parts, pass: t.pass, certificate: t.certificate, active: t.active, version: t.version, updatedAt: t.updatedAt });

  svc.types = async (user) => {
    if (!svc.anyStaff(user)) throw fail(403, 'forbidden');
    return { types: (await db.listCompetencyTypes()).map(typeOut), canEdit: svc.can(user, MANAGE, { unitId: rootId() }) };
  };

  svc.saveType = async (user, body, { prove }) => {
    if (!svc.can(user, MANAGE, { unitId: rootId() })) throw fail(403, 'forbidden');
    const { password, code, ...given } = isPlain(body) ? body : {};
    const next = T.readType(given);
    const cur = await db.getCompetencyType(next.key);
    const expected = cur ? cur.version : 0;
    if (given.version !== undefined && given.version !== expected) throw fail(409, 'type_changed');
    if (cur && given.version === undefined) throw fail(409, 'type_changed');
    await prove();
    let saved;
    try {
      saved = await db.saveCompetencyType({ ...next, updatedBy: user.id }, { expectedVersion: expected });
    } catch (err) {
      if (err && err.code === 'SCX_CONFLICT') throw fail(409, 'type_changed');
      throw err;
    }
    audit({ action: 'competency_type_changed', name: `${saved.key} v${saved.version}` }, user);
    return { type: typeOut(saved) };
  };

  const typeCopy = (t) => ({ key: t.key, name: t.name, parts: t.parts, pass: t.pass, certificate: t.certificate, version: t.version });

  const partsFit = (type, parts) => isPlain(parts) && Object.keys(parts).every((k) => type.parts.some((p) => p.key === k))
    && type.parts.every((p) => parts[p.key] === undefined || parts[p.key] === null || (typeof parts[p.key] === 'number' && Number.isFinite(parts[p.key]) && parts[p.key] >= 0 && parts[p.key] <= p.max))
    && Object.values(parts).some((v) => v !== null && v !== undefined);

  function digestOf(batch, type, results) {
    return sha256({
      batchId: batch.id, typeKey: batch.typeKey, type: { parts: type.parts, pass: type.pass, version: type.version },
      rows: results.map((r) => [r.userId, r.takenOn, r.parts || {}]).sort((a, b) => (`${a[0]}|${a[1]}` < `${b[0]}|${b[1]}` ? -1 : 1)),
    });
  }

  async function resultsOf(batchId) {
    const out = [];
    for (let offset = 0; ; offset += 5000) {
      const list = await db.listCompetencyResults({ batchId, limit: 5000, offset });
      out.push(...list);
      if (list.length < 5000) break;
    }
    return out;
  }

  async function batchOr404(user, id, rights = [MANAGE, APPROVE]) {
    const b = typeof id === 'string' && BATCH_ID.test(id) ? await db.getCompetencyBatch(id) : null;
    if (!b || !rights.some((k) => svc.can(user, k, { unitId: b.unitId }))) throw fail(404, 'not_found');
    return b;
  }

  async function batchOut(b, { withRows = false } = {}) {
    const out = { id: b.id, typeKey: b.typeKey, unitId: b.unitId, type: b.type, count: b.count || 0, status: b.status, caseId: b.caseId, createdBy: b.createdBy, createdAt: b.createdAt, version: b.version };
    if (!withRows) return out;
    const results = await resultsOf(b.id);
    const users = await namesOf([...new Set(results.map((r) => r.userId))]);
    const type = await db.getCompetencyType(b.typeKey);
    out.items = results.map((r) => {
      const u = users.get(r.userId);
      return { id: r.id, userId: r.userId, studentId: u ? u.studentId : '', name: u ? u.name : '', takenOn: r.takenOn, parts: r.parts, total: r.total, status: r.status, passed: r.status === 'current' ? r.passed : null };
    });
    out.currentDigest = type ? digestOf(b, typeCopy(type), results) : '';
    out.currentType = type ? typeCopy(type) : null;
    return out;
  }

  svc.batches = async (user, query) => {
    if (!svc.anyStaff(user)) throw fail(403, 'forbidden');
    const status = get(query, 'status');
    if (status && !STATUSES.includes(status)) throw invalid({ status: 'invalid' });
    const unitIds = scopeOf(user, [MANAGE, APPROVE]);
    const limit = Math.max(1, Math.min(PAGE_MAX, Math.floor(Number(get(query, 'limit')) || 50)));
    const offset = Math.max(0, Math.floor(Number(get(query, 'offset')) || 0));
    const filter = { ...(status ? { status } : {}), ...(unitIds ? { unitIds } : {}) };
    const list = await db.listCompetencyBatches({ ...filter, limit, offset });
    return { items: await Promise.all(list.map((b) => batchOut(b))), total: await db.countCompetencyBatches(filter) };
  };

  svc.batch = async (user, id) => ({ batch: await batchOut(await batchOr404(user, id), { withRows: true }) });

  svc.createBatch = async (user, body) => {
    if (!svc.can(user, MANAGE)) throw fail(403, 'forbidden');
    if (!isPlain(body)) throw invalid({ body: 'invalid' });
    for (const k of Object.keys(body)) if (!['typeKey', 'unitId'].includes(k)) throw invalid({ [k]: 'unknown_setting' });
    const type = typeof body.typeKey === 'string' && T.KEY.test(body.typeKey) ? await db.getCompetencyType(body.typeKey) : null;
    if (!type || type.active === false) throw invalid({ typeKey: 'invalid' });
    const unitId = typeof body.unitId === 'string' && access.tree().byId.has(body.unitId) ? body.unitId : '';
    if (!unitId) throw invalid({ unitId: 'invalid' });
    if (!svc.can(user, MANAGE, { unitId })) throw fail(404, 'not_found');
    const batch = { id: newId('cb'), typeKey: type.key, unitId, type: typeCopy(type), count: 0, digest: '', editors: [user.id], status: 'open', caseId: null, createdBy: user.id, createdAt: new Date().toISOString() };
    const saved = await db.saveCompetencyBatch(batch, { expectedVersion: 0 });
    return { batch: await batchOut(saved) };
  };

  async function studentByNumber(raw, cache) {
    const key = String(raw || '').normalize('NFC').trim();
    if (!key || key.length > 32) return null;
    if (!cache.has(key)) {
      const u = typeof db.findUserByLogin === 'function' ? await db.findUserByLogin(key) : null;
      cache.set(key, u && String(u.studentId || '').toLowerCase() === key.toLowerCase() && access.is.student(u) ? u : null);
    }
    return cache.get(key);
  }

  function readParts(type, raw, at, fields) {
    if (!isPlain(raw)) {
      fields[`${at}.parts`] = 'invalid';
      return null;
    }
    const out = {};
    for (const k of Object.keys(raw)) if (!type.parts.some((p) => p.key === k)) fields[`${at}.parts.${k}`] = 'unknown_part';
    for (const p of type.parts) {
      const v = raw[p.key];
      if (v === undefined || v === null || v === '') {
        out[p.key] = null;
        continue;
      }
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > p.max || Math.abs(Math.round(v * 100) - v * 100) > 1e-7) fields[`${at}.parts.${p.key}`] = 'invalid';
      else out[p.key] = v;
    }
    if (Object.values(out).every((v) => v === null)) fields[`${at}.parts`] = 'required';
    return out;
  }

  svc.fill = async (user, batch, items, { cache = new Map(), source = 'entry', expectedVersion = null, withRows = true } = {}) => {
    if (!batch || !svc.can(user, MANAGE, { unitId: batch.unitId })) throw fail(404, 'not_found');
    const fields = {};
    const today = AR.today(AR.settingsOf(settings).timezone);
    const live = await db.getCompetencyType(batch.typeKey);
    const type = live && live.active !== false ? typeCopy(live) : batch.type;
    const tree = access.tree();
    const rows = [];
    for (let i = 0; i < items.length; i += 1) {
      const it = items[i];
      const at = `items.${i}`;
      if (!isPlain(it)) {
        fields[at] = 'invalid';
        continue;
      }
      for (const k of Object.keys(it)) if (!['studentId', 'takenOn', 'parts'].includes(k)) fields[`${at}.${k}`] = 'unknown_setting';
      const student = await studentByNumber(it.studentId, cache);
      if (!student) {
        fields[`${at}.studentId`] = batch.unitId === tree.rootId ? 'unknown_reference' : 'out_of_scope';
        continue;
      }
      if (!tree.covers(batch.unitId, student.orgUnitId || tree.rootId) || student.id === user.id) {
        fields[`${at}.studentId`] = 'out_of_scope';
        continue;
      }
      if (!validDate(it.takenOn) || it.takenOn > today) fields[`${at}.takenOn`] = 'invalid';
      const remove = it.parts === null;
      const parts = remove ? null : readParts(type, it.parts, at, fields);
      rows.push({ userId: student.id, takenOn: it.takenOn, parts, remove });
    }
    if (Object.keys(fields).length) throw invalid(fields);
    const keyOf = (r) => `${r.userId}|${r.takenOn}`;
    if (new Set(rows.map(keyOf)).size !== rows.length) throw invalid({ items: 'duplicate' });
    return serial(`batch:${batch.id}`, async () => {
      const cur = await db.getCompetencyBatch(batch.id);
      if (!cur || !EDITABLE.includes(cur.status)) throw fail(409, 'batch_locked');
      if (expectedVersion !== null && cur.version !== expectedVersion) throw fail(409, 'batch_changed');
      const merged = new Map((await resultsOf(cur.id)).map((r) => [keyOf(r), r]));
      for (const r of rows) {
        if (r.remove) merged.delete(keyOf(r));
        else merged.set(keyOf(r), { userId: r.userId, typeKey: cur.typeKey, takenOn: r.takenOn, parts: r.parts, total: T.totalOf(r.parts), typeVersion: type.version, source });
      }
      if (merged.size > MAX_BATCH) throw invalid({ items: 'too_many' });
      let out;
      try {
        out = await db.replaceCompetencyResults(cur.id, { batchVersion: cur.version, results: [...merged.values()].map((r) => ({ ...r, id: r.id, typeKey: cur.typeKey, typeVersion: r.typeVersion || type.version, source: r.source || source })) });
      } catch (err) {
        if (err && err.code === 'SCX_CONFLICT') throw fail(409, 'batch_changed');
        throw err;
      }
      const editors = [...new Set([...(out.batch.editors || []), user.id])];
      const saved = await db.saveCompetencyBatch({ ...out.batch, editors, type }, { expectedVersion: out.batch.version });
      return { batch: await batchOut(saved, { withRows }) };
    });
  };

  svc.saveResults = async (user, id, body) => {
    const batch = await batchOr404(user, id, [MANAGE]);
    if (!isPlain(body)) throw invalid({ body: 'invalid' });
    for (const k of Object.keys(body)) if (!['version', 'items'].includes(k)) throw invalid({ [k]: 'unknown_setting' });
    if (!Number.isInteger(body.version)) throw invalid({ version: 'invalid' });
    if (!Array.isArray(body.items) || !body.items.length || body.items.length > MAX_ITEMS) throw invalid({ items: 'invalid' });
    if (!EDITABLE.includes(batch.status)) throw fail(409, 'batch_locked');
    return svc.fill(user, batch, body.items, { expectedVersion: body.version });
  };

  svc.submit = async (user, id, body, { prove }) => {
    const batch = await batchOr404(user, id, [MANAGE]);
    if (!isPlain(body)) throw invalid({ body: 'invalid' });
    for (const k of Object.keys(body)) if (!['version', 'digest', 'password', 'code'].includes(k)) throw invalid({ [k]: 'unknown_setting' });
    if (!Number.isInteger(body.version) || typeof body.digest !== 'string' || !DIGEST.test(body.digest)) throw invalid({ version: 'invalid' });
    return serial(`batch:${batch.id}`, async () => {
      const cur = await db.getCompetencyBatch(batch.id);
      if (!EDITABLE.includes(cur.status)) throw fail(409, 'batch_locked');
      if (cur.version !== body.version) throw fail(409, 'batch_changed');
      const type = await db.getCompetencyType(cur.typeKey);
      if (!type || type.active === false) throw fail(409, 'results_changed');
      const results = await resultsOf(cur.id);
      if (!results.length) throw fail(409, 'nothing_to_submit');
      const copy = typeCopy(type);
      const digest = digestOf(cur, copy, results);
      if (digest !== body.digest || !results.every((r) => partsFit(copy, r.parts))) throw fail(409, 'results_changed');
      const e = requireEngine();
      await prove();
      const caseId = newId('wf');
      const saved = await db.saveCompetencyBatch({ ...cur, type: copy, digest, count: results.length, status: 'pending', caseId }, { expectedVersion: cur.version });
      try {
        await e.start({
          id: caseId, type: TYPE, subjectUserId: user.id, createdBy: user.id, unitId: cur.unitId,
          title: { en: `Competency results ${cur.typeKey} (${results.length})`, th: `ผลสอบวัดสมรรถนะ ${cur.typeKey} (${results.length})` },
          payload: { batchId: cur.id, typeKey: cur.typeKey, count: results.length, digest },
        });
      } catch (err) {
        await db.saveCompetencyBatch({ ...saved, status: 'open', caseId: null }, { expectedVersion: saved.version }).catch(() => {});
        throw err;
      }
      audit({ action: 'competency_batch_submitted', name: `${cur.id} ${cur.typeKey}: ${results.length}` }, user);
      return { batch: await batchOut(await db.getCompetencyBatch(cur.id)), caseId };
    });
  };

  svc.withdraw = async (user, id) => {
    const batch = await batchOr404(user, id, [MANAGE]);
    return serial(`batch:${batch.id}`, async () => {
      const cur = await db.getCompetencyBatch(batch.id);
      if (!['open', 'returned', 'pending'].includes(cur.status)) throw fail(409, 'case_closed');
      if (cur.status === 'pending') {
        const e = requireEngine();
        const c = cur.caseId && typeof db.getCase === 'function' ? await db.getCase(cur.caseId) : null;
        if (c && c.status === 'pending') await e.cancel(c.id, user, { authorised: true });
      }
      const fresh = await db.getCompetencyBatch(cur.id);
      const saved = await db.saveCompetencyBatch({ ...fresh, status: 'withdrawn' }, { expectedVersion: fresh.version });
      await db.settleCompetencyResults(cur.id, { status: 'void' });
      return { batch: await batchOut(saved) };
    });
  };

  async function batchFor(c) {
    const p = c.payload || {};
    const b = typeof p.batchId === 'string' && BATCH_ID.test(p.batchId) ? await db.getCompetencyBatch(p.batchId) : null;
    return b && b.caseId === c.id ? b : null;
  }

  svc.eligible = async (c, user, step) => {
    const b = await batchFor(c);
    if (!b) return false;
    return approver.eligible(c, user, step, {
      exclude: async (u) => (b.editors || []).includes(u.id) || u.id === b.createdBy,
      extraOf: (stepId, spec) => (spec.kind === 'permission' && String(spec.permission).startsWith('competency.') ? [] : [APPROVE]),
    });
  };

  svc.guard = async (c, { action }) => {
    const b = await batchFor(c);
    if (!b) throw fail(409, 'results_changed');
    if (action === 'cancel') return;
    if (b.status !== 'pending' || digestOf(b, b.type, await resultsOf(b.id)) !== (c.payload || {}).digest) throw fail(409, 'results_changed');
  };

  svc.onDecided = async (c) => {
    const b = await batchFor(c);
    if (!b || b.status !== 'pending') return;
    const set = (status) => db.saveCompetencyBatch({ ...b, status }, { expectedVersion: b.version });
    if (c.status === 'approved') {
      const results = await resultsOf(b.id);
      const passed = Object.fromEntries(results.map((r) => [r.id, T.passedOf(b.type, r.parts)]));
      await db.settleCompetencyResults(b.id, { status: 'current', passed, at: new Date().toISOString() });
      await set('approved');
      audit({ action: 'competency_results_approved', name: `${b.id} ${b.typeKey}: ${results.length}` }, null);
    } else if (c.status === 'returned') await set('returned');
    else if (c.status === 'rejected') {
      await db.settleCompetencyResults(b.id, { status: 'void' });
      await set('rejected');
    } else if (c.status === 'cancelled') {
      await db.settleCompetencyResults(b.id, { status: 'void' });
      await set('withdrawn');
    }
  };

  svc.hiddenFrom = (c, user) => Boolean(user) && (user.id === c.subjectUserId || user.id === c.createdBy) && approver.held(user);

  async function testsFor(userId, { docgen = false } = {}) {
    const types = new Map((await db.listCompetencyTypes()).map((t) => [t.key, t]));
    const results = await db.listCompetencyResults({ userId, status: 'current', limit: 2000 });
    const out = new Map();
    for (const r of results) {
      const t = types.get(r.typeKey);
      if (!t) continue;
      if (!out.has(t.key)) out.set(t.key, { typeKey: t.key, name: t.name, parts: t.parts.filter((p) => p.max > 0).map((p) => ({ key: p.key, name: p.name, max: p.max })), attempts: [] });
      const keys = new Set(t.parts.map((p) => p.key));
      out.get(t.key).attempts.push({
        id: r.id, takenOn: r.takenOn, parts: Object.fromEntries(Object.entries(r.parts || {}).filter(([k]) => keys.has(k))), total: r.total, passed: r.passed === true, canPrint: docgen && t.certificate === true,
      });
    }
    for (const t of out.values()) t.attempts.sort((a, b) => String(a.takenOn).localeCompare(String(b.takenOn)));
    return [...out.values()].sort((a, b) => a.typeKey.localeCompare(b.typeKey));
  }

  svc.me = async (user) => {
    if (!access.is.student(user)) throw fail(403, 'forbidden');
    return { tests: await testsFor(user.id, { docgen: featureOn('docgen') }) };
  };

  svc.studentFor = async (user, userId) => {
    const student = typeof userId === 'string' && USER_ID.test(userId) ? await db.findUserById(userId) : null;
    if (!student || !access.is.student(student) || student.id === user.id || ![MANAGE, APPROVE].some((k) => svc.can(user, k, student))) throw fail(404, 'not_found');
    return { student: { id: student.id, name: student.name, studentId: student.studentId }, tests: await testsFor(student.id) };
  };

  svc.printable = async (user, resultId) => {
    if (!access.is.student(user)) throw fail(403, 'forbidden');
    if (typeof resultId !== 'string' || !RESULT_ID.test(resultId)) throw fail(404, 'not_found');
    const r = (await db.listCompetencyResults({ userId: user.id, status: 'current', limit: 2000 })).find((x) => x.id === resultId);
    const t = r ? await db.getCompetencyType(r.typeKey) : null;
    if (!r || !t || t.certificate !== true) throw fail(404, 'not_found');
    return { result: r, type: t };
  };

  svc.resultFor = async (subject, resultId) => {
    if (typeof resultId !== 'string' || !RESULT_ID.test(resultId) || !subject) return null;
    const r = (await db.listCompetencyResults({ userId: subject.id, status: 'current', limit: 2000 })).find((x) => x.id === resultId);
    const t = r ? await db.getCompetencyType(r.typeKey) : null;
    return r && t && t.certificate === true ? { result: r, type: t } : null;
  };

  svc.exportRows = async (user) => {
    const unitIds = scopeOf(user, [MANAGE]);
    if (unitIds && !unitIds.length) return [];
    const rows = [];
    for (let offset = 0; ; offset += 200) {
      const batches = await db.listCompetencyBatches({ status: 'approved', ...(unitIds ? { unitIds } : {}), limit: 200, offset });
      for (const b of batches) {
        const results = (await resultsOf(b.id)).filter((r) => r.status === 'current');
        const users = await namesOf([...new Set(results.map((r) => r.userId))]);
        for (const r of results) {
          const u = users.get(r.userId);
          if (!u || u.id === user.id) continue;
          const parts = (b.type.parts || []).slice(0, 6);
          const row = { student_id: u.studentId || '', type_key: r.typeKey, taken_on: r.takenOn };
          for (let i = 0; i < 6; i += 1) row[`part${i + 1}`] = parts[i] && r.parts[parts[i].key] !== null && r.parts[parts[i].key] !== undefined ? r.parts[parts[i].key] : '';
          rows.push(row);
        }
        if (rows.length > 20000) throw fail(409, 'export_too_large');
      }
      if (batches.length < 200) break;
    }
    return rows;
  };

  svc.importScopeOf = (user, student) => {
    const tree = access.tree();
    const scopes = access.scopeUnits(user, MANAGE);
    if (scopes === null) return tree.rootId;
    const unit = student.orgUnitId || tree.rootId;
    const covering = scopes.filter((s) => tree.covers(s, unit));
    return covering.length ? covering.reduce((a, b) => (tree.covers(a, b) ? a : b)) : null;
  };

  svc.importBatchFor = async (user, typeKey, students) => {
    if (!svc.can(user, MANAGE)) return null;
    const type = await db.getCompetencyType(typeKey);
    if (!type || type.active === false) return null;
    const tree = access.tree();
    const units = [...new Set(students.map((u) => u.orgUnitId || tree.rootId))];
    const open = (await db.listCompetencyBatches({ typeKey, status: EDITABLE, limit: 200 }))
      .find((b) => b.createdBy === user.id && svc.can(user, MANAGE, { unitId: b.unitId }) && units.every((u) => tree.covers(b.unitId, u)));
    if (open) return open;
    const scopes = access.scopeUnits(user, MANAGE);
    const unitId = scopes === null ? tree.rootId : scopes.find((s) => units.every((u) => tree.covers(s, u)));
    if (!unitId) return null;
    return db.saveCompetencyBatch({ id: newId('cb'), typeKey, unitId, type: typeCopy(type), count: 0, digest: '', editors: [user.id], status: 'open', caseId: null, createdBy: user.id, createdAt: new Date().toISOString() }, { expectedVersion: 0 });
  };

  svc.seed = () => T.seedTypes({ db, settings, log });
  svc.scope = async (user) => {
    if (!svc.anyStaff(user)) throw fail(403, 'forbidden');
    const scope = scopeOf(user, [MANAGE]);
    const units = access.tree().list.filter((u) => u.active !== false && (scope === null || scope.includes(u.id)));
    return { units: units.map((u) => ({ id: u.id, code: u.code, kind: u.kind, name: u.name, parentId: u.parentId || null })) };
  };

  svc.session = async (user) => ({ own: access.is.student(user), office: svc.anyStaff(user) });
  svc.studentByNumber = studentByNumber;
  return svc;
}

function describe(c) {
  const p = c.payload || {};
  return [
    { key: 'batchId', label: { en: 'Batch', th: 'ชุด' }, value: String(p.batchId || '') },
    { label: { en: 'Test', th: 'การสอบ' }, value: String(p.typeKey || '') },
    { label: { en: 'Results', th: 'จำนวนผลสอบ' }, value: String(p.count || 0) },
  ];
}

const href = (c) => `/competency?case=${encodeURIComponent(c.id)}`;

module.exports = { createCompetencyService, describe, href, TYPE, MANAGE, APPROVE, FEATURE };
