'use strict';

const AR = require('../academics/rules');
const L = require('../academics/legacy');
const BR = require('../bookings/rules');
const { createBase } = require('../exams/common');
const { createRights } = require('./rights');
const C = require('./checks');

const DB_METHODS = ['qualityCount', 'qualityList', 'qualityTwoStepUsers', 'getQualityIgnore', 'findQualityIgnore', 'listQualityIgnores', 'saveQualityIgnore',
  'deleteQualityIgnore', 'listTerms'];
const supported = (db) => Boolean(db) && DB_METHODS.every((m) => typeof db[m] === 'function');
const SNAP_KINDS = new Set(['university', 'campus', 'faculty']);
const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 };
const TERMS_CACHE_MS = 60 * 1000;
const MAX_UNITS = 500;
const IGNORE_LIMIT = 50000;

function createQuality({ db, settings, access, features = null, ctx = null, log = console }) {
  const svc = createBase({ db, settings, access, features, log, feature: 'dataQuality', tag: 'quality' });
  const baseOn = svc.on;
  svc.db = db;
  svc.access = access;
  svc.settings = settings;
  svc.log = log;
  svc.ctx = ctx || { db, settings, access, features };
  svc.on = () => supported(db) && baseOn();
  svc.featureOn = (key) => !key || !features || typeof features.on !== 'function' || features.on(key);
  svc.clock = () => Date.now();
  svc.nowIso = () => new Date(svc.clock()).toISOString();
  svc.timezone = () => AR.settingsOf(settings).timezone;
  svc.today = () => BR.dayOf(svc.clock(), svc.timezone());
  svc.rights = createRights({ access });
  svc.rootId = () => access.tree().rootId;
  svc.checks = C;

  let terms = null;
  svc.termIds = async () => {
    if (terms && terms.until > svc.clock()) return terms.ids;
    const list = (await db.listTerms()).sort(L.compareTerms);
    const chosen = L.termIdOf(((settings.get() || {}).timetable || {}).currentTerm || '');
    const current = list.length ? AR.currentTermOf(list, { chosen, today: svc.today() }) : '';
    const at = list.findIndex((t) => t.id === current);
    const ids = at < 0 ? [] : [current, ...(list[at + 1] ? [list[at + 1].id] : [])];
    terms = { ids, until: svc.clock() + TERMS_CACHE_MS };
    return ids;
  };
  svc.forgetTerms = () => { terms = null; };

  svc.filterOf = async (o = {}) => ({
    rootId: svc.rootId(), unitIds: Array.isArray(o.unitIds) ? o.unitIds : null, refs: Array.isArray(o.refs) ? o.refs : undefined, today: svc.today(),
    termIds: await svc.termIds(), ignored: o.ignored === undefined ? false : o.ignored, limit: o.limit === undefined ? 50 : o.limit, offset: o.offset || 0,
  });

  svc.ignoreView = (i) => (i ? { id: i.id, reason: i.reason, until: i.until, version: i.version } : null);
  svc.ignoresOf = async (check) => new Map((await db.listQualityIgnores({ check, activeOn: svc.today(), limit: IGNORE_LIMIT })).map((i) => [i.ref, i]));

  svc.pickRows = async (check, rows, o = {}) => {
    const ignores = await svc.ignoresOf(check);
    const units = Array.isArray(o.unitIds) ? new Set(o.unitIds) : null;
    const refs = Array.isArray(o.refs) ? new Set(o.refs) : null;
    const want = o.ignored === 'all' ? null : o.ignored === true;
    const kept = rows.filter((r) => (!units || units.has(r.unitId)) && (!refs || refs.has(r.ref)) && (want === null || ignores.has(r.ref) === want))
      .sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
    const from = Math.max(0, Math.floor(Number(o.offset) || 0));
    const size = Math.max(0, Math.min(200, Math.floor(Number(o.limit === undefined ? 50 : o.limit) || 0)));
    return { items: kept.slice(from, from + size).map((r) => ({ ...r, ignore: svc.ignoreView(ignores.get(r.ref)) })), total: kept.length };
  };

  svc.scopeOfUnit = (unitId) => (unitId === svc.rootId() ? null : [...access.tree().descendants(unitId)]);

  svc.live = (check) => svc.featureOn(check.feature) && check.available(svc);
  svc.visible = (viewer, check, unitId) => Boolean(check) && svc.live(check) && svc.rights.viewsUnit(viewer, unitId)
    && (!check.root || unitId === svc.rootId()) && svc.rights.holds(viewer, check.right, unitId);

  svc.unitsFor = (viewer) => {
    const tree = access.tree();
    const scope = svc.rights.viewScope(viewer);
    const inScope = scope === null ? () => true : ((set) => (id) => set.has(id))(new Set(scope));
    const tops = scope === null ? [tree.rootId] : scope.filter((id) => {
      const u = tree.byId.get(id);
      return u && !(u.parentId && inScope(u.parentId));
    });
    const depth = (id) => tree.ancestors(id).length;
    const listed = tree.list.filter((u) => inScope(u.id) && (tops.includes(u.id) || (u.active !== false && SNAP_KINDS.has(u.kind))))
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

  svc.requireViewer = (viewer) => {
    if (!svc.rights.viewsAny(viewer)) throw svc.fail(403, 'forbidden');
  };

  const sorted = (list) => list.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || (a.key < b.key ? -1 : 1));

  svc.overview = async (viewer, query) => {
    svc.requireViewer(viewer);
    const { unitId, units } = svc.unitOf(viewer, svc.get(query, 'unitId'));
    const snap = svc.snapshot();
    const counted = new Map(snap ? snap.rows.map((r) => [`${r.check}|${r.unitId}`, r.count]) : []);
    const scope = svc.scopeOfUnit(unitId);
    const out = [];
    for (const check of sorted(C.list().filter((c) => svc.visible(viewer, c, unitId)))) {
      const key = `${check.key}|${unitId}`;
      let count = check.snapshot && counted.has(key) ? counted.get(key) : null;
      const live = count === null;
      if (live) {
        try {
          count = await check.count(svc, viewer, { unitIds: scope });
        } catch (err) {
          svc.log.warn(`[quality] check ${check.key} failed: ${err.code || err.message}`);
          continue;
        }
      }
      out.push({ key: check.key, severity: check.severity, name: check.name, count, live, fix: check.fix });
    }
    return { unitId, units, scannedAt: snap ? snap.at : null, checks: out };
  };

  svc.items = async (viewer, key, query) => {
    svc.requireViewer(viewer);
    const check = C.get(key);
    if (!check) throw svc.fail(404, 'not_found');
    const { unitId } = svc.unitOf(viewer, svc.get(query, 'unitId'));
    if (!svc.visible(viewer, check, unitId)) throw svc.fail(404, 'not_found');
    const ignored = ['1', 'true'].includes(svc.get(query, 'ignored'));
    const { limit, offset } = svc.pageOf(query);
    const out = await check.list(svc, viewer, { unitIds: svc.scopeOfUnit(unitId), ignored, limit, offset });
    return {
      check: check.key, unitId, ignored, limit, offset, total: out.total, names: out.names || {},
      items: out.items.map((x) => ({ ref: x.ref, label: x.label, unitId: x.unitId, detail: Array.isArray(x.detail) ? x.detail : [], ignore: x.ignore || null })),
    };
  };

  svc.session = (user) => ({ view: svc.rights.viewsAny(user) });

  require('./scan')(svc);
  require('./ignores')(svc);
  require('./notices')(svc);
  return svc;
}

const byCtx = new WeakMap();

function forCtx(ctx) {
  if (!byCtx.has(ctx)) byCtx.set(ctx, createQuality({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, ctx }));
  return byCtx.get(ctx);
}

module.exports = { createQuality, forCtx, supported, DB_METHODS, defineCheck: C.defineCheck };
