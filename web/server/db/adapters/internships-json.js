'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const page = (list, limit, offset) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return list.slice(from, from + Math.max(0, Math.min(LIMIT, Math.floor(Number(limit) || 0))));
};
const low = (v) => String(v || '').normalize('NFC').trim().toLowerCase();
const ms = (v) => (v ? Date.parse(v) : NaN);
const clone = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
const HOLDING = new Set(['pending', 'returned', 'approved']);
const SEATED = new Set(['approved', 'done']);
const COMPANY_FIELDS = ['name', 'registrationNo', 'country', 'address', 'website', 'contact', 'status', 'proposedBy', 'idemKey', 'idemHash', 'createdBy', 'updatedBy'];
const PLACEMENT_FIELDS = ['companyId', 'unitId', 'termId', 'kind', 'title', 'description', 'seats', 'fromDate', 'toDate', 'applyFrom', 'applyTo', 'unitIds', 'status', 'idemKey', 'idemHash', 'createdBy'];
const INTERN_FIELDS = ['studentId', 'unitId', 'placementId', 'companyId', 'termId', 'kind', 'fromDate', 'toDate', 'role', 'status', 'caseId', 'supervisorId', 'mentor', 'criteria',
  'linkHash', 'linkExpiresAt', 'linkBy', 'linkAt', 'mentorEval', 'mentorWaived', 'supervisorEval', 'result', 'resultBy', 'resultAt', 'note', 'submittedAt', 'decidedAt', 'supervisorAt',
  'idemKey', 'idemHash'];
const LOG_FIELDS = ['from', 'text', 'hours', 'status', 'submittedAt', 'reviewedBy', 'reviewedAt', 'comment'];

module.exports = function internshipsJson({ data, persist, copy, ConflictError }) {
  data.internCompanies = data.internCompanies || [];
  data.internPlacements = data.internPlacements || [];
  data.internships = data.internships || [];
  data.internLogs = data.internLogs || [];
  const nowIso = () => new Date().toISOString();
  const users = () => new Map((data.users || []).map((u) => [u.id, u]));
  const companies = new Map(data.internCompanies.map((c) => [c.id, c]));
  const placements = new Map(data.internPlacements.map((p) => [p.id, p]));
  const interns = new Map(data.internships.map((i) => [i.id, i]));
  const logKey = (id, week) => `${id}|${week}`;
  const logs = new Map(data.internLogs.map((l) => [logKey(l.internshipId, l.week), l]));

  const fill = (fields, given, cur) => {
    const row = {};
    for (const k of fields) row[k] = given[k] === undefined ? (cur && cur[k] !== undefined ? clone(cur[k]) : null) : clone(given[k]);
    return row;
  };
  const checkVersion = (cur, expectedVersion) => {
    if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
  };
  const idemTaken = (list, row) => Boolean(row.idemKey) && list.some((x) => x.id !== row.id && x.idemKey === row.idemKey);

  const companyMatches = ({ status, country, q, ids, idemKey, registrationNo } = {}) => {
    const statuses = asList(status);
    const only = Array.isArray(ids) ? new Set(ids) : null;
    const needle = low(q);
    const reg = low(registrationNo);
    return (c) => (!statuses || statuses.includes(c.status)) && (!country || c.country === country) && (!only || only.has(c.id)) && (!idemKey || c.idemKey === idemKey)
      && (!reg || low(c.registrationNo) === reg)
      && (!needle || low(c.name && c.name.en).includes(needle) || low(c.name && c.name.th).includes(needle) || low(c.registrationNo).includes(needle)
        || low(c.address && c.address.city).includes(needle));
  };
  const registrationTaken = (row) => Boolean(row.registrationNo) && row.status !== 'proposed'
    && data.internCompanies.some((x) => x.id !== row.id && x.status !== 'proposed' && x.country === row.country && low(x.registrationNo) === low(row.registrationNo));
  const byCompanyName = (a, b) => low(a.name && a.name.en).localeCompare(low(b.name && b.name.en)) || a.id.localeCompare(b.id);

  const placementMatches = ({ unitIds, termId, status, companyId, q, ids, idemKey, applyToBefore } = {}) => {
    const statuses = asList(status);
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    const only = Array.isArray(ids) ? new Set(ids) : null;
    const needle = low(q);
    return (p) => (!units || units.has(p.unitId)) && (!termId || p.termId === termId) && (!statuses || statuses.includes(p.status)) && (!companyId || p.companyId === companyId)
      && (!only || only.has(p.id)) && (!idemKey || p.idemKey === idemKey) && (!applyToBefore || p.applyTo < applyToBefore)
      && (!needle || low(p.title && p.title.en).includes(needle) || low(p.title && p.title.th).includes(needle));
  };
  const byCreated = (a, b) => ms(b.createdAt) - ms(a.createdAt) || b.id.localeCompare(a.id);
  const openFor = ({ unitIds = [], today = '', termId, q } = {}) => {
    const mine = new Set(Array.isArray(unitIds) ? unitIds : []);
    return data.internPlacements.filter(placementMatches({ termId, status: 'open', q }))
      .filter((p) => p.applyFrom <= today && today <= p.applyTo && (!(p.unitIds || []).length || p.unitIds.some((u) => mine.has(u)))
        && (companies.get(p.companyId) || {}).status === 'active')
      .sort((a, b) => a.applyTo.localeCompare(b.applyTo) || a.id.localeCompare(b.id));
  };
  const takenOf = (placementId) => data.internships.filter((i) => i.placementId === placementId && SEATED.has(i.status)).length;

  const internMatches = ({ unitIds, studentId, exceptStudentId, supervisorId, placementId, companyId, termId, status, result, noSupervisor, q, ids, idemKey, decidedSince, supervisorSince, resultSince,
    mentorSince } = {}, people = null) => {
    const statuses = asList(status);
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    const only = Array.isArray(ids) ? new Set(ids) : null;
    const needle = low(q);
    const results = asList(result);
    return (i) => {
      if (units && !units.has(i.unitId)) return false;
      if (studentId && i.studentId !== studentId) return false;
      if (exceptStudentId && i.studentId === exceptStudentId) return false;
      if (supervisorId && i.supervisorId !== supervisorId) return false;
      if (placementId && i.placementId !== placementId) return false;
      if (companyId && i.companyId !== companyId) return false;
      if (termId && i.termId !== termId) return false;
      if (statuses && !statuses.includes(i.status)) return false;
      if (results && !results.includes(i.result === null ? 'none' : i.result)) return false;
      if (noSupervisor === true && i.supervisorId) return false;
      if (only && !only.has(i.id)) return false;
      if (idemKey && i.idemKey !== idemKey) return false;
      if (decidedSince && !(i.decidedAt && ms(i.decidedAt) >= ms(decidedSince))) return false;
      if (supervisorSince && !(i.supervisorAt && ms(i.supervisorAt) >= ms(supervisorSince))) return false;
      if (resultSince && !(i.resultAt && ms(i.resultAt) >= ms(resultSince))) return false;
      if (mentorSince && !(i.mentorEval && ms(i.mentorEval.at) >= ms(mentorSince))) return false;
      if (needle) {
        const u = people ? people.get(i.studentId) : null;
        if (!(low(i.role).includes(needle) || (u && (low(u.name).includes(needle) || low(u.studentId).includes(needle))))) return false;
      }
      return true;
    };
  };

  const logMatches = ({ internshipId, internshipIds, status, reviewedSince } = {}) => {
    const statuses = asList(status);
    const only = Array.isArray(internshipIds) ? new Set(internshipIds) : null;
    return (l) => (!internshipId || l.internshipId === internshipId) && (!only || only.has(l.internshipId)) && (!statuses || statuses.includes(l.status))
      && (!reviewedSince || (l.reviewedAt && ms(l.reviewedAt) >= ms(reviewedSince)));
  };
  const byWeek = (a, b) => a.internshipId.localeCompare(b.internshipId) || a.week - b.week;

  return {
    async getInternCompany(id) {
      const c = companies.get(id);
      return c ? copy(c) : null;
    },

    async listInternCompanies({ limit = 200, offset = 0, ...filter } = {}) {
      return page(data.internCompanies.filter(companyMatches(filter)).sort(byCompanyName), limit, offset).map(copy);
    },

    async countInternCompanies(filter = {}) {
      return data.internCompanies.filter(companyMatches(filter)).length;
    },

    async saveInternCompany(c, { expectedVersion = 0 } = {}) {
      const cur = c.id ? companies.get(c.id) || null : null;
      checkVersion(cur, expectedVersion);
      const at = nowIso();
      const row = { id: cur ? cur.id : c.id || `ico_${crypto.randomUUID()}`, ...fill(COMPANY_FIELDS, c, cur) };
      row.registrationNo = row.registrationNo || '';
      row.proposedBy = row.proposedBy || null;
      row.status = row.status || 'active';
      row.version = (cur ? cur.version : 0) + 1;
      row.createdAt = cur ? cur.createdAt : at;
      row.updatedAt = at;
      if (idemTaken(data.internCompanies, row)) throw new ConflictError('idem');
      if (registrationTaken(row)) throw new ConflictError('registration');
      if (cur) Object.keys(cur).forEach((k) => delete cur[k]);
      const target = cur || {};
      Object.assign(target, row);
      if (!cur) {
        data.internCompanies.push(target);
        companies.set(target.id, target);
      }
      await persist();
      return copy(target);
    },

    async getInternPlacement(id) {
      const p = placements.get(id);
      return p ? { ...copy(p), taken: takenOf(p.id) } : null;
    },

    async listInternPlacements({ limit = 200, offset = 0, ...filter } = {}) {
      return page(data.internPlacements.filter(placementMatches(filter)).sort(byCreated), limit, offset).map((p) => ({ ...copy(p), taken: takenOf(p.id) }));
    },

    async countInternPlacements(filter = {}) {
      return data.internPlacements.filter(placementMatches(filter)).length;
    },

    async saveInternPlacement(p, { expectedVersion = 0 } = {}) {
      const cur = p.id ? placements.get(p.id) || null : null;
      checkVersion(cur, expectedVersion);
      const at = nowIso();
      const row = { id: cur ? cur.id : p.id || `ipl_${crypto.randomUUID()}`, ...fill(PLACEMENT_FIELDS, p, cur) };
      row.unitIds = Array.isArray(row.unitIds) ? row.unitIds : [];
      if (cur && Number(row.seats) < takenOf(cur.id)) throw new ConflictError('seats_taken');
      row.version = (cur ? cur.version : 0) + 1;
      row.createdAt = cur ? cur.createdAt : at;
      row.updatedAt = at;
      if (idemTaken(data.internPlacements, row)) throw new ConflictError('idem');
      if (cur) Object.keys(cur).forEach((k) => delete cur[k]);
      const target = cur || {};
      Object.assign(target, row);
      if (!cur) {
        data.internPlacements.push(target);
        placements.set(target.id, target);
      }
      await persist();
      return { ...copy(target), taken: takenOf(target.id) };
    },

    async placementsFor({ limit = 50, offset = 0, ...filter } = {}) {
      return page(openFor(filter), limit, offset).map((p) => ({ ...copy(p), taken: takenOf(p.id) }));
    },

    async countPlacementsFor(filter = {}) {
      return openFor(filter).length;
    },

    async getInternship(id) {
      const i = interns.get(id);
      return i ? copy(i) : null;
    },

    async getInternshipByLink(hash) {
      if (typeof hash !== 'string' || !hash) return null;
      const i = data.internships.find((x) => x.linkHash === hash);
      return i ? copy(i) : null;
    },

    async listInternships({ limit = 200, offset = 0, ...filter } = {}) {
      const people = filter.q ? users() : null;
      return page(data.internships.filter(internMatches(filter, people)).sort(byCreated), limit, offset).map(copy);
    },

    async countInternships(filter = {}) {
      const people = filter.q ? users() : null;
      return data.internships.filter(internMatches(filter, people)).length;
    },

    async saveInternship(i, { expectedVersion = 0 } = {}) {
      const cur = i.id ? interns.get(i.id) || null : null;
      checkVersion(cur, expectedVersion);
      const at = nowIso();
      const row = { id: cur ? cur.id : i.id || `int_${crypto.randomUUID()}`, ...fill(INTERN_FIELDS, i, cur) };
      row.status = row.status || 'draft';
      row.mentor = row.mentor && typeof row.mentor === 'object' ? row.mentor : { name: '', title: '', email: '', phone: '' };
      row.criteria = Array.isArray(row.criteria) ? row.criteria : [];
      row.role = row.role || '';
      row.note = row.note || '';
      row.version = (cur ? cur.version : 0) + 1;
      row.createdAt = cur ? cur.createdAt : at;
      row.updatedAt = at;
      if (HOLDING.has(row.status) && data.internships.some((x) => x.id !== row.id && x.studentId === row.studentId && x.termId === row.termId && HOLDING.has(x.status))) {
        throw new ConflictError('already_placed');
      }
      if (row.linkHash && data.internships.some((x) => x.id !== row.id && x.linkHash === row.linkHash)) throw new ConflictError('link');
      if (idemTaken(data.internships, row)) throw new ConflictError('idem');
      if (cur) Object.keys(cur).forEach((k) => delete cur[k]);
      const target = cur || {};
      Object.assign(target, row);
      if (!cur) {
        data.internships.push(target);
        interns.set(target.id, target);
      }
      await persist();
      return copy(target);
    },

    async approveInternship({ id, expectedVersion, at = nowIso(), criteria = [] }) {
      const cur = interns.get(id);
      if (!cur) throw new ConflictError('version');
      if (cur.status === 'approved') return { internship: copy(cur), existing: true };
      if (cur.status !== 'pending' || cur.version !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      if (cur.placementId) {
        const p = placements.get(cur.placementId);
        if (!p) throw new ConflictError('version');
        if (takenOf(p.id) >= p.seats) throw new ConflictError('seats_full');
      }
      const c = companies.get(cur.companyId);
      if (c && c.status === 'inactive') throw new ConflictError('company_inactive');
      if (c && c.status === 'proposed' && registrationTaken({ ...c, status: 'active' })) throw new ConflictError('registration');
      cur.status = 'approved';
      cur.criteria = clone(criteria);
      cur.decidedAt = at;
      cur.version += 1;
      cur.updatedAt = at;
      if (c && c.status === 'proposed') {
        c.status = 'active';
        c.version += 1;
        c.updatedAt = at;
      }
      await persist();
      return { internship: copy(cur), existing: false };
    },

    async submitMentorEvaluation({ hash, at = nowIso(), evaluation }) {
      const cur = typeof hash === 'string' && hash ? data.internships.find((x) => x.linkHash === hash) : null;
      if (!cur || !cur.linkExpiresAt || ms(cur.linkExpiresAt) <= ms(at) || cur.mentorEval || cur.status !== 'approved') throw new ConflictError('link_used');
      cur.mentorEval = clone(evaluation);
      cur.linkHash = null;
      cur.linkExpiresAt = null;
      cur.version += 1;
      cur.updatedAt = at;
      await persist();
      return copy(cur);
    },

    async getInternLog(id, week) {
      const l = logs.get(logKey(id, Number(week)));
      return l ? copy(l) : null;
    },

    async listInternLogs({ limit = 200, offset = 0, ...filter } = {}) {
      return page(data.internLogs.filter(logMatches(filter)).sort(byWeek), limit, offset).map(copy);
    },

    async countInternLogs(filter = {}) {
      return data.internLogs.filter(logMatches(filter)).length;
    },

    async saveInternLog(l, { expectedVersion = 0 } = {}) {
      const key = logKey(l.internshipId, Number(l.week));
      const cur = logs.get(key) || null;
      checkVersion(cur, expectedVersion);
      const row = { internshipId: l.internshipId, week: Number(l.week), ...fill(LOG_FIELDS, l, cur) };
      row.text = row.text || '';
      row.comment = row.comment || '';
      row.hours = Number(row.hours) || 0;
      row.status = row.status || 'draft';
      row.version = (cur ? cur.version : 0) + 1;
      if (cur) Object.assign(cur, row);
      else {
        data.internLogs.push(row);
        logs.set(key, row);
      }
      await persist();
      return copy(cur || row);
    },

    async logCounts({ internshipIds = [] } = {}) {
      const ids = new Set(internshipIds);
      const out = new Map();
      for (const l of data.internLogs) {
        if (!ids.has(l.internshipId)) continue;
        const x = out.get(l.internshipId) || { internshipId: l.internshipId, submitted: 0, reviewed: 0, hours: 0 };
        if (l.status === 'submitted') x.submitted += 1;
        if (l.status === 'reviewed') x.reviewed += 1;
        if (l.status !== 'draft') x.hours += Number(l.hours) || 0;
        out.set(l.internshipId, x);
      }
      return [...out.values()].sort((a, b) => a.internshipId.localeCompare(b.internshipId));
    },

    async internshipCounts({ unitIds, termId } = {}) {
      const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
      const out = new Map();
      for (const i of data.internships) {
        if ((units && !units.has(i.unitId)) || (termId && i.termId !== termId) || i.status === 'draft') continue;
        const k = `${i.unitId}|${i.status}|${i.result || ''}`;
        const x = out.get(k) || { unitId: i.unitId, status: i.status, result: i.result || null, count: 0 };
        x.count += 1;
        out.set(k, x);
      }
      return [...out.values()].sort((a, b) => a.unitId.localeCompare(b.unitId) || a.status.localeCompare(b.status) || String(a.result || '').localeCompare(String(b.result || '')));
    },
  };
};
