'use strict';

const PER_RUN = 200;
const PASS_MS = 60 * 60e3;
const SNAP_KINDS = new Set(['campus', 'faculty']);
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

module.exports = function snapshots(svc) {
  const { access, settings, db } = svc;
  let running = null;
  svc.perRun = PER_RUN;

  svc.cursor = () => {
    const c = ((settings.get && settings.get()) || {}).dashboardCursor;
    if (!c || typeof c !== 'object' || !DAY_KEY.test(c.day || '') || !Number.isInteger(c.next) || c.next < 0) return null;
    return { day: c.day, next: c.next, startedAt: Number.isFinite(c.startedAt) ? c.startedAt : 0 };
  };

  svc.snapUnits = () => {
    const tree = access.tree();
    if (!tree.rootId) return [];
    return [tree.rootId, ...tree.list.filter((u) => u.active !== false && SNAP_KINDS.has(u.kind)).map((u) => u.id)];
  };

  svc.pairs = () => {
    const defs = svc.defs.list().filter((d) => svc.live(d));
    const units = svc.snapUnits();
    const out = [];
    for (const def of defs) for (const unitId of units) out.push({ def, unitId });
    return out;
  };

  async function computeOnce() {
    const day = svc.today();
    const prev = svc.cursor();
    svc.forgetTerms();
    const pairs = svc.pairs();
    const same = Boolean(prev) && prev.day === day;
    const due = !same || (prev.next >= pairs.length && svc.clock() - prev.startedAt >= PASS_MS);
    const start = due ? 0 : prev.next;
    const startedAt = due ? svc.clock() : prev.startedAt;
    if (start >= pairs.length) return { day, done: true, saved: 0 };
    const tset = await svc.terms();
    const chunk = pairs.slice(start, start + Math.max(1, Math.min(PER_RUN, svc.perRun)));
    let saved = 0;
    const memo = new Map();
    for (const { def, unitId } of chunk) {
      const termId = svc.hasTerm(def) ? tset.current || '' : '';
      const by = svc.defaultBy(def);
      try {
        const rows = svc.guarded(def) ? await svc.guardedRows(def, { unitId, termId, by, memo }) : await svc.compute(def, { unitId, termId, by });
        await db.saveMetricSnapshot({ metric: def.key, unitId, termId: termId || null, byKey: svc.byKey(def, by), day, rows, computedAt: svc.nowIso() });
        saved += 1;
      } catch (err) {
        svc.log.warn(`[dashboard] snapshot of ${def.key} failed: ${err.code || err.message}`);
      }
    }
    const next = start + chunk.length;
    svc.saveSettings('dashboardCursor', { day, next, startedAt });
    return { day, done: next >= pairs.length, saved, next };
  }

  svc.runCompute = () => {
    if (!running) running = computeOnce().finally(() => { running = null; });
    return running;
  };
  svc.computing = () => Boolean(running);
};
