'use strict';

const R = require('./rules');

const PAGE = 200;

module.exports = function notices(svc) {
  const { db } = svc;

  const title = (kind, value) => ({
    evaluation_open: { en: `Teaching evaluation is open: ${value} course(s) to evaluate`, th: `เปิดประเมินการสอนแล้ว: ${value} รายวิชาที่ต้องประเมิน` },
    evaluation_closing: { en: `Teaching evaluation closes soon: ${value} course(s) not evaluated yet`, th: `ใกล้ปิดประเมินการสอน: ยังไม่ได้ประเมิน ${value} รายวิชา` },
    evaluation_results: { en: `Teaching evaluation results are ready: ${value}`, th: `ผลการประเมินการสอนพร้อมแล้ว: ${value}` },
  })[kind];

  svc.noticesFor = async (user, since) => {
    if (!svc.on() || !user || !svc.rights.active(user)) return [];
    const from = Date.parse(new Date(since).toISOString());
    const now = svc.clock();
    const out = [];
    const push = (kind, at, value, href) => out.push({ kind, at: new Date(at).toISOString(), href, title: title(kind, value) });
    const byRound = new Map();
    for (const t of await db.evaluationTargets({ userId: user.id })) {
      if (!byRound.has(t.roundId)) byRound.set(t.roundId, []);
      byRound.get(t.roundId).push(t);
    }
    const remind = svc.config().remindDaysBefore;
    for (const list of byRound.values()) {
      const opensAt = Date.parse(list[0].opensAt);
      const closesAt = Date.parse(list[0].closesAt);
      const waiting = list.filter((t) => !t.done).length;
      if (opensAt >= from && opensAt <= now && now < closesAt && waiting) push('evaluation_open', opensAt, String(waiting), '/evaluation');
      const remindAt = closesAt - remind * R.DAY;
      if (remind > 0 && remindAt > opensAt && remindAt >= from && remindAt <= now && now < closesAt && waiting) push('evaluation_closing', remindAt, String(waiting), '/evaluation');
    }
    const roundOf = new Map();
    for (let offset = 0; ; offset += PAGE) {
      const part = await db.listEvaluationTallies({ teacherId: user.id, closed: true, limit: PAGE, offset });
      for (const t of part) {
        if (!roundOf.has(t.roundId)) roundOf.set(t.roundId, await db.getEvaluationRound(t.roundId));
        const round = roundOf.get(t.roundId);
        if (!round) continue;
        const at = Math.max(Date.parse(round.closedAt || round.closesAt) || 0, Date.parse((await svc.sheetPublishedAt(t.sectionId)) || 0) || 0);
        if (at < from || at > now || !(await svc.rights.taught(user, t)) || (await svc.reasonOf(round, t)) !== null) continue;
        push('evaluation_results', at, t.courseCode, `/evaluation?round=${encodeURIComponent(t.roundId)}&section=${encodeURIComponent(t.sectionId)}#results`);
      }
      if (part.length < PAGE) break;
    }
    return out;
  };
};
