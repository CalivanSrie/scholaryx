// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { gradesOf } = require('./summary');
const { lockedSections } = require('./lock');

const REVISED = ['change', 'incomplete'];
const HREF = '/grades';

function createNotices(svc) {
  const { db, access } = svc;

  async function changedAt(grade) {
    const rows = await db.listGradeAudit({ sectionId: grade.sectionId, userId: grade.userId, limit: 50 });
    const last = rows.find((r) => r.what === 'grade');
    return last ? last.at : null;
  }

  async function noticesFor(user, since) {
    if (!svc.on() || !user || user.active === false || !access.is.student(user) || svc.rights.held(user)) return [];
    const from = new Date(since).getTime();
    const recent = (at) => Boolean(at) && Date.parse(at) >= from;
    const events = [];
    for (const g of await gradesOf(db, user.id)) {
      if (!g.sectionId || g.source === 'import') continue;
      if (recent(g.publishedAt)) {
        events.push({ g, kind: 'grade_published', at: g.publishedAt, title: { en: `Results published: ${g.courseCode}`, th: `ประกาศผลการเรียนแล้ว: ${g.courseCode}` } });
      }
      const at = REVISED.includes(g.source) ? await changedAt(g) : null;
      if (recent(at)) events.push({ g, kind: 'grade_changed', at, title: { en: `Your result was changed: ${g.courseCode}`, th: `มีการแก้ไขผลการเรียน: ${g.courseCode}` } });
    }
    const { locked } = await lockedSections({ db, features: svc.features, log: svc.log }, user.id, events.map((e) => e.g.sectionId));
    return events.filter((e) => !locked.has(e.g.sectionId)).map(({ kind, at, title }) => ({ kind, at, href: HREF, title }));
  }

  return { noticesFor };
}

module.exports = { createNotices };
