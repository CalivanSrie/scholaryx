'use strict';

const crypto = require('node:crypto');
const AR = require('../academics/rules');
const languages = require('../languages');
const { createAcademics } = require('../academics');
const { createBase, sha, minutes, addDays, readIntSettings } = require('./common');
const { createLive } = require('./live');
const { createConflicts } = require('./conflicts');
const { assignSeats } = require('./seats');

const TYPE = 'exams.publish';
const KINDS = ['midterm', 'final', 'makeup'];
const KIND_WORDS = { midterm: { en: 'midterm exam', th: 'สอบกลางภาค' }, final: { en: 'final exam', th: 'สอบปลายภาค' }, makeup: { en: 'make-up exam', th: 'สอบชดเชย' } };
const DEFAULTS = { maxPerDay: 2, minGapMinutes: 30, noticeDays: 1 };
const LIMITS = { maxPerDay: [1, 10], minGapMinutes: [0, 600], noticeDays: [0, 30] };
const SLOT_KEYS = new Set(['sectionId', 'kind', 'date', 'start', 'end', 'rooms', 'invigilatorIds', 'forUserIds', 'note', 'version']);
const ROOM_KEYS = new Set(['room', 'building', 'campusId', 'capacity', 'assist']);
const SLOT_ID = /^exs_[0-9a-f-]{36}$/;
const BATCH_ID = /^exb_[0-9a-f-]{36}$/;
const USER_ID = /^[A-Za-z0-9_-]{1,80}$/;
const COUNTED = new Set(['enrolled', 'audit']);
const DB_METHODS = ['getExamSlot', 'listExamSlots', 'countExamSlots', 'saveExamSlot', 'replaceExamSeats', 'listExamSeats', 'examClashes', 'roomClashes', 'createExamBatch', 'getExamBatch',
  'updateExamBatch', 'listExamBatches', 'getSection', 'listSections', 'listSectionEnrollments', 'getCourse', 'listTerms'];
const supported = (db) => DB_METHODS.every((m) => typeof db[m] === 'function');

function readSettings(given) {
  const fail = (fields) => {
    const err = new Error('invalid_fields');
    err.fields = fields;
    throw err;
  };
  return readIntSettings(given, DEFAULTS, LIMITS, (fields) => fail(fields));
}

function createExamService({ db, settings, access, features = null, engine = () => null, mail = null, log = console }) {
  const svc = createBase({ db, settings, access, features, engine, mail, log, feature: 'examTimetable', tag: 'exams' });
  const live = createLive({ db, access });
  const locks = new Map();
  const baseOn = svc.on;
  svc.on = () => supported(db) && baseOn();
  svc.db = db;
  svc.settings = settings;
  svc.academics = createAcademics({ db, settings, access });
  svc.config = () => svc.settingsOf('exams', DEFAULTS, readSettings);
  svc.serial = async (key, fn) => {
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
  svc.adjustments = async (userIds, viewer = null, opts = {}) => {
    if (!features || typeof features.on !== 'function' || !features.on('assistance')) return new Map();
    let mod;
    try {
      mod = require('../assistance/adjust');
    } catch {
      return new Map();
    }
    if (typeof mod.adjustmentsFor !== 'function') return new Map();
    return mod.adjustmentsFor({ db, settings, access, features }, viewer, userIds, opts);
  };
  const conflicts = createConflicts(svc);

  const sectionOf = async (id) => (svc.idOf(id) ? db.getSection(id) : null);
  const manages = (user, section) => svc.can(user, 'exams.manage', { unitId: (section && section.unitId) || null });
  const deny = (user, section) => (svc.can(user, 'exams.approve', { unitId: (section && section.unitId) || null }) ? svc.fail(403, 'forbidden') : svc.fail(404, 'not_found'));
  const assertManage = (user, section) => {
    if (!section || !manages(user, section)) throw deny(user, section);
  };
  const slotOr404 = async (id) => {
    const s = typeof id === 'string' && SLOT_ID.test(id) ? await db.getExamSlot(id) : null;
    if (!s) throw svc.fail(404, 'not_found');
    return s;
  };
  const inPendingBatch = async (slot) => {
    if (!slot.batchId) return false;
    const b = await db.getExamBatch(slot.batchId);
    return Boolean(b) && b.status === 'pending';
  };
  const info = async (section) => ({ courseCode: section ? section.courseCode : '', section: section ? section.section : '', termId: section ? section.termId : '' });

  function slotOut(s, section = null, course = null) {
    return {
      id: s.id, termId: s.termId, sectionId: s.sectionId, unitId: s.unitId, kind: s.kind, date: s.date, start: s.start, end: s.end, rooms: s.rooms, invigilatorIds: s.invigilatorIds,
      forUserIds: s.forUserIds, note: s.note, status: s.status, round: s.round, batchId: s.batchId, cancel: s.cancel, published: s.published, version: s.version, publishedAt: s.publishedAt,
      courseCode: section ? section.courseCode : null, section: section ? section.section : null, courseName: course ? course.name : null, editors: s.editors,
    };
  }

  async function readSlot(body, section, current, fields) {
    for (const k of Object.keys(body)) if (!SLOT_KEYS.has(k)) fields[k] = 'unknown_setting';
    const kind = body.kind === undefined && current ? current.kind : body.kind;
    if (!KINDS.includes(kind)) fields.kind = 'invalid';
    const pick = (k, fallback) => (body[k] === undefined && current ? current[k] : body[k] === undefined ? fallback : body[k]);
    const date = pick('date', null);
    if (date !== null && !AR.validDate(date)) fields.date = 'invalid';
    const start = pick('start', null);
    const end = pick('end', null);
    const isTime = (t) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
    if (start !== null && !isTime(start)) fields.start = 'invalid';
    if (end !== null && !isTime(end)) fields.end = 'invalid';
    if (isTime(start) && isTime(end) && minutes(start) >= minutes(end)) fields.end = 'invalid';
    const roomsIn = pick('rooms', []);
    const rooms = [];
    if (!Array.isArray(roomsIn) || roomsIn.length > 10) fields.rooms = 'invalid';
    else {
      const tree = access.tree();
      roomsIn.forEach((r, i) => {
        if (!r || typeof r !== 'object' || Array.isArray(r) || Object.keys(r).some((k) => !ROOM_KEYS.has(k))) {
          fields[`rooms.${i}`] = 'invalid';
          return;
        }
        const room = svc.text(r.room, 40);
        const building = svc.text(r.building || '', 40);
        const campusId = typeof r.campusId === 'string' ? r.campusId : '';
        if (!room) fields[`rooms.${i}.room`] = 'required';
        if (campusId && !(tree.byId.has(campusId) && tree.byId.get(campusId).kind === 'campus')) fields[`rooms.${i}.campusId`] = 'invalid';
        if (!Number.isInteger(r.capacity) || r.capacity < 1 || r.capacity > 2000) fields[`rooms.${i}.capacity`] = 'invalid';
        if (r.assist !== undefined && typeof r.assist !== 'boolean') fields[`rooms.${i}.assist`] = 'invalid';
        if (rooms.some((x) => x.room === room)) fields[`rooms.${i}.room`] = 'duplicate';
        rooms.push({ room, building, campusId, capacity: r.capacity, assist: r.assist === true });
      });
    }
    const people = async (key, max, test) => {
      const list = pick(key, []);
      if (!Array.isArray(list) || list.length > max || list.some((x) => typeof x !== 'string' || !USER_ID.test(x)) || new Set(list).size !== list.length) {
        fields[key] = 'invalid';
        return [];
      }
      for (const id of list) {
        const u = await db.findUserById(id);
        if (!u || u.active === false || !(await test(u))) fields[key] = 'unknown_reference';
      }
      return [...list];
    };
    const invigilatorIds = await people('invigilatorIds', 20, async (u) => !access.is.student(u));
    const enrolled = new Set((await db.listSectionEnrollments({ sectionId: section.id })).filter((e) => COUNTED.has(e.status)).map((e) => e.userId));
    let forUserIds = [];
    if (kind === 'makeup') forUserIds = await people('forUserIds', 50, async (u) => enrolled.has(u.id));
    else if (Array.isArray(body.forUserIds) && body.forUserIds.length) fields.forUserIds = 'invalid';
    const noteIn = pick('note', { en: '', th: '' });
    const note = { en: '', th: '' };
    if (noteIn !== null && (typeof noteIn !== 'object' || Array.isArray(noteIn))) fields.note = 'invalid';
    else if (noteIn) {
      note.en = svc.text(noteIn.en || '', 300);
      note.th = svc.text(noteIn.th || '', 300);
    }
    return { kind, date, start, end, rooms, invigilatorIds, forUserIds, note };
  }

  svc.createSlot = async (user, body) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw svc.invalid({ body: 'invalid' });
    const section = await sectionOf(body.sectionId);
    if (!section || !manages(user, section)) {
      if (section && svc.can(user, 'exams.approve', { unitId: section.unitId || null })) throw svc.fail(403, 'forbidden');
      throw svc.can(user, 'exams.manage') ? svc.invalid({ sectionId: 'unknown_reference' }) : svc.fail(404, 'not_found');
    }
    const fields = {};
    const values = await readSlot(body, section, null, fields);
    if (Object.keys(fields).length) throw svc.invalid(fields);
    let saved;
    try {
      saved = await db.saveExamSlot({
        termId: section.termId, sectionId: section.id, unitId: section.unitId || null, ...values, status: 'draft', round: 0, editors: [user.id], batchId: null, published: null, cancel: false, publishedAt: null,
      }, { expectedVersion: 0 });
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'slot_exists');
      throw err;
    }
    const i = await info(section);
    svc.audit({ action: 'exam_slot_changed', name: `${i.courseCode} ${i.section} ${values.kind} ${i.termId}: created` }, user);
    return { slot: slotOut(saved, section) };
  };

  svc.updateSlot = async (user, id, body) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw svc.invalid({ body: 'invalid' });
    const slot = await slotOr404(id);
    const section = await db.getSection(slot.sectionId);
    assertManage(user, section);
    if (!Number.isInteger(body.version)) throw svc.invalid({ version: 'invalid' });
    if (body.sectionId !== undefined && body.sectionId !== slot.sectionId) throw svc.invalid({ sectionId: 'invalid' });
    if (body.kind !== undefined && body.kind !== slot.kind) throw svc.invalid({ kind: 'invalid' });
    return svc.serial(`slot:${slot.id}`, async () => {
      const cur = await db.getExamSlot(slot.id);
      if (cur.status === 'cancelled') throw svc.fail(409, 'slot_cancelled');
      if (await inPendingBatch(cur)) throw svc.fail(409, 'slot_in_batch');
      if (cur.version !== body.version) throw svc.fail(409, 'slot_changed');
      const fields = {};
      const { version, ...rest } = body;
      const values = await readSlot(rest, section, cur, fields);
      if (Object.keys(fields).length) throw svc.invalid(fields);
      const editors = cur.editors.includes(user.id) ? cur.editors : [...cur.editors, user.id];
      let saved;
      try {
        saved = await db.saveExamSlot({ ...cur, ...values, status: 'draft', editors, batchId: null, cancel: false }, { expectedVersion: cur.version });
      } catch (err) {
        if (svc.conflict(err)) throw svc.fail(409, 'slot_changed');
        throw err;
      }
      const i = await info(section);
      svc.audit({ action: 'exam_slot_changed', name: `${i.courseCode} ${i.section} ${cur.kind} ${i.termId}: changed` }, user);
      return { slot: slotOut(saved, section) };
    });
  };

  svc.cancelSlot = async (user, id) => {
    const slot = await slotOr404(id);
    const section = await db.getSection(slot.sectionId);
    assertManage(user, section);
    return svc.serial(`slot:${slot.id}`, async () => {
      const cur = await db.getExamSlot(slot.id);
      if (cur.status === 'cancelled') throw svc.fail(409, 'slot_cancelled');
      if (await inPendingBatch(cur)) throw svc.fail(409, 'slot_in_batch');
      const editors = cur.editors.includes(user.id) ? cur.editors : [...cur.editors, user.id];
      const next = cur.published ? { ...cur, status: 'draft', cancel: true, editors, batchId: null } : { ...cur, status: 'cancelled', editors, batchId: null };
      const saved = await db.saveExamSlot(next, { expectedVersion: cur.version });
      if (saved.status === 'cancelled') await db.replaceExamSeats(saved.id, []);
      const i = await info(section);
      svc.audit({ action: 'exam_slot_changed', name: `${i.courseCode} ${i.section} ${cur.kind} ${i.termId}: cancelled` }, user);
      return { slot: slotOut(saved, section) };
    });
  };

  svc.createMakeup = async ({ sectionId, userId, by }) => {
    const section = await db.getSection(sectionId);
    if (!section) return null;
    const saved = await db.saveExamSlot({
      termId: section.termId, sectionId: section.id, unitId: section.unitId || null, kind: 'makeup', date: null, start: null, end: null, rooms: [], invigilatorIds: [], forUserIds: [userId],
      note: { en: '', th: '' }, status: 'draft', round: 0, editors: [], batchId: null, published: null, cancel: false, publishedAt: null,
    }, { expectedVersion: 0 });
    svc.audit({ action: 'exam_slot_changed', name: `${section.courseCode} ${section.section} makeup ${section.termId}: created` }, by || null);
    return saved;
  };

  svc.office = async (user, query) => {
    const rights = ['exams.manage', 'exams.approve'];
    if (!rights.some((k) => svc.can(user, k))) throw svc.fail(403, 'forbidden');
    const termId = svc.termOf(query) || await svc.academics.currentTermId();
    const unitIds = svc.unitScope(user, rights, svc.get(query, 'unitId'));
    const status = svc.get(query, 'status');
    if (status && !['draft', 'published', 'cancelled'].includes(status)) throw svc.invalid({ status: 'invalid' });
    const { limit, offset } = svc.pageOf(query);
    if (!termId) return { termId: null, items: [], total: 0, batches: [] };
    const filter = { termId, ...(unitIds ? { unitIds } : {}), ...(status ? { status } : {}) };
    const list = await db.listExamSlots({ ...filter, limit, offset });
    const total = await db.countExamSlots(filter);
    const items = [];
    for (const s of list) {
      const section = await db.getSection(s.sectionId);
      const course = section ? await db.getCourse(section.courseCode) : null;
      items.push({ ...slotOut(s, section, course), canEdit: manages(user, section) });
    }
    const batches = (await db.listExamBatches({ termId, ...(unitIds ? { unitIds } : {}), limit: 50 })).map((b) => ({ ...b, mine: b.createdBy === user.id }));
    return { termId, items, total, batches };
  };

  svc.sectionChoices = async (user, query) => {
    if (!svc.can(user, 'exams.manage')) throw svc.fail(403, 'forbidden');
    const termId = svc.termOf(query) || await svc.academics.currentTermId();
    const q = svc.get(query, 'q').normalize('NFC').trim().slice(0, 40);
    if (!termId || q.length < 2) return { items: [] };
    const courses = new Map((await db.listCourses({ q, limit: 200 })).map((c) => [c.code, c]));
    const found = courses.size ? (await db.listSections({ termId, courseCodes: [...courses.keys()], limit: 500 })).filter((s) => courses.has(s.courseCode) && manages(user, s)) : [];
    const shown = found.slice(0, 20);
    const names = await svc.namesOf(shown.flatMap((s) => s.teacherIds || []));
    return { items: shown.map((s) => ({ sectionId: s.id, courseCode: s.courseCode, name: courses.get(s.courseCode).name, section: s.section, teachers: (s.teacherIds || []).map((id) => (names.get(id) || {}).name).filter(Boolean) })) };
  };

  svc.conflicts = async (user, query) => {
    const rights = ['exams.manage', 'exams.approve'];
    if (!rights.some((k) => svc.can(user, k))) throw svc.fail(403, 'forbidden');
    const termId = svc.termOf(query, true);
    const unitIds = svc.unitScope(user, rights, svc.get(query, 'unitId'));
    const out = await conflicts.check(termId, { unitIds });
    return { blocking: await withNames(out.blocking), warnings: await withNames(out.warnings) };
  };

  async function withNames(list) {
    const users = await svc.namesOf(list.map((c) => c.userId));
    return list.map((c) => {
      const u = c.userId ? users.get(c.userId) : null;
      if (!u) return c;
      return { ...c, who: c.code.startsWith('invigilator') ? u.name : [u.studentId, u.name].filter(Boolean).join(' · ') };
    });
  }

  async function seatsFor(slot, rosters = null, adjust = null) {
    if (slot.cancel || slot.status === 'cancelled') return [];
    const ids = rosters && rosters.has(slot.id) ? rosters.get(slot.id) : await conflicts.rosterOf(slot);
    const users = await svc.namesOf(ids);
    const students = ids.map((id) => users.get(id)).filter(Boolean);
    const adj = adjust || await svc.adjustments(ids);
    return assignSeats(students, slot.rooms || [], adj);
  }

  async function digestOf(batch, slots, seats) {
    return sha({
      batchId: batch.id, termId: batch.termId, unitId: batch.unitId,
      slots: slots.map((s) => ({ id: s.id, sectionId: s.sectionId, kind: s.kind, date: s.date, start: s.start, end: s.end, rooms: s.rooms, invigilatorIds: s.invigilatorIds, forUserIds: s.forUserIds, cancel: s.cancel, version: s.version })),
      seats: seats.map((x) => [x.slotId, x.userId, x.room, x.seat, x.extraMinutes, x.separateRoom]),
    });
  }

  async function batchState(batch) {
    const slots = [];
    for (const id of batch.slotIds) {
      const s = await db.getExamSlot(id);
      if (s) slots.push(s);
    }
    slots.sort((a, b) => a.id.localeCompare(b.id));
    const seats = [];
    for (const s of slots) for (const x of await seatsFor(s)) seats.push({ slotId: s.id, ...x });
    return { slots, seats, digest: await digestOf(batch, slots, seats) };
  }

  svc.submitBatch = async (user, body, { prove }) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw svc.invalid({ body: 'invalid' });
    for (const k of Object.keys(body)) if (!['termId', 'unitId', 'slotIds', 'password', 'code'].includes(k)) throw svc.invalid({ [k]: 'unknown_setting' });
    if (!svc.can(user, 'exams.manage')) throw svc.fail(svc.can(user, 'exams.approve') ? 403 : 404, svc.can(user, 'exams.approve') ? 'forbidden' : 'not_found');
    if (typeof body.termId !== 'string' || !AR.TERM_ID.test(body.termId)) throw svc.invalid({ termId: 'invalid' });
    const tree = access.tree();
    const unitId = typeof body.unitId === 'string' && tree.byId.has(body.unitId) ? body.unitId : null;
    if (!unitId) throw svc.invalid({ unitId: 'invalid' });
    if (!svc.can(user, 'exams.manage', { unitId })) throw svc.fail(404, 'not_found');
    const ids = Array.isArray(body.slotIds) ? [...new Set(body.slotIds)] : [];
    if (!ids.length || ids.length > 500 || ids.some((x) => typeof x !== 'string' || !SLOT_ID.test(x))) throw svc.invalid({ slotIds: 'invalid' });
    const e = svc.requireEngine();
    const inside = tree.descendants(unitId);
    return svc.serial(`batch:${body.termId}`, async () => {
      const rows = [];
      const slots = [];
      for (const id of ids) {
        const s = await db.getExamSlot(id);
        if (!s && unitId === tree.rootId) rows.push({ slotId: id, code: 'unknown_reference' });
        else if (!s || !inside.has(s.unitId) || !manages(user, { unitId: s.unitId })) rows.push({ slotId: id, code: 'out_of_scope' });
        else if (s.termId !== body.termId) rows.push({ slotId: id, code: 'unknown_reference' });
        else if (s.status !== 'draft') rows.push({ slotId: id, code: 'not_draft' });
        else if (await inPendingBatch(s)) rows.push({ slotId: id, code: 'slot_in_batch' });
        else if (!s.cancel && (!s.date || !s.start || !s.end || !(s.rooms || []).length)) rows.push({ slotId: id, code: 'incomplete' });
        else slots.push(s);
      }
      if (rows.length) throw svc.fail(409, 'exam_rows_refused', { rows });
      const found = await conflicts.check(body.termId, { focusIds: ids, batch: true });
      if (found.blocking.length) throw svc.fail(409, 'exam_conflicts', { blocking: await withNames(found.blocking) });
      await prove();
      const batch = { id: `exb_${crypto.randomUUID()}`, termId: body.termId, unitId, slotIds: ids.sort(), status: 'pending', createdBy: user.id, createdAt: svc.nowIso() };
      const state = await batchState(batch);
      batch.digest = state.digest;
      const caseId = `wf_${crypto.randomBytes(12).toString('base64url')}`;
      batch.caseId = caseId;
      const made = await db.createExamBatch(batch);
      const marked = [];
      const undo = async () => {
        await db.updateExamBatch(made.id, { status: 'withdrawn' }).catch(() => {});
        for (const s of marked) {
          const now = await db.getExamSlot(s.id);
          if (now && now.batchId === made.id) await db.saveExamSlot({ ...now, batchId: null }, { expectedVersion: now.version }).catch(() => {});
        }
      };
      try {
        for (const s of state.slots) {
          marked.push(await db.saveExamSlot({ ...s, batchId: made.id }, { expectedVersion: s.version }));
        }
      } catch (err) {
        await undo();
        if (svc.conflict(err)) throw svc.fail(409, 'slot_changed');
        throw err;
      }
      const after = await batchState(made);
      const digest = after.digest;
      await db.updateExamBatch(made.id, { digest });
      try {
        await e.start({
          id: caseId, type: TYPE, subjectUserId: user.id, createdBy: user.id, unitId,
          title: { en: `Exam timetable ${body.termId} (${ids.length})`, th: `ตารางสอบ ${body.termId} (${ids.length})` },
          payload: { batchId: made.id, termId: body.termId, count: ids.length, digest },
        });
      } catch (err) {
        await undo();
        throw err;
      }
      svc.audit({ action: 'exam_batch_submitted', name: `${made.id} ${body.termId}: ${ids.length}` }, user);
      return { batch: await db.getExamBatch(made.id), caseId, warnings: found.warnings };
    });
  };

  async function closeBatch(batch, status) {
    try {
      await db.updateExamBatch(batch.id, { status }, { from: 'pending' });
    } catch (err) {
      if (!svc.conflict(err)) throw err;
      return false;
    }
    for (const id of batch.slotIds) {
      const s = await db.getExamSlot(id);
      if (s && s.batchId === batch.id) await db.saveExamSlot({ ...s, batchId: null }, { expectedVersion: s.version }).catch(() => {});
    }
    return true;
  }

  svc.withdrawBatch = async (user, id) => {
    const batch = typeof id === 'string' && BATCH_ID.test(id) ? await db.getExamBatch(id) : null;
    if (!batch || !(batch.createdBy === user.id || svc.can(user, 'exams.manage', { unitId: batch.unitId }))) throw svc.fail(404, 'not_found');
    if (batch.createdBy !== user.id) throw svc.fail(403, 'forbidden');
    const e = svc.requireEngine();
    return svc.serial(`batch:${batch.termId}`, async () => {
      const now = await db.getExamBatch(batch.id);
      const c = now && now.caseId ? await db.getCase(now.caseId) : null;
      if (!now || now.status !== 'pending' || !c || c.status !== 'pending') throw svc.fail(409, 'case_closed');
      await e.cancel(c.id, user.id, { authorised: true });
      await closeBatch(now, 'withdrawn');
      return { batch: await db.getExamBatch(batch.id) };
    });
  };

  async function batchOfCase(c) {
    const p = c.payload || {};
    const batch = typeof p.batchId === 'string' && BATCH_ID.test(p.batchId) ? await db.getExamBatch(p.batchId) : null;
    return batch && batch.caseId === c.id ? batch : null;
  }

  svc.guard = async (c, { action }) => {
    const batch = await batchOfCase(c);
    if (action === 'cancel') {
      if (!batch) throw svc.fail(409, 'exam_timetable_changed');
      return;
    }
    if (action !== 'approve' && batch && batch.status === 'pending') return;
    if (!batch || batch.status !== 'pending' || batch.digest !== (c.payload || {}).digest) throw svc.fail(409, 'exam_timetable_changed');
    const state = await batchState(batch);
    if (state.digest !== batch.digest) throw svc.fail(409, 'exam_timetable_changed');
    const found = await conflicts.check(batch.termId, { focusIds: batch.slotIds, batch: true });
    if (found.blocking.length) throw svc.fail(409, 'exam_conflicts', { blocking: await withNames(found.blocking) });
  };

  svc.eligible = async (c, user, step) => live.eligible(c, user, step, {
    approve: {
      exclude: async () => {
        const batch = await batchOfCase(c);
        if (!batch) return true;
        if (batch.createdBy === user.id) return true;
        for (let i = 0; i < batch.slotIds.length; i += 500) {
          const slots = await db.listExamSlots({ ids: batch.slotIds.slice(i, i + 500), limit: 500 });
          if (slots.some((s) => (s.editors || []).includes(user.id))) return true;
        }
        return false;
      },
    },
  });
  svc.hiddenFrom = (c, user) => live.hiddenFrom(c, user);

  async function publish(batch) {
    const found = await conflicts.check(batch.termId, { focusIds: batch.slotIds, batch: true });
    if (found.blocking.length) {
      if (await closeBatch(batch, 'stale')) svc.audit({ action: 'exam_batch_stale', name: `${batch.id} ${batch.termId}: ${found.blocking.length}` });
      return;
    }
    const changed = [];
    const at = svc.nowIso();
    for (const id of batch.slotIds) {
      const s = await db.getExamSlot(id);
      if (!s || s.batchId !== batch.id) continue;
      const seats = await seatsFor(s);
      const wasPublished = Boolean(s.published);
      if (s.cancel) {
        await db.saveExamSlot({ ...s, status: 'cancelled', published: null, batchId: null, round: s.round + 1, publishedAt: at }, { expectedVersion: s.version });
        await db.replaceExamSeats(s.id, []);
        changed.push(s);
        continue;
      }
      const snapshot = { date: s.date, start: s.start, end: s.end, rooms: s.rooms, invigilatorIds: s.invigilatorIds, forUserIds: s.forUserIds, note: s.note };
      await db.saveExamSlot({ ...s, status: 'published', published: snapshot, batchId: null, round: s.round + 1, publishedAt: at }, { expectedVersion: s.version });
      await db.replaceExamSeats(s.id, seats);
      if (wasPublished) changed.push(s);
    }
    for (const s of changed) {
      const section = await db.getSection(s.sectionId);
      const ids = await conflicts.rosterOf(s);
      const people = await svc.namesOf(ids);
      for (const id of ids) {
        svc.send(people.get(id), { th: `ตารางสอบเปลี่ยนแปลง ${section ? section.courseCode : ''}`, en: `Exam timetable changed: ${section ? section.courseCode : ''}` }, {
          heading: { th: 'ตารางสอบมีการเปลี่ยนแปลง', en: 'An exam in your timetable changed' },
          body: { th: ['ตารางสอบของรายวิชานี้เปลี่ยนแปลง กรุณาตรวจสอบตารางสอบในระบบ'], en: ['The exam of this course changed. Please check your exam timetable.'] },
          rows: [{ th: 'รายวิชา', en: 'Course', value: section ? section.courseCode : '' }, { th: 'การสอบ', en: 'Exam', value: s.kind }],
          path: '/class-timetable', button: { th: 'ดูตารางสอบ', en: 'See the exam timetable' },
        });
      }
    }
    await db.updateExamBatch(batch.id, { status: 'published' }, { from: 'pending' });
    svc.audit({ action: 'exam_timetable_published', name: `${batch.id} ${batch.termId}: ${batch.slotIds.length}` });
  }

  svc.onDecided = async (c) => {
    const batch = await batchOfCase(c);
    if (!batch || batch.status !== 'pending') return;
    if (c.status === 'approved') {
      await svc.serial(`batch:${batch.termId}`, () => publish(batch));
      return;
    }
    if (c.status === 'returned' || c.status === 'rejected') await closeBatch(batch, c.status);
    else if (c.status === 'cancelled') await closeBatch(batch, 'withdrawn');
  };

  async function publishedView(s, seat) {
    const p = s.published;
    if (!p) return null;
    const tree = access.tree();
    const room = seat && seat.room ? (p.rooms || []).find((r) => r.room === seat.room) || null : (p.rooms || [])[0] || null;
    const campus = room && room.campusId && tree.byId.has(room.campusId) ? tree.byId.get(room.campusId) : null;
    return {
      date: p.date, start: p.start, end: p.end, room: room ? room.room : null, building: room ? room.building || null : null, campus: campus ? { code: campus.code, name: campus.name } : null,
      seat: seat ? seat.seat : null, extraMinutes: seat ? seat.extraMinutes : 0,
    };
  }

  svc.me = async (user, query) => {
    if (!svc.isStudent(user)) throw svc.fail(403, 'forbidden');
    const termId = svc.termOf(query) || await svc.academics.currentTermId();
    if (!termId) return { termId: null, rows: [], notes: [] };
    const mine = (await db.listSectionEnrollments({ userId: user.id, termId })).filter((e) => COUNTED.has(e.status));
    const slots = await db.listExamSlots({ termId, userId: user.id, live: true, limit: 500 });
    const seats = new Map((await db.listExamSeats({ userId: user.id })).map((x) => [x.slotId, x]));
    const rows = [];
    const bySection = new Map();
    const sectionIds = [...new Set([...mine.map((e) => e.sectionId), ...slots.map((s) => s.sectionId)])];
    for (const id of sectionIds) {
      const section = await db.getSection(id);
      if (!section) continue;
      const course = await db.getCourse(section.courseCode);
      const row = { sectionId: id, courseCode: section.courseCode, name: course ? course.name : { en: section.courseCode, th: section.courseCode }, section: section.section, midterm: null, final: null, makeup: [] };
      bySection.set(id, row);
      rows.push(row);
    }
    const notes = [];
    for (const s of slots) {
      const row = bySection.get(s.sectionId);
      if (!row) continue;
      const view = await publishedView(s, seats.get(s.id));
      if (s.kind === 'makeup') row.makeup.push(view);
      else row[s.kind] = view;
      const n = s.published.note || {};
      if (n.en || n.th) notes.push({ courseCode: row.courseCode, kind: s.kind, note: { en: n.en || n.th, th: n.th || n.en } });
    }
    rows.sort((a, b) => a.courseCode.localeCompare(b.courseCode) || String(a.section).localeCompare(String(b.section)));
    return { termId, rows, notes };
  };

  svc.seatsView = async (user, id) => {
    const slot = await slotOr404(id);
    const section = await db.getSection(slot.sectionId);
    const allowed = manages(user, section) || (!svc.held(user) && user.active !== false && ((slot.invigilatorIds || []).includes(user.id) || (section && (section.teacherIds || []).includes(user.id))));
    if (!allowed) throw svc.fail(404, 'not_found');
    const seats = await db.listExamSeats({ slotId: slot.id });
    const users = await svc.namesOf(seats.map((x) => x.userId));
    return {
      slot: slotOut(slot, section),
      seats: seats.map((x) => ({ ...svc.person(users.get(x.userId)), room: x.room, seat: x.seat, extraMinutes: x.extraMinutes, separateRoom: x.separateRoom })),
    };
  };

  svc.readSettings = (given) => {
    try {
      return readSettings(given);
    } catch (err) {
      if (err.fields) throw svc.invalid(err.fields);
      throw err;
    }
  };

  svc.noticesFor = async (user, since) => {
    if (!svc.on() || !svc.isStudent(user)) return [];
    const today = svc.today();
    const days = svc.config().noticeDays;
    const until = addDays(today, days);
    const out = [];
    const slots = (await db.listExamSlots({ userId: user.id, live: true, limit: 200 })).filter((s) => s.published.date >= today && s.published.date <= until);
    for (const s of slots) {
      const at = `${addDays(s.published.date, -days)}T00:00:00.000Z`;
      if (Date.parse(at) < since) continue;
      const section = await db.getSection(s.sectionId);
      const code = section ? section.courseCode : '';
      out.push({
        kind: 'exam_soon', at: Date.parse(at) > Date.now() ? new Date().toISOString() : at, href: '/class-timetable',
        title: {
          en: `Exam soon: ${code} (${KIND_WORDS[s.kind].en}) on ${languages.formatDate(`${s.published.date}T00:00:00Z`, { lang: 'en', timeZone: 'UTC' })} ${s.published.start || ''}`.trim(),
          th: `ใกล้วันสอบ: ${code} (${KIND_WORDS[s.kind].th}) วันที่ ${languages.formatDate(`${s.published.date}T00:00:00Z`, { lang: 'th', timeZone: 'UTC' })} ${s.published.start || ''}`.trim(),
        },
      });
    }
    return out;
  };

  svc.remindDue = async () => {
    if (!svc.on()) return { skipped: 'off' };
    const today = svc.today();
    const date = addDays(today, svc.config().noticeDays);
    const slots = await db.listExamSlots({ live: true, date, limit: 5000 });
    let students = 0;
    for (const s of slots) students += (await conflicts.rosterOf({ ...s, ...s.published })).length;
    return { slots: slots.length, students };
  };

  svc.pdfRows = async (user, termId, lang) => {
    const view = await svc.me(user, { get: (k) => (k === 'termId' ? termId : '') });
    const th = lang === 'th';
    const day = (date) => languages.formatDate(`${date}T00:00:00Z`, { lang, timeZone: 'UTC', month: 'short' });
    const place = (x) => (x.room ? ` · ${th ? 'ห้อง' : 'Room'} ${[x.building, x.room].filter(Boolean).join(' ')}` : '');
    const cell = (x) => (x ? `${day(x.date)} ${x.start}-${x.end}${place(x)}${x.seat ? ` · ${th ? 'ที่นั่ง' : 'Seat'} ${x.seat}` : ''}` : '-');
    return { view, rows: view.rows.map((r) => [r.courseCode, (th ? r.name.th : r.name.en) || r.courseCode, r.section || '', cell(r.midterm), cell(r.final)]) };
  };

  svc.session = async (user) => ({
    own: svc.isStudent(user),
    office: svc.can(user, 'exams.manage') || svc.can(user, 'exams.approve'),
    settings: access.can(user, 'exams.manage', { unitId: access.tree().rootId }) && !(typeof access.isHeld === 'function' && access.isHeld(user)),
  });

  return svc;
}

module.exports = { createExamService, TYPE, DEFAULTS, supported, DB_METHODS, readSettings };
