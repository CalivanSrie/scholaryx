'use strict';

const S = require('./scale');
const { lockedSections } = require('./lock');
const { followUps } = require('./follow');
const AR = require('../academics/rules');
const { dayOf } = require('../attendance/rules');

const PAGE = 200;
const DAY = 24 * 3600e3;
const EMPTY = { register: 0, earn: 0, ca: 0, gp: 0, gpa: null };

async function gradesOf(db, userId) {
  const out = [];
  for (let offset = 0; ; offset += PAGE) {
    const list = await db.listGrades({ userId, status: 'current', limit: PAGE, offset });
    out.push(...list);
    if (list.length < PAGE) break;
  }
  return out;
}

async function termsOf(db) {
  return typeof db.listTerms === 'function' ? db.listTerms() : [];
}

async function appealsOf(db, userId) {
  if (typeof db.listGradeChanges !== 'function') return new Map();
  const out = new Map();
  for (const a of await db.listGradeChanges({ kind: 'appeal', userId, limit: PAGE })) {
    const item = (a.items || [])[0];
    if (item && !out.has(item.gradeId)) out.set(item.gradeId, a);
  }
  return out;
}

async function appealNote(db, a) {
  if (!a || a.status !== 'rejected' || !a.caseId || typeof db.getCase !== 'function') return '';
  const c = await db.getCase(a.caseId);
  const h = c ? [...(c.history || [])].reverse().find((x) => x && x.action === 'reject') : null;
  return h ? String(h.note || '') : '';
}

async function standing(ctx, viewer, student, preloaded = null) {
  const { db, settings } = ctx;
  const own = Boolean(viewer && student && viewer.id === student.id);
  const cfg = S.settingsOf(settings);
  const math = await S.loadMath();
  const grades = await gradesOf(db, student.id);
  const { locked, link } = own
    ? await lockedSections({ db, features: ctx.features, log: ctx.log || console }, student.id, grades.map((g) => g.sectionId).filter(Boolean))
    : { locked: new Set(), link: null };
  const terms = Array.isArray(preloaded) ? preloaded : await termsOf(db);
  const enrolment = locked.size ? new Map((await db.listSectionEnrollments({ userId: student.id })).map((e) => [e.sectionId, e.status])) : new Map();
  const rows = grades.map((g) => {
    const hidden = own && Boolean(g.sectionId) && locked.has(g.sectionId);
    return {
      gradeId: g.id, termId: g.termId, sectionId: g.sectionId, courseCode: g.courseCode, courseName: g.courseName, credits: Number(g.credits) || 0, creditPattern: g.creditPattern || '',
      letter: hidden ? null : g.letter, points: hidden ? null : g.points, gpa: hidden ? false : g.gpa, earn: hidden ? false : g.earn, register: hidden ? enrolment.get(g.sectionId) !== 'audit' : g.register,
      locked: hidden, publishedAt: g.publishedAt,
    };
  });
  const per = math.cumulative(terms.map((t) => t.id), rows, { decimals: cfg.decimals, repeat: cfg.repeat });
  const visible = rows.filter((r) => !r.locked).map((r) => r.publishedAt).filter(Boolean).sort();
  return { own, cfg, math, terms, per, locked, link, asOf: visible.length ? visible[visible.length - 1] : null };
}

async function studentView(ctx, viewer, student) {
  const { db } = ctx;
  const { own, cfg, math, terms, per, locked, link, asOf } = await standing(ctx, viewer, student);
  const names = new Map(terms.map((t) => [t.id, t.name || { en: t.id, th: t.id }]));
  const appeals = await appealsOf(db, student.id);
  const follow = await followUps(db, [...appeals.values()].filter((a) => !locked.has(a.sectionId)));
  const now = Date.now();
  const appealUntil = (r) => {
    if (!own || r.locked || !r.sectionId || !cfg.appealDays || !r.publishedAt) return null;
    const end = Date.parse(r.publishedAt) + cfg.appealDays * DAY;
    return Number.isFinite(end) && now <= end ? new Date(end).toISOString() : null;
  };
  const out = [];
  for (const t of per) {
    const list = [];
    for (const r of t.rows) {
      const a = r.locked ? null : appeals.get(r.gradeId);
      const until = a ? null : appealUntil(r);
      list.push({
        gradeId: r.gradeId, courseCode: r.courseCode, courseName: r.courseName, credits: r.credits, creditPattern: r.creditPattern, letter: r.letter, points: r.points,
        locked: r.locked, status: !r.locked && r.letter === 'I' ? 'incomplete' : 'published', repeat: r.repeat === 'superseded' ? 'superseded' : 'counted',
        appeal: a ? { id: a.id, status: a.status, caseId: a.caseId, note: await appealNote(db, a), follow: follow.get(a.id) || null } : until ? { canAppeal: true, until } : null,
      });
    }
    out.push({
      termId: t.termId, name: names.get(t.termId) || { en: t.termId, th: t.termId }, rows: list, term: t.term, cumulative: t.cumulative,
      state: t.term.gpa === null || list.some((r) => r.locked) ? 'not_calculated' : 'calculated',
    });
  }
  return {
    terms: out,
    overall: out.length ? out[out.length - 1].cumulative : { ...EMPTY },
    scale: S.publicScale(cfg.scale),
    decimals: cfg.decimals,
    repeat: cfg.repeat,
    maxPoints: math.maxPointsOf(cfg.scale),
    asOf,
    lockLink: locked.size ? link : null,
  };
}

const gradesOn = ({ db, features }) => Boolean(db) && Boolean(features) && typeof features.on === 'function' && features.on('grades') && require('./index').supported(db);

async function resultsFor(ctx, viewer, student, { terms = null } = {}) {
  if (!student || !gradesOn(ctx)) return null;
  const { per, asOf } = await standing(ctx, viewer, student, terms);
  const overall = per.length ? per[per.length - 1].cumulative : { ...EMPTY };
  return {
    creditsCounted: overall.ca,
    creditsEarned: overall.earn,
    gpax: overall.gpa,
    resultsAsOf: asOf && Number.isFinite(Date.parse(asOf)) ? dayOf(Date.parse(asOf), AR.settingsOf(ctx.settings).timezone) : null,
  };
}

async function rowsFor(ctx, viewer, student) {
  if (!student || !gradesOn(ctx)) return { rows: [], terms: [], per: [], cfg: S.settingsOf(ctx && ctx.settings) };
  const { cfg, terms, per } = await standing(ctx, viewer, student);
  const rows = per.flatMap((t) => t.rows.map((r) => ({
    gradeId: r.gradeId, termId: t.termId, sectionId: r.sectionId || null, courseCode: r.courseCode, credits: r.credits,
    letter: r.locked ? null : r.letter, points: r.locked ? null : r.points, gpa: r.locked ? false : Boolean(r.gpa), earn: r.locked ? false : Boolean(r.earn),
    register: Boolean(r.register), locked: Boolean(r.locked), repeat: r.repeat === 'superseded' ? 'superseded' : 'counted',
  })));
  return { rows, terms, per, cfg };
}

module.exports = { studentView, resultsFor, rowsFor, gradesOf, gradesOn, EMPTY };
