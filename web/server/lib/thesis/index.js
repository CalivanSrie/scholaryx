'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('../http');
const live = require('../transfer/live');
const store = require('../records/store');
const AR = require('../academics/rules');
const { createFileStore } = require('../integrity/files');
const { createKeyedLock } = require('../keyed-lock');
const { turnFor } = require('../upload-quota');
const { eachRow } = require('../unused-files');

const TYPES = { topic: 'thesis.topic', result: 'thesis.result', submission: 'thesis.submission' };
const DB_METHODS = ['getThesis', 'listTheses', 'countTheses', 'saveThesis', 'getThesisEvent', 'listThesisEvents', 'saveThesisEvent', 'createThesisSubmission', 'getThesisSubmission', 'listThesisSubmissions', 'updateThesisSubmission'];
const KINDS = ['thesis', 'independent_study', 'project'];
const EVENT_KINDS = ['proposal', 'progress', 'defence'];
const RESULTS = ['pass', 'pass_with_revisions', 'fail'];
const ROLES = ['chair', 'member', 'external'];
const STATUSES = ['proposed', 'topic_approved', 'proposal_passed', 'defended', 'submitted', 'completed', 'withdrawn'];
const OPEN = ['proposed', 'topic_approved', 'proposal_passed', 'defended', 'submitted'];
const ID = /^th_[A-Za-z0-9_-]{8,40}$/;
const EVENT_ID = /^te_[A-Za-z0-9_-]{8,40}$/;
const USER_ID = /^[A-Za-z0-9_.:-]{1,80}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const PAGE_MAX = 200;
const SENT_MAX = 500;

const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const text = (v, max) => (typeof v === 'string' ? Array.from(v.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, ' ').trim()).slice(0, max).join('') : '');
const canonical = (v) => (Array.isArray(v) ? v.map(canonical) : isPlain(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v === undefined ? null : v);
const sha = (v) => crypto.createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex');
const newId = (p) => `${p}_${crypto.randomBytes(12).toString('base64url')}`;
const fail = (status, code) => new HttpError(status, code);
function invalid(fields) {
  const err = new HttpError(400, 'invalid_fields');
  err.fields = fields;
  return err;
}
const validDate = (s) => typeof s === 'string' && DATE.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

function createThesis({ db, settings, access, features = null, engine = () => null, uploads = null, mail = null, log = console }) {
  const svc = { db, access };
  const files = uploads && uploads.dir ? createFileStore(uploads.dir, 'thesis', { olderPlain: true, purpose: 'thesisFile' }) : null;
  svc.on = () => DB_METHODS.every((m) => typeof db[m] === 'function') && (!features || typeof features.on !== 'function' || features.on('thesis'));
  const nowIso = () => new Date().toISOString();
  const flow = () => {
    const e = engine();
    if (!e || typeof e.ready !== 'function' || !e.ready()) throw fail(409, 'approval_unavailable');
    return e;
  };
  const can = (user, right, target) => live.usable(access, user) && access.can(user, right, target);
  const manages = (user, t) => can(user, 'thesis.manage', { unitId: t.unitId || access.tree().rootId });
  const isStudent = (user) => Boolean(user) && access.is.student(user);
  const advisorIds = (t) => (t.advisors || []).map((a) => a.userId);
  const memberIds = (t) => (t.committee || []).map((m) => m.userId).filter(Boolean);
  const audit = (entry, by) => settings.audit({ ...entry, by: by.id, byName: by.name || '' });

  function levelOf(user, t) {
    if (!user || user.active === false || !t) return null;
    if (user.id === t.userId) return 'own';
    if (manages(user, t)) return 'office';
    if (!live.usable(access, user)) return null;
    if (advisorIds(t).includes(user.id)) return 'advisor';
    if (memberIds(t).includes(user.id)) return 'committee';
    return null;
  }

  async function reviews(user, t) {
    if (!t || !live.usable(access, user) || typeof db.getCase !== 'function') return false;
    for (const caseId of (t.caseIds || []).slice(-20)) {
      const c = await db.getCase(caseId);
      if (c && c.status === 'pending' && (await svc.eligible(c, user, null))) return true;
    }
    return false;
  }

  async function levelFor(user, t) {
    const level = levelOf(user, t);
    if (level || !user || user.active === false || !t) return level;
    return (await reviews(user, t)) ? 'reviewer' : null;
  }

  async function thesisOr404(user, id) {
    const t = typeof id === 'string' && ID.test(id) ? await db.getThesis(id) : null;
    const level = await levelFor(user, t);
    if (!level) throw fail(404, 'not_found');
    return { t, level };
  }

  const chairOf = (user, t) => Boolean(user) && (t.committee || []).some((m) => m.userId === user.id && m.role === 'chair');
  const notesFor = (user, t, level) => level === 'office' || level === 'reviewer' || (level !== 'own' && Boolean(user) && memberIds(t).includes(user.id));
  function noteOf(e) {
    if (!e.sealed) return '';
    try {
      return store.unseal(e.sealed).note || '';
    } catch {
      return '';
    }
  }

  async function namesOf(ids) {
    const out = new Map();
    for (const id of [...new Set(ids.filter(Boolean))]) {
      const u = await db.findUserById(id);
      if (u) out.set(id, u);
    }
    return out;
  }

  async function thesisOut(t, level, user = null) {
    const names = await namesOf([t.userId, ...advisorIds(t), ...memberIds(t)]);
    const person = (id) => (names.get(id) ? { id, name: names.get(id).name } : { id, name: '' });
    const events = await db.listThesisEvents({ thesisId: t.id });
    const subs = await db.listThesisSubmissions({ thesisId: t.id });
    const student = names.get(t.userId);
    const notes = notesFor(user, t, level);
    return {
      id: t.id, kind: t.kind, title: t.title, status: t.status, version: t.version, unitId: t.unitId, termId: t.termId || null, caseIds: t.caseIds || [], createdAt: t.createdAt,
      student: student ? { id: student.id, name: student.name, studentId: student.studentId } : null,
      advisors: (t.advisors || []).map((a) => ({ ...person(a.userId), role: a.role })),
      committee: (t.committee || []).map((m) => (m.userId ? { ...person(m.userId), role: m.role } : { id: null, name: m.externalName, affiliation: m.externalAffiliation, role: m.role })),
      events: events.map((e) => ({ id: e.id, kind: e.kind, date: e.date, start: e.start, end: e.end, place: e.place, online: e.online === true, status: e.status, result: e.result || null, caseId: e.caseId || null, version: e.version, ...(notes ? { note: noteOf(e) } : {}) })),
      submissions: subs.map((s) => ({ id: s.id, round: s.round, status: s.status, caseId: s.caseId, createdAt: s.createdAt })),
      level,
      can: { manage: level === 'office', record: level === 'office' || (level !== 'own' && level !== 'reviewer' && chairOf(user, t)), submit: level === 'own' && t.status === 'defended' && !subs.some((s) => s.status === 'pending') },
    };
  }

  svc.me = async (user) => {
    if (!isStudent(user)) throw fail(403, 'forbidden');
    const list = await db.listTheses({ userId: user.id, limit: 20 });
    const out = [];
    for (const t of list) out.push(await thesisOut(t, 'own'));
    const rec = typeof db.getStudentRecord === 'function' ? await db.getStudentRecord(user.id) : null;
    return { items: out, level: rec && rec.open && typeof rec.open.level === 'string' ? rec.open.level : '' };
  };

  svc.myEvents = async (user) => {
    if (!isStudent(user)) throw fail(403, 'forbidden');
    const ids = (await db.listTheses({ userId: user.id, status: OPEN, limit: 20 })).map((t) => t.id);
    const events = ids.length ? await db.listThesisEvents({ thesisIds: ids, status: ['scheduled', 'held'], limit: 200 }) : [];
    return { items: events.map((e) => ({ kind: e.kind, date: e.date, start: e.start, end: e.end, place: e.online ? 'online' : e.place, status: e.status })) };
  };

  function readTitle(v) {
    if (!isPlain(v)) throw invalid({ title: 'required' });
    const en = text(v.en, 300);
    const th = text(v.th, 300);
    if (!en) throw invalid({ 'title.en': 'required' });
    return { en, th };
  }

  async function teacherOr400(id, field) {
    const u = typeof id === 'string' && USER_ID.test(id) ? await db.findUserById(id) : null;
    if (!u || u.active === false || !access.is.teacher(u)) throw invalid({ [field]: 'invalid' });
    return u;
  }

  const topicDigest = (t) => sha({ id: t.id, kind: t.kind, title: t.title, advisors: t.advisors });
  const proposing = createKeyedLock();

  svc.propose = async (user, body) => {
    if (!isStudent(user)) throw fail(403, 'forbidden');
    if (!isPlain(body)) throw invalid({ body: 'invalid' });
    for (const k of Object.keys(body)) if (!['kind', 'title', 'advisorId', 'coAdvisorIds'].includes(k)) throw invalid({ [k]: 'unknown_setting' });
    if (!KINDS.includes(body.kind)) throw invalid({ kind: 'invalid' });
    const title = readTitle(body.title);
    const main = await teacherOr400(body.advisorId, 'advisorId');
    const coIds = Array.isArray(body.coAdvisorIds) ? body.coAdvisorIds : [];
    if (coIds.length > 2) throw invalid({ coAdvisorIds: 'too_many' });
    const co = [];
    for (const id of coIds) {
      if (id === main.id || co.some((x) => x.id === id)) throw invalid({ coAdvisorIds: 'duplicate' });
      co.push(await teacherOr400(id, 'coAdvisorIds'));
    }
    return proposing(user.id, async () => {
      const mine = await db.listTheses({ userId: user.id, status: OPEN, limit: 20 });
      if (mine.some((t) => t.status !== 'proposed')) throw fail(409, 'thesis_open');
      for (const old of mine) {
        const c = old.caseIds && old.caseIds.length && typeof db.getCase === 'function' ? await db.getCase(old.caseIds[old.caseIds.length - 1]) : null;
        if (c && c.status === 'pending') throw fail(409, 'thesis_open');
      }
      flow();
      for (const old of mine) await db.saveThesis({ ...old, status: 'withdrawn' }, { expectedVersion: old.version }).catch(() => {});
      const t = {
        id: newId('th'), userId: user.id, kind: body.kind, title, advisors: [{ userId: main.id, role: 'main' }, ...co.map((u) => ({ userId: u.id, role: 'co' }))], committee: [],
        status: 'proposed', unitId: user.orgUnitId || null, termId: null, caseIds: [],
      };
      const caseId = `wf_${crypto.randomBytes(12).toString('base64url')}`;
      const saved = await db.saveThesis({ ...t, caseIds: [caseId] }, { expectedVersion: 0 });
      try {
        await flow().start({ id: caseId, type: TYPES.topic, subjectUserId: user.id, createdBy: user.id, unitId: t.unitId, title: { en: 'Thesis topic', th: 'หัวข้อวิทยานิพนธ์/โครงงาน' }, payload: { thesisId: t.id, digest: topicDigest(t) }, context: { advisors: [main.id] } });
      } catch (err) {
        await db.saveThesis({ ...saved, status: 'withdrawn' }, { expectedVersion: saved.version }).catch(() => {});
        throw err;
      }
      return { thesis: await thesisOut(saved, 'own'), caseId };
    });
  };

  svc.view = async (user, id) => {
    const { t, level } = await thesisOr404(user, id);
    return { thesis: await thesisOut(t, level, user) };
  };

  svc.byCase = async (user, caseId) => {
    const c = typeof caseId === 'string' && /^wf_[A-Za-z0-9_-]{8,40}$/.test(caseId) && typeof db.getCase === 'function' ? await db.getCase(caseId) : null;
    const id = c && Object.values(TYPES).includes(c.type) ? (c.payload || {}).thesisId : null;
    const { t } = await thesisOr404(user, typeof id === 'string' ? id : '');
    if (!(t.caseIds || []).includes(c.id)) throw fail(404, 'not_found');
    return { id: t.id };
  };

  async function readCommittee(list) {
    if (!Array.isArray(list) || list.length > 7) throw invalid({ committee: 'invalid' });
    const out = [];
    for (const [i, m] of list.entries()) {
      if (!isPlain(m) || !ROLES.includes(m.role)) throw invalid({ [`committee.${i}`]: 'invalid' });
      if (m.role === 'external' || !m.userId) {
        const name = text(m.externalName, 160);
        if (!name) throw invalid({ [`committee.${i}.externalName`]: 'required' });
        out.push({ userId: null, externalName: name, externalAffiliation: text(m.externalAffiliation, 200), role: m.role });
      } else {
        const u = await teacherOr400(m.userId, `committee.${i}.userId`);
        if (out.some((x) => x.userId === u.id)) throw invalid({ [`committee.${i}.userId`]: 'duplicate' });
        out.push({ userId: u.id, externalName: '', externalAffiliation: '', role: m.role });
      }
    }
    if (out.filter((m) => m.role === 'chair').length > 1) throw invalid({ committee: 'one_chair' });
    return out;
  }

  svc.update = async (user, id, body) => {
    const { t, level } = await thesisOr404(user, id);
    if (level !== 'office') throw fail(403, 'forbidden');
    if (!isPlain(body)) throw invalid({ body: 'invalid' });
    for (const k of Object.keys(body)) if (!['version', 'committee', 'title', 'status'].includes(k)) throw invalid({ [k]: 'unknown_setting' });
    if (Number(body.version) !== t.version) throw fail(409, 'thesis_changed');
    if (!OPEN.includes(t.status)) throw fail(409, 'thesis_closed');
    const next = { ...t };
    if (body.committee !== undefined) next.committee = await readCommittee(body.committee);
    if (body.title !== undefined) {
      if (t.status !== 'topic_approved' && t.status !== 'proposal_passed') throw fail(409, 'thesis_closed');
      next.title = readTitle(body.title);
    }
    if (body.status !== undefined) {
      if (body.status !== 'withdrawn') throw invalid({ status: 'invalid' });
      next.status = 'withdrawn';
    }
    let saved;
    try {
      saved = await db.saveThesis(next, { expectedVersion: t.version });
    } catch (err) {
      if (err && err.code === 'SCX_CONFLICT') throw fail(409, 'thesis_changed');
      throw err;
    }
    if (saved.status === 'withdrawn') {
      for (const caseId of saved.caseIds || []) {
        const c = typeof db.getCase === 'function' ? await db.getCase(caseId) : null;
        if (c && ['pending', 'returned'].includes(c.status)) {
          await flow().cancel(caseId, user, { authorised: true }).catch((err) => log.warn(`[thesis] could not cancel the approval case ${caseId}: ${err.message}`));
        }
      }
      for (const e of await db.listThesisEvents({ thesisId: t.id })) {
        if (e.status === 'scheduled') await db.saveThesisEvent({ ...e, status: 'cancelled' }, { expectedVersion: e.version }).catch(() => {});
      }
    }
    audit({ action: 'thesis_changed', name: t.id }, user);
    return { thesis: await thesisOut(saved, level, user) };
  };

  function readEvent(body, current = null) {
    if (!isPlain(body)) throw invalid({ body: 'invalid' });
    for (const k of Object.keys(body)) if (!['version', 'kind', 'date', 'start', 'end', 'place', 'online', 'status'].includes(k)) throw invalid({ [k]: 'unknown_setting' });
    const e = { ...(current || {}) };
    const fields = {};
    if (!current || body.kind !== undefined) {
      if (!EVENT_KINDS.includes(body.kind)) fields.kind = 'invalid';
      else e.kind = body.kind;
    }
    for (const k of ['date', 'start', 'end']) {
      if (current && body[k] === undefined) continue;
      const ok = k === 'date' ? validDate(body[k]) : typeof body[k] === 'string' && TIME.test(body[k]);
      if (!ok) fields[k] = 'invalid';
      else e[k] = body[k];
    }
    if (e.start && e.end && e.end <= e.start) fields.end = 'invalid';
    if (!current || body.online !== undefined) e.online = body.online === true;
    if (!current || body.place !== undefined) e.place = text(body.place, 120);
    if (!e.online && !e.place) fields.place = 'required';
    if (Object.keys(fields).length) throw invalid(fields);
    return e;
  }

  async function tellPeople(t, e) {
    if (!mail || typeof mail.letter !== 'function') return;
    for (const u of (await namesOf([t.userId, ...advisorIds(t), ...memberIds(t)])).values()) {
      if (u.active === false) continue;
      try {
        mail.letter(u, { en: 'Thesis examination scheduled', th: 'นัดสอบวิทยานิพนธ์/โครงงาน' }, {
          heading: { en: 'A thesis examination is scheduled', th: 'มีการนัดสอบวิทยานิพนธ์/โครงงาน' },
          body: { en: ['See the date, time and place on the thesis page.'], th: ['ดูวัน เวลา และสถานที่ได้ในหน้าวิทยานิพนธ์/โครงงาน'] },
          rows: [{ en: 'Date', th: 'วันที่', value: e.date }, { en: 'Time', th: 'เวลา', value: `${e.start}–${e.end}` }],
          path: '/thesis', button: { en: 'Open the thesis page', th: 'เปิดหน้าวิทยานิพนธ์/โครงงาน' },
        });
      } catch (err) {
        log.warn(`[thesis] could not send a mail: ${err.message}`);
      }
    }
  }

  svc.addEvent = async (user, id, body) => {
    const { t, level } = await thesisOr404(user, id);
    if (level !== 'office') throw fail(403, 'forbidden');
    if (!['topic_approved', 'proposal_passed'].includes(t.status)) throw fail(409, 'thesis_closed');
    const e = readEvent(body);
    const saved = await db.saveThesisEvent({ ...e, id: newId('te'), thesisId: t.id, status: 'scheduled', result: null, sealed: '', caseId: null }, { expectedVersion: 0 });
    audit({ action: 'thesis_event_changed', name: `${t.id} ${saved.id}` }, user);
    await tellPeople(t, saved);
    return { event: { id: saved.id, version: saved.version } };
  };

  async function eventOr404(user, id) {
    const e = typeof id === 'string' && EVENT_ID.test(id) ? await db.getThesisEvent(id) : null;
    const t = e ? await db.getThesis(e.thesisId) : null;
    const level = await levelFor(user, t);
    if (!level) throw fail(404, 'not_found');
    return { e, t, level };
  }

  svc.updateEvent = async (user, id, body) => {
    const { e, t, level } = await eventOr404(user, id);
    if (level !== 'office') throw fail(403, 'forbidden');
    if (e.status !== 'scheduled') throw fail(409, 'event_closed');
    if (Number(body && body.version) !== e.version) throw fail(409, 'event_changed');
    const next = readEvent(body, e);
    if (body.status !== undefined) {
      if (body.status !== 'cancelled') throw invalid({ status: 'invalid' });
      next.status = 'cancelled';
    }
    let saved;
    try {
      saved = await db.saveThesisEvent(next, { expectedVersion: e.version });
    } catch (err) {
      if (err && err.code === 'SCX_CONFLICT') throw fail(409, 'event_changed');
      throw err;
    }
    audit({ action: 'thesis_event_changed', name: `${t.id} ${e.id}` }, user);
    if (saved.status === 'scheduled') await tellPeople(t, saved);
    return { event: { id: saved.id, version: saved.version, status: saved.status } };
  };

  const resultDigest = (e) => sha({ id: e.id, result: e.result, sealed: e.sealed || '', recordedAt: e.recordedAt || null });

  svc.recordResult = async (user, id, body, { prove }) => {
    const { e, t, level } = await eventOr404(user, id);
    if (!(level === 'office' || (level !== 'own' && level !== 'reviewer' && chairOf(user, t)))) throw fail(403, 'forbidden');
    if (!isPlain(body) || !RESULTS.includes(body.result)) throw invalid({ result: 'invalid' });
    if (Number(body.version) !== e.version) throw fail(409, 'event_changed');
    if (e.status !== 'scheduled' || e.caseId) throw fail(409, 'event_closed');
    if (!['topic_approved', 'proposal_passed'].includes(t.status)) throw fail(409, 'thesis_closed');
    if (e.date > AR.today(AR.settingsOf(settings).timezone)) throw fail(409, 'event_not_held');
    const note = text(body.note, 2000);
    const sealed = note ? store.seal({ note }) : '';
    flow();
    await prove();
    const next = { ...e, status: 'held', result: body.result, sealed, recordedAt: nowIso(), recordedBy: user.id };
    const student = await db.findUserById(t.userId);
    const caseId = `wf_${crypto.randomBytes(12).toString('base64url')}`;
    let saved;
    try {
      saved = await db.saveThesisEvent({ ...next, caseId }, { expectedVersion: e.version });
    } catch (err) {
      if (err && err.code === 'SCX_CONFLICT') throw fail(409, 'event_changed');
      throw err;
    }
    try {
      await flow().start({ id: caseId, type: TYPES.result, subjectUserId: student.id, createdBy: user.id, unitId: t.unitId || null, title: { en: 'Thesis examination result', th: 'ผลสอบวิทยานิพนธ์/โครงงาน' }, payload: { thesisId: t.id, eventId: e.id, digest: resultDigest(next) } });
    } catch (err) {
      await db.saveThesisEvent({ ...e }, { expectedVersion: saved.version }).catch(() => {});
      throw err;
    }
    await addCase(t.id, caseId);
    audit({ action: 'thesis_result_recorded', name: `${t.id} ${e.id}` }, user);
    return { event: { id: saved.id, version: saved.version, status: saved.status }, caseId };
  };

  async function addCase(id, caseId, more = () => ({})) {
    for (let i = 0; i < 5; i += 1) {
      const cur = await db.getThesis(id);
      if (!cur) return;
      try {
        await db.saveThesis({ ...cur, ...more(cur), caseIds: [...(cur.caseIds || []).filter((x) => x !== caseId), caseId] }, { expectedVersion: cur.version });
        return;
      } catch (err) {
        if (!err || err.code !== 'SCX_CONFLICT') throw err;
      }
    }
    log.warn(`[thesis] could not link case ${caseId} to ${id}`);
  }

  svc.saveFile = async (user, buffer) => {
    if (!isStudent(user) || !files) throw fail(404, 'not_found');
    const saved = await files.save(user.studentId, buffer, { turn: turnFor(uploads, user, buffer) });
    return { id: saved.id, size: saved.size };
  };

  svc.kept = files ? {
    db, files,
    named: async () => {
      const ids = new Set();
      await eachRow((page) => db.listTheses(page), async (t) => {
        const sent = await db.listThesisSubmissions({ thesisId: t.id });
        if (sent.length >= SENT_MAX) throw Object.assign(new Error('a thesis has too many submissions to read'), { code: 'too_many_rows' });
        for (const s of sent) ids.add(s.fileId);
      });
      return ids;
    },
  } : null;

  svc.submit = async (user, id, body) => {
    const { t, level } = await thesisOr404(user, id);
    if (level !== 'own') throw fail(403, 'forbidden');
    if (t.status !== 'defended') throw fail(409, 'thesis_not_defended');
    const fileId = isPlain(body) && typeof body.fileId === 'string' ? body.fileId : '';
    if (!files || !files.find(user.studentId, fileId) || !(await files.keep(user.studentId, fileId))) throw invalid({ fileId: 'invalid' });
    flow();
    const round = (await db.listThesisSubmissions({ thesisId: t.id })).length + 1;
    const sub = { id: newId('ts'), thesisId: t.id, fileId, round, status: 'pending', caseId: `wf_${crypto.randomBytes(12).toString('base64url')}` };
    try {
      await db.createThesisSubmission(sub);
    } catch (err) {
      if (err && err.code === 'SCX_CONFLICT') throw fail(409, 'submission_open');
      throw err;
    }
    try {
      await flow().start({ id: sub.caseId, type: TYPES.submission, subjectUserId: user.id, createdBy: user.id, unitId: t.unitId || null, title: { en: 'Final thesis file', th: 'ไฟล์วิทยานิพนธ์ฉบับสมบูรณ์' }, payload: { thesisId: t.id, submissionId: sub.id, round, digest: sha({ id: sub.id, fileId, round }) }, context: { advisors: advisorIds(t) } });
    } catch (err) {
      await db.updateThesisSubmission(sub.id, { status: 'returned', decidedAt: nowIso() }, { from: 'pending' }).catch(() => {});
      throw err;
    }
    await addCase(t.id, sub.caseId, (cur) => (cur.status === 'defended' ? { status: 'submitted' } : {}));
    return { submission: { id: sub.id, round, status: 'pending' }, caseId: sub.caseId };
  };

  svc.file = async (user, id, submissionId) => {
    const { t } = await thesisOr404(user, id);
    const sub = typeof submissionId === 'string' ? await db.getThesisSubmission(submissionId) : null;
    const student = sub && sub.thesisId === t.id ? await db.findUserById(t.userId) : null;
    const file = student && files ? await files.read(student.studentId, sub.fileId) : null;
    if (!file) throw fail(404, 'not_found');
    return file;
  };

  svc.supervising = async (user) => {
    if (!live.usable(access, user)) return { items: [] };
    const list = await db.listTheses({ personId: user.id, limit: 200 });
    const out = [];
    for (const t of list) {
      const level = levelOf(user, t);
      if (level) out.push(await thesisOut(t, level, user));
    }
    return { items: out };
  };

  svc.office = async (user, query) => {
    if (!can(user, 'thesis.manage')) throw fail(403, 'forbidden');
    const get = (k) => String(query.get(k) || '');
    const status = get('status');
    if (status && !STATUSES.includes(status)) throw invalid({ status: 'invalid' });
    const scope = access.scopeUnits(user, 'thesis.manage');
    let unitIds = scope;
    const unitId = get('unitId');
    if (unitId) {
      const tree = access.tree();
      if (!tree.byId.has(unitId) || (scope !== null && !scope.includes(unitId))) throw fail(404, 'not_found');
      unitIds = [...tree.descendants(unitId)];
    }
    const limit = Math.max(1, Math.min(PAGE_MAX, Math.floor(Number(get('limit'))) || 50));
    const offset = Math.max(0, Math.floor(Number(get('offset'))) || 0);
    const filter = { ...(status ? { status } : {}), ...(unitIds ? { unitIds } : {}) };
    const list = await db.listTheses({ ...filter, limit, offset });
    const items = [];
    for (const t of list) {
      const s = await db.findUserById(t.userId);
      items.push({ id: t.id, kind: t.kind, title: t.title, status: t.status, createdAt: t.createdAt, student: s ? { id: s.id, name: s.name, studentId: s.studentId } : null });
    }
    return { items, total: await db.countTheses(filter) };
  };

  async function entitiesOf(c) {
    const p = c.payload || {};
    const t = typeof p.thesisId === 'string' ? await db.getThesis(p.thesisId) : null;
    const e = p.eventId ? await db.getThesisEvent(p.eventId) : null;
    const sub = p.submissionId ? await db.getThesisSubmission(p.submissionId) : null;
    return { p, t, e, sub };
  }

  svc.eligible = async (c, user, step) => {
    const { t } = await entitiesOf(c);
    if (!t || user.id === t.userId) return false;
    const unitId = live.caseUnit(access, c);
    return live.eligibleBy(access, c, user, step, {
      context: async (a) => a.key === 'advisors' && access.is.teacher(user) && ((c.context || {}).advisors || []).includes(user.id) && (c.type === TYPES.topic ? (t.advisors || []).some((x) => x.userId === user.id && x.role === 'main') : advisorIds(t).includes(user.id)),
      role: async (a) => live.roleLive(access, c, user, a.roleId) && access.can(user, 'academics.view', { unitId }),
      permission: async (a) => access.can(user, a.permission, { unitId }),
    });
  };

  svc.guard = async (c, { action }) => {
    const { p, t, e, sub } = await entitiesOf(c);
    const changed = () => fail(409, 'thesis_changed');
    if (!t) throw changed();
    if (action === 'cancel') {
      if (c.type === TYPES.result && t.status !== 'withdrawn') throw fail(409, 'case_not_cancellable');
      return;
    }
    if (t.status === 'withdrawn') throw changed();
    if (c.type === TYPES.topic && (t.status !== 'proposed' || topicDigest(t) !== p.digest)) throw changed();
    if (c.type === TYPES.result && (!e || e.caseId !== c.id || e.status !== 'held' || resultDigest(e) !== p.digest)) throw changed();
    if (c.type === TYPES.submission && (!sub || sub.caseId !== c.id || sub.status !== 'pending' || sha({ id: sub.id, fileId: sub.fileId, round: sub.round }) !== p.digest)) throw changed();
  };

  async function setStatus(t, status) {
    if (!t || t.status === status) return;
    await db.saveThesis({ ...t, status }, { expectedVersion: t.version });
  }

  svc.onDecided = async (c) => {
    const { t, e, sub } = await entitiesOf(c);
    if (!t) return;
    if (c.type === TYPES.topic) {
      if ((t.caseIds || []).slice(-1)[0] !== c.id || t.status !== 'proposed') return;
      if (c.status === 'approved') await setStatus(t, 'topic_approved');
      else if (c.status === 'rejected' || c.status === 'cancelled') await setStatus(t, 'withdrawn');
      return;
    }
    if (c.type === TYPES.result) {
      if (!e || e.caseId !== c.id) return;
      if (c.status === 'approved') {
        if (e.result !== 'fail') {
          if (e.kind === 'proposal' && t.status === 'topic_approved') await setStatus(t, 'proposal_passed');
          if (e.kind === 'defence' && ['topic_approved', 'proposal_passed'].includes(t.status)) await setStatus(t, 'defended');
        }
      } else if (e.status === 'held') {
        await db.saveThesisEvent({ ...e, status: 'scheduled', result: null, sealed: '', caseId: null, recordedAt: null, recordedBy: null }, { expectedVersion: e.version });
      }
      return;
    }
    if (c.type === TYPES.submission && sub && sub.caseId === c.id) {
      if (c.status === 'approved') {
        await db.updateThesisSubmission(sub.id, { status: 'accepted', decidedAt: nowIso() }, { from: 'pending' });
        await setStatus(t, 'completed');
      } else {
        await db.updateThesisSubmission(sub.id, { status: 'returned', decidedAt: nowIso() }, { from: 'pending' });
        if (t.status === 'submitted') await setStatus(t, 'defended');
      }
    }
  };

  svc.session = async (user) => {
    const own = isStudent(user);
    let supervising = false;
    if (!own && live.usable(access, user) && access.is.teacher(user)) supervising = (await db.countTheses({ personId: user.id })) > 0;
    return { own, supervising, office: can(user, 'thesis.manage') };
  };

  return svc;
}

module.exports = { createThesis, TYPES };
