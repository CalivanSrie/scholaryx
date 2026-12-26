'use strict';

const crypto = require('node:crypto');
const { newestWrittenFirst } = require('../ordering');

const LIMIT = 5000;
const COUNTED = ['enrolled', 'audit'];
const REQUEST_FIELDS = ['userId', 'termId', 'items', 'exceptions', 'status', 'caseId', 'digest', 'source', 'createdBy', 'unitId', 'expiresAt'];
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const lim = (n, d = 50) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n === undefined ? d : n) || 0)));
const off = (n) => Math.max(0, Math.floor(Number(n) || 0));
const newId = (prefix) => `${prefix}${crypto.randomUUID()}`;

module.exports = function registrationJson({ data, persist, copy, ConflictError }) {
  data.regRequests = data.regRequests || [];
  data.seatHolds = data.seatHolds || [];
  data.enrolmentHistory = data.enrolmentHistory || [];
  data.sectionLinks = data.sectionLinks || [];
  const A = () => data.academics || { sections: [], enrollments: [] };
  const nowIso = () => new Date().toISOString();
  const sectionOf = (id) => (A().sections || []).find((s) => s.id === id) || null;
  const enrolmentOf = (sectionId, userId) => (A().enrollments || []).find((e) => e.sectionId === sectionId && e.userId === userId) || null;

  function requestMatches({ userId, termId, status, caseId, source, unitIds, q } = {}) {
    const statuses = asList(status);
    const sources = asList(source);
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    const users = new Map((data.users || []).map((u) => [u.id, u]));
    const text = typeof q === 'string' && q.trim() ? q.trim().toLowerCase() : '';
    return (r) => {
      if (userId && r.userId !== userId) return false;
      if (termId && r.termId !== termId) return false;
      if (statuses && !statuses.includes(r.status)) return false;
      if (caseId && r.caseId !== caseId) return false;
      if (sources && !sources.includes(r.source)) return false;
      const u = users.get(r.userId);
      if (units) {
        const place = r.source === 'import' ? r.unitId || null : (u && u.orgUnitId) || null;
        if (!units.has(place)) return false;
      }
      if (text && !(u && (String(u.studentId || '').toLowerCase().includes(text) || String(u.name || '').toLowerCase().includes(text)))) return false;
      return true;
    };
  }

  const ordered = (list) => list.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || String(b.id).localeCompare(String(a.id)));

  function heldBy(sectionId, exceptRequestId = null, exceptUserId = null) {
    return data.seatHolds.filter((h) => h.sectionId === sectionId && h.requestId !== exceptRequestId && h.userId !== exceptUserId).length;
  }

  function counted(sectionId, exceptUserId = null) {
    return (A().enrollments || []).filter((e) => e.sectionId === sectionId && COUNTED.includes(e.status) && e.userId !== exceptUserId).length;
  }

  function historyRow(r) {
    return {
      id: r.id || newId('eh_'), userId: String(r.userId), termId: String(r.termId || ''), sectionId: String(r.sectionId || ''), courseCode: String(r.courseCode || ''),
      credits: Number(r.credits) || 0, action: String(r.action), fromStatus: r.fromStatus || null, toStatus: r.toStatus || null, batchId: r.batchId || null,
      source: String(r.source || ''), at: r.at || nowIso(), by: String(r.by || 'system'),
    };
  }

  function setEnrolment(section, userId, status, at, by) {
    const list = A().enrollments;
    const stored = { sectionId: section.id, userId, termId: section.termId, status, source: 'registration', at, by: by || '' };
    const i = list.findIndex((e) => e.sectionId === section.id && e.userId === userId);
    if (i >= 0) list[i] = stored;
    else list.push(stored);
  }

  return {
    async getRegRequest(id) {
      const r = data.regRequests.find((x) => x.id === id);
      return r ? copy(r) : null;
    },

    async listRegRequests(filter = {}) {
      return ordered(data.regRequests.filter(requestMatches(filter))).slice(off(filter.offset), off(filter.offset) + lim(filter.limit)).map(copy);
    },

    async countRegRequests(filter = {}) {
      return data.regRequests.filter(requestMatches(filter)).length;
    },

    async regRequestCounts(filter = {}) {
      const out = {};
      for (const r of data.regRequests.filter(requestMatches({ ...filter, status: undefined }))) out[r.status] = (out[r.status] || 0) + 1;
      return out;
    },

    async saveRegRequest(r, { expectedVersion = 0 } = {}) {
      const i = data.regRequests.findIndex((x) => x.id === r.id);
      const otherDraft = r.status === 'draft' && data.regRequests.some((x) => x.id !== r.id && x.status === 'draft' && x.userId === r.userId && x.termId === r.termId);
      const now = nowIso();
      const row = { id: r.id };
      for (const k of REQUEST_FIELDS) row[k] = r[k] === undefined ? null : copy(r[k]);
      row.items = Array.isArray(row.items) ? row.items : [];
      row.exceptions = Array.isArray(row.exceptions) ? row.exceptions : [];
      if (!expectedVersion) {
        if (i >= 0) throw new ConflictError('id');
        if (otherDraft) throw new ConflictError('draft');
        Object.assign(row, { version: 1, createdAt: now, updatedAt: now });
        data.regRequests.push(row);
      } else {
        if (i < 0 || data.regRequests[i].version !== expectedVersion) throw new ConflictError('version');
        if (otherDraft) throw new ConflictError('draft');
        Object.assign(row, { version: expectedVersion + 1, createdAt: data.regRequests[i].createdAt, updatedAt: now });
        data.regRequests[i] = row;
      }
      await persist();
      return copy(row);
    },

    async holdSeats({ requestId, userId, sectionIds, waiting = false }) {
      const out = [];
      const at = nowIso();
      for (const sectionId of [...new Set(sectionIds || [])]) {
        const section = sectionOf(sectionId);
        if (!section) {
          out.push({ sectionId, ok: false, full: false });
          continue;
        }
        const mine = data.seatHolds.find((h) => h.sectionId === sectionId && h.userId === userId);
        if (mine) {
          out.push({ sectionId, ok: mine.requestId === requestId, full: false });
          continue;
        }
        const current = enrolmentOf(sectionId, userId);
        if (current ? COUNTED.includes(current.status) || (waiting && current.status !== 'waitlisted') : waiting) {
          out.push({ sectionId, ok: false, full: false });
          continue;
        }
        const full = Number.isInteger(section.seats) && counted(sectionId, userId) + heldBy(sectionId) >= section.seats;
        if (!full) data.seatHolds.push({ sectionId, userId, requestId, at });
        out.push({ sectionId, ok: !full, full });
      }
      await persist();
      return out;
    },

    async releaseSeats({ requestId, sectionIds } = {}) {
      const only = Array.isArray(sectionIds) ? new Set(sectionIds) : null;
      const before = data.seatHolds.length;
      data.seatHolds = data.seatHolds.filter((h) => !(h.requestId === requestId && (!only || only.has(h.sectionId))));
      const n = before - data.seatHolds.length;
      if (n) await persist();
      return n;
    },

    async listSeatHolds({ requestId, sectionId, userId, limit, offset } = {}) {
      return data.seatHolds
        .filter((h) => (!requestId || h.requestId === requestId) && (!sectionId || h.sectionId === sectionId) && (!userId || h.userId === userId))
        .sort((a, b) => String(a.at).localeCompare(String(b.at)))
        .slice(off(offset), off(offset) + lim(limit, LIMIT))
        .map(copy);
    },

    async seatCounts(sectionIds) {
      const ids = new Set(sectionIds || []);
      const rows = new Map([...ids].map((id) => [id, { sectionId: id, seats: null, enrolled: 0, audit: 0, held: 0, waitlisted: 0 }]));
      for (const s of A().sections || []) if (ids.has(s.id)) rows.get(s.id).seats = Number.isInteger(s.seats) ? s.seats : null;
      for (const e of A().enrollments || []) {
        if (!ids.has(e.sectionId)) continue;
        const r = rows.get(e.sectionId);
        if (e.status === 'enrolled') r.enrolled += 1;
        else if (e.status === 'audit') r.audit += 1;
        else if (e.status === 'waitlisted') r.waitlisted += 1;
      }
      for (const h of data.seatHolds) if (ids.has(h.sectionId)) rows.get(h.sectionId).held += 1;
      return [...rows.values()].filter((r) => (A().sections || []).some((s) => s.id === r.sectionId));
    },

    async applyRegistration({ requestId, expectedVersion, items, history = {}, at, by }) {
      const i = data.regRequests.findIndex((x) => x.id === requestId);
      if (i < 0 || data.regRequests[i].version !== expectedVersion) throw new ConflictError('version');
      const req = data.regRequests[i];
      const when = at || nowIso();
      const results = [];
      const rows = [];
      const seated = new Set();
      const backup = copy(A().enrollments || []);
      const base = { batchId: history.batchId || requestId, source: history.source || req.source, at: when, by: by || 'system' };
      try {
        for (const item of items) {
          const userId = item.userId || req.userId;
          const section = sectionOf(item.sectionId);
          if (!section) {
            results.push({ itemId: item.itemId, result: 'refused', code: 'section_gone' });
            continue;
          }
          const current = enrolmentOf(section.id, userId);
          const from = current ? current.status : null;
          const row = (action, toStatus) => rows.push(historyRow({ ...base, userId, termId: section.termId, sectionId: section.id, courseCode: item.courseCode || section.courseCode, credits: item.credits, action, fromStatus: from, toStatus }));
          if (item.action === 'add' || item.action === 'audit') {
            if (current && COUNTED.includes(current.status)) {
              results.push({ itemId: item.itemId, result: 'refused', code: 'already_enrolled' });
              continue;
            }
            const full = Number.isInteger(section.seats) && counted(section.id, userId) + heldBy(section.id, requestId, userId) >= section.seats;
            if (full) {
              if (history.waitlist === true) {
                if (from !== 'waitlisted' && Number.isInteger(history.waitlistMax) && (A().enrollments || []).filter((e) => e.sectionId === section.id && e.status === 'waitlisted').length >= history.waitlistMax) {
                  results.push({ itemId: item.itemId, result: 'refused', code: 'waitlist_full' });
                  continue;
                }
                if (from !== 'waitlisted') {
                  setEnrolment(section, userId, 'waitlisted', when, by);
                  row('waitlist', 'waitlisted');
                }
                results.push({ itemId: item.itemId, result: 'waitlisted', code: 'section_full' });
              } else results.push({ itemId: item.itemId, result: 'refused', code: 'section_full' });
              continue;
            }
            const to = item.action === 'add' ? 'enrolled' : 'audit';
            setEnrolment(section, userId, to, when, by);
            seated.add(`${section.id}\n${userId}`);
            row(item.action === 'add' && base.source === 'waitlist' ? 'promoted' : item.action, to);
            results.push({ itemId: item.itemId, result: 'applied', code: null });
          } else if (item.action === 'drop' || item.action === 'withdraw') {
            if (!current || !COUNTED.includes(current.status)) {
              results.push({ itemId: item.itemId, result: 'refused', code: 'not_enrolled' });
              continue;
            }
            if (item.action === 'drop') {
              A().enrollments.splice(A().enrollments.indexOf(current), 1);
              if (history.keepDrops !== false) row('drop', null);
            } else {
              setEnrolment(section, userId, 'withdrawn', when, by);
              row('withdraw', 'withdrawn');
            }
            results.push({ itemId: item.itemId, result: 'applied', code: null });
          } else results.push({ itemId: item.itemId, result: 'refused', code: 'invalid' });
        }
      } catch (err) {
        A().enrollments = backup;
        throw err;
      }
      const byItem = new Map(results.map((r) => [r.itemId, r]));
      data.seatHolds = data.seatHolds.filter((h) => h.requestId !== requestId && !seated.has(`${h.sectionId}\n${h.userId}`));
      data.enrolmentHistory.push(...rows);
      const next = {
        ...req,
        items: req.items.map((x) => (byItem.has(x.itemId) ? { ...x, result: byItem.get(x.itemId).result, code: byItem.get(x.itemId).code } : x)),
        status: results.length && results.every((r) => r.result === 'applied') ? 'applied' : 'partly_applied',
        version: req.version + 1,
        updatedAt: nowIso(),
      };
      data.regRequests[i] = next;
      await persist();
      return { request: copy(next), results };
    },

    async addEnrolmentHistory(list) {
      const rows = (Array.isArray(list) ? list : [list]).filter(Boolean).map(historyRow);
      if (!rows.length) return 0;
      data.enrolmentHistory.push(...rows);
      await persist();
      return rows.length;
    },

    async listEnrolmentHistory({ userId, termId, sectionId, limit, offset } = {}) {
      return newestWrittenFirst(data.enrolmentHistory
        .filter((h) => (!userId || h.userId === userId) && (!termId || h.termId === termId) && (!sectionId || h.sectionId === sectionId)), (a, b) => String(b.at).localeCompare(String(a.at)))
        .slice(off(offset), off(offset) + lim(limit))
        .map(copy);
    },

    async getSectionLink(sectionId) {
      const l = data.sectionLinks.find((x) => x.sectionId === sectionId);
      return l ? copy(l) : null;
    },

    async listSectionLinks(sectionIds) {
      const ids = new Set(sectionIds || []);
      return data.sectionLinks.filter((l) => ids.has(l.sectionId)).map(copy);
    },

    async saveSectionLink({ sectionId, classCode, updatedAt, updatedBy }) {
      const i = data.sectionLinks.findIndex((x) => x.sectionId === sectionId);
      if (classCode === null || classCode === undefined || classCode === '') {
        if (i >= 0) {
          data.sectionLinks.splice(i, 1);
          await persist();
        }
        return null;
      }
      const row = { sectionId: String(sectionId), classCode: String(classCode), updatedAt: updatedAt || nowIso(), updatedBy: String(updatedBy || '') };
      if (i >= 0) data.sectionLinks[i] = row;
      else data.sectionLinks.push(row);
      await persist();
      return copy(row);
    },
  };
};
