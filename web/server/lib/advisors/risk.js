'use strict';

const R = require('./rules');

const RUN = 2000;
const CHUNK = 200;

module.exports = function risk(svc) {
  const { db, settings } = svc;

  svc.riskCursor = () => {
    const saved = settings && typeof settings.get === 'function' ? (settings.get() || {}).advisorsRisk : null;
    return saved && typeof saved.cursor === 'string' && R.USER_ID.test(saved.cursor) ? saved.cursor : '';
  };

  svc.riskRun = async ({ size = RUN, chunk = CHUNK } = {}) => {
    if (!svc.on()) return { skipped: 'off' };
    const cfg = svc.config();
    const grades = cfg.lowGpax > 0 && svc.gradesOn();
    const att = cfg.absenceLevel !== 'off' ? svc.attendance() : null;
    const summary = grades ? require('../grades/summary') : null;
    const terms = grades && typeof db.listTerms === 'function' ? await db.listTerms() : null;
    const termId = await svc.academics.currentTermId();
    let cursor = svc.riskCursor();
    let checked = 0;
    let flagged = 0;
    while (checked < size) {
      const list = await db.studentsForRisk({ afterId: cursor, limit: Math.min(chunk, size - checked) });
      if (!list.length) {
        const again = Boolean(cursor) && checked === 0;
        cursor = '';
        if (again) continue;
        break;
      }
      const levels = att && termId ? await att.levelsFor({ userIds: list.map((s) => s.id), termId }) : new Map();
      const at = svc.nowIso();
      const rows = [];
      for (const s of list) {
        let lowGpax = false;
        if (grades) {
          const r = await summary.resultsFor(svc.gradesCtx(), s, s, { terms });
          lowGpax = Boolean(r) && typeof r.gpax === 'number' && r.gpax < cfg.lowGpax;
        }
        let absence = null;
        if (att) {
          const worst = R.worstLevel(levels.get(s.id));
          if (R.reaches(worst, cfg.absenceLevel)) absence = worst;
        }
        rows.push({ userId: s.id, advisorId: s.advisorId, termId: termId || null, lowGpax, absence, at });
      }
      flagged += (await db.saveAdvisorFlags(rows)).length;
      checked += list.length;
      cursor = list[list.length - 1].id;
      if (list.length < Math.min(chunk, size - checked + list.length)) {
        cursor = '';
        break;
      }
    }
    svc.saveSettings('advisorsRisk', { cursor });
    return { checked, flagged, cursor };
  };
};
