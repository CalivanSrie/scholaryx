'use strict';

const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/metrics');
const D = require('../server/lib/metrics/defs');
const L = require('../server/lib/academics/legacy');
const AR = require('../server/lib/academics/rules');
const BR = require('../server/lib/bookings/rules');

const SNAP_KINDS = new Set(['campus', 'faculty']);

function treeOf(units) {
  const children = new Map();
  for (const u of units) {
    if (!u.parentId) continue;
    if (!children.has(u.parentId)) children.set(u.parentId, []);
    children.get(u.parentId).push(u.id);
  }
  const below = (id) => {
    const out = [];
    const stack = [id];
    while (stack.length) {
      const cur = stack.pop();
      out.push(cur);
      stack.push(...(children.get(cur) || []));
    }
    return out;
  };
  return { children, below };
}

async function main() {
  const dry = process.argv.includes('--dry');
  loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo dashboard snapshots');
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no metrics.`);
  const units = await db.listOrgUnits();
  const top = units.find((u) => !u.parentId);
  if (!top) throw new Error('No organisation: start the server once first.');
  const tree = treeOf(units);
  const today = BR.dayOf(Date.now(), AR.DEFAULT_SETTINGS.timezone);
  const terms = (await db.listTerms()).sort(L.compareTerms);
  const termId = terms.length ? AR.currentTermOf(terms, { today }) : '';
  const term = terms.find((t) => t.id === termId);
  const year = term && Number(term.year) ? (Number(term.year) > 2400 ? Number(term.year) - 543 : Number(term.year)) : Number(today.slice(0, 4));
  const targets = [top.id, ...units.filter((u) => u.active !== false && SNAP_KINDS.has(u.kind)).map((u) => u.id)];
  D.builtIns();
  let saved = 0;
  for (const def of D.list()) {
    const by = [def.dims[0]];
    const byKey = [...new Set([...by, ...def.fixed])].sort().join(',');
    const hasTerm = def.dims.includes('term');
    for (const unitId of targets) {
      const buckets = [];
      for (const child of tree.children.get(unitId) || []) for (const id of tree.below(child)) buckets.push([id, child]);
      const ctx = {
        currentYear: () => year,
        rows: (key, q) => db.metricRows(key, {
          by: q.by, fixed: def.fixed, unitIds: unitId === top.id ? null : tree.below(unitId), buckets: by.includes('unit') ? buckets : null, selected: unitId,
          termId: hasTerm ? termId : '', year: Number.isInteger(q.year) ? q.year : null, today, nowIso: new Date().toISOString(), currentYear: year, after: [1, 2],
        }),
      };
      const rows = (await def.compute(ctx, { unitIds: null, unitId, termId: hasTerm ? termId : '', year: null, by, filters: {}, currentYear: year })) || [];
      if (unitId === top.id) console.log(`  ${def.key}: ${rows.length} row(s) for the university`);
      if (!dry) {
        await db.saveMetricSnapshot({ metric: def.key, unitId, termId: hasTerm && termId ? termId : null, byKey, day: today, rows, computedAt: new Date().toISOString() });
        saved += 1;
      }
    }
  }
  console.log(dry ? `Would save ${D.list().length * targets.length} snapshots for ${today}.` : `Saved ${saved} snapshots for ${today}; the hourly job adds one a day from now on, so trends grow day by day.`);
  if (!dry && db.name === 'json') console.log('Restart the server so it reads the new snapshots.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
