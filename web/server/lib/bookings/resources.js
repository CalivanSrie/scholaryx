'use strict';

const R = require('./rules');

const FIELDS = ['unitId', 'kind', 'code', 'name', 'description', 'campusId', 'building', 'room', 'timetableRoom', 'capacity', 'audience', 'unitOnly', 'requiresApproval', 'managerIds', 'rules', 'active'];
const int = (v) => (typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,6}$/.test(v.trim()) ? Number(v) : NaN);

module.exports = function resources(svc) {
  const { db, access } = svc;

  function readRules(given, base, kind, fields) {
    const g = given && typeof given === 'object' && !Array.isArray(given) ? given : {};
    const out = { ...R.RULE_DEFAULTS, ...(base || {}) };
    for (const k of Object.keys(g)) if (!(k in R.RULE_DEFAULTS)) fields[`rules.${k}`] = 'unknown';
    if (g.days !== undefined) {
      const days = Array.isArray(g.days) ? [...new Set(g.days.map(int))].sort((a, b) => a - b) : [];
      if (!days.length || days.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) fields['rules.days'] = 'invalid';
      else out.days = days;
    }
    for (const k of ['opensAt', 'closesAt']) {
      if (g[k] === undefined) continue;
      if (!R.onGrid(g[k])) fields[`rules.${k}`] = 'off_grid';
      else out[k] = g[k];
    }
    if (R.minutes(out.opensAt) >= R.minutes(out.closesAt)) fields['rules.closesAt'] = 'before_open';
    const range = (k, min, max, step = 1) => {
      if (g[k] === undefined) return;
      const v = int(g[k]);
      if (!Number.isInteger(v) || v < min || v > max || v % step !== 0) fields[`rules.${k}`] = 'invalid';
      else out[k] = v;
    };
    range('minMinutes', R.STEP, 720, R.STEP);
    range('maxMinutes', R.STEP, 720, R.STEP);
    if (kind === 'equipment') range('maxDays', 1, svc.config().maxLoanDays);
    range('leadDays', 0, 365);
    range('noticeHours', 0, 168);
    if (out.maxMinutes < out.minMinutes) fields['rules.maxMinutes'] = 'below_min';
    if (kind === 'equipment' && out.maxDays > svc.config().maxLoanDays) fields['rules.maxDays'] = 'invalid';
    return out;
  }

  async function readResource(body, cur, user) {
    const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const fields = {};
    for (const k of Object.keys(given)) if (!FIELDS.includes(k) && k !== 'version') fields[k] = 'unknown';
    const pick = (k, fallback) => (given[k] === undefined ? (cur ? cur[k] : fallback) : given[k]);
    const tree = access.tree();
    const kind = pick('kind', '');
    if (!R.KINDS.includes(kind)) fields.kind = 'invalid';
    if (cur && given.kind !== undefined && given.kind !== cur.kind) fields.kind = 'fixed';
    const unitId = pick('unitId', '');
    if (typeof unitId !== 'string' || !tree.byId.has(unitId)) fields.unitId = 'invalid';
    if (cur && given.unitId !== undefined && given.unitId !== cur.unitId) fields.unitId = 'fixed';
    const code = typeof pick('code', '') === 'string' ? pick('code', '').trim() : '';
    if (!R.CODE.test(code)) fields.code = code ? 'invalid' : 'required';
    const nameIn = pick('name', {}) || {};
    const name = { en: svc.text(nameIn.en, 120), th: svc.text(nameIn.th, 120) };
    if (!name.en) fields['name.en'] = 'required';
    const descIn = pick('description', {}) || {};
    const description = { en: svc.longText(descIn.en, 1000), th: svc.longText(descIn.th, 1000) };
    let campusId = pick('campusId', null) || null;
    if (campusId !== null && !(typeof campusId === 'string' && tree.byId.has(campusId) && tree.byId.get(campusId).kind === 'campus')) fields.campusId = 'invalid';
    if (fields.campusId) campusId = null;
    const building = svc.text(pick('building', ''), 40);
    const room = svc.text(pick('room', ''), 40);
    const timetableRoom = kind === 'room' && pick('timetableRoom', false) === true;
    if (timetableRoom && !room) fields.room = 'required';
    let capacity = pick('capacity', null);
    if (kind !== 'room' || capacity === null || capacity === '' || capacity === undefined) capacity = null;
    else {
      capacity = int(capacity);
      if (!Number.isInteger(capacity) || capacity < 1 || capacity > 2000) fields.capacity = 'invalid';
    }
    const audience = pick('audience', 'all');
    if (!R.AUDIENCES.includes(audience)) fields.audience = 'invalid';
    const unitOnly = pick('unitOnly', false) === true;
    const requiresApproval = pick('requiresApproval', false) === true;
    const rawManagers = pick('managerIds', []);
    const managerIds = Array.isArray(rawManagers) ? [...new Set(rawManagers.filter((x) => typeof x === 'string' && x.length <= 80))] : [];
    if (!Array.isArray(rawManagers) || managerIds.length > 20 || (requiresApproval && !managerIds.length)) fields.managerIds = requiresApproval && !managerIds.length ? 'required' : 'invalid';
    const rules = readRules(given.rules, cur ? cur.rules : null, kind, fields);
    const active = pick('active', true) !== false;
    if (Object.keys(fields).length) throw svc.invalid(fields);
    for (const id of managerIds) {
      const u = await db.findUserById(id);
      if (!u || !svc.rights.managesUnit(u, unitId)) throw svc.fail(400, 'manager_not_allowed');
    }
    return { unitId, kind, code, name, description, campusId, building, room, timetableRoom, capacity, audience, unitOnly, requiresApproval, managerIds, rules, active, editorBy: user.id };
  }

  svc.resourceOf = async (id) => (typeof id === 'string' && R.RESOURCE_ID.test(id) ? db.getBookingResource(id) : null);
  svc.pubResource = (r) => ({
    id: r.id, unitId: r.unitId, kind: r.kind, code: r.code, name: r.name, description: r.description, campusId: r.campusId, building: r.building, room: r.room,
    capacity: r.capacity, requiresApproval: r.requiresApproval, rules: r.rules, active: r.active,
  });
  svc.officeResource = (r) => ({ ...svc.pubResource(r), timetableRoom: r.timetableRoom, audience: r.audience, unitOnly: r.unitOnly, managerIds: r.managerIds, version: r.version, updatedAt: r.updatedAt });

  svc.resources = async (user, query) => {
    if (!svc.rights.active(user)) return { items: [], total: 0 };
    const { limit, offset } = svc.pageOf(query);
    const kind = svc.get(query, 'kind');
    const campusId = svc.get(query, 'campusId');
    const filter = {
      bookable: svc.rights.bookable(user), ...(R.KINDS.includes(kind) ? { kind } : {}), ...(campusId && svc.idOf(campusId) ? { campusId } : {}), q: svc.text(svc.get(query, 'q'), 60),
    };
    const [list, total] = await Promise.all([db.listBookingResources({ ...filter, limit, offset }), db.countBookingResources(filter)]);
    return {
      items: list.map((r) => ({ id: r.id, kind: r.kind, code: r.code, name: r.name, campusId: r.campusId, building: r.building, room: r.room, capacity: r.capacity, requiresApproval: r.requiresApproval })),
      total,
    };
  };

  svc.campuses = () => access.tree().list.filter((u) => u.kind === 'campus' && u.active !== false).map((u) => ({ id: u.id, name: u.name }));

  svc.officeResources = async (user, query) => {
    if (!svc.rights.managesAny(user)) throw svc.fail(403, 'forbidden');
    const unitIds = svc.unitScope(user, ['bookings.manage'], svc.get(query, 'unitId'));
    const { limit, offset } = svc.pageOf(query);
    const kind = svc.get(query, 'kind');
    const active = svc.get(query, 'active');
    const filter = {
      ...(unitIds ? { unitIds } : {}), ...(R.KINDS.includes(kind) ? { kind } : {}), ...(active === 'true' || active === 'false' ? { active: active === 'true' } : {}), q: svc.text(svc.get(query, 'q'), 60),
    };
    const [list, total] = await Promise.all([db.listBookingResources({ ...filter, limit, offset }), db.countBookingResources(filter)]);
    const names = await svc.namesOf(list.flatMap((r) => r.managerIds || []));
    return {
      items: list.map((r) => ({ ...svc.officeResource(r), managers: (r.managerIds || []).map((id) => ({ id, name: (names.get(id) || {}).name || '' })) })),
      total, units: svc.officeUnits(user), campuses: svc.campuses(), root: svc.rights.managesRoot(user), maxLoanDays: svc.config().maxLoanDays,
    };
  };

  svc.officeUnits = (user) => {
    const scope = svc.scopeOf(user, ['bookings.manage']);
    const tree = access.tree();
    return tree.list.filter((u) => u.active !== false && (scope === null || scope.includes(u.id))).slice(0, 500).map((u) => ({ id: u.id, name: u.name, kind: u.kind }));
  };

  const saved = (r, user) => {
    svc.forgetBookable();
    svc.audit({ action: 'booking_resource_saved', name: `${r.id} ${r.code}` }, user);
    return { resource: svc.officeResource(r) };
  };
  const writeResource = async (r, expectedVersion) => {
    try {
      return await db.saveBookingResource(r, { expectedVersion });
    } catch (err) {
      if (svc.conflict(err) && err.field === 'code') throw svc.fail(409, 'code_taken');
      if (svc.conflict(err)) throw svc.fail(409, 'resource_changed');
      throw err;
    }
  };

  svc.createResource = async (user, body) => {
    if (!svc.rights.managesAny(user)) throw svc.fail(403, 'forbidden');
    const unitId = body && typeof body.unitId === 'string' ? body.unitId : '';
    if (unitId && access.tree().byId.has(unitId) && !svc.rights.managesUnit(user, unitId)) throw svc.fail(404, 'not_found');
    const { editorBy, ...r } = await readResource(body, null, user);
    if (!svc.rights.managesUnit(user, r.unitId)) throw svc.fail(404, 'not_found');
    return saved(await writeResource({ ...r, editors: [editorBy], createdBy: user.id }, 0), user);
  };

  svc.updateResource = async (user, id, body) => {
    const cur = await svc.resourceOf(id);
    if (!cur || !svc.rights.manages(user, cur)) throw svc.fail(404, 'not_found');
    const version = body && Number.isInteger(body.version) ? body.version : -1;
    if (version !== cur.version) throw svc.fail(409, 'resource_changed');
    const { editorBy, ...r } = await readResource(body, cur, user);
    return saved(await writeResource({ ...cur, ...r, editors: [...new Set([...(cur.editors || []), editorBy])] }, cur.version), user);
  };

  svc.managers = async (user, query) => {
    const unitId = svc.get(query, 'unitId');
    if (!unitId || !access.tree().byId.has(unitId) || !svc.rights.managesUnit(user, unitId)) throw svc.fail(404, 'not_found');
    const q = svc.text(svc.get(query, 'q'), 60);
    const roleIds = access.roles().filter((r) => (r.permissions || []).includes('bookings.manage')).map((r) => r.id);
    const out = new Map();
    for (const roleId of roleIds) {
      for (const u of await db.listUsers({ roleId, q, active: true, limit: 200 })) {
        if (!out.has(u.id) && svc.rights.managesUnit(u, unitId)) out.set(u.id, { id: u.id, name: u.name || '' });
        if (out.size >= 20) break;
      }
      if (out.size >= 20) break;
    }
    return { items: [...out.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 20) };
  };
};
