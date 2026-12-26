'use strict';

const AR = require('../academics/rules');
const { createBase } = require('../exams/common');
const languages = require('../languages');
const D = require('../metrics/defs');
const M = require('../metrics');
const T = require('./templates');
const R = require('./render');
const { createRights } = require('./rights');

const FEATURE = 'statsExport';
const SETUP_KEY = 'statsSetup';
const DB_METHODS = ['getStatsTemplate', 'getStatsTemplateByCode', 'listStatsTemplates', 'countStatsTemplates', 'saveStatsTemplate', 'addStatsRun', 'listStatsRuns', 'countStatsRuns'];
const supported = (db) => Boolean(db) && DB_METHODS.every((m) => typeof db[m] === 'function');
const PICK_KINDS = new Set(['campus', 'faculty', 'department', 'program']);
const MAX_UNITS = 500;
const MAX_TERMS = 40;
const RUN_KEYS = ['unitId', 'params'];
const PARAM_KEYS = ['termId', 'year'];

function createStats({ db, settings, access, features = null, ctx = null, log = console }) {
  D.builtIns();
  const svc = createBase({ db, settings, access, features, log, feature: FEATURE, tag: 'stats' });
  const baseOn = svc.on;
  const rights = createRights({ access });
  const context = ctx || { db, settings, access, features };
  Object.assign(svc, { db, settings, access, log, rights, T, R, FEATURE, SETUP_KEY });
  svc.metrics = () => M.forCtx(context);
  svc.on = () => supported(db) && baseOn() && svc.metrics().on();
  svc.rootId = () => access.tree().rootId;

  let seeding = null;
  svc.seed = async () => {
    if (!settings || typeof settings.getOverrides !== 'function' || settings.getOverrides()[SETUP_KEY] === true) return 0;
    let made = 0;
    for (const s of T.SEEDS) {
      if (await db.getStatsTemplateByCode(s.code)) continue;
      try {
        await db.saveStatsTemplate({
          id: T.newId(), ...s, agency: '', headerLang: T.OWN_LANG, status: 'active', createdBy: 'system', updatedAt: new Date().toISOString(),
        }, { expectedVersion: 0 });
        made += 1;
      } catch (err) {
        if (!svc.conflict(err)) log.warn(`[stats] could not add a standard template: ${err.message}`);
      }
    }
    settings.saveOverrides({ ...settings.getOverrides(), [SETUP_KEY]: true });
    return made;
  };
  svc.ensureSeeded = () => {
    if (!seeding) seeding = svc.seed().catch((err) => {
      seeding = null;
      log.warn(`[stats] could not add the standard templates: ${err.message}`);
      return 0;
    });
    return seeding;
  };

  svc.requireUser = (user) => {
    if (!rights.usesAny(user)) throw svc.fail(403, 'forbidden');
  };
  svc.requireExporter = (user) => {
    if (!rights.exportsAny(user)) throw svc.fail(403, 'forbidden');
  };
  svc.requireManager = (user) => {
    if (!rights.manages(user)) throw svc.fail(403, 'forbidden');
  };

  svc.unitsFor = (user) => {
    const tree = access.tree();
    const scope = rights.scope(user);
    if (Array.isArray(scope) && !scope.length) return { tops: [], units: [] };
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

  svc.unitOf = (user, given) => {
    const { tops } = svc.unitsFor(user);
    const id = typeof given === 'string' && given ? given.slice(0, 80) : tops[0] || '';
    if (!id || !access.tree().byId.has(id) || !rights.exportsUnit(user, id)) throw svc.fail(404, 'not_found');
    return id;
  };

  svc.idOf = (id) => {
    const v = typeof id === 'string' ? id : '';
    if (!T.TEMPLATE_ID.test(v)) throw svc.fail(404, 'not_found');
    return v;
  };

  svc.templateOf = async (user, id) => {
    const t = await db.getStatsTemplate(svc.idOf(id));
    if (!t || (t.status !== 'active' && !rights.manages(user))) throw svc.fail(404, 'not_found');
    return t;
  };

  svc.blockedOf = (t) => {
    const m = svc.metrics();
    const out = [];
    for (const c of t.columns) {
      const def = D.get(c.metric);
      const dims = def ? m.dimsOf(def) : [];
      const needed = [...(t.rows.by === 'none' ? [] : [t.rows.by]), ...Object.keys(c.filter || {}).filter((d) => !def || !def.fixed.includes(d))];
      if (!def || !m.live(def) || needed.some((d) => !dims.includes(d)) || (def.suppress === 'always' && t.rows.by !== 'unit') || !T.termBound(c, t.params)) out.push(c.key);
    }
    return out;
  };

  svc.view = (t) => ({
    id: t.id, code: t.code, name: t.name, agency: t.agency, description: t.description, rows: t.rows, columns: t.columns, params: t.params, headerLang: t.headerLang, format: t.format,
    status: t.status, version: t.version, updatedAt: t.updatedAt, unavailable: svc.blockedOf(t),
  });

  svc.catalogue = () => {
    const m = svc.metrics();
    return D.list().filter((def) => m.live(def)).map((def) => ({
      key: def.key, name: def.name, unit: def.unit, measureUnits: def.measureUnits, dims: m.dimsOf(def), fixed: def.fixed, suppress: def.suppress, term: m.hasTerm(def), extraRights: rights.extraOf(def),
      filters: Object.fromEntries(Object.entries(T.filtersOf(def)).filter(([d]) => m.dimsOf(def).includes(d) || def.fixed.includes(d)).map(([d, f]) => [d, f.values])),
      values: def.unit === 'percent' ? ['value', 'of'] : def.unit === 'satang' ? ['value'] : ['value', 'percent'],
    }));
  };

  svc.termsView = async () => {
    const tset = await svc.metrics().terms();
    return { current: tset.current || null, list: tset.list.slice(-MAX_TERMS).reverse().map((t) => ({ id: t.id, name: t.name || {}, year: t.year })) };
  };

  svc.list = async (user, query) => {
    svc.requireUser(user);
    await svc.ensureSeeded();
    const manage = rights.manages(user);
    const asked = svc.get(query, 'status');
    if (asked && !T.STATUSES.includes(asked)) throw svc.invalid({ status: 'invalid' });
    const status = manage ? asked || '' : 'active';
    const { limit, offset } = svc.pageOf(query);
    const [list, total] = await Promise.all([db.listStatsTemplates({ status, limit, offset }), db.countStatsTemplates({ status })]);
    const m = svc.metrics();
    return {
      templates: list.map(svc.view), total, limit, offset,
      units: svc.unitsFor(user).units, terms: await svc.termsView(), minCell: m.config().minCell, currency: m.currency(),
      manage, export: rights.exportsAny(user),
      ...(manage ? {
        catalogue: svc.catalogue(), languages: languages.enabled(settings), rowBy: T.ROW_BY, unitKinds: T.UNIT_KINDS, params: T.PARAMS, formats: T.FORMATS,
        maxColumns: T.MAX_COLUMNS, maxFile: T.MAX_FILE,
      } : {}),
    };
  };

  svc.one = async (user, id) => {
    svc.requireUser(user);
    return { template: svc.view(await svc.templateOf(user, id)) };
  };

  const plainBody = (body) => (body && typeof body === 'object' && !Array.isArray(body) ? body : {});
  const onlyKeys = (body, keys) => {
    const fields = {};
    for (const k of Object.keys(body)) if (!keys.includes(k)) fields[k] = 'unknown_field';
    if (Object.keys(fields).length) throw svc.invalid(fields);
  };
  const checked = (given) => {
    const { fields, template } = T.readTemplate(given, { settings });
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return template;
  };
  svc.levelConflict = async (t, exceptId) => {
    const level = T.alwaysLevelOf(t);
    if (level === null || t.status !== 'active') return null;
    for (let offset = 0; ; offset += 200) {
      const page = await db.listStatsTemplates({ status: 'active', limit: 200, offset });
      const other = page.find((o) => o.id !== exceptId && T.alwaysLevelOf(o) !== null && T.alwaysLevelOf(o) !== level);
      if (other) return other.code;
      if (page.length < 200) return null;
    }
  };
  const levelChecked = async (next, exceptId) => {
    if (await svc.levelConflict(next, exceptId)) throw svc.invalid({ 'rows.unitKind': 'always_other_level' });
  };
  const saved = async (user, next, expectedVersion, how) => {
    let out;
    try {
      out = await db.saveStatsTemplate({ ...next, updatedAt: svc.nowIso() }, { expectedVersion });
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, err.field === 'code' ? 'code_taken' : 'template_changed');
      throw err;
    }
    svc.audit({ action: 'stats_template_saved', name: `code=${out.code} version=${out.version} how=${how}` }, user);
    return { template: svc.view(out) };
  };

  svc.create = async (user, rawBody, { prove }) => {
    svc.requireManager(user);
    const body = plainBody(rawBody);
    onlyKeys(body, ['template', 'password', 'code']);
    const next = checked(body.template);
    if (await db.getStatsTemplateByCode(next.code)) throw svc.fail(409, 'code_taken');
    await levelChecked(next, null);
    await prove();
    return saved(user, { ...next, id: T.newId(), createdBy: user.id }, 0, 'create');
  };

  svc.update = async (user, id, rawBody, { prove }) => {
    svc.requireManager(user);
    const cur = await svc.templateOf(user, id);
    const body = plainBody(rawBody);
    onlyKeys(body, ['template', 'version', 'password', 'code']);
    if (!Number.isInteger(body.version) || body.version < 1) throw svc.invalid({ version: 'invalid' });
    const next = checked(body.template);
    if (body.version !== cur.version) throw svc.fail(409, 'template_changed');
    const other = await db.getStatsTemplateByCode(next.code);
    if (other && other.id !== cur.id) throw svc.fail(409, 'code_taken');
    await levelChecked(next, cur.id);
    await prove();
    return saved(user, { ...next, id: cur.id, createdBy: cur.createdBy }, body.version, 'edit');
  };

  svc.importFile = async (user, rawBody, { prove }) => {
    svc.requireManager(user);
    const body = plainBody(rawBody);
    onlyKeys(body, ['file', 'password', 'code']);
    const read = T.readFile(body.file);
    if (read.error === 'template_too_large') throw svc.fail(413, 'template_too_large');
    if (read.error) throw svc.invalid({ file: read.error });
    if (read.fields) throw svc.invalid(Object.fromEntries(Object.entries(read.fields).map(([k, v]) => [`file.${k}`, v])));
    const next = checked(read.template);
    if (await db.getStatsTemplateByCode(next.code)) throw svc.fail(409, 'code_taken');
    await levelChecked({ ...next, status: 'active' }, null);
    await prove();
    return saved(user, { ...next, status: 'active', id: T.newId(), createdBy: user.id }, 0, 'import');
  };

  svc.file = async (user, id) => {
    svc.requireUser(user);
    const t = await svc.templateOf(user, id);
    const text = JSON.stringify(T.fileOf(t), null, 2);
    return { name: `${t.code.replace(/[^A-Za-z0-9._-]/g, '_')}.json`, body: Buffer.from(text, 'utf8') };
  };

  svc.runInput = async (user, t, rawBody) => {
    const body = plainBody(rawBody);
    onlyKeys(body, RUN_KEYS);
    const params = body.params === undefined ? {} : body.params;
    if (!params || typeof params !== 'object' || Array.isArray(params)) throw svc.invalid({ params: 'invalid' });
    const bad = Object.keys(params).filter((k) => !PARAM_KEYS.includes(k));
    if (bad.length) throw svc.invalid(Object.fromEntries(bad.map((k) => [`params.${k}`, 'unknown_field'])));
    if (body.unitId !== undefined && typeof body.unitId !== 'string') throw svc.invalid({ unitId: 'invalid' });
    const unitId = svc.unitOf(user, body.unitId);
    let termId = '';
    if (t.params.includes('term')) {
      const tset = await svc.metrics().terms();
      if (params.termId === undefined || params.termId === '' || params.termId === null) termId = tset.current || '';
      else if (typeof params.termId !== 'string' || !AR.TERM_ID.test(params.termId) || !tset.list.some((x) => x.id === params.termId)) throw svc.invalid({ 'params.termId': 'invalid' });
      else termId = params.termId;
    }
    let year = null;
    if (t.params.includes('year') && params.year !== undefined && params.year !== null && params.year !== '') {
      const y = typeof params.year === 'string' && /^\d{4}$/.test(params.year) ? Number(params.year) : params.year;
      if (!Number.isInteger(y) || y < 1950 || y > 2100) throw svc.invalid({ 'params.year': 'invalid' });
      year = y;
    }
    return { unitId, termId, year };
  };

  svc.checkMetrics = (user, t, unitId) => {
    if (t.status !== 'active') throw svc.fail(409, 'template_retired');
    const blocked = svc.blockedOf(t);
    if (blocked.length) throw svc.fail(409, 'metric_unavailable', { columns: blocked });
    const missing = t.columns.filter((c) => !rights.metricAllowed(user, D.get(c.metric), unitId)).map((c) => c.key);
    if (missing.length) throw svc.fail(403, 'metric_forbidden', { columns: missing });
  };

  svc.prepare = async (user, id, body) => {
    svc.requireExporter(user);
    const t = await svc.templateOf(user, id);
    const input = await svc.runInput(user, t, body);
    svc.checkMetrics(user, t, input.unitId);
    if (!input.termId && t.columns.some((c) => !T.termBound(c, []))) throw svc.invalid({ 'params.termId': 'required' });
    if (R.hasAlways(t) && t.rows.by === 'unit') {
      if (R.belowLevel(access.tree(), input.unitId, t.rows.unitKind)) throw svc.invalid({ unitId: 'below_row_level' });
      if (await svc.levelConflict(t, t.id)) throw svc.fail(409, 'always_level_conflict');
    }
    return { t, ...input };
  };

  svc.table = (p, limitRows = null) => R.buildTable({ metrics: svc.metrics(), template: p.t, unitId: p.unitId, termId: p.termId, year: p.year, fail: svc.fail, limitRows });

  svc.preview = async (p) => {
    const table = await svc.table(p, R.PREVIEW_ROWS);
    const tree = access.tree();
    const u = tree.byId.get(p.unitId);
    return {
      template: { id: p.t.id, code: p.t.code, version: p.t.version, headerLang: p.t.headerLang, format: p.t.format },
      unit: u ? { id: u.id, kind: u.kind, code: u.code || '', name: u.name || {} } : null, termId: p.termId || null, year: p.year,
      minCell: table.k, labelKind: table.labelKind, columns: table.columns, rows: table.rows, total: table.total, cells: table.cells, maxCells: table.maxCells, overLimit: table.overLimit, more: table.more,
      currency: svc.metrics().currency(),
    };
  };

  svc.produce = async (user, p, asked = languages.forUser(user, settings)) => {
    const table = await svc.table(p);
    const file = R.fileOf(table, { template: p.t, lang: p.t.headerLang === T.OWN_LANG ? asked : p.t.headerLang, currency: svc.metrics().currency() });
    const hash = R.sha256(file.body);
    await db.addStatsRun({
      templateId: p.t.id, templateVersion: p.t.version, unitId: p.unitId, params: { termId: p.termId || null, year: p.year }, rows: table.total, cells: table.cells, sha256: hash, by: user.id, at: svc.nowIso(),
    });
    svc.audit({ action: 'stats_exported', name: `code=${p.t.code} unit=${p.unitId} rows=${table.total}` }, user);
    const u = access.tree().byId.get(p.unitId);
    const tag = [p.t.code, (u && u.code) || 'unit', p.termId || (p.year ? String(p.year) : ''), svc.today()].filter(Boolean).join('-').replace(/[^A-Za-z0-9._-]/g, '_');
    return { ...file, name: `${tag}.${file.ext}`, sha256: hash };
  };

  svc.runs = async (user, query) => {
    svc.requireExporter(user);
    const { limit, offset } = svc.pageOf(query);
    const scope = rights.scope(user);
    const unitIds = scope === null ? undefined : scope;
    const [list, total, templates] = await Promise.all([
      db.listStatsRuns({ unitIds, limit, offset }), db.countStatsRuns({ unitIds }), db.listStatsTemplates({ limit: 200 }),
    ]);
    const codes = new Map(templates.map((t) => [t.id, { code: t.code, name: t.name }]));
    const tree = access.tree();
    return {
      runs: list.map((r) => {
        const u = tree.byId.get(r.unitId);
        const t = codes.get(r.templateId);
        return {
          id: r.id, templateId: r.templateId, code: t ? t.code : '', name: t ? t.name : {}, templateVersion: r.templateVersion, unit: u ? { id: u.id, code: u.code || '', name: u.name || {} } : { id: r.unitId, code: '', name: {} },
          params: r.params, rows: r.rows, cells: r.cells, sha256: r.sha256, at: r.at, mine: r.by === user.id,
        };
      }),
      total, limit, offset,
    };
  };

  svc.session = (user) => ({ export: rights.exportsAny(user), manage: rights.manages(user) });

  return svc;
}

const byCtx = new WeakMap();

function forCtx(ctx) {
  if (!byCtx.has(ctx)) byCtx.set(ctx, createStats({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, ctx }));
  return byCtx.get(ctx);
}

module.exports = { createStats, forCtx, supported, DB_METHODS, FEATURE, SETUP_KEY };
