'use strict';

const ASSIGNMENT_ID = /^asg_[0-9a-f-]{36}$/;
const FILE_ID = /^af_[a-f0-9]{32}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const COUNTED = ['enrolled', 'audit'];
const STATUSES = ['draft', 'published', 'closed'];
const SUBMISSION_STATUSES = ['none', 'submitted', 'returned', 'scored'];
const DAY = 864e5;
const LIMITS = {
  title: 200, instructions: 5000, text: 10000, feedback: 2000, note: 2000, attachments: 5, files: 5, lateDays: 60, resubmitDays: 30, attempts: 20, maxScore: 1000, unused: 20,
};

const instant = (v) => (typeof v === 'string' && INSTANT.test(v) && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null);
const twoDp = (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(Math.round(v * 100) - v * 100) < 1e-7;
const halfUp = (x) => Math.round(x * 100 + 1e-7) / 100;
const lastAllowed = (a) => Date.parse(a.lateUntil || a.dueAt);
const lastFor = (a, s) => Math.max(lastAllowed(a), s && s.status === 'returned' && s.resubmitUntil ? Date.parse(s.resubmitUntil) : -Infinity);
const handedIn = (s) => Boolean(s && s.submittedAt);
const effective = (a, s) => {
  if (!s || s.status !== 'scored' || s.score === null || s.score === undefined) return 0;
  const score = Number(s.score) || 0;
  return s.late ? score * (1 - (Number(a.latePenaltyPercent) || 0) / 100) : score;
};

function gradeValues({ assignments, submissions, userIds, components, now }) {
  const comps = new Map((components || []).map((c) => [c.id, c]));
  const used = assignments.filter((a) => a.gradeComponentId && comps.has(a.gradeComponentId) && Number(a.maxScore) > 0 && (a.status === 'published' || a.status === 'closed'));
  const subs = new Map(submissions.map((s) => [`${s.assignmentId}\n${s.userId}`, s]));
  let open = 0;
  let unscored = 0;
  for (const a of used) {
    if (a.status === 'published' && now < lastAllowed(a)) open += 1;
    for (const u of userIds) {
      const s = subs.get(`${a.id}\n${u}`);
      if (s && (s.status === 'submitted' || s.status === 'returned')) unscored += 1;
    }
  }
  const values = new Map();
  if (open || unscored) return { open, unscored, values, assignments: used };
  const groups = new Map();
  for (const a of used) {
    if (!groups.has(a.gradeComponentId)) groups.set(a.gradeComponentId, []);
    groups.get(a.gradeComponentId).push(a);
  }
  for (const u of userIds) {
    const scores = {};
    for (const [compId, list] of groups) {
      const max = list.reduce((n, a) => n + Number(a.maxScore), 0);
      if (!(max > 0)) continue;
      const got = list.reduce((n, a) => n + effective(a, subs.get(`${a.id}\n${u}`)), 0);
      scores[compId] = Math.min(Number(comps.get(compId).max), halfUp((got / max) * Number(comps.get(compId).max)));
    }
    if (Object.keys(scores).length) values.set(u, scores);
  }
  return { open, unscored, values, assignments: used };
}

module.exports = {
  ASSIGNMENT_ID, FILE_ID, COUNTED, STATUSES, SUBMISSION_STATUSES, LIMITS, DAY, instant, twoDp, halfUp, lastAllowed, lastFor, handedIn, effective, gradeValues,
};
