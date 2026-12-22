'use strict';

const R = require('./rules');

module.exports = function results(svc) {
  const { db } = svc;

  const roundCache = () => {
    const seen = new Map();
    return async (id) => {
      if (!seen.has(id)) seen.set(id, await db.getEvaluationRound(id));
      return seen.get(id);
    };
  };

  svc.reasonOf = async (round, tally) => {
    if (!round || !tally || round.status !== 'closed' || !tally.closed || svc.clock() < Date.parse(round.closesAt)) return 'open';
    if (!(await svc.sheetPublished(tally.sectionId))) return 'grades_not_published';
    if (tally.n < round.minResponses) return 'too_few';
    return null;
  };

  const questionsOf = (form, answers) => R.scaleOf(form).map((q) => {
    const counts = Array.isArray(answers[q.key]) ? answers[q.key].map((c) => Number(c) || 0) : [0, 0, 0, 0, 0];
    return { key: q.key, text: q.text, counts, mean: R.meanOf(counts) };
  });
  const overallOf = (questions) => R.meanOf(questions.reduce((sum, q) => sum.map((c, i) => c + q.counts[i]), [0, 0, 0, 0, 0]));

  async function view(round, tally) {
    const questions = questionsOf(round.form, tally.answers || {});
    return {
      roundId: round.id, sectionId: tally.sectionId, termId: tally.termId, courseCode: tally.courseCode, courseName: await svc.courseName(tally.courseCode), section: tally.section || '',
      n: tally.n, enrolled: tally.enrolled, minResponses: round.minResponses, questions, mean: overallOf(questions), comments: R.commentOf(round.form) ? [...(tally.comments || [])] : [],
    };
  }

  async function released(roundId, sectionId) {
    if (typeof roundId !== 'string' || !R.ROUND_ID.test(roundId) || !svc.idOf(sectionId)) return null;
    const tally = await db.getEvaluationTally(roundId, sectionId);
    if (!tally) return null;
    return { tally, round: await db.getEvaluationRound(roundId) };
  }

  async function teachingItems(user, termId) {
    const roundOf = roundCache();
    const rows = [];
    const seen = new Set();
    for (const t of await db.listEvaluationTallies({ ...(termId ? { termId } : {}), teacherId: user.id, closed: true, limit: 200 })) {
      if (!(await svc.rights.taught(user, t))) continue;
      seen.add(`${t.roundId}|${t.sectionId}`);
      rows.push(t);
    }
    if (termId) {
      const mine = await db.listSections({ teacherId: user.id, termId, limit: 200 });
      const byId = new Map(mine.map((s) => [s.id, s]));
      if (mine.length) {
        for (const t of await db.listEvaluationTallies({ sectionIds: mine.map((s) => s.id), closed: false, limit: 200 })) {
          if (seen.has(`${t.roundId}|${t.sectionId}`) || !(await svc.rights.teachesNow(user, byId.get(t.sectionId)))) continue;
          rows.push(t);
        }
      }
    }
    const items = [];
    for (const t of rows) {
      const round = await roundOf(t.roundId);
      if (!round || !R.OPEN.includes(round.status)) continue;
      const reason = await svc.reasonOf(round, t);
      const closed = round.status === 'closed' && t.closed;
      items.push({
        roundId: t.roundId, sectionId: t.sectionId, courseCode: t.courseCode, section: t.section || '', state: closed ? 'closed' : 'open', opensAt: round.opensAt,
        closesAt: round.closesAt, released: reason === null, reason, n: closed ? t.n : null,
      });
    }
    return items;
  }

  svc.teaching = async (user, query) => {
    if (!svc.rights.active(user)) throw svc.fail(404, 'not_found');
    await svc.closeDue();
    const asked = svc.termOf(query);
    const current = (await svc.academics.currentTermId()) || '';
    const all = await db.listTerms();
    const order = new Map(all.map((t, i) => [t.id, i]));
    const withResults = [];
    for (const t of all) if ((await db.countEvaluationTallies({ termId: t.id, teacherId: user.id, closed: true })) > 0) withResults.push(t.id);
    let termId = asked || current;
    let items = await teachingItems(user, termId);
    if (!asked && !items.length && withResults.length) {
      termId = withResults[withResults.length - 1];
      items = await teachingItems(user, termId);
    }
    const rank = (id) => (order.has(id) ? order.get(id) : -1);
    const terms = [...new Set([termId, current, ...withResults].filter(Boolean))].sort((a, b) => rank(b) - rank(a))
      .map((id) => ({ id, name: all.find((t) => t.id === id) ? all.find((t) => t.id === id).name : { en: id, th: id } }));
    return { termId, terms, items };
  };

  svc.teachingResult = async (user, sectionId, query) => {
    await svc.closeDue();
    const found = await released(svc.get(query, 'roundId'), sectionId);
    if (!found || !(await svc.rights.taught(user, found.tally))) throw svc.fail(404, 'not_found');
    const reason = await svc.reasonOf(found.round, found.tally);
    if (reason) throw svc.fail(404, 'not_released', { reason });
    return { result: await view(found.round, found.tally) };
  };

  const viewer = (user) => {
    if (svc.rights.viewsAny(user)) return;
    throw svc.fail(svc.rights.managesAny(user) ? 403 : 404, svc.rights.managesAny(user) ? 'forbidden' : 'not_found');
  };

  svc.results = async (user, query) => {
    viewer(user);
    await svc.closeDue();
    const unitId = svc.get(query, 'unitId');
    const scope = svc.unitScope(user, ['evaluation.view'], unitId);
    const termId = svc.termOf(query);
    const roundId = svc.get(query, 'roundId');
    if (roundId && !R.ROUND_ID.test(roundId)) throw svc.invalid({ roundId: 'invalid' });
    const courseCode = svc.get(query, 'courseCode').trim().toUpperCase().slice(0, 20);
    const filter = {
      ...(termId ? { termId } : {}), ...(roundId ? { roundId } : {}), ...(courseCode ? { courseCode } : {}), ...(scope === null ? {} : { unitIds: scope }), released: true, sheets: svc.gradesOn(),
    };
    const { limit, offset } = svc.page(query);
    const [list, total, sum] = await Promise.all([db.listEvaluationTallies({ ...filter, limit, offset }), db.countEvaluationTallies(filter), db.evaluationTotals(filter)]);
    const roundOf = roundCache();
    const items = [];
    for (const t of list) {
      const round = await roundOf(t.roundId);
      if (!round) continue;
      const questions = questionsOf(round.form, t.answers || {});
      items.push({ roundId: t.roundId, sectionId: t.sectionId, termId: t.termId, unitId: t.unitId, courseCode: t.courseCode, section: t.section || '', n: t.n, enrolled: t.enrolled, mean: overallOf(questions) });
    }
    const texts = new Map();
    for (const id of sum.roundIds) {
      const round = await roundOf(id);
      for (const q of R.scaleOf(round && round.form)) if (!texts.has(q.key)) texts.set(q.key, q.text);
    }
    const questions = [...texts.entries()].filter(([key]) => Array.isArray(sum.answers[key])).map(([key, text]) => ({ key, text, counts: sum.answers[key], mean: R.meanOf(sum.answers[key]) }));
    return { items, total, limit, offset, combined: { sections: sum.sections, n: sum.n, questions, mean: overallOf(questions) } };
  };

  svc.resultFor = async (user, roundId, sectionId) => {
    viewer(user);
    await svc.closeDue();
    const found = await released(roundId, sectionId);
    if (!found || !svc.rights.views(user, found.tally.unitId)) throw svc.fail(404, 'not_found');
    const reason = await svc.reasonOf(found.round, found.tally);
    if (reason) throw svc.fail(404, 'not_released', { reason });
    return { result: await view(found.round, found.tally) };
  };
};
