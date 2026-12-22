'use strict';

const R = require('./rules');

const NEXT = { draft: ['draft', 'open'], open: ['open', 'closed'], closed: ['closed'] };

module.exports = function placements(svc) {
  const { db, access } = svc;

  svc.placementOf = async (id) => (typeof id === 'string' && R.PLACEMENT_ID.test(id) ? db.getInternPlacement(id) : null);
  svc.pubPlacement = (p, c = null) => (p ? {
    id: p.id, companyId: p.companyId, company: svc.companyRef(c), unitId: p.unitId, termId: p.termId, kind: p.kind, title: p.title, description: p.description, seats: p.seats,
    taken: p.taken || 0, fromDate: p.fromDate, toDate: p.toDate, applyFrom: p.applyFrom, applyTo: p.applyTo, unitIds: p.unitIds || [], status: p.status, version: p.version,
    createdAt: p.createdAt, updatedAt: p.updatedAt,
  } : null);
  svc.eligibleFor = (user, p) => {
    const mine = svc.rights.homeUnits(user);
    return !(p.unitIds || []).length || p.unitIds.some((u) => mine.includes(u));
  };
  svc.applyOpen = (p) => Boolean(p) && p.status === 'open' && p.applyFrom <= svc.today() && svc.today() <= p.applyTo;

  svc.studentPlacements = async (user, query) => {
    if (!svc.rights.student(user)) throw svc.fail(404, 'not_found');
    const { limit, offset } = svc.pageOf(query);
    const termId = svc.termOf(query);
    const filter = { unitIds: svc.rights.homeUnits(user), today: svc.today(), q: svc.text(svc.get(query, 'q'), 60), ...(termId ? { termId } : {}) };
    const [list, total] = await Promise.all([db.placementsFor({ ...filter, limit, offset }), db.countPlacementsFor(filter)]);
    const cs = await svc.companiesOf(list.map((p) => p.companyId));
    return {
      items: list.map((p) => {
        const c = cs.get(p.companyId);
        return {
          id: p.id, company: c ? { name: c.name, city: (c.address && c.address.city) || '', country: c.country, website: c.website || null } : null, title: p.title, description: p.description,
          kind: p.kind, termId: p.termId, seats: p.seats, taken: p.taken || 0, fromDate: p.fromDate, toDate: p.toDate, applyTo: p.applyTo,
        };
      }),
      total,
    };
  };

  svc.officePlacements = async (user, query) => {
    if (!svc.rights.managesAny(user)) throw svc.fail(403, 'forbidden');
    const { limit, offset } = svc.pageOf(query);
    const unitIds = svc.unitScope(user, ['internships.manage'], svc.get(query, 'unitId'));
    const termId = svc.termOf(query);
    const status = svc.get(query, 'status');
    const companyId = svc.get(query, 'companyId');
    const filter = {
      ...(unitIds ? { unitIds } : {}), ...(termId ? { termId } : {}), ...(R.PLACEMENT_STATUSES.includes(status) ? { status } : {}),
      ...(companyId ? { companyId: R.COMPANY_ID.test(companyId) ? companyId : 'none' } : {}), q: svc.text(svc.get(query, 'q'), 60),
    };
    const [list, total] = await Promise.all([db.listInternPlacements({ ...filter, limit, offset }), db.countInternPlacements(filter)]);
    const cs = await svc.companiesOf(list.map((p) => p.companyId));
    const scope = svc.scopeOf(user, ['internships.manage']);
    const units = access.tree().list.filter((u) => u.active !== false && (scope === null || scope.includes(u.id))).slice(0, 500).map((u) => ({ id: u.id, name: u.name, kind: u.kind }));
    return { items: list.map((p) => svc.pubPlacement(p, cs.get(p.companyId))), total, units };
  };

  async function readPlacement(user, given, cur) {
    const fields = {};
    const locked = Boolean(cur) && cur.status !== 'draft';
    const pick = (k) => (given[k] === undefined && cur ? cur[k] : given[k]);
    const unitId = locked ? cur.unitId : pick('unitId');
    if (typeof unitId !== 'string' || !access.tree().byId.has(unitId)) fields.unitId = 'invalid';
    else if (!svc.rights.managesUnit(user, unitId)) throw svc.fail(404, 'not_found');
    const companyId = locked ? cur.companyId : pick('companyId');
    const company = await svc.companyOf(companyId);
    if (!company || (company.status !== 'active' && !(cur && cur.companyId === company.id))) fields.companyId = 'invalid';
    const opening = given.status === 'open' && (!cur || cur.status !== 'open');
    if (company && opening && company.status !== 'active') fields.companyId = 'inactive';
    const termId = locked ? cur.termId : pick('termId');
    if (typeof termId !== 'string' || !(await svc.termById(termId))) fields.termId = 'invalid';
    const kind = locked ? cur.kind : pick('kind');
    if (!R.KINDS.includes(kind)) fields.kind = 'invalid';
    const title = svc.bilingual(pick('title'), 160, fields, 'title');
    const d = pick('description') && typeof pick('description') === 'object' ? pick('description') : {};
    const description = { en: svc.longText(d.en, 4000), th: svc.longText(d.th, 4000) || svc.longText(d.en, 4000) };
    const seats = pick('seats');
    if (!Number.isInteger(seats) || seats < 1 || seats > 500) fields.seats = 'invalid';
    const dates = {};
    for (const k of ['fromDate', 'toDate', 'applyFrom', 'applyTo']) {
      dates[k] = locked && (k === 'fromDate' || k === 'toDate') ? cur[k] : pick(k);
      if (!R.validDate(dates[k])) fields[k] = 'invalid';
    }
    if (!fields.toDate && !fields.fromDate) {
      if (dates.toDate < dates.fromDate) fields.toDate = 'before_start';
      else if (R.tooLong(dates.fromDate, dates.toDate)) fields.toDate = 'too_long';
    }
    if (!fields.applyFrom && !fields.applyTo && dates.applyTo < dates.applyFrom) fields.applyTo = 'before_start';
    const units = pick('unitIds') === undefined || pick('unitIds') === null ? [] : pick('unitIds');
    if (!Array.isArray(units) || units.length > 50 || units.some((u) => typeof u !== 'string' || !access.tree().byId.has(u))) fields.unitIds = 'invalid';
    const status = given.status === undefined ? (cur ? cur.status : 'draft') : given.status;
    if (!R.PLACEMENT_STATUSES.includes(status) || !(cur ? NEXT[cur.status] : ['draft', 'open']).includes(status)) fields.status = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return { unitId, companyId, termId, kind, title, description, seats, ...dates, unitIds: [...new Set(units)], status };
  }

  const savePlacement = async (row, expectedVersion) => {
    try {
      return await db.saveInternPlacement(row, { expectedVersion });
    } catch (err) {
      if (svc.conflict(err) && err.field === 'idem') throw svc.fail(409, 'idempotency_mismatch');
      if (svc.conflict(err) && err.field === 'seats_taken') throw svc.invalid({ seats: 'below_taken' });
      if (svc.conflict(err)) throw svc.fail(409, 'placement_changed');
      throw err;
    }
  };

  svc.createPlacement = async (user, body) => {
    if (!svc.rights.managesAny(user)) throw svc.fail(403, 'forbidden');
    const given = svc.bodyOf(body);
    const idem = svc.idemOf(given);
    const [hit] = await db.listInternPlacements({ idemKey: idem.key, limit: 1 });
    if (svc.idemHit(hit, idem.hash, user.id, (p) => p.createdBy)) {
      if (!svc.rights.managesPlacement(user, hit)) throw svc.fail(409, 'idempotency_mismatch');
      return { placement: svc.pubPlacement(hit, await db.getInternCompany(hit.companyId)) };
    }
    const x = await readPlacement(user, given, null);
    let saved;
    try {
      saved = await savePlacement({ ...x, idemKey: idem.key, idemHash: idem.hash, createdBy: user.id }, 0);
    } catch (err) {
      if (err && err.code === 'idempotency_mismatch') {
        const [first] = await db.listInternPlacements({ idemKey: idem.key, limit: 1 });
        if (svc.idemHit(first, idem.hash, user.id, (p) => p.createdBy) && svc.rights.managesPlacement(user, first)) {
          return { placement: svc.pubPlacement(first, await db.getInternCompany(first.companyId)) };
        }
      }
      throw err;
    }
    svc.audit({ action: 'intern_placement_saved', name: saved.id }, user);
    svc.forget();
    return { placement: svc.pubPlacement(saved, await db.getInternCompany(saved.companyId)) };
  };

  svc.updatePlacement = async (user, id, body) => {
    const cur = await svc.placementOf(id);
    if (!cur || !svc.rights.managesPlacement(user, cur)) throw svc.fail(404, 'not_found');
    const given = svc.bodyOf(body);
    if (svc.versionOf(given) !== cur.version) throw svc.fail(409, 'placement_changed');
    const x = await readPlacement(user, given, cur);
    if (x.seats < (cur.taken || 0)) throw svc.invalid({ seats: 'below_taken' });
    if (x.seats < cur.seats && (await db.countInternships({ placementId: cur.id, status: 'pending' })) > 0) throw svc.invalid({ seats: 'pending_applications' });
    const saved = await savePlacement({ ...cur, ...x }, cur.version);
    svc.audit({ action: 'intern_placement_saved', name: saved.id }, user);
    svc.forget();
    return { placement: svc.pubPlacement(saved, await db.getInternCompany(saved.companyId)) };
  };

  svc.closeDue = async () => {
    let closed = 0;
    const due = await db.listInternPlacements({ status: 'open', applyToBefore: svc.today(), limit: 500 });
    for (const p of due) {
      try {
        await db.saveInternPlacement({ ...p, status: 'closed' }, { expectedVersion: p.version });
        closed += 1;
      } catch (err) {
        if (!svc.conflict(err)) throw err;
      }
    }
    if (closed) svc.forget();
    return { closed };
  };
};
