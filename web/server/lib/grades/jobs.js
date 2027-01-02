'use strict';

const path = require('node:path');
const { createPrivateStore } = require('../private-store');
const S = require('./scale');
const { saveAll } = require('../workflow/start-with');
const { lockedSections } = require('./lock');
const AR = require('../academics/rules');
const { dayOf } = require('../attendance/rules');

const DAY = 24 * 3600e3;
const MAX_REMIND = 100;
const STATUSES = ['open', 'submitted', 'approved', 'published'];
const STAFF = ['grades.review', 'grades.approve', 'grades.manage', 'grades.view'];
const TERM = /^[0-9]{4}-[a-z0-9]{1,8}$/;

const dayNumber = (d) => Math.floor(Date.parse(`${d}T00:00:00Z`) / DAY);
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

function createReminders(svc, { privateDir = '' } = {}) {
  const { db } = svc;
  const store = createPrivateStore(privateDir ? path.join(privateDir, 'grade-reminders.json') : '', { saveDelayMs: 500 });
  const get = (query, k) => (query && typeof query.get === 'function' ? query.get(k) || '' : '');

  async function windows(termId) {
    const cache = new Map();
    return async (unitId) => {
      const key = unitId || '';
      if (!cache.has(key)) cache.set(key, await svc.academics.window(termId, 'grade_submission', unitId || null).catch(() => null));
      return cache.get(key);
    };
  }

  async function allSheets(filter) {
    const out = [];
    for (let offset = 0; ; offset += 5000) {
      const list = await db.listGradeSheets({ ...filter, limit: 5000, offset });
      out.push(...list);
      if (list.length < 5000) break;
    }
    return out;
  }

  async function tracker(user, query) {
    if (!svc.rights.anyStaff(user)) throw svc.fail(403, 'forbidden');
    let termId = get(query, 'termId');
    if (termId && !TERM.test(termId)) throw svc.invalid({ termId: 'invalid' });
    if (!termId) termId = await svc.academics.currentTermId();
    const status = get(query, 'status');
    if (status && !STATUSES.includes(status)) throw svc.invalid({ status: 'invalid' });
    const limit = Math.max(1, Math.min(200, Math.floor(Number(get(query, 'limit')) || 50)));
    const offset = Math.max(0, Math.floor(Number(get(query, 'offset')) || 0));
    const unitIds = svc.unitScope(user, STAFF, get(query, 'unitId'));
    const counts = Object.fromEntries(STATUSES.map((s) => [s, 0]));
    if (!termId) return { items: [], total: 0, counts };
    const page = await db.gradeTracker({ termId, unitIds: unitIds || null, status: status || null, limit, offset });
    for (const s of STATUSES) counts[s] = Number(page.counts[s]) || 0;
    const ids = page.items.map((x) => x.section.id);
    const sheets = new Map((ids.length ? await db.listGradeSheets({ sectionIds: ids, limit: ids.length }) : []).map((s) => [s.sectionId, s]));
    const people = await svc.namesOf([...new Set(page.items.flatMap((x) => x.section.teacherIds || []))]);
    const due = await windows(termId);
    const today = svc.today();
    const items = [];
    for (const { section: s, status: st, students } of page.items) {
      const w = await due(s.unitId);
      const sheet = sheets.get(s.id);
      items.push({
        sectionId: s.id, courseCode: s.courseCode, section: s.section, status: st,
        teachers: (s.teacherIds || []).map((id) => people.get(id)).filter(Boolean).map((u) => ({ id: u.id, name: u.name })),
        students, due: w ? w.endsOn : null, overdue: Boolean(w && w.endsOn < today && st === 'open'),
        remindedAt: (store.get(`section:${s.id}`) || {}).remindedAt || null, returned: sheet && sheet.returned ? { at: sheet.returned.at, stepId: sheet.returned.stepId } : null,
        releaseOn: st === 'approved' && sheet ? sheet.releaseOn || null : null,
      });
    }
    return { items, total: Number(page.total) || 0, counts, termId };
  }

  async function remind(user, body) {
    if (!svc.rights.can(user, 'grades.manage')) throw svc.fail(403, 'forbidden');
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw svc.invalid({ body: 'invalid' });
    for (const k of Object.keys(body)) if (k !== 'sectionIds') throw svc.invalid({ [k]: 'unknown_setting' });
    const ids = body.sectionIds;
    if (!Array.isArray(ids) || !ids.length || ids.length > MAX_REMIND || ids.some((x) => typeof x !== 'string' || x.length > 80)) throw svc.invalid({ sectionIds: 'invalid' });
    let sent = 0;
    let skipped = 0;
    const now = Date.now();
    for (const id of [...new Set(ids)]) {
      const s = await db.getSection(id);
      if (!s || !svc.rights.can(user, 'grades.manage', svc.rights.unitOf(s))) {
        skipped += 1;
        continue;
      }
      const sheet = await db.getGradeSheet(s.id);
      const last = Date.parse((store.get(`section:${s.id}`) || {}).remindedAt || '');
      if ((sheet && sheet.status !== 'open') || (Number.isFinite(last) && now - last < DAY)) {
        skipped += 1;
        continue;
      }
      const w = await svc.academics.window(s.termId, 'grade_submission', s.unitId || null).catch(() => null);
      const info = { ...(await svc.infoOf(s)), due: w ? w.endsOn : '' };
      for (const t of await svc.teachersOf(s)) svc.mails.reminder(t, info, { overdue: Boolean(w && w.endsOn < svc.today()), actor: user });
      store.set(`section:${s.id}`, { ...(store.get(`section:${s.id}`) || {}), remindedAt: new Date(now).toISOString() });
      sent += 1;
    }
    if (sent) svc.audit({ action: 'grade_reminders_sent', name: `${sent}` }, user);
    return { sent, skipped };
  }

  async function remindDue() {
    const cfg = svc.config();
    const today = svc.today();
    const out = { sent: 0 };
    for (const term of await db.listTerms()) {
      if (term.status === 'closed' || term.status === 'planning') continue;
      const due = await windows(term.id);
      const sheets = new Map((await allSheets({ termId: term.id })).map((s) => [s.sectionId, s]));
      for (const s of await db.listSections({ termId: term.id, limit: 1000000 })) {
        const sheet = sheets.get(s.id);
        if (sheet && sheet.status !== 'open') continue;
        const w = await due(s.unitId);
        if (!w || !w.endsOn) continue;
        const left = dayNumber(w.endsOn) - dayNumber(today);
        const key = `section:${s.id}`;
        const seen = store.get(key) || {};
        let kind = '';
        if (left >= 0 && left <= cfg.remindDaysBefore && seen.before !== w.endsOn) kind = 'before';
        else if (left < 0 && seen.overdue !== w.endsOn) kind = 'overdue';
        if (!kind) continue;
        if (typeof db.claimOnce === 'function' && !(await db.claimOnce(`grades.remind:${s.id}:${kind}:${w.endsOn}`, { days: 400 }))) {
          store.set(key, { ...seen, [kind]: w.endsOn });
          continue;
        }
        const info = { ...(await svc.infoOf(s)), due: w.endsOn };
        for (const t of await svc.teachersOf(s)) svc.mails.reminder(t, info, { overdue: kind === 'overdue' });
        store.set(key, { ...seen, [kind]: w.endsOn, remindedAt: new Date().toISOString() });
        out.sent += 1;
      }
    }
    return out;
  }

  async function deadlineOf(grade, terms, cfg) {
    if (cfg.incomplete.deadline === 'days') return grade.publishedAt && Number.isFinite(Date.parse(grade.publishedAt)) ? addDays(dayOf(Date.parse(grade.publishedAt), AR.settingsOf(svc.settings).timezone), cfg.incomplete.days) : null;
    const i = terms.findIndex((t) => t.id === grade.termId);
    if (i < 0) return null;
    const next = terms.slice(i + 1).find((t) => t.kind !== 'summer' && t.endsOn);
    return next ? next.endsOn : null;
  }

  async function incomplete() {
    const cfg = svc.config();
    if (!cfg.incomplete.toF) return { skipped: 'off' };
    const fail = S.failLetter(cfg.scale);
    if (!fail) return { skipped: 'no_fail_letter' };
    const today = svc.today();
    const terms = await db.listTerms();
    const list = [];
    for (let offset = 0; ; offset += 1000) {
      const page = await db.listGrades({ letter: 'I', status: 'current', limit: 1000, offset });
      list.push(...page);
      if (page.length < 1000) break;
    }
    const out = { changed: 0, reminded: 0 };
    const busy = new Map();
    const filed = async (sectionId) => {
      if (!busy.has(sectionId)) busy.set(sectionId, new Set((await svc.openFor(sectionId, 'change')).flatMap((c) => (c.items || []).map((x) => x.gradeId))));
      return busy.get(sectionId);
    };
    for (const g of list) {
      const deadline = await deadlineOf(g, terms, cfg);
      if (!deadline) continue;
      if (g.sectionId && (await filed(g.sectionId)).has(g.id)) continue;
      const section = g.sectionId ? await db.getSection(g.sectionId) : null;
      const info = { courseCode: g.courseCode, section: section ? section.section : '', termId: g.termId, due: deadline };
      if (today > deadline) {
        try {
          await saveAll(db, [
            ['updateGrade', g.id, { letter: fail.letter, points: fail.points, gpa: true, earn: false, register: true, scaleVersion: cfg.scaleVersion, source: 'incomplete' }, { expectedVersion: g.version }],
            ['addGradeAudit', [{ by: 'system', sectionId: g.sectionId, userId: g.userId, what: 'grade', from: g.letter, to: fail.letter, reason: 'incomplete_deadline' }]],
          ]);
        } catch (err) {
          if (!svc.conflict(err)) throw err;
          continue;
        }
        svc.audit({ action: 'grade_incomplete_to_f', name: `${g.courseCode} ${g.termId}` });
        const student = await db.findUserById(g.userId);
        const { locked } = await lockedSections({ db, features: svc.features, log: svc.log }, g.userId, g.sectionId ? [g.sectionId] : []);
        if (student && !locked.has(g.sectionId)) svc.mails.incompleteToF(student, info, { student: true });
        if (section) for (const t of await svc.teachersOf(section)) svc.mails.incompleteToF(t, info);
        store.delete(`incomplete:${g.id}`);
        out.changed += 1;
      } else if (section && dayNumber(deadline) - dayNumber(today) <= 7 && !store.get(`incomplete:${g.id}`)) {
        if (typeof db.claimOnce === 'function' && !(await db.claimOnce(`grades.incomplete:${g.id}:${deadline}`, { days: 400 }))) {
          store.set(`incomplete:${g.id}`, { at: new Date().toISOString(), deadline });
          continue;
        }
        for (const t of await svc.teachersOf(section)) svc.mails.incompleteSoon(t, info);
        store.set(`incomplete:${g.id}`, { at: new Date().toISOString(), deadline });
        out.reminded += 1;
      }
    }
    return out;
  }

  return { tracker, remind, remindDue, incompleteJob: incomplete, reminderStore: store };
}

module.exports = { createReminders };
