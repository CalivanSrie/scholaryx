// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const listOf = (json) => `jsonb_array_elements(CASE WHEN jsonb_typeof(${json}) = 'array' THEN ${json} ELSE '[]'::jsonb END)`;
const textsOf = (json) => `jsonb_array_elements_text(CASE WHEN jsonb_typeof(${json}) = 'array' THEN ${json} ELSE '[]'::jsonb END)`;
const column = (table, more = '') => `SELECT section_id AS id, count(*)::int AS n FROM ${table} WHERE section_id = ANY($1::text[])${more} GROUP BY section_id`;
const inList = (from, id, row, more = '') => `SELECT ${id} AS id, count(DISTINCT ${row})::int AS n FROM ${from} WHERE ${id} = ANY($1::text[])${more} GROUP BY ${id}`;

const BY_SECTION = [
  ['students', column('scx_enrollments', " AND status <> 'waitlisted'")],
  ['waitlist', column('scx_enrollments', " AND status = 'waitlisted'")],
  ['registrations', inList(`scx_registration_requests r CROSS JOIN LATERAL ${listOf("r.data->'items'")} AS x(item)`, "x.item->>'sectionId'", 'r.id', " AND r.status <> 'draft'")],
  ['exams', column('scx_exam_slots')],
  ['attendance', column('scx_attendance_sessions')],
  ['marks', column('scx_attendance_marks')],
  ['assignments', column('scx_assignments')],
  ['submissions', column('scx_submissions', " AND status <> 'none'")],
  ['gradeSheets', column('scx_grade_sheets')],
  ['scores', column('scx_grade_entries')],
  ['grades', column('scx_grades')],
  ['gradeChanges', column('scx_grade_changes')],
  ['integrity', inList('scx_integrity_cases c', "c.data->>'sectionId'", 'c.id')],
  ['evaluations', `SELECT u.id, count(DISTINCT u.round_id)::int AS n FROM (
     SELECT section_id AS id, round_id FROM scx_evaluation_tallies
     UNION ALL SELECT section_id, round_id FROM scx_evaluation_done
     UNION ALL SELECT x.id, r.id FROM scx_evaluation_rounds r CROSS JOIN LATERAL ${textsOf('r.section_ids')} AS x(id)
     UNION ALL SELECT x.id, r.id FROM scx_evaluation_rounds r CROSS JOIN LATERAL ${textsOf('r.exempt_section_ids')} AS x(id)
   ) u WHERE u.id = ANY($1::text[]) GROUP BY u.id`],
  ['absences', inList(`scx_absence_requests r CROSS JOIN LATERAL ${textsOf('r.section_ids')} AS x(id)`, 'x.id', 'r.id')],
  ['news', inList(`scx_announcements a CROSS JOIN LATERAL ${textsOf("a.audience->'sectionIds'")} AS x(id)`, 'x.id', 'a.id')],
  ['approvals', inList('scx_cases c', "c.payload->>'sectionId'", 'c.id')],
  ['signatures', inList(`scx_requests r CROSS JOIN LATERAL ${listOf('r.signers')} AS x(signer)`, "x.signer->'course'->>'sectionId'", 'r.id')],
];
const SECTION_SQL = BY_SECTION.map(([key, sql]) => `SELECT '${key}' AS key, u.id, u.n FROM (${sql}) u`).join('\nUNION ALL\n');

const BY_TERM = {
  sections: ['scx_sections'],
  registrations: ['scx_registration_requests'],
  exams: ['scx_exam_slots', 'scx_exam_batches'],
  attendance: ['scx_attendance_sessions'],
  assignments: ['scx_assignments'],
  grades: ['scx_grade_sheets', 'scx_grades'],
  evaluations: ['scx_evaluation_rounds'],
  absences: ['scx_absence_requests'],
  assistance: ['scx_assist_requests'],
  graduation: ['scx_graduation_applications'],
  standing: ['scx_academic_standing', 'scx_standing_batches'],
  fees: ['scx_fee_rules', 'scx_fee_invoices', 'scx_fee_entries', 'scx_fee_credits', 'scx_fee_runs'],
  scholarships: ['scx_scholarship_calls', 'scx_scholarship_awards'],
  activities: ['scx_activity_hours'],
  internships: ['scx_intern_placements', 'scx_internships'],
};
const TERM_SQL = Object.entries(BY_TERM).flatMap(([key, tables]) => tables
  .map((table) => `SELECT '${key}' AS key, count(*)::int AS n FROM ${table} WHERE term_id = $1${table === 'scx_registration_requests' ? " AND status <> 'draft'" : ''}`)).join('\nUNION ALL\n');

async function sectionUse(q, sectionIds) {
  const ids = [...new Set(sectionIds || [])].map(String);
  if (!ids.length) return [];
  const found = new Map();
  for (const r of await q(SECTION_SQL, [ids])) {
    if (!found.has(r.id)) found.set(r.id, {});
    found.get(r.id)[r.key] = Number(r.n);
  }
  return ids.filter((id) => found.has(id)).map((id) => ({ sectionId: id, uses: found.get(id) }));
}

module.exports = function sectionUsePostgres({ rows }) {
  return {
    sectionUse: (sectionIds) => sectionUse(rows, sectionIds),

    async termUse(termId) {
      const uses = {};
      for (const r of await rows(TERM_SQL, [String(termId)])) if (Number(r.n)) uses[r.key] = (uses[r.key] || 0) + Number(r.n);
      return uses;
    },
  };
};
module.exports.sectionUse = sectionUse;
