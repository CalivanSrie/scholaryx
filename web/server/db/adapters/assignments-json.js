'use strict';

const crypto = require('node:crypto');
const { newestWrittenFirst } = require('../ordering');

const LIMIT = 5000;
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const page = (list, limit, offset) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return list.slice(from, from + Math.max(0, Math.min(LIMIT, Math.floor(Number(limit) || 0))));
};
const ASSIGNMENT_FIELDS = ['sectionId', 'termId', 'unitId', 'title', 'instructions', 'attachmentIds', 'opensAt', 'dueAt', 'lateUntil', 'latePenaltyPercent', 'maxScore', 'maxFiles', 'allowText',
  'gradeComponentId', 'scoresReleased', 'releasedAt', 'status', 'editors', 'createdBy', 'publishedAt'];
const SUBMISSION_FIELDS = ['sectionId', 'attempt', 'fileIds', 'text', 'submittedAt', 'late', 'status', 'resubmitUntil', 'score', 'feedback', 'note', 'scoredBy', 'scoredAt'];
const ms = (v) => (v ? Date.parse(v) : NaN);

module.exports = function assignmentsJson({ data, persist, copy, ConflictError }) {
  data.assignments = data.assignments || [];
  data.submissions = data.submissions || [];
  data.submissionEvents = data.submissionEvents || [];
  const nowIso = () => new Date().toISOString();
  const subIndex = (assignmentId, userId) => data.submissions.findIndex((s) => s.assignmentId === assignmentId && s.userId === userId);
  const assignmentRow = (a, cur) => {
    const row = { id: a.id || `asg_${crypto.randomUUID()}` };
    for (const k of ASSIGNMENT_FIELDS) row[k] = a[k] === undefined ? null : JSON.parse(JSON.stringify(a[k]));
    row.attachmentIds = Array.isArray(row.attachmentIds) ? row.attachmentIds : [];
    row.editors = Array.isArray(row.editors) ? row.editors : [];
    row.scoresReleased = row.scoresReleased === true;
    row.allowText = row.allowText === true;
    row.version = (cur ? cur.version : 0) + 1;
    row.createdAt = cur ? cur.createdAt : a.createdAt || nowIso();
    row.updatedAt = nowIso();
    return row;
  };
  const submissionRow = (s, cur) => {
    const row = { assignmentId: s.assignmentId, userId: s.userId };
    for (const k of SUBMISSION_FIELDS) row[k] = s[k] === undefined ? null : JSON.parse(JSON.stringify(s[k]));
    row.fileIds = Array.isArray(row.fileIds) ? row.fileIds : [];
    row.text = row.text || '';
    row.feedback = row.feedback || '';
    row.note = row.note || '';
    row.late = row.late === true;
    row.attempt = Number(row.attempt) || 0;
    row.status = row.status || 'none';
    row.version = (cur ? cur.version : 0) + 1;
    return row;
  };
  const eventRow = (e) => ({
    id: `ase_${crypto.randomUUID()}`, assignmentId: String(e.assignmentId), userId: String(e.userId || ''), what: e.what, late: e.late === true,
    from: e.from === undefined || e.from === null ? null : String(e.from), to: e.to === undefined || e.to === null ? null : String(e.to), by: String(e.by || ''), at: e.at || nowIso(),
  });

  const assignmentMatches = ({ sectionId, sectionIds, termId, status, publishedSince, dueFrom, dueTo } = {}) => {
    const statuses = asList(status);
    const sections = Array.isArray(sectionIds) ? new Set(sectionIds) : null;
    return (a) => (!sectionId || a.sectionId === sectionId) && (!sections || sections.has(a.sectionId)) && (!termId || a.termId === termId) && (!statuses || statuses.includes(a.status))
      && (!publishedSince || (a.publishedAt && ms(a.publishedAt) >= ms(publishedSince))) && (!dueFrom || ms(a.dueAt) >= ms(dueFrom)) && (!dueTo || ms(a.dueAt) <= ms(dueTo));
  };
  const byDue = (a, b) => ms(a.dueAt) - ms(b.dueAt) || a.id.localeCompare(b.id);
  const submissionMatches = ({ assignmentId, assignmentIds, userId, status } = {}) => {
    const statuses = asList(status);
    const ids = Array.isArray(assignmentIds) ? new Set(assignmentIds) : null;
    return (s) => (!assignmentId || s.assignmentId === assignmentId) && (!ids || ids.has(s.assignmentId)) && (!userId || s.userId === userId) && (!statuses || statuses.includes(s.status));
  };
  const bySubmission = (a, b) => a.assignmentId.localeCompare(b.assignmentId) || a.userId.localeCompare(b.userId);
  const eventMatches = ({ assignmentId, userId, what, since } = {}) => {
    const whats = asList(what);
    return (e) => (!assignmentId || e.assignmentId === assignmentId) && (userId === undefined || userId === null || userId === '' || e.userId === userId) && (!whats || whats.includes(e.what))
      && (!since || ms(e.at) >= ms(since));
  };

  return {
    async getAssignment(id) {
      const a = data.assignments.find((x) => x.id === id);
      return a ? copy(a) : null;
    },

    async listAssignments({ limit = 200, offset = 0, ...filter } = {}) {
      return page(data.assignments.filter(assignmentMatches(filter)).sort(byDue), limit, offset).map(copy);
    },

    async countAssignments(filter = {}) {
      return data.assignments.filter(assignmentMatches(filter)).length;
    },

    async saveAssignment(a, { expectedVersion = 0 } = {}) {
      const i = a.id ? data.assignments.findIndex((x) => x.id === a.id) : -1;
      const cur = i >= 0 ? data.assignments[i] : null;
      if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const row = assignmentRow(a, cur);
      if (cur) data.assignments[i] = row;
      else data.assignments.push(row);
      await persist();
      return copy(row);
    },

    async deleteAssignment(id, { expectedVersion = 0 } = {}) {
      const i = data.assignments.findIndex((x) => x.id === id);
      const cur = i >= 0 ? data.assignments[i] : null;
      if (!cur || cur.version !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      if (cur.status !== 'draft') throw new ConflictError('not_draft');
      data.assignments.splice(i, 1);
      data.submissions = data.submissions.filter((s) => s.assignmentId !== id);
      await persist();
      return true;
    },

    async getSubmission(assignmentId, userId) {
      const i = subIndex(assignmentId, userId);
      return i >= 0 ? copy(data.submissions[i]) : null;
    },

    async listSubmissions({ limit = 5000, offset = 0, ...filter } = {}) {
      return page(data.submissions.filter(submissionMatches(filter)).sort(bySubmission), limit, offset).map(copy);
    },

    async countSubmissions(filter = {}) {
      return data.submissions.filter(submissionMatches(filter)).length;
    },

    async saveSubmission(s, { expectedVersion = 0, event = null } = {}) {
      const i = subIndex(s.assignmentId, s.userId);
      const cur = i >= 0 ? data.submissions[i] : null;
      if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const row = submissionRow(s, cur);
      if (cur) data.submissions[i] = row;
      else data.submissions.push(row);
      if (event) data.submissionEvents.push(eventRow({ assignmentId: s.assignmentId, userId: s.userId, ...event }));
      await persist();
      return copy(row);
    },

    async saveScores(assignmentId, { items = [], events = [] } = {}) {
      const results = [];
      const written = new Set();
      for (const { submission, expectedVersion = 0 } of items) {
        const i = subIndex(assignmentId, submission.userId);
        const cur = i >= 0 ? data.submissions[i] : null;
        if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) {
          results.push({ userId: submission.userId, ok: false, error: 'submission_changed' });
          continue;
        }
        const row = submissionRow({ ...submission, assignmentId }, cur);
        if (cur) data.submissions[i] = row;
        else data.submissions.push(row);
        written.add(submission.userId);
        results.push({ userId: submission.userId, ok: true, version: row.version });
      }
      for (const e of events) if (written.has(e.userId)) data.submissionEvents.push(eventRow({ ...e, assignmentId }));
      if (written.size) await persist();
      return results;
    },

    async submissionCounts(assignmentIds, { userIds = null } = {}) {
      const ids = Array.isArray(assignmentIds) ? assignmentIds : [];
      const only = Array.isArray(userIds) ? new Set(userIds.map(String)) : null;
      const out = new Map(ids.map((id) => [id, { assignmentId: id, submitted: 0, late: 0, returned: 0, scored: 0 }]));
      for (const s of data.submissions) {
        const c = out.get(s.assignmentId);
        if (!c || (only && !only.has(s.userId))) continue;
        if (s.submittedAt) c.submitted += 1;
        if (s.submittedAt && s.late) c.late += 1;
        if (s.status === 'returned') c.returned += 1;
        if (s.status === 'scored') c.scored += 1;
      }
      return [...out.values()];
    },

    async addSubmissionEvents(rows) {
      const list = (Array.isArray(rows) ? rows : []).map(eventRow);
      if (!list.length) return [];
      data.submissionEvents.push(...list);
      await persist();
      return list.map(copy);
    },

    async listSubmissionEvents({ limit = 200, offset = 0, ...filter } = {}) {
      const list = newestWrittenFirst(data.submissionEvents.filter(eventMatches(filter)), (a, b) => ms(b.at) - ms(a.at));
      return page(list, limit, offset).map(copy);
    },
  };
};
