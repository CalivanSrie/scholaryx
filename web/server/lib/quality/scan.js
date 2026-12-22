'use strict';

const MAX_ROWS = 5000;
const MAX_ROSE = 500;
const SNAP_KINDS = new Set(['campus', 'faculty']);
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

const isCount = (n) => Number.isInteger(n) && n >= 0;
const rowOk = (r) => Boolean(r) && typeof r.check === 'string' && typeof r.unitId === 'string' && isCount(r.count);

module.exports = function scan(svc) {
  const { access, settings } = svc;
  let running = null;

  svc.snapshot = () => {
    const s = ((settings.get && settings.get()) || {}).qualityScan;
    if (!s || typeof s !== 'object' || typeof s.at !== 'string' || !Array.isArray(s.rows)) return null;
    return {
      at: s.at,
      rows: s.rows.filter(rowOk).slice(0, MAX_ROWS),
      rose: (Array.isArray(s.rose) ? s.rose : []).filter((r) => rowOk(r) && DAY_KEY.test(r.on || '') && typeof r.at === 'string').slice(0, MAX_ROSE),
    };
  };

  svc.scanUnits = () => {
    const tree = access.tree();
    return [tree.rootId, ...tree.list.filter((u) => u.active !== false && SNAP_KINDS.has(u.kind)).map((u) => u.id)];
  };

  async function scanOnce() {
    const at = svc.nowIso();
    const today = svc.today();
    const units = svc.scanUnits();
    const rows = [];
    svc.forgetTerms();
    for (const check of svc.checks.list()) {
      if (!check.snapshot || !svc.live(check)) continue;
      for (const unitId of check.root ? [svc.rootId()] : units) {
        if (rows.length >= MAX_ROWS) break;
        try {
          rows.push({ check: check.key, unitId, count: await check.count(svc, null, { unitIds: svc.scopeOfUnit(unitId) }) });
        } catch (err) {
          svc.log.warn(`[quality] scan of ${check.key} failed: ${err.code || err.message}`);
          break;
        }
      }
    }
    const prev = svc.snapshot();
    const before = new Map(prev ? prev.rows.map((r) => [`${r.check}|${r.unitId}`, r.count]) : []);
    const rose = prev ? prev.rose.filter((r) => r.on === today) : [];
    const noted = new Set(rose.map((r) => `${r.check}|${r.unitId}`));
    for (const r of rows) {
      const check = svc.checks.get(r.check);
      const key = `${r.check}|${r.unitId}`;
      if (!check || check.severity !== 'high' || noted.has(key) || !before.has(key) || r.count <= before.get(key) || rose.length >= MAX_ROSE) continue;
      rose.push({ check: r.check, unitId: r.unitId, count: r.count, on: today, at });
      noted.add(key);
    }
    svc.saveSettings('qualityScan', { at, rows, rose });
    return { at, rows: rows.length, rose: rose.length };
  }

  svc.runScan = () => {
    if (!running) running = scanOnce().finally(() => { running = null; });
    return running;
  };
  svc.scanning = () => Boolean(running);
};
