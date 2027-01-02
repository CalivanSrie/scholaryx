// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const idsOf = (v) => (Array.isArray(v) ? v : []).filter((x) => typeof x === 'string');

const BY_SECTION = [
  ['students', (d) => (d.academics.enrollments || []).filter((e) => e.status !== 'waitlisted'), (e) => [e.sectionId]],
  ['waitlist', (d) => (d.academics.enrollments || []).filter((e) => e.status === 'waitlisted'), (e) => [e.sectionId]],
  ['registrations', (d) => (d.regRequests || []).filter((r) => r.status !== 'draft'), (r) => (r.items || []).map((x) => x && x.sectionId)],
  ['exams', (d) => d.examSlots, (s) => [s.sectionId]],
  ['attendance', (d) => d.attendanceSessions, (s) => [s.sectionId]],
  ['marks', (d) => d.attendanceMarks, (m) => [m.sectionId]],
  ['assignments', (d) => d.assignments, (a) => [a.sectionId]],
  ['submissions', (d) => (d.submissions || []).filter((s) => s.status !== 'none'), (s) => [s.sectionId]],
  ['gradeSheets', (d) => d.gradeSheets, (s) => [s.sectionId]],
  ['scores', (d) => d.gradeEntries, (e) => [e.sectionId]],
  ['grades', (d) => d.grades, (g) => [g.sectionId]],
  ['gradeChanges', (d) => d.gradeChanges, (c) => [c.sectionId]],
  ['integrity', (d) => d.integrityCases, (c) => [c.sectionId]],
  ['absences', (d) => d.absenceRequests, (r) => idsOf(r.sectionIds)],
  ['news', (d) => d.announcements, (a) => idsOf(a.audience && a.audience.sectionIds)],
  ['approvals', (d) => d.cases, (c) => [c.payload && c.payload.sectionId]],
  ['signatures', (d) => d.requests, (r) => (r.signers || []).map((s) => s && s.course && s.course.sectionId)],
];

const BY_TERM = {
  sections: ['sections'],
  registrations: ['regRequests'],
  exams: ['examSlots', 'examBatches'],
  attendance: ['attendanceSessions'],
  assignments: ['assignments'],
  grades: ['gradeSheets', 'grades'],
  evaluations: ['evaluationRounds'],
  absences: ['absenceRequests'],
  assistance: ['assistRequests'],
  graduation: ['graduationApplications'],
  standing: ['academicStanding', 'standingBatches'],
  fees: ['feeRules', 'feeInvoices', 'feeEntries', 'feeCredits', 'feeRuns'],
  scholarships: ['scholarshipCalls', 'scholarshipAwards'],
  activities: ['activityHours'],
  internships: ['internPlacements', 'internships'],
};

function useOf(data, sectionIds) {
  const out = new Map([...new Set(sectionIds || [])].map((id) => [id, {}]));
  const add = (id, key) => {
    const uses = out.get(id);
    if (uses) uses[key] = (uses[key] || 0) + 1;
  };
  for (const [key, list, ids] of BY_SECTION) {
    for (const row of list(data) || []) for (const id of new Set(ids(row))) add(id, key);
  }
  const seen = new Set();
  const round = (id, roundId) => {
    const once = `${id}\n${roundId}`;
    if (!out.has(id) || seen.has(once)) return;
    seen.add(once);
    add(id, 'evaluations');
  };
  for (const t of [...(data.evaluationTallies || []), ...(data.evaluationDone || [])]) round(t.sectionId, t.roundId);
  for (const r of data.evaluationRounds || []) for (const id of [...idsOf(r.sectionIds), ...idsOf(r.exemptSectionIds)]) round(id, r.id);
  return [...out].filter(([, uses]) => Object.keys(uses).length).map(([sectionId, uses]) => ({ sectionId, uses }));
}

module.exports = function sectionUseJson({ data }) {
  return {
    async sectionUse(sectionIds) {
      return useOf(data, sectionIds);
    },

    async termUse(termId) {
      const uses = {};
      const rowsOf = (name) => (name === 'sections' ? data.academics.sections : data[name]) || [];
      const counts = (name, x) => x.termId === termId && !(name === 'regRequests' && x.status === 'draft');
      for (const [key, names] of Object.entries(BY_TERM)) {
        const n = names.reduce((sum, name) => sum + rowsOf(name).filter((x) => counts(name, x)).length, 0);
        if (n) uses[key] = n;
      }
      return uses;
    },
  };
};
module.exports.useOf = useOf;
