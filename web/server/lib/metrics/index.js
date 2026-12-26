'use strict';

const AR = require('../academics/rules');
const GS = require('../grades/scale');
const L = require('../academics/legacy');
const BR = require('../bookings/rules');
const { createBase, isPlain } = require('../exams/common');
const D = require('./defs');
const S = require('./suppress');
const C = require('./cube');

const DB_METHODS = ['metricRows', 'saveMetricSnapshot', 'listMetricSnapshots', 'listTerms'];
const supported = (db) => Boolean(db) && DB_METHODS.every((m) => typeof db[m] === 'function');
const PICK_KINDS = new Set(['campus', 'faculty', 'department']);
const SNAP_KINDS = new Set(['campus', 'faculty']);
const MAX_UNITS = 500;
const MAX_TERMS = 40;
const TERMS_CACHE_MS = 60 * 1000;
const TREND_DAYS = 30;
const FRESH_MS = 90 * 60e3;
const DAY = 864e5;
const DEFAULTS = { minCell: 5, retentionAfter: [1, 2] };
const AFTER_MAX = 6;

function readConfig(given, fail) {
  if (!isPlain(given)) throw fail({ settings: 'invalid' });
  const fields = {};
  for (const k of Object.keys(given)) if (!(k in DEFAULTS)) fields[k] = 'unknown_setting';
  const out = { ...DEFAULTS, retentionAfter: [...DEFAULTS.retentionAfter] };
  if (given.minCell !== undefined) {
    if (!Number.isInteger(given.minCell) || given.minCell < 3 || given.minCell > 20) fields.minCell = 'invalid';
    else out.minCell = given.minCell;
  }
  if (given.retentionAfter !== undefined) {
    const a = given.retentionAfter;
    if (!Array.isArray(a) || !a.length || a.length > 4 || a.some((n) => !Number.isInteger(n) || n < 1 || n > AFTER_MAX) || new Set(a).size !== a.length) fields.retentionAfter = 'invalid';
    else out.retentionAfter = [...a].sort((x, y) => x - y);
  }
  if (Object.keys(fields).length) throw fail(fields);
  return out;
}

function createMetrics({ db, settings, access, features = null, ctx = null, log = console }) {
  D.builtIns();
  const svc = createBase({ db, settings, access, features, log, feature: 'execDashboard', tag: 'dashboard' });
  const baseOn = svc.on;
  Object.assign(svc, { db, access, settings, log, ctx: ctx || { db, settings, access, features }, defs: D, suppress: S });
  svc.on = () => supported(db) && baseOn();
  svc.featureOn = (key) => !key || !features || typeof features.on !== 'function' || features.on(key);
  svc.clock = () => Date.now();
  svc.nowIso = () => new Date(svc.clock()).toISOString();
  svc.timezone = () => AR.settingsOf(settings).timezone;
  svc.today = () => BR.dayOf(svc.clock(), svc.timezone());
  svc.dayBefore = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) - n * DAY).toISOString().slice(0, 10);
  svc.rootId = () => access.tree().rootId;

  svc.config = () => svc.settingsOf('execDashboard', { ...DEFAULTS, retentionAfter: [...DEFAULTS.retentionAfter] }, (saved) => readConfig(saved, svc.invalid));
  svc.readSettings = (given) => readConfig(given, svc.invalid);
  svc.saveConfig = (next) => svc.saveSettings('execDashboard', next);

  const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  const active = (user) => Boolean(user) && user.active !== false && !held(user);
  svc.rights = {
    active,
    viewsAny: (user) => active(user) && access.can(user, D.BASE_RIGHT),
    viewsUnit: (user, unitId) => active(user) && access.can(user, D.BASE_RIGHT, { unitId: unitId || svc.rootId() }),
    holdsAll: (user, rights, unitId) => active(user) && rights.every((r) => access.can(user, r, { unitId: unitId || svc.rootId() })),
    managesRoot: (user) => active(user) && access.can(user, 'admin.settings', { unitId: svc.rootId() }),
  };

  let terms = null;
  svc.terms = async () => {
    if (terms && terms.until > svc.clock()) return terms;
    const list = (await db.listTerms()).sort(L.compareTerms);
    const chosen = L.termIdOf(((settings.get() || {}).timetable || {}).currentTerm || '');
    const current = list.length ? AR.currentTermOf(list, { chosen, today: svc.today() }) : '';
    terms = { list, current, until: svc.clock() + TERMS_CACHE_MS };
    return terms;
  };
  svc.forgetTerms = () => { terms = null; };
  svc.yearOfTerm = (t) => {
    const y = t && Number.isInteger(Number(t.year)) ? Number(t.year) : 0;
    if (!y) return 0;
    return y > 2400 ? y - 543 : y;
  };
  svc.currentYear = () => Number(svc.today().slice(0, 4));

  svc.dimsOf = (def) => def.dims.filter((d) => svc.featureOn(def.dimFeatures[d]));
  svc.defaultBy = (def) => [svc.dimsOf(def)[0]];
  svc.byKey = (def, by) => [...new Set([...by, ...def.fixed])].sort().join(',');
  svc.live = (def) => svc.featureOn(def.feature);
  svc.visible = (viewer, def, unitId) => Boolean(def) && svc.live(def) && svc.rights.holdsAll(viewer, def.rights, unitId);
  svc.hasTerm = (def) => def.dims.includes('term');
  svc.guarded = (def) => C.guarded(def);
  svc.cubeDims = (def) => C.dimsOf(def, svc.dimsOf(def));

  svc.scopeOfUnit = (unitId) => (unitId === svc.rootId() ? null : [...access.tree().descendants(unitId)]);
  svc.bucketsOf = (unitId) => {
    const tree = access.tree();
    const out = [];
    for (const child of tree.children.get(unitId) || []) for (const id of tree.descendants(child)) out.push([id, child]);
    return out;
  };
  svc.kindOf = (unitId) => {
    const u = access.tree().byId.get(unitId);
    return u ? u.kind : '';
  };

  svc.rows = async (key, q = {}) => {
    const def = D.get(key);
    const by = Array.isArray(q.by) ? q.by : [];
    const unitId = q.unitId || svc.rootId();
    const out = await db.metricRows(key, {
      by, fixed: def ? def.fixed : [], unitIds: q.unitIds === undefined ? svc.scopeOfUnit(unitId) : q.unitIds, buckets: by.includes('unit') ? svc.bucketsOf(unitId) : null,
      selected: unitId, termId: q.termId || '', year: Number.isInteger(q.year) ? q.year : null, today: svc.today(), nowIso: svc.nowIso(),
      currentYear: Number(q.currentYear) || svc.currentYear(), after: svc.config().retentionAfter,
    });
    if (!Array.isArray(out)) throw svc.fail(404, 'not_found');
    return out;
  };

  svc.compute = async (def, q) => {
    const tset = await svc.terms();
    const currentYear = await svc.yearFor(svc.hasTerm(def) ? q.termId : '');
    const rows = await def.compute(svc, {
      unitIds: q.unitIds === undefined ? svc.scopeOfUnit(q.unitId || svc.rootId()) : q.unitIds, unitId: q.unitId || svc.rootId(),
      termId: svc.hasTerm(def) ? q.termId || '' : '', year: Number.isInteger(q.year) ? q.year : null, by: q.by, filters: q.filters || {}, currentYear,
    });
    return Array.isArray(rows) ? rows.slice(0, 500) : [];
  };

  svc.unitsFor = (viewer) => {
    const tree = access.tree();
    const scope = svc.rights.viewsAny(viewer) ? access.scopeUnits(viewer, D.BASE_RIGHT) : [];
    const inScope = scope === null ? () => true : ((set) => (id) => set.has(id))(new Set(scope));
    const tops = scope === null ? [tree.rootId] : scope.filter((id) => {
      const u = tree.byId.get(id);
      return u && !(u.parentId && inScope(u.parentId));
    });
    const depth = (id) => tree.ancestors(id).length;
    const listed = tree.list.filter((u) => inScope(u.id) && (tops.includes(u.id) || (u.active !== false && PICK_KINDS.has(u.kind))))
      .sort((a, b) => depth(a.id) - depth(b.id) || (a.sort || 0) - (b.sort || 0) || String(a.code).localeCompare(String(b.code)))
      .slice(0, MAX_UNITS);
    return { tops, units: listed.map((u) => ({ id: u.id, kind: u.kind, code: u.code || '', name: u.name || {} })) };
  };

  svc.unitOf = (viewer, given) => {
    const { tops, units } = svc.unitsFor(viewer);
    const id = typeof given === 'string' && given ? given.slice(0, 80) : tops[0] || '';
    if (!id || !access.tree().byId.has(id) || !svc.rights.viewsUnit(viewer, id)) throw svc.fail(404, 'not_found');
    return { unitId: id, units };
  };

  svc.termOfQuery = async (query) => {
    const given = svc.get(query, 'termId');
    const tset = await svc.terms();
    if (!given) return tset.current || '';
    if (!AR.TERM_ID.test(given) || !tset.list.some((t) => t.id === given)) throw svc.fail(404, 'not_found');
    return given;
  };

  svc.requireViewer = (viewer) => {
    if (!svc.rights.viewsAny(viewer)) throw svc.fail(403, 'forbidden');
  };

  svc.isSnapUnit = (unitId) => unitId === svc.rootId() || SNAP_KINDS.has(svc.kindOf(unitId));

  svc.history = async (def, unitId, termId) => {
    if (!svc.isSnapUnit(unitId)) return [];
    const today = svc.today();
    return db.listMetricSnapshots({ metric: def.key, unitId, termId: svc.hasTerm(def) ? termId || null : null, byKey: svc.byKey(def, svc.defaultBy(def)), from: svc.dayBefore(today, TREND_DAYS - 1), to: today, limit: TREND_DAYS });
  };

  svc.yearFor = async (termId) => {
    const tset = await svc.terms();
    const term = tset.list.find((t) => t.id === (termId || tset.current)) || null;
    return svc.yearOfTerm(term) || svc.currentYear();
  };

  svc.cubeOf = async (def, termId, memo = null) => {
    const tree = access.tree();
    const currentYear = await svc.yearFor(svc.hasTerm(def) ? termId : '');
    const tid = svc.hasTerm(def) ? termId || '' : '';
    const key = `${def.key}|${tid}|${currentYear}|${k()}`;
    if (memo && memo.has(key)) return memo.get(key);
    const dims = svc.cubeDims(def);
    const buckets = tree.list.map((u) => [u.id, u.id]);
    const after = svc.config().retentionAfter;
    const ctx = Object.assign(Object.create(svc), {
      rows: async (metric, q = {}) => {
        const d = D.get(metric);
        const out = await db.metricRows(metric, {
          by: Array.isArray(q.by) ? q.by : [], fixed: d ? d.fixed : [], unitIds: null, buckets, selected: tree.rootId, termId: q.termId || '', year: null,
          today: svc.today(), nowIso: svc.nowIso(), currentYear: Number(q.currentYear) || currentYear, after, limit: C.LIMIT,
        });
        if (!Array.isArray(out)) throw svc.fail(404, 'not_found');
        return out;
      },
    });
    let cube;
    try {
      const got = await def.compute(ctx, { unitIds: null, unitId: tree.rootId, termId: tid, year: null, by: ['unit', ...dims], filters: {}, currentYear });
      const list = Array.isArray(got) ? got : [];
      cube = list.length >= C.LIMIT ? C.closed(dims) : C.build({ def, rows: list, tree, k: k(), dims });
    } catch (err) {
      svc.log.warn(`[dashboard] suppression pattern of ${def.key} failed: ${err.code || err.message}`);
      cube = C.closed(dims);
    }
    if (memo) memo.set(key, cube);
    return cube;
  };

  svc.tilePin = (def) => (def.tilePin ? def.tilePin({ after: svc.config().retentionAfter }) || {} : {});

  svc.guardedRows = async (def, { unitId, termId, by, year = null, memo = null }) => {
    const cube = await svc.cubeOf(def, termId, memo);
    const tileHidden = cube.hidden(cube.total(unitId), C.assignment(cube.dims, null, svc.tilePin(def)));
    if (cube.closed) return (await svc.compute(def, { unitId, termId, by, year })).map((r) => ({ ...r, hidden: true, tileHidden: true }));
    const pin = year === null ? {} : { admitYear: year };
    return cube.rows({ unitId, by, pin, children: access.tree().children.get(unitId) || [] }).map((r) => ({ ...r, tileHidden }));
  };

  const isFlagged = (rows) => rows.every((r) => typeof r.hidden === 'boolean' && typeof r.tileHidden === 'boolean');

  svc.defaultView = async (def, unitId, termId, memo = null, again = false) => {
    const snaps = await svc.history(def, unitId, termId);
    const today = svc.today();
    const fresh = again ? null : snaps.find((s) => s.day === today && svc.clock() - Date.parse(s.computedAt) <= FRESH_MS);
    const guarded = svc.guarded(def);
    if (fresh && (!guarded || isFlagged(fresh.rows))) return { rows: fresh.rows, computedAt: fresh.computedAt, snaps };
    const by = svc.defaultBy(def);
    const rows = guarded ? await svc.guardedRows(def, { unitId, termId, by, memo }) : await svc.compute(def, { unitId, termId, by });
    const computedAt = svc.nowIso();
    const kept = { metric: def.key, unitId, termId: svc.hasTerm(def) ? termId || null : null, byKey: svc.byKey(def, by), day: today, rows, computedAt };
    if (svc.isSnapUnit(unitId)) await db.saveMetricSnapshot(kept).catch((err) => svc.log.warn(`[dashboard] snapshot of ${def.key} not kept: ${err.code || err.message}`));
    return { rows, computedAt, snaps: [kept, ...snaps.filter((s) => s.day !== today)].slice(0, TREND_DAYS) };
  };

  const k = () => svc.config().minCell;

  svc.tileOf = (def, rows) => {
    const t = S.tile(def, D.tileOf(def, rows, { after: svc.config().retentionAfter }), k());
    if (!svc.guarded(def) || t.suppressed || !rows.length) return t;
    if (isFlagged(rows) && !rows.some((r) => r.tileHidden)) return t;
    return { value: null, ...(t.of !== undefined ? { of: null } : {}), suppressed: true };
  };

  svc.metricInfo = (def) => ({
    key: def.key, name: def.name, unit: def.unit, dims: svc.byDims(def), fixed: def.fixed, measures: def.measures, views: def.views.filter((v) => v.every((d) => svc.byDims(def).includes(d))),
    suppress: def.suppress, term: svc.hasTerm(def),
  });

  svc.unitView = (unitId) => {
    const u = access.tree().byId.get(unitId);
    return u ? { id: u.id, kind: u.kind, code: u.code || '', name: u.name || {} } : null;
  };

  svc.termsView = async () => {
    const tset = await svc.terms();
    return tset.list.slice(-MAX_TERMS).reverse().map((t) => ({ id: t.id, name: t.name || {}, year: t.year, status: t.status }));
  };

  svc.byDims = (def) => svc.dimsOf(def).filter((d) => !(d === 'term' && svc.guarded(def)));

  svc.overview = async (viewer, query, { charted = false } = {}) => {
    svc.requireViewer(viewer);
    const memo = new Map();
    const { unitId, units } = svc.unitOf(viewer, svc.get(query, 'unitId'));
    const termId = await svc.termOfQuery(query);
    const defs = D.list().filter((def) => svc.visible(viewer, def, unitId));
    const tiles = [];
    for (const def of defs) {
      let view;
      try {
        view = await svc.defaultView(def, unitId, termId, memo, charted && def.views.length > 0);
      } catch (err) {
        svc.log.warn(`[dashboard] metric ${def.key} failed: ${err.code || err.message}`);
        continue;
      }
      const t = svc.tileOf(def, view.rows);
      const trend = [...view.snaps].reverse().map((s) => {
        const x = svc.tileOf(def, s.rows);
        return { day: s.day, value: x.value, suppressed: x.suppressed };
      });
      tiles.push({ metric: def.key, value: t.value, ...(t.of !== undefined ? { of: t.of } : {}), suppressed: t.suppressed, computedAt: view.computedAt, trend });
    }
    return { unit: svc.unitView(unitId), units, term: termId || null, terms: await svc.termsView(), minCell: k(), retentionAfter: svc.config().retentionAfter, currency: svc.currency(), tiles, metrics: defs.map(svc.metricInfo) };
  };

  svc.byOf = (def, query) => {
    const raw = svc.get(query, 'by');
    if (!raw) return svc.defaultBy(def);
    const allowed = svc.byDims(def);
    const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
    if (!list.length || list.length > 3 || new Set(list).size !== list.length || list.some((d) => !allowed.includes(d))) throw svc.invalid({ by: 'invalid' });
    return list;
  };

  svc.yearOf = (query) => {
    const raw = svc.get(query, 'year');
    if (!raw) return null;
    if (!/^\d{4}$/.test(raw) || Number(raw) < 1950 || Number(raw) > 2100) throw svc.invalid({ year: 'invalid' });
    return Number(raw);
  };

  svc.isCustom = (def, by, year) => {
    if (year !== null) return true;
    const key = svc.byKey(def, by);
    return key !== svc.byKey(def, svc.defaultBy(def)) && !def.views.some((v) => svc.byKey(def, v) === key);
  };

  svc.currency = () => {
    const c = (((settings.get && settings.get()) || {}).fees || {}).currency;
    return typeof c === 'string' && /^[A-Z]{3}$/.test(c) ? c : 'THB';
  };

  svc.namesFor = async (rows) => {
    const names = {};
    const unitIds = [...new Set(rows.map((r) => r.unit).filter(Boolean))];
    if (unitIds.length) names.unit = Object.fromEntries(unitIds.map((id) => [id, svc.unitView(id)]).filter((x) => x[1]));
    const termIds = new Set(rows.map((r) => r.term).filter(Boolean));
    if (termIds.size) names.term = Object.fromEntries((await svc.terms()).list.filter((t) => termIds.has(t.id)).map((t) => [t.id, t.name || {}]));
    const curricula = new Set(rows.map((r) => r.curriculum).filter(Boolean));
    if (curricula.size && typeof db.listCurricula === 'function') {
      names.curriculum = Object.fromEntries((await db.listCurricula({})).filter((c) => curricula.has(c.id)).map((c) => [c.id, { code: c.code || '', name: c.name || {} }]));
    }
    return names;
  };

  svc.metricKeyOf = (key) => {
    const def = D.get(String(key || '').slice(0, 80));
    if (!def) throw svc.fail(404, 'not_found');
    return def;
  };

  svc.prepare = async (viewer, key, query) => {
    svc.requireViewer(viewer);
    const def = svc.metricKeyOf(key);
    const { unitId } = svc.unitOf(viewer, svc.get(query, 'unitId'));
    if (!svc.visible(viewer, def, unitId)) throw svc.fail(404, 'not_found');
    const termId = await svc.termOfQuery(query);
    const by = svc.byOf(def, query);
    const year = svc.yearOf(query);
    return { def, unitId, termId, by, year, custom: svc.isCustom(def, by, year) };
  };

  svc.byGrade = (rows, by) => {
    if (!by.includes('letter')) return rows;
    const order = [...GS.settingsOf(settings).scale].sort((a, b) => (b.points ?? -1) - (a.points ?? -1)).map((e) => e.letter);
    const rank = (letter) => (order.includes(letter) ? order.indexOf(letter) : order.length);
    const before = by.slice(0, by.indexOf('letter'));
    const groupOf = (r) => JSON.stringify(before.map((d) => r[d]));
    const groups = [...new Set(rows.map(groupOf))];
    return [...rows].sort((a, b) => groups.indexOf(groupOf(a)) - groups.indexOf(groupOf(b)) || rank(a.letter) - rank(b.letter));
  };

  svc.detail = async (p) => {
    const { def, unitId, termId, by, year } = p;
    let raw;
    let computedAt;
    if (svc.byKey(def, by) === svc.byKey(def, svc.defaultBy(def)) && year === null) {
      const view = await svc.defaultView(def, unitId, termId);
      raw = view.rows;
      computedAt = view.computedAt;
    } else {
      raw = svc.guarded(def) ? await svc.guardedRows(def, { unitId, termId, by, year }) : await svc.compute(def, { unitId, termId, by, year });
      computedAt = svc.nowIso();
    }
    const out = S.apply(def, raw, { by, k: k(), kindOf: svc.kindOf, selected: unitId });
    const rows = svc.byGrade(out.rows.map((r) => {
      const { hidden, tileHidden, ...rest } = r;
      if (!hidden || rest.suppressed) return rest;
      return { ...rest, value: null, ...(rest.of !== undefined ? { of: null } : {}), suppressed: true };
    }), by);
    return {
      metric: svc.metricInfo(def), unitId, termId: svc.hasTerm(def) ? termId || null : null, by, year, minCell: k(),
      rows, suppressed: rows.some((r) => r.suppressed), computedAt, names: await svc.namesFor(raw),
    };
  };

  svc.csvOf = (answer) => {
    const dims = [...new Set([...answer.by, ...answer.metric.fixed])];
    const percent = answer.metric.unit === 'percent';
    const header = [...dims, 'value', ...(percent ? ['of'] : []), 'suppressed'];
    const cell = (d, v) => {
      if (v === null || v === undefined) return '';
      if (d === 'unit') {
        const u = (answer.names.unit || {})[v];
        return u ? u.code || v : v;
      }
      return v;
    };
    const rows = answer.rows.map((r) => [...dims.map((d) => cell(d, r[d])), r.value === null ? '' : r.value, ...(percent ? [r.of === null || r.of === undefined ? '' : r.of] : []), r.suppressed ? 'yes' : 'no']);
    return { header, rows };
  };

  svc.session = (user) => ({ view: svc.rights.viewsAny(user), settings: !(ctx && ctx.siteMode === 'demo') && svc.rights.managesRoot(user) });

  require('./snapshots')(svc);
  return svc;
}

const byCtx = new WeakMap();

function forCtx(ctx) {
  if (!byCtx.has(ctx)) byCtx.set(ctx, createMetrics({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, ctx }));
  return byCtx.get(ctx);
}

module.exports = { createMetrics, forCtx, supported, DB_METHODS, defineMetric: D.defineMetric, getMetric: D.get, listMetrics: D.list, readConfig, DEFAULTS };
