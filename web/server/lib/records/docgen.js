'use strict';

const docgen = require('../docgen');
const { HttpError } = require('../http');
const F = require('./fields');
const R = require('./rights');
const { settingsOf } = require('../academics/rules');
const { assertOwnOpen } = require('../protected-holds');

const recordsOf = (db) => require('../approvals').flowFor(db).records;

function label(f, value, lang, custom) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object' && value.other) return String(value.other);
  if (typeof value === 'object') return docgen.pick(value, lang);
  const list = F.listOf(F.listName(f), custom);
  const hit = list ? list.find((x) => x.key === value) : null;
  if (hit) return docgen.pick(hit.name, lang);
  if (f.type === 'date') return docgen.formatDate(`${value}T00:00:00Z`, lang, 'UTC');
  return String(value);
}

const SOURCES = [
  ['record.name_th', 'name.th', { en: 'Full name in Thai from the student record', th: 'ชื่อ-นามสกุลภาษาไทยจากระเบียนประวัติ' }],
  ['record.name_en', 'name.en', { en: 'Full name in English from the student record', th: 'ชื่อ-นามสกุลภาษาอังกฤษจากระเบียนประวัติ' }],
  ['record.faculty', 'facultyId', { en: 'Faculty', th: 'คณะ' }],
  ['record.campus', 'campusId', { en: 'Campus / centre', th: 'วิทยาเขต / ศูนย์' }],
  ['record.curriculum', 'curriculumId', { en: 'Curriculum', th: 'หลักสูตร' }],
  ['record.major', 'majorId', { en: 'Major / track', th: 'วิชาเอก/กลุ่มวิชา/แขนงวิชา' }],
  ['record.level', 'level', { en: 'Level of study', th: 'ระดับการศึกษา' }],
  ['record.degree', 'degree', { en: 'Degree', th: 'ชื่อปริญญา' }],
  ['record.admission_year', 'admission.year', { en: 'Year of admission', th: 'ปีการศึกษาที่เข้า' }],
  ['record.admission_date', 'admission.date', { en: 'Date of admission', th: 'วันที่เข้าศึกษา' }],
  ['record.status', 'status', { en: 'Student status', th: 'สถานภาพนักศึกษา' }],
  ['record.admission_method', 'admission.method', { en: 'Admission method', th: 'วิธีรับเข้า' }],
  ['record.previous_qualification', 'previous.qualification', { en: 'Previous qualification', th: 'วุฒิก่อนเข้ารับการศึกษา' }],
  ['record.previous_institution', 'previous.institution', { en: 'Previous institution', th: 'สถานศึกษาที่จบก่อนเข้ารับการศึกษา' }],
  ['record.advisor', 'advisorId', { en: 'Advisor', th: 'อาจารย์ที่ปรึกษา' }],
];

const LABELLED = new Set(['facultyId', 'campusId', 'curriculumId', 'advisorId']);

function assertMayFill(access, viewer, subject, key) {
  if (viewer && viewer.active !== false && viewer.id === subject.id) return;
  if (viewer && access && R.visibleKeys(access, viewer, subject).has(key)) return;
  if (viewer && viewer.active !== false) assertOwnOpen(access, viewer);
  const err = new HttpError(403, 'docgen_record_hidden');
  err.detail = key;
  throw err;
}

for (const [name, key, describe] of SOURCES) {
  const f = F.BY_KEY.get(key);
  if (!f || f.group !== 'education') throw new Error(`records: ${key} is not an education field`);
  docgen.registerSource(name, {
    feature: 'studentRecords',
    describe,
    resolve: async (subject, { lang, db, access, settings, viewer, preview }) => {
      if (!subject || preview) return '';
      assertOwnOpen(access, subject);
      const records = recordsOf(db);
      if (!records.on()) return '';
      assertMayFill(access, viewer, subject, key);
      const { values, labels, lists } = await records.educationOf(subject);
      if (LABELLED.has(key)) return labels[key] ? docgen.pick(labels[key], lang) : '';
      if (f.year) return F.yearShown(values[key], settingsOf(settings).yearEra);
      return label(f, values[key], lang, lists);
    },
  });
}

module.exports = { SOURCES, assertMayFill };
