'use strict';

const R = require('./rules');

const ANSWER_KEYS = ['roundId', 'answers', 'comment'];

module.exports = function answers(svc) {
  const { db } = svc;

  const stateOf = (t, now) => {
    if (now < Date.parse(t.opensAt)) return 'upcoming';
    if (now < Date.parse(t.closesAt)) return 'open';
    return t.done ? 'closed' : 'late';
  };

  async function targetOf(user, roundId, sectionId) {
    if (!svc.rights.active(user)) throw svc.fail(404, 'not_found');
    if (typeof roundId !== 'string' || !R.ROUND_ID.test(roundId) || !svc.idOf(sectionId)) throw svc.fail(404, 'not_found');
    const t = (await db.evaluationTargets({ userId: user.id })).find((x) => x.roundId === roundId && x.sectionId === sectionId);
    if (!t) throw svc.fail(404, 'not_found');
    if (t.done) throw svc.fail(409, 'already_done');
    if (svc.clock() < Date.parse(t.opensAt)) throw svc.fail(409, 'not_open');
    const round = await db.getEvaluationRound(roundId);
    if (!round || !R.OPEN.includes(round.status)) throw svc.fail(404, 'not_found');
    return { target: t, round };
  }

  const commentsAllowed = (round) => Boolean(svc.config().allowComments && R.commentOf(round.form));
  const questionsFor = (round) => (round.form.questions || []).filter((q) => q.kind === 'scale' || commentsAllowed(round))
    .map((q) => ({ key: q.key, kind: q.kind, text: q.text, required: Boolean(q.required) }));

  svc.me = async (user, query) => {
    if (!svc.rights.active(user)) throw svc.fail(404, 'not_found');
    const asked = svc.termOf(query);
    const all = await db.evaluationTargets({ userId: user.id });
    const termIds = [...new Set(all.map((t) => t.termId))].sort().reverse();
    const termId = asked || (await svc.academics.currentTermId()) || termIds[0] || '';
    const list = all.filter((t) => t.termId === termId);
    const now = svc.clock();
    const sections = new Map();
    for (const id of new Set(list.map((t) => t.sectionId))) sections.set(id, await db.getSection(id));
    const people = await svc.namesOf([...sections.values()].flatMap((s) => (s ? s.teacherIds || [] : [])));
    const names = new Map();
    const items = [];
    for (const t of list) {
      const s = sections.get(t.sectionId);
      if (!s) continue;
      if (!names.has(s.courseCode)) names.set(s.courseCode, await svc.courseName(s.courseCode));
      items.push({
        roundId: t.roundId, sectionId: t.sectionId, courseCode: s.courseCode, courseName: names.get(s.courseCode), section: s.section,
        teachers: (s.teacherIds || []).map((id) => (people.get(id) ? people.get(id).name || '' : '')).filter(Boolean),
        opensAt: t.opensAt, closesAt: t.closesAt, state: stateOf(t, now), done: t.done, gradeLocked: !t.done && now >= Date.parse(t.opensAt),
      });
    }
    const terms = [];
    for (const id of new Set([termId, ...termIds].filter(Boolean))) {
      const term = await svc.termById(id);
      terms.push({ id, name: term ? term.name : { en: id, th: id } });
    }
    return { termId, terms, items };
  };

  svc.formFor = async (user, sectionId, query) => {
    const { round } = await targetOf(user, svc.get(query, 'roundId'), sectionId);
    const section = await db.getSection(sectionId);
    return {
      roundId: round.id, sectionId, courseCode: section ? section.courseCode : '', courseName: section ? await svc.courseName(section.courseCode) : { en: '', th: '' },
      section: section ? section.section : '', form: { questions: questionsFor(round) }, counted: svc.clock() < Date.parse(round.closesAt), allowComments: commentsAllowed(round),
    };
  };

  svc.answer = async (user, sectionId, body) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw svc.invalid({ body: 'invalid' });
    const fields = {};
    for (const k of Object.keys(body)) if (!ANSWER_KEYS.includes(k)) fields[k] = 'unknown_setting';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    const { round } = await targetOf(user, body.roundId, sectionId);
    const given = body.answers && typeof body.answers === 'object' && !Array.isArray(body.answers) ? body.answers : null;
    if (!given) throw svc.fail(400, 'answers_required');
    const scale = R.scaleOf(round.form);
    const keys = new Set(scale.map((q) => q.key));
    const answers = {};
    for (const [k, v] of Object.entries(given)) {
      if (!keys.has(k) || !Number.isInteger(v) || v < 1 || v > 5) fields.answers = 'invalid';
      else answers[k] = v;
    }
    if (Object.keys(fields).length) throw svc.invalid(fields);
    if (scale.some((q) => q.required && answers[q.key] === undefined) || !Object.keys(answers).length) throw svc.fail(400, 'answers_required');
    let comment = '';
    if (body.comment !== undefined && body.comment !== null) {
      if (typeof body.comment !== 'string') throw svc.invalid({ comment: 'invalid' });
      comment = body.comment.normalize('NFC').replace(/\r\n?/g, '\n').trim();
      if (comment && !commentsAllowed(round)) throw svc.invalid({ comment: 'not_allowed' });
      if (Array.from(comment).length > R.COMMENT_MAX) throw svc.invalid({ comment: 'too_long' });
    }
    const counted = svc.clock() < Date.parse(round.closesAt);
    let saved;
    try {
      saved = await db.recordEvaluation({ roundId: round.id, sectionId, userId: user.id, counted, answers: counted ? answers : {}, comment: counted ? comment : '' });
    } catch (err) {
      if (svc.conflict(err) && err.field === 'done') throw svc.fail(409, 'already_done');
      if (svc.conflict(err)) throw svc.fail(404, 'not_found');
      throw err;
    }
    return { done: true, counted: Boolean(counted && saved && saved.counted) };
  };
};
