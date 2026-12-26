'use strict';

const R = require('./rules');

const ITEM_KEYS = new Set(['userId', 'version', 'score', 'feedback', 'clear']);
const hasScore = (s) => Boolean(s) && s.score !== null && s.score !== undefined;
const RETURN_KEYS = new Set(['version', 'note', 'resubmitUntil']);
const MAX_ITEMS = 200;

module.exports = function scores(svc) {
  const { db } = svc;
  const blank = (a, userId) => ({
    assignmentId: a.id, userId, sectionId: a.sectionId, attempt: 0, fileIds: [], text: '', submittedAt: null, late: false, status: 'none', resubmitUntil: null, score: null, feedback: '',
    note: '', scoredBy: null, scoredAt: null,
  });
  const counted = async (sectionId) => new Map((await svc.enrolments(sectionId)).map((e) => [e.userId, e]));

  svc.saveScores = async (user, id, body) => {
    const { a } = await svc.owned(user, id);
    if (a.status === 'draft') throw svc.fail(409, 'not_published');
    if (!(Number(a.maxScore) > 0)) throw svc.fail(409, 'not_scored');
    const items = body && typeof body === 'object' && !Array.isArray(body) ? body.items : null;
    if (!Array.isArray(items) || !items.length || items.length > MAX_ITEMS) throw svc.invalid({ items: 'invalid' });
    for (const k of Object.keys(body)) if (k !== 'items') throw svc.invalid({ [k]: 'unknown_setting' });
    const roster = await counted(a.sectionId);
    const fields = {};
    const seen = new Set();
    const list = items.map((it, i) => {
      const at = `items.${i}`;
      if (!it || typeof it !== 'object' || Array.isArray(it)) {
        fields[at] = 'invalid';
        return null;
      }
      for (const k of Object.keys(it)) if (!ITEM_KEYS.has(k)) fields[`${at}.${k}`] = 'unknown_setting';
      const enr = typeof it.userId === 'string' ? roster.get(it.userId) : null;
      if (!enr || seen.has(it.userId)) fields[`${at}.userId`] = 'invalid';
      else if (!R.COUNTED.includes(enr.status)) fields[`${at}.userId`] = 'read_only';
      seen.add(it.userId);
      if (!Number.isInteger(it.version) || it.version < 0) fields[`${at}.version`] = 'invalid';
      if (it.score !== null && (!R.twoDp(it.score) || it.score < 0 || it.score > Number(a.maxScore))) fields[`${at}.score`] = 'invalid';
      if (it.clear !== undefined && (it.clear !== true || it.score !== null)) fields[`${at}.clear`] = 'invalid';
      const feedback = it.feedback === undefined ? undefined : typeof it.feedback === 'string' ? svc.longText(it.feedback, R.LIMITS.feedback + 1) : null;
      if (feedback === null || (feedback && Array.from(feedback).length > R.LIMITS.feedback)) fields[`${at}.feedback`] = 'invalid';
      return { userId: it.userId, version: it.version, score: it.score, feedback, clear: it.clear === true };
    });
    if (Object.keys(fields).length) throw svc.invalid(fields);
    const current = new Map((await svc.allSubmissions({ assignmentId: a.id })).map((s) => [s.userId, s]));
    list.forEach((it, i) => {
      const cur = current.get(it.userId);
      if (it.score === null && !it.clear && hasScore(cur) && cur.version === it.version) fields[`items.${i}.score`] = 'clear_unconfirmed';
    });
    if (Object.keys(fields).length) throw svc.invalid(fields);
    const at = svc.nowIso();
    const writes = [];
    const events = [];
    for (const it of list) {
      const cur = current.get(it.userId) || null;
      const base = cur || blank(a, it.userId);
      const had = hasScore(cur);
      const feedback = it.feedback === undefined ? base.feedback || '' : it.feedback;
      const unscored = { ...base, status: had ? (base.submittedAt ? 'submitted' : 'none') : base.status, score: null, feedback, scoredBy: null, scoredAt: null };
      writes.push({
        submission: it.score === null ? unscored : { ...base, status: 'scored', score: it.score, feedback, scoredBy: user.id, scoredAt: at, resubmitUntil: null },
        expectedVersion: it.version,
      });
      if (it.score === null && !had) continue;
      events.push({ userId: it.userId, what: had ? 'score_changed' : 'scored', late: Boolean(cur && cur.late), from: had ? String(cur.score) : null, to: it.score === null ? null : String(it.score), by: user.id, at });
    }
    const results = await db.saveScores(a.id, { items: writes, events });
    return { results: results.map((r) => (r.ok ? { userId: r.userId, ok: true, version: r.version } : { userId: r.userId, ok: false, error: 'submission_changed' })) };
  };

  svc.returnWork = async (user, id, studentId, body) => {
    const { a } = await svc.owned(user, id);
    const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const fields = {};
    for (const k of Object.keys(given)) if (!RETURN_KEYS.has(k)) fields[k] = 'unknown_setting';
    if (!Number.isInteger(given.version) || given.version < 1) fields.version = 'invalid';
    const note = typeof given.note === 'string' ? svc.longText(given.note, R.LIMITS.note + 1) : given.note === undefined ? '' : null;
    if (note === null || Array.from(note).length > R.LIMITS.note) fields.note = 'invalid';
    const until = R.instant(given.resubmitUntil);
    const now = svc.clock();
    if (!until || Date.parse(until) <= now || Date.parse(until) > now + R.LIMITS.resubmitDays * R.DAY) fields.resubmitUntil = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    if (a.status !== 'published') throw svc.fail(409, 'closed');
    const enr = typeof studentId === 'string' ? (await counted(a.sectionId)).get(studentId) : null;
    if (!enr || !R.COUNTED.includes(enr.status)) throw svc.fail(404, 'not_found');
    const cur = await db.getSubmission(a.id, studentId);
    if (!cur || cur.status !== 'submitted') throw svc.fail(409, 'not_submitted');
    if (cur.version !== given.version) throw svc.fail(409, 'submission_changed');
    const at = svc.nowIso();
    let saved;
    try {
      saved = await db.saveSubmission({ ...cur, status: 'returned', resubmitUntil: until, note }, { expectedVersion: cur.version, event: { what: 'returned', late: cur.late, by: user.id, at } });
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'submission_changed');
      throw err;
    }
    return { submission: { userId: saved.userId, status: saved.status, resubmitUntil: saved.resubmitUntil, note: saved.note, version: saved.version } };
  };
};
