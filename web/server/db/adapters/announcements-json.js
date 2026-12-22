'use strict';

const FIELDS = ['title', 'body', 'important', 'publishedAt', 'unitId', 'audience', 'requireAck', 'ackBy', 'expiresOn', 'status', 'fanout', 'fanoutAfter', 'audienceCount',
  'createdBy', 'editedAt', 'withdrawnBy', 'withdrawnAt', 'idemKey', 'idemHash', 'publicPage'];
const LISTS = ['roles', 'unitIds', 'admitYears', 'sectionIds', 'curriculumIds'];
const PEOPLE_MAX = 2000;
const LIMIT = 5000;
const lim = (n, d = 50) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n === undefined ? d : n) || 0)));
const off = (n) => Math.max(0, Math.floor(Number(n) || 0));
const low = (v) => String(v || '').normalize('NFC').trim().toLowerCase();
const utcToday = () => new Date().toISOString().slice(0, 10);
const key = (a, u) => `${a}\u0000${u}`;
const ms = (v) => (v ? Date.parse(v) : 0);

function audienceOf(v) {
  const src = v && typeof v === 'object' ? v : {};
  const out = { kind: src.kind === 'groups' ? 'groups' : 'everyone' };
  for (const k of LISTS) out[k] = Array.isArray(src[k]) ? [...src[k]] : [];
  return out;
}

function full(a) {
  return {
    id: a.id, title: a.title || null, body: a.body || null, important: a.important === true, publishedAt: a.publishedAt, unitId: a.unitId || null,
    audience: audienceOf(a.audience), requireAck: a.requireAck === true, ackBy: a.ackBy || null, expiresOn: a.expiresOn || null,
    status: a.status === 'withdrawn' ? 'withdrawn' : 'published', fanout: ['pending', 'done'].includes(a.fanout) ? a.fanout : 'none', fanoutAfter: a.fanoutAfter || '',
    audienceCount: Number(a.audienceCount) || 0, createdBy: a.createdBy || '', editedAt: a.editedAt || null, withdrawnBy: a.withdrawnBy || null,
    withdrawnAt: a.withdrawnAt || null, idemKey: a.idemKey || null, idemHash: a.idemHash || null, version: Number(a.version) || 1, publicPage: a.publicPage === true,
  };
}

const newest = (a, b) => ms(b.publishedAt) - ms(a.publishedAt) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
const textOf = (v) => (v && typeof v === 'object' ? Object.values(v).join(' ') : String(v || ''));

module.exports = function announcementsJson({ data, persist, copy, ConflictError }) {
  data.announcements = data.announcements || [];
  data.announcementPeople = data.announcementPeople || [];
  const people = new Map();
  const byAnnouncement = new Map();
  const byUser = new Map();
  const index = (row) => {
    people.set(key(row.announcementId, row.userId), row);
    if (!byAnnouncement.has(row.announcementId)) byAnnouncement.set(row.announcementId, new Map());
    byAnnouncement.get(row.announcementId).set(row.userId, row);
    if (!byUser.has(row.userId)) byUser.set(row.userId, new Map());
    byUser.get(row.userId).set(row.announcementId, row);
  };
  data.announcementPeople.forEach(index);
  const rowOf = (id, userId) => people.get(key(id, userId)) || null;
  const find = (id) => data.announcements.find((x) => x.id === id) || null;
  const pubRow = (r) => ({ announcementId: r.announcementId, userId: r.userId, recipient: r.recipient === true, readAt: r.readAt || null, ackAt: r.ackAt || null });

  const visible = (a, row, today) => a.status === 'published' && a.fanout !== 'pending' && (!a.expiresOn || a.expiresOn >= today)
    && ((a.audience.kind === 'everyone' && !a.requireAck) || Boolean(row && row.recipient));

  function forUser({ userId, today, unacked = false }) {
    const day = today || utcToday();
    const mine = byUser.get(String(userId)) || new Map();
    return data.announcements.map(full)
      .map((a) => ({ a, row: mine.get(a.id) || null }))
      .filter(({ a, row }) => visible(a, row, day) && (!unacked || (a.requireAck && row && row.recipient && !row.ackAt)))
      .sort((x, y) => newest(x.a, y.a));
  }
  const withMarks = ({ a, row }) => ({ ...a, readAt: row ? row.readAt || null : null, ackAt: row ? row.ackAt || null : null, recipient: Boolean(row && row.recipient) });

  function counts(id) {
    let reads = 0;
    let acks = 0;
    for (const r of (byAnnouncement.get(id) || new Map()).values()) {
      if (r.readAt) reads += 1;
      if (r.ackAt) acks += 1;
    }
    return { readCount: reads, ackCount: acks };
  }

  function sentMatches({ unitIds, rootId, own, createdBy, status, q, fanout, since, ackOverdueOn, ids, idemKey } = {}) {
    const units = Array.isArray(unitIds) ? new Set(unitIds.map(String)) : null;
    const wanted = Array.isArray(ids) ? new Set(ids.map(String)) : null;
    const needle = low(q);
    return (a) => (!units || units.has(a.unitId || rootId || '') || (own && a.createdBy === own))
      && (!createdBy || a.createdBy === createdBy) && (!status || a.status === status) && (!fanout || a.fanout === fanout)
      && (!since || ms(a.publishedAt) >= ms(since)) && (!wanted || wanted.has(a.id)) && (!idemKey || a.idemKey === idemKey)
      && (!ackOverdueOn || (a.status === 'published' && a.requireAck && a.ackBy && a.ackBy < ackOverdueOn))
      && (!needle || low(textOf(a.title)).includes(needle));
  }

  function audienceMatcher(audience) {
    const aud = audienceOf(audience);
    if (aud.kind === 'everyone') return (u) => u.active !== false;
    const roles = aud.roles.length ? new Set(aud.roles) : null;
    const units = aud.unitIds.length ? new Set(aud.unitIds) : null;
    const years = aud.admitYears.length ? new Set(aud.admitYears.map(String)) : null;
    const curricula = aud.curriculumIds.length ? new Set(aud.curriculumIds) : null;
    let inSections = null;
    if (aud.sectionIds.length) {
      const wanted = new Set(aud.sectionIds);
      const A = data.academics || {};
      inSections = new Set();
      for (const e of A.enrollments || []) if (wanted.has(e.sectionId) && (e.status === 'enrolled' || e.status === 'audit')) inSections.add(e.userId);
      for (const s of A.sections || []) if (wanted.has(s.id)) for (const t of s.teacherIds || []) inSections.add(t);
    }
    const records = years || curricula ? new Map((data.studentRecords || []).map((r) => [r.userId, r.open || {}])) : null;
    const roleOk = (u) => (Array.isArray(u.roles) && u.roles.length ? u.roles.some((r) => r && roles.has(r.roleId)) : !u.orgUnitId && roles.has(u.role));
    return (u) => {
      if (u.active === false) return false;
      if (roles && !roleOk(u)) return false;
      if (units && !units.has(u.orgUnitId || '')) return false;
      if (inSections && !inSections.has(u.id)) return false;
      if (records) {
        const open = records.get(u.id) || {};
        const y = open['admission.year'];
        if (years && !(y !== undefined && y !== null && years.has(String(y)))) return false;
        if (curricula && !curricula.has(String(open.curriculumId || ''))) return false;
      }
      return true;
    };
  }

  function peopleMatches({ state, q } = {}) {
    const needle = low(q);
    return (r, u) => (!state || (state === 'unread' && !r.readAt) || (state === 'read' && r.readAt) || (state === 'unacked' && r.recipient && !r.ackAt) || (state === 'acked' && r.ackAt))
      && (!needle || low(u ? u.name : '').includes(needle) || low(u ? u.studentId : '').includes(needle));
  }

  function peopleOf(filter) {
    const users = new Map(data.users.map((u) => [u.id, u]));
    const match = peopleMatches(filter);
    return [...(byAnnouncement.get(String(filter.id)) || new Map()).values()]
      .map((r) => ({ r, u: users.get(r.userId) || null }))
      .filter(({ r, u }) => u && match(r, u));
  }

  return {
    async listAnnouncements({ limit = 10, publicOnly = false, today: day } = {}) {
      const today = day || utcToday();
      return data.announcements.map(full)
        .filter((a) => a.status === 'published' && a.fanout !== 'pending' && a.audience.kind === 'everyone' && (!a.expiresOn || a.expiresOn >= today) && (!publicOnly || a.publicPage))
        .sort(newest)
        .slice(0, lim(limit, 10))
        .map((a) => ({ id: a.id, title: copy(a.title), body: copy(a.body), important: a.important, publishedAt: a.publishedAt }));
    },

    async updateAnnouncement(id, patch) {
      const a = find(id);
      if (!a) return null;
      for (const k of ['title', 'body', 'important']) if (patch && patch[k] !== undefined) a[k] = copy(patch[k]);
      a.version = (Number(a.version) || 1) + 1;
      await persist();
      const f = full(a);
      return { id: f.id, title: copy(f.title), body: copy(f.body), important: f.important, publishedAt: f.publishedAt };
    },

    async deleteAnnouncement(id) {
      const i = data.announcements.findIndex((x) => x.id === id);
      if (i < 0 || (byAnnouncement.get(id) || new Map()).size) return false;
      data.announcements.splice(i, 1);
      byAnnouncement.delete(id);
      await persist();
      return true;
    },

    async getAnnouncement(id) {
      const a = find(String(id));
      return a ? copy(full(a)) : null;
    },

    async saveAnnouncement(a, { expectedVersion } = {}) {
      const id = String(a.id);
      const cur = find(id);
      if (expectedVersion === 0) {
        if (cur) throw new ConflictError('id');
        if (a.idemKey && data.announcements.some((x) => x.idemKey === a.idemKey)) throw new ConflictError('idem');
        const row = { id, version: 1 };
        for (const k of FIELDS) row[k] = copy(a[k] === undefined ? null : a[k]);
        data.announcements.push(row);
        await persist();
        return copy(full(row));
      }
      if (!cur || (Number(cur.version) || 1) !== expectedVersion) throw new ConflictError('version');
      if (a.idemKey && data.announcements.some((x) => x.id !== id && x.idemKey === a.idemKey)) throw new ConflictError('idem');
      for (const k of FIELDS) if (a[k] !== undefined) cur[k] = copy(a[k]);
      cur.version = expectedVersion + 1;
      await persist();
      return copy(full(cur));
    },

    async listAnnouncementsFor({ userId, today, unacked = false, limit = 50, offset = 0 } = {}) {
      return forUser({ userId, today, unacked }).slice(off(offset), off(offset) + lim(limit)).map(withMarks).map(copy);
    },

    async countAnnouncementsFor({ userId, today, unacked = false } = {}) {
      return forUser({ userId, today, unacked }).length;
    },

    async unackedFor({ userId, today } = {}) {
      return forUser({ userId, today, unacked: true }).slice(0, 3).map(withMarks).map(copy);
    },

    async listSentAnnouncements(filter = {}) {
      const match = sentMatches(filter);
      return data.announcements.map(full).filter(match).sort(newest)
        .slice(off(filter.offset), off(filter.offset) + lim(filter.limit))
        .map((a) => copy({ ...a, ...counts(a.id) }));
    },

    async countSentAnnouncements(filter = {}) {
      const match = sentMatches(filter);
      return data.announcements.map(full).filter(match).length;
    },

    async announcementAudience({ audience, afterId = '', limit = PEOPLE_MAX } = {}) {
      const match = audienceMatcher(audience);
      const after = String(afterId || '');
      return data.users.filter((u) => u.id > after && match(u)).map((u) => u.id).sort().slice(0, Math.min(PEOPLE_MAX, lim(limit, PEOPLE_MAX)));
    },

    async countAnnouncementAudience({ audience } = {}) {
      const match = audienceMatcher(audience);
      return data.users.filter(match).length;
    },

    async addAnnouncementPeople(id, userIds) {
      const list = [...new Set((Array.isArray(userIds) ? userIds : []).map(String))];
      if (list.length > PEOPLE_MAX) throw new Error('addAnnouncementPeople: at most 2000 at a time');
      if (!find(String(id))) throw new ConflictError('announcement');
      let added = 0;
      for (const userId of list) {
        if (rowOf(id, userId)) continue;
        const row = { announcementId: String(id), userId, recipient: true, readAt: null, ackAt: null };
        data.announcementPeople.push(row);
        index(row);
        added += 1;
      }
      if (added) await persist();
      return added;
    },

    async markAnnouncement({ id, userId, read = false, ack = false, at } = {}) {
      const a = find(String(id));
      if (!a) throw new ConflictError('announcement');
      const when = at || new Date().toISOString();
      let row = rowOf(String(id), String(userId));
      if (ack) {
        if (!row || !row.recipient || a.requireAck !== true) throw new ConflictError('not_recipient');
        if (row.ackAt) return pubRow(row);
        row.ackAt = when;
        if (!row.readAt) row.readAt = when;
        await persist();
        return pubRow(row);
      }
      if (!read) return row ? pubRow(row) : null;
      if (row && row.readAt) return pubRow(row);
      if (!row) {
        row = { announcementId: String(id), userId: String(userId), recipient: false, readAt: when, ackAt: null };
        data.announcementPeople.push(row);
        index(row);
      } else row.readAt = when;
      await persist();
      return pubRow(row);
    },

    async listAnnouncementPeople(filter = {}) {
      return peopleOf(filter)
        .sort((x, y) => String(x.u ? x.u.name : '').localeCompare(String(y.u ? y.u.name : ''), 'th') || (x.r.userId < y.r.userId ? -1 : 1))
        .slice(off(filter.offset), off(filter.offset) + lim(filter.limit))
        .map(({ r, u }) => ({ ...pubRow(r), name: u ? u.name || '' : '', studentId: u ? u.studentId || '' : '', unitId: u ? u.orgUnitId || null : null }));
    },

    async countAnnouncementPeople(filter = {}) {
      return peopleOf(filter).length;
    },

    async countAnnouncementPeopleBefore({ before, day }) {
      const done = new Set(data.announcements.filter((a) => (a.status === 'withdrawn' && a.withdrawnAt && a.withdrawnAt < before) || (a.expiresOn && a.expiresOn < day)).map((a) => a.id));
      return done.size ? data.announcementPeople.filter((r) => done.has(r.announcementId)).length : 0;
    },

    async deleteAnnouncementPeopleBefore({ before, day, limit }) {
      const done = new Set(data.announcements.filter((a) => (a.status === 'withdrawn' && a.withdrawnAt && a.withdrawnAt < before) || (a.expiresOn && a.expiresOn < day)).map((a) => a.id));
      const max = Math.max(0, Math.floor(Number(limit) || 0));
      if (!done.size || !max) return 0;
      let removed = 0;
      data.announcementPeople = data.announcementPeople.filter((r) => {
        if (removed >= max || !done.has(r.announcementId)) return true;
        removed += 1;
        people.delete(key(r.announcementId, r.userId));
        if (byAnnouncement.has(r.announcementId)) byAnnouncement.get(r.announcementId).delete(r.userId);
        if (byUser.has(r.userId)) byUser.get(r.userId).delete(r.announcementId);
        return false;
      });
      if (removed) await persist();
      return removed;
    },
  };
};
