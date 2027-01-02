'use strict';

const { evaluate, ACTIONS, ADDS } = require('./rules');

const TYPES = { request: 'registration.request', import: 'registration.import' };
const MAX_ITEMS = 20;
const REQUEST_ID = /^rr_[0-9a-f-]{36}$/;
const STATUSES = ['pending', 'applied', 'partly_applied', 'rejected', 'returned', 'withdrawn', 'stale'];
const CLOSED = { cancelled: 'withdrawn', rejected: 'rejected', returned: 'returned' };
const NAMED = new Set(['advisor', 'context']);

const currentStep = (c) => (c.steps || []).find((s) => s.status === 'active') || (c.steps || []).find((s) => s.status === 'waiting') || null;

function targetsOf(c, user, step) {
  if (step && step.stepId) return [step.stepId];
  const active = (c.steps || []).filter((s) => s.status === 'active');
  const mine = active.filter((s) => (s.assignees || []).includes(user.id));
  const list = mine.length ? mine : active.length ? active : [currentStep(c)].filter(Boolean);
  return list.map((s) => s.stepId);
}

const personal = (step) => (step && Array.isArray(step.approvers) ? step.approvers : []).some((a) => a && NAMED.has(a.kind));

function reviewersOf(steps) {
  const list = (steps || []).filter((s) => s.status !== 'skipped');
  const extra = list.filter((s) => s.onlyIf === 'exceptions');
  return (extra.length ? extra : list).map((s) => s.name).filter(Boolean);
}

const joined = (names, lang) => names.map((n) => n[lang] || n.en || '').filter(Boolean).join(' · ');

function describe(c) {
  const p = c.payload || {};
  const ex = (c.context && Array.isArray(c.context.exceptions)) ? c.context.exceptions : [];
  const who = reviewersOf(c.steps);
  return [
    { key: 'requestId', label: { en: 'Request', th: 'คำขอ' }, value: String(p.requestId || '') },
    { label: { en: 'Term', th: 'ภาคเรียน' }, value: String(p.termId || '') },
    { label: { en: 'Items', th: 'จำนวนรายการ' }, value: String(p.count || 0) },
    ...(ex.length ? [{ label: { en: `For ${joined(who, 'en')} to consider`, th: `ให้${joined(who, 'th')}พิจารณา` }, value: ex.join(', ') }] : []),
  ];
}

function createRequests(svc) {
  const { db, access } = svc;
  const R = svc.rights;

  const titleOf = (type, info) => (type === TYPES.import
    ? { en: `Registration import ${info.termId} (${info.count})`, th: `นำเข้าการลงทะเบียน ${info.termId} (${info.count})` }
    : { en: `Course registration ${info.termId} (${info.count})`, th: `ลงทะเบียนรายวิชา ${info.termId} (${info.count})` });

  const starting = new Map();

  async function requestFor(c) {
    if (c && starting.has(c.id)) return starting.get(c.id);
    const p = (c && c.payload) || {};
    const r = typeof p.requestId === 'string' && REQUEST_ID.test(p.requestId) ? await db.getRegRequest(p.requestId) : null;
    return r && r.caseId === c.id ? r : null;
  }

  async function startCase(request, { creator, unitId, save = null }) {
    const e = svc.requireEngine();
    const type = request.source === 'import' ? TYPES.import : TYPES.request;
    return e.start({
      id: request.caseId,
      save,
      type,
      subjectUserId: request.userId,
      createdBy: creator.id,
      unitId,
      title: titleOf(type, { termId: request.termId, count: request.items.length }),
      payload: { requestId: request.id, termId: request.termId, count: request.items.length, digest: request.digest },
      context: type === TYPES.request ? { exceptions: request.exceptions } : {},
    });
  }

  function readItems(list) {
    if (!Array.isArray(list)) throw svc.invalid({ items: 'invalid' });
    if (list.length > MAX_ITEMS) throw svc.fail(400, 'too_many');
    const out = [];
    const seen = new Set();
    for (const x of list) {
      if (!x || typeof x !== 'object' || Array.isArray(x) || Object.keys(x).some((k) => !['action', 'sectionId'].includes(k))) throw svc.invalid({ items: 'invalid' });
      if (!ACTIONS.includes(x.action) || typeof x.sectionId !== 'string' || !x.sectionId || x.sectionId.length > 120) throw svc.invalid({ items: 'invalid' });
      const key = `${x.action}|${x.sectionId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ action: x.action, sectionId: x.sectionId });
    }
    return out;
  }

  function onlyKeys(body, keys) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw svc.invalid({ body: 'invalid' });
    for (const k of Object.keys(body)) if (!keys.includes(k)) throw svc.invalid({ [k]: 'unknown_setting' });
  }

  async function termOrFail(termId) {
    const t = svc.termOf(termId);
    if (!(await db.listTerms()).some((x) => x.id === t)) throw svc.invalid({ termId: 'unknown' });
    return t;
  }

  const itemsFrom = (details, extra = {}) => details.map((d) => ({
    itemId: d.itemId, action: d.action, sectionId: d.sectionId, courseCode: d.courseCode, credits: d.credits, baseStatus: d.baseStatus, result: 'pending', code: null, ...extra,
  }));

  function refuse(ev) {
    const first = ev.refusals.find((x) => x.code === 'window_closed') || ev.refusals[0];
    const code = first.code.startsWith('blocked:') ? 'blocked' : first.code;
    return svc.fail(409, code, { checks: ev.checks, blocks: ev.blocks.map((b) => ({ code: b.code, link: b.link })) });
  }

  async function draftOf(userId, termId) {
    return (await db.listRegRequests({ userId, termId, status: 'draft', limit: 1 }))[0] || null;
  }

  async function saveCart(user, body) {
    svc.requireStudent(user);
    onlyKeys(body, ['termId', 'version', 'items']);
    const termId = await termOrFail(body.termId);
    const wanted = readItems(body.items);
    return svc.serial(`cart:${user.id}`, async () => {
      const draft = await draftOf(user.id, termId);
      const expected = draft ? draft.version : 0;
      if (body.version !== expected) throw svc.fail(409, 'cart_changed');
      return writeDraft(user, termId, draft, wanted, replacedBy(draft));
    });
  }

  const replacedBy = (draft) => [...new Set((draft ? draft.items : []).flatMap((x) => x.replaces || []))];

  async function writeDraft(user, termId, draft, wanted, replaces) {
    const expected = draft ? draft.version : 0;
    const before = new Map((draft ? draft.items : []).map((x) => [`${x.action}|${x.sectionId}`, x.itemId]));
    const items = wanted.map((x) => ({ ...x, itemId: before.get(`${x.action}|${x.sectionId}`) || svc.newId('ri_') }));
    const ev = await evaluate(svc, { student: user, termId, items });
    const r = {
      id: draft ? draft.id : svc.newId('rr_'), userId: user.id, termId, items: itemsFrom(ev.details, { baseStatus: null, ...(replaces.length ? { replaces } : {}) }), exceptions: ev.exceptions, status: 'draft', caseId: null,
      source: 'student', createdBy: user.id, unitId: null, expiresAt: null,
    };
    r.digest = svc.digestOf(r);
    let saved;
    try {
      saved = await db.saveRegRequest(r, { expectedVersion: expected });
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'cart_changed');
      throw err;
    }
    return { cart: svc.requestOut(saved), checks: ev.checks };
  }

  async function revise(user, id) {
    svc.requireStudent(user);
    const r = typeof id === 'string' && REQUEST_ID.test(id) ? await db.getRegRequest(id) : null;
    if (!r || r.userId !== user.id || r.source === 'import' || r.status === 'draft') throw svc.fail(404, 'not_found');
    return svc.serial(`cart:${user.id}`, async () => {
      const now = await db.getRegRequest(r.id);
      if (now.status !== 'returned') throw svc.fail(409, 'case_closed');
      const draft = await draftOf(user.id, now.termId);
      const wanted = readItems([...(draft ? draft.items : []), ...now.items].map((x) => ({ action: x.action, sectionId: x.sectionId })));
      return writeDraft(user, now.termId, draft, wanted, [...new Set([...replacedBy(draft), now.id])]);
    });
  }

  async function closeReplaced(user, ids) {
    for (const id of ids) {
      const old = await db.getRegRequest(id);
      if (!old || old.userId !== user.id || !['returned', 'withdrawn'].includes(old.status)) continue;
      if (old.status === 'returned') await db.saveRegRequest({ ...old, status: 'withdrawn' }, { expectedVersion: old.version });
      const c = old.caseId && typeof db.getCase === 'function' ? await db.getCase(old.caseId) : null;
      if (c && c.status === 'returned') await svc.requireEngine().cancel(c.id, user);
    }
  }

  function seatsOf(request) {
    const adds = request.items.filter((x) => ADDS.includes(x.action));
    if (!svc.config().holdSeats || !adds.length) return [];
    const byUser = new Map();
    for (const x of adds) {
      const userId = x.userId || request.userId;
      if (!byUser.has(userId)) byUser.set(userId, []);
      byUser.get(userId).push(x.sectionId);
    }
    return [...byUser].map(([userId, sectionIds]) => ({ userId, sectionIds }));
  }

  const seatsOut = (got) => ({ held: got.filter((x) => x.ok).map((x) => x.sectionId), full: got.filter((x) => x.full).map((x) => x.sectionId) });

  async function holdFor(request) {
    const got = [];
    for (const { userId, sectionIds } of seatsOf(request)) got.push(...(await db.holdSeats({ requestId: request.id, userId, sectionIds })));
    return seatsOut(got);
  }

  async function sendWithCase(request, { creator, unitId, changed, ...options }) {
    let sent = null;
    starting.set(request.caseId, request);
    try {
      await startCase(request, {
        creator,
        unitId,
        save: async (c) => {
          sent = await db.sendRegRequest(request, { ...options, newCase: c });
          return sent.case;
        },
      });
    } catch (err) {
      if (!sent) throw svc.conflict(err) ? svc.fail(409, changed) : err;
      svc.log.warn(`[registration] ${request.id} was sent but not fully announced (${err && (err.code || err.message)})`);
    } finally {
      starting.delete(request.caseId);
    }
    return sent;
  }

  async function launch(request, { creator, student, expectedVersion = 0, replaces = [] }) {
    if (typeof db.sendRegRequest === 'function') {
      const sent = await sendWithCase(request, { creator, unitId: student ? student.orgUnitId || null : request.unitId, changed: 'cart_changed', expectedVersion, seats: seatsOf(request), replaces });
      return { request: sent.request, ...seatsOut(sent.seats) };
    }
    let saved;
    try {
      saved = await db.saveRegRequest(request, { expectedVersion });
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'cart_changed');
      throw err;
    }
    let seats;
    try {
      seats = await holdFor(saved);
      await startCase(saved, { creator, unitId: student ? student.orgUnitId || null : request.unitId });
    } catch (err) {
      await db.releaseSeats({ requestId: saved.id }).catch(() => {});
      await db.saveRegRequest({ ...saved, status: 'stale' }, { expectedVersion: saved.version }).catch(() => {});
      throw err;
    }
    return { request: saved, ...seats };
  }

  async function submit(user, body) {
    svc.requireStudent(user);
    onlyKeys(body, ['termId', 'version', 'digest']);
    const termId = await termOrFail(body.termId);
    svc.requireEngine();
    return svc.serial(`cart:${user.id}`, async () => {
      const draft = await draftOf(user.id, termId);
      if (!draft || !draft.items.length) throw svc.fail(409, 'nothing_to_submit');
      if (body.version !== draft.version || body.digest !== draft.digest) throw svc.fail(409, 'cart_changed');
      const ev = await evaluate(svc, { student: user, termId, items: draft.items });
      if (ev.refusals.length) throw refuse(ev);
      const request = { ...draft, items: itemsFrom(ev.details), exceptions: ev.exceptions, status: 'pending', source: 'student', caseId: svc.newCaseId() };
      request.digest = svc.digestOf(request);
      const out = await launch(request, { creator: user, student: user, expectedVersion: draft.version, replaces: replacedBy(draft) });
      await closeReplaced(user, replacedBy(draft)).catch((err) => svc.log.warn(`[registration] a returned request was not closed (${err && (err.code || err.message)})`));
      return { request: svc.requestOut(await db.getRegRequest(out.request.id)), caseId: request.caseId, held: out.held, full: out.full };
    });
  }

  async function behalf(user, body) {
    onlyKeys(body, ['studentId', 'termId', 'items']);
    if (!R.can(user, 'registration.manage')) throw svc.fail(403, 'forbidden');
    const key = typeof body.studentId === 'string' ? body.studentId.trim().slice(0, 80) : '';
    const student = key ? (await db.findUserById(key)) || (typeof db.findUserByLogin === 'function' ? await db.findUserByLogin(key) : null) : null;
    if (!student || !R.isStudent(student) || !R.manages(user, student)) throw svc.fail(404, 'not_found');
    if (student.id === user.id) throw svc.fail(403, 'own_request');
    const termId = await termOrFail(body.termId);
    const wanted = readItems(body.items);
    if (!wanted.length) throw svc.fail(409, 'nothing_to_submit');
    svc.requireEngine();
    return svc.serial(`cart:${student.id}`, async () => {
      const items = wanted.map((x) => ({ ...x, itemId: svc.newId('ri_') }));
      const ev = await evaluate(svc, { student, termId, items });
      if (ev.refusals.length) throw refuse(ev);
      const request = {
        id: svc.newId('rr_'), userId: student.id, termId, items: itemsFrom(ev.details), exceptions: ev.exceptions, status: 'pending', caseId: svc.newCaseId(), source: 'staff',
        createdBy: user.id, unitId: null, expiresAt: null,
      };
      request.digest = svc.digestOf(request);
      const out = await launch(request, { creator: user, student });
      return { request: svc.requestOut(await db.getRegRequest(out.request.id)), caseId: request.caseId };
    });
  }

  async function startImport(user, rows, { unitId, termId }) {
    svc.requireEngine();
    const request = {
      id: svc.newId('rr_'), userId: user.id, termId, status: 'pending', caseId: svc.newCaseId(), source: 'import', createdBy: user.id, unitId, expiresAt: null, exceptions: [],
      items: rows.map((x) => ({ itemId: svc.newId('ri_'), userId: x.userId, action: x.action, sectionId: x.sectionId, courseCode: x.courseCode, credits: x.credits, baseStatus: x.baseStatus, result: 'pending', code: null })),
    };
    request.digest = svc.digestOf(request);
    await launch(request, { creator: user, student: null });
    svc.audit({ action: 'registration_import', name: `${request.id}: ${rows.length}` }, user);
    return request;
  }

  async function withdraw(user, id) {
    const r = typeof id === 'string' && REQUEST_ID.test(id) ? await db.getRegRequest(id) : null;
    if (!r || r.status === 'draft' || (r.userId !== user.id && r.createdBy !== user.id)) throw svc.fail(404, 'not_found');
    return svc.serial(`request:${r.id}`, async () => {
      const now = await db.getRegRequest(r.id);
      if (now.status !== 'pending') throw svc.fail(409, 'case_closed');
      if (now.caseId) {
        const c = typeof db.getCase === 'function' ? await db.getCase(now.caseId) : null;
        if (!c || c.status !== 'pending') throw svc.fail(409, 'case_closed');
        await svc.requireEngine().cancel(now.caseId, user);
      } else {
        if (!(await svc.closeOffer(now, 'withdrawn', user))) throw svc.fail(409, 'case_closed');
      }
      return { request: svc.requestOut(await db.getRegRequest(r.id)) };
    });
  }

  async function confirm(user, id) {
    svc.requireStudent(user);
    const r = typeof id === 'string' && REQUEST_ID.test(id) ? await db.getRegRequest(id) : null;
    if (!r || r.userId !== user.id || r.source !== 'waitlist') throw svc.fail(404, 'not_found');
    return svc.serial(`request:${r.id}`, async () => {
      const now = await db.getRegRequest(r.id);
      if (now.status !== 'pending' || now.caseId) throw svc.fail(409, 'case_closed');
      if (!now.expiresAt || Date.parse(now.expiresAt) <= Date.now()) {
        await svc.closeOffer(now, 'stale', null);
        throw svc.fail(409, 'offer_lapsed');
      }
      const ev = await evaluate(svc, { student: user, termId: now.termId, items: now.items, ownRequestId: now.id });
      if (ev.refusals.length) throw refuse(ev);
      const next = { ...now, exceptions: ev.exceptions, caseId: svc.newCaseId() };
      next.digest = svc.digestOf(next);
      if (typeof db.sendRegRequest === 'function') {
        await sendWithCase(next, { creator: user, unitId: user.orgUnitId || null, changed: 'case_closed', expectedVersion: now.version });
        return { request: svc.requestOut(await db.getRegRequest(r.id)) };
      }
      const saved = await db.saveRegRequest(next, { expectedVersion: now.version }).catch((err) => {
        throw svc.conflict(err) ? svc.fail(409, 'case_closed') : err;
      });
      try {
        await startCase(saved, { creator: user, unitId: user.orgUnitId || null });
      } catch (err) {
        await db.saveRegRequest({ ...saved, caseId: null }, { expectedVersion: saved.version }).catch(() => {});
        throw err;
      }
      return { request: svc.requestOut(await db.getRegRequest(r.id)) };
    });
  }

  async function officeList(user, query) {
    const scope = R.scopeOf(user);
    if (Array.isArray(scope) && !scope.length) throw svc.fail(403, 'forbidden');
    const termId = svc.termOf(svc.get(query, 'termId'), false);
    const status = svc.get(query, 'status');
    if (status && !STATUSES.includes(status)) throw svc.invalid({ status: 'invalid' });
    const unitId = svc.get(query, 'unitId');
    let unitIds = scope;
    if (unitId) {
      const tree = access.tree();
      if (!tree.byId.has(unitId) || (scope !== null && !scope.includes(unitId))) throw svc.fail(404, 'not_found');
      unitIds = [...tree.descendants(unitId)];
    }
    const q = svc.get(query, 'q').trim().slice(0, 80);
    const { limit, offset } = svc.pageOf(query);
    const filter = { ...(termId ? { termId } : {}), ...(unitIds ? { unitIds } : {}), ...(q.length >= 2 ? { q } : {}), status: status || STATUSES };
    const list = await db.listRegRequests({ ...filter, limit, offset });
    const total = await db.countRegRequests(filter);
    const counts = await db.regRequestCounts(filter);
    delete counts.draft;
    const users = await svc.namesOf(list.map((r) => r.userId));
    return {
      items: list.map((r) => {
        const u = users.get(r.userId);
        return {
          id: r.id, termId: r.termId, status: r.status, caseId: r.caseId, source: r.source, count: r.items.length, exceptions: r.exceptions, createdAt: r.createdAt, updatedAt: r.updatedAt,
          student: r.source === 'import' ? null : { id: r.userId, studentId: u ? u.studentId : '', name: u ? u.name : '' },
        };
      }),
      total,
      counts,
    };
  }

  async function specOk(c, spec, user, unit) {
    if (!spec || !(await svc.resolver.live(c, spec, user))) return false;
    if (spec.kind === 'role') return R.can(user, 'registration.approve', unit) || R.can(user, 'academics.view', unit);
    return true;
  }

  async function stepOk(c, user, stepId) {
    const s = (c.steps || []).find((x) => x.stepId === stepId);
    if (!s) return false;
    const unit = { unitId: svc.resolver.caseUnit(c) };
    if (stepId === 'registrar') return R.can(user, 'registration.approve', unit);
    const specs = [...(s.approvers || []), ...(s.escalatedAt && s.escalateTo ? [s.escalateTo] : [])];
    for (const spec of specs) if (await specOk(c, spec, user, unit)) return true;
    return false;
  }

  async function eligible(c, user, step = null) {
    if (!R.live(user)) return false;
    const request = await requestFor(c);
    if (!request || user.id === request.userId || user.id === request.createdBy || request.items.some((x) => x.userId === user.id)) return false;
    const targets = targetsOf(c, user, step);
    if (!targets.length) return false;
    for (const id of targets) if (!(await stepOk(c, user, id))) return false;
    return true;
  }

  async function guard(c, { action }) {
    const request = await requestFor(c);
    if (!request) throw svc.fail(409, 'registration_changed');
    if (action === 'cancel') return;
    if (action !== 'approve') {
      if (request.status !== 'pending') throw svc.fail(409, 'registration_changed');
      return;
    }
    const p = c.payload || {};
    if (request.status !== 'pending' || request.digest !== p.digest || svc.digestOf(request) !== p.digest) throw svc.fail(409, 'registration_changed');
    const bySection = new Map();
    for (const x of request.items) {
      if (!bySection.has(x.sectionId)) bySection.set(x.sectionId, new Map((await db.listSectionEnrollments({ sectionId: x.sectionId })).map((e) => [e.userId, e.status])));
      const now = bySection.get(x.sectionId).get(x.userId || request.userId) || null;
      if (now !== (x.baseStatus === undefined ? null : x.baseStatus)) throw svc.fail(409, 'registration_changed');
    }
    const byStudent = new Map();
    for (const x of request.items) {
      const userId = x.userId || request.userId;
      if (!byStudent.has(userId)) byStudent.set(userId, []);
      byStudent.get(userId).push(x);
    }
    const allowed = new Set(request.exceptions || []);
    for (const [userId, items] of byStudent) {
      const student = await db.findUserById(userId);
      if (!student) throw svc.fail(409, 'registration_changed');
      const ev = await evaluate(svc, { student, termId: request.termId, items, ownRequestId: request.id, windows: false });
      if (ev.refusals.length) throw svc.fail(409, 'registration_changed');
      if (request.source !== 'import' && ev.exceptions.some((code) => !allowed.has(code))) throw svc.fail(409, 'registration_changed');
    }
  }

  const lastApprover = (c) => {
    const d = [...(c.history || [])].reverse().find((h) => h && h.action === 'approve');
    return d ? d.by : 'system';
  };

  async function onDecided(c) {
    const request = await requestFor(c);
    if (!request) return;
    if (CLOSED[c.status] && request.status === CLOSED[c.status]) {
      await db.releaseSeats({ requestId: request.id });
      return;
    }
    if (request.status !== 'pending') return;
    if (CLOSED[c.status]) {
      await svc.closeRequest(request, CLOSED[c.status], null, { leave: request.source === 'waitlist' });
      return;
    }
    if (c.status !== 'approved') return;
    const cfg = svc.config();
    const by = lastApprover(c);
    const out = await db.applyRegistration({
      requestId: request.id, expectedVersion: request.version, items: request.items, at: svc.nowIso(), by,
      history: { source: request.source, batchId: request.id, waitlist: cfg.waitlist.enabled, waitlistMax: cfg.waitlist.max, keepDrops: cfg.dropKeepsHistory },
    });
    const applied = new Set(out.results.filter((r) => r.result === 'applied').map((r) => r.itemId));
    for (const x of request.items) {
      if (!ADDS.includes(x.action) || !applied.has(x.itemId)) continue;
      await svc.dropOffer(x.userId || request.userId, x.sectionId, request).catch((err) => svc.log.warn(`[registration] an offer was not closed (${err && (err.code || err.message)})`));
    }
    const n = applied.size;
    svc.audit({ action: request.source === 'import' ? 'registration_import' : 'registration_applied', name: `${request.id} ${c.reference || ''}: ${n}/${out.results.length} ${out.request.status}` });
  }

  return {
    saveCart, revise, submit, behalf, startImport, withdraw, confirm, officeList, requestFor, eligible, guard, onDecided, personal, titleOf, REQUEST_ID, TYPES,
  };
}

module.exports = { createRequests, TYPES, targetsOf, personal, describe, reviewersOf, REQUEST_ID };
