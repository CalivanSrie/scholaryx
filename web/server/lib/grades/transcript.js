'use strict';

const docgen = require('../docgen');
const { HttpError } = require('../http');

const LOCK = '-LOCK-';
const OFFICIAL = 'transcript_official';
const UNOFFICIAL = 'transcript_unofficial';
const FEATURE = 'grades';

const WORDS = {
  thisSemester: { en: 'THIS SEMESTER', th: 'ภาคการศึกษานี้' },
  cumulative: { en: 'CUMULATIVE TO THIS SEMESTER', th: 'สะสมถึงภาคการศึกษานี้' },
  notCalculated: { en: 'Not calculated', th: 'ยังไม่คำนวณ' },
  sampleTerm: { en: 'Semester 1/2026', th: 'ภาคการศึกษาที่ 1/2569' },
  sampleCourse: { en: 'Sample course', th: 'รายวิชาตัวอย่าง' },
};

let bound = null;

function bindContext(ctx) {
  bound = ctx || null;
  return bound;
}

function contextFor(base) {
  if (bound && base && bound.db === base.db) return bound;
  return { db: base.db, access: base.access, settings: base.settings, features: base.features || null };
}

const word = (key, lang) => docgen.pick(WORDS[key], lang);
const textOf = (value, lang) => (typeof value === 'string' ? value : docgen.pick(value, lang));

function fixed(n, d) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return '-';
  const f = 10 ** d;
  const scaled = Math.floor(Number(n) * f + 1e-7);
  return (scaled / f).toFixed(d);
}

function credits(n) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return '0';
  return String(Math.round(Number(n) * 10) / 10);
}

function sumText(sum, d) {
  const s = sum || {};
  return `C.Register ${credits(s.register)} · C.Earn ${credits(s.earn)} · CA ${credits(s.ca)} · GP ${fixed(s.gp, d)}`;
}

const gpaText = (sum, d) => `GPA ${fixed((sum || {}).gpa, d)}`;

function decimalsOf(view) {
  return view && (view.decimals === 3 || view.decimals === 2) ? view.decimals : 2;
}

function letterOf(row) {
  if (row.locked) return LOCK;
  const letter = String(row.letter || '');
  return row.repeat === 'superseded' && letter ? `(${letter})` : letter;
}

function creditsOf(row) {
  const c = credits(row.credits);
  if (!row.creditPattern) return c;
  return row.creditPattern.includes('(') ? row.creditPattern : `${c} (${row.creditPattern})`;
}

function tableRows(view, lang) {
  const d = decimalsOf(view);
  const rows = [];
  for (const term of (view && view.terms) || []) {
    const state = term.state === 'not_calculated' ? ` · ${word('notCalculated', lang)}` : '';
    rows.push(['', `${textOf(term.name, lang) || term.termId}${state}`, '', '']);
    for (const r of term.rows || []) rows.push([String(r.courseCode || ''), textOf(r.courseName, lang), creditsOf(r), letterOf(r)]);
    rows.push(['', `${word('thisSemester', lang)}: ${sumText(term.term, d)}`, '', gpaText(term.term, d)]);
    rows.push(['', `${word('cumulative', lang)}: ${sumText(term.cumulative, d)}`, '', gpaText(term.cumulative, d)]);
  }
  return rows;
}

function sampleRows(lang) {
  const sum = { register: 3, earn: 3, ca: 3, gp: 12, gpa: 4 };
  return [
    ['', word('sampleTerm', lang), '', ''],
    ['SAMPLE101', word('sampleCourse', lang), '3 (3-0-6)', 'A'],
    ['', `${word('thisSemester', lang)}: ${sumText(sum, 2)}`, '', gpaText(sum, 2)],
    ['', `${word('cumulative', lang)}: ${sumText(sum, 2)}`, '', gpaText(sum, 2)],
  ];
}

function mayRead(access, viewer, subject) {
  if (!viewer || viewer.active === false || !subject || !subject.id) return false;
  if (viewer.id === subject.id) return true;
  return Boolean(access) && typeof access.can === 'function' && access.can(viewer, 'grades.view', subject) === true;
}

docgen.registerReader('grades', mayRead);

function hidden() {
  return new HttpError(403, 'docgen_grades_hidden');
}

async function viewOf(base, viewer, subject) {
  if (!mayRead(base && base.access, viewer, subject)) throw hidden();
  const ctx = contextFor(base);
  if (!require('./index').supported(ctx.db)) throw new HttpError(404, 'not_found');
  const { studentView } = require('./summary');
  return studentView(ctx, subject, subject);
}

const allRows = (view) => ((view && view.terms) || []).flatMap((t) => t.rows || []);
const hasGrades = (view) => allRows(view).length > 0;
const anyLocked = (view) => allRows(view).some((r) => r && r.locked === true);
const isOfficial = (template) => Boolean(template) && template.approval !== 'none';

async function resolveView(subject, opts) {
  const view = await viewOf(opts, opts.viewer, subject);
  if (isOfficial(opts.template) && anyLocked(view)) throw new HttpError(409, 'grades_locked');
  return view;
}

docgen.registerSource('grades.table', {
  feature: FEATURE,
  kind: 'table',
  describe: { en: 'Grades by semester with THIS SEMESTER and CUMULATIVE rows', th: 'ผลการเรียนรายภาคพร้อมแถวภาคการศึกษานี้และสะสม' },
  resolve: async (subject, opts) => {
    if (opts.preview) return { rows: sampleRows(opts.lang) };
    return { rows: tableRows(await resolveView(subject, opts), opts.lang) };
  },
});

docgen.registerSource('grades.gpax', {
  feature: FEATURE,
  describe: { en: 'Cumulative GPA (GPAX)', th: 'คะแนนเฉลี่ยสะสม (GPAX)' },
  resolve: async (subject, opts) => {
    if (opts.preview) return '4.00';
    const view = await resolveView(subject, opts);
    const gpa = (view.overall || {}).gpa;
    return gpa === null || gpa === undefined ? '' : fixed(gpa, decimalsOf(view));
  },
});

docgen.registerSource('grades.credits_earned', {
  feature: FEATURE,
  describe: { en: 'Credits earned (C.Earn)', th: 'หน่วยกิตที่ได้ (C.Earn)' },
  resolve: async (subject, opts) => {
    if (opts.preview) return '3';
    const view = await resolveView(subject, opts);
    return hasGrades(view) ? credits((view.overall || {}).earn) : '';
  },
});

docgen.registerSource('grades.as_of', {
  feature: FEATURE,
  describe: { en: 'Date of the latest published result', th: 'วันที่ประกาศผลล่าสุด' },
  resolve: async (subject, opts) => {
    if (opts.preview) return docgen.formatDate(new Date().toISOString(), opts.lang);
    const view = await resolveView(subject, opts);
    return view.asOf ? docgen.formatDate(view.asOf, opts.lang) : '';
  },
});

module.exports = { LOCK, OFFICIAL, UNOFFICIAL, bindContext, viewOf, mayRead, tableRows, hasGrades, anyLocked, fixed };
