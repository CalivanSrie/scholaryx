'use strict';

const BR = require('../bookings/rules');

const HEAVY_LIMIT = 200;
const SCOPED_CACHE_MS = 60 * 60 * 1000;
const MAX_SCOPED = 2000;

module.exports = function heavy(svc) {
  const { db } = svc;
  let mark = null;
  const scoped = new Map();

  svc.yesterday = () => BR.addDays(svc.today(), -1);

  svc.heavyFor = async ({ day, unitIds = null, limit = HEAVY_LIMIT }) => {
    const { from, to } = svc.dayBounds(day);
    return db.dataAccessHeavy({ from, to, ...(unitIds ? { unitIds } : {}), minSubjects: svc.config().heavyMinSubjects, limit });
  };

  svc.heavy = async (user, query) => {
    if (!svc.rights.audits(user)) throw svc.fail(403, 'forbidden');
    const asked = svc.get(query, 'day');
    if (asked && !svc.validDay(asked)) throw svc.invalid({ day: 'invalid' });
    const day = asked || svc.yesterday();
    const unitIds = svc.unitsFor(user, svc.get(query, 'unitId'));
    const list = await svc.heavyFor({ day, unitIds });
    const [users, names] = await Promise.all([svc.usersOf(list.map((r) => r.viewerId)), svc.roleNames()]);
    return {
      day, minSubjects: svc.config().heavyMinSubjects,
      items: list.map((r) => {
        const u = r.viewerId ? users.get(r.viewerId) : null;
        const viewer = r.viewerKind === 'user' ? { kind: 'user', id: r.viewerId, name: u ? u.name || '' : '', studentId: u ? u.studentId || '' : '', role: svc.roleOf(u, names) } : { kind: r.viewerKind, ref: r.viewerRef };
        return { viewer, subjects: r.subjects, reads: r.reads };
      }),
    };
  };

  svc.runHeavy = async () => {
    if (!svc.on()) return { skipped: 'off' };
    const day = svc.yesterday();
    const list = await svc.heavyFor({ day });
    mark = { day, at: new Date(svc.clock()).toISOString(), count: list.length };
    scoped.clear();
    return { day, viewers: list.length };
  };
  svc.heavyMark = () => (mark ? { ...mark } : null);

  svc.noticesFor = async (user, since) => {
    if (!svc.on() || !mark || !mark.count || !svc.rights.audits(user)) return [];
    if (Number.isFinite(since) && Date.parse(mark.at) < since) return [];
    const scope = svc.rights.scope(user);
    let count = mark.count;
    if (scope !== null) {
      const key = `${user.id}|${mark.day}`;
      const hit = scoped.get(key);
      if (hit && hit.until > svc.clock()) count = hit.count;
      else {
        count = scope.length ? (await svc.heavyFor({ day: mark.day, unitIds: scope })).length : 0;
        if (scoped.size >= MAX_SCOPED) scoped.clear();
        scoped.set(key, { count, until: svc.clock() + SCOPED_CACHE_MS });
      }
    }
    if (!count) return [];
    return [{
      kind: 'access_log_heavy', at: mark.at, href: `/access-log?day=${mark.day}#heavy`,
      title: { en: `People who opened the data of many others on ${mark.day}: ${count}`, th: `ผู้ที่เปิดดูข้อมูลของคนจำนวนมากในวันที่ ${mark.day}: ${count} คน` },
    }];
  };
};
