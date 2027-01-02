// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { overlaps, sameRoom } = require('../bookings/rules');
const { COUNTED } = require('./rules');

const ALL = 1000000;
const NO_ROOM = /^\s*(on-?line|ออนไลน์|zoom|(ms ?|microsoft )?teams|google meet|webex|tba|tbd|[-–.]+\s*$)/i;
const taken = (m) => Boolean(m.room) && !NO_ROOM.test(m.room) && !NO_ROOM.test(m.roomType || '');

function meetingsApart(section, other) {
  const teacherIds = (section.teacherIds || []).filter((id) => (other.teacherIds || []).includes(id));
  const out = [];
  for (const m of section.schedule || []) {
    for (const o of other.schedule || []) {
      if (m.day !== o.day || !overlaps(m.start, m.end, o.start, o.end)) continue;
      const room = taken(m) && taken(o) && sameRoom(m, o);
      if (room || teacherIds.length) out.push({ own: `${m.day} ${m.start}-${m.end}`, day: o.day, start: o.start, end: o.end, room: room ? o.room : '', teacherIds });
    }
  }
  return out;
}

function clashesAmong(section, sections, before = null) {
  const out = [];
  for (const other of sections) {
    if (other.id === section.id || other.termId !== section.termId) continue;
    const known = new Set(before ? meetingsApart(before, other).map((x) => JSON.stringify(x)) : []);
    const meetings = meetingsApart(section, other).filter((x) => !known.has(JSON.stringify(x)));
    if (!meetings.length) continue;
    out.push({
      sectionId: other.id, courseCode: other.courseCode, section: other.section,
      times: meetings.map(({ day, start, end }) => ({ day, start, end })),
      rooms: [...new Set(meetings.map((x) => x.room).filter(Boolean))],
      teacherIds: meetings[0].teacherIds,
    });
  }
  return out;
}

async function clashesOf(db, section, before = null) {
  if (!(section.schedule || []).length) return [];
  return clashesAmong(section, await db.listSections({ termId: section.termId, limit: ALL }), before);
}

async function openSectionsOf(db, courseCode) {
  const open = new Set((await db.listTerms()).filter((t) => t.status !== 'closed').map((t) => t.id));
  return (await db.listSections({ courseCode, limit: ALL })).filter((s) => open.has(s.termId));
}

async function usesOf(db, sectionId) {
  if (typeof db.sectionUse === 'function') {
    const [found] = await db.sectionUse([sectionId]);
    return found ? found.uses : null;
  }
  const students = (await db.listSectionEnrollments({ sectionId })).length;
  return students ? { students } : null;
}

const enrolledIn = async (db, sectionId) => (await db.listSectionEnrollments({ sectionId, status: COUNTED })).length;

function clashFinder(sections) {
  const places = new Map();
  const keysOf = (s) => (s.schedule || []).flatMap((m) => [
    ...(s.teacherIds || []).map((id) => `${s.termId}|${m.day}|t|${id}`),
    ...(taken(m) ? [`${s.termId}|${m.day}|r|${m.room.trim().toLowerCase()}`] : []),
  ]);
  for (const s of sections) {
    for (const key of new Set(keysOf(s))) {
      if (!places.has(key)) places.set(key, []);
      places.get(key).push(s);
    }
  }
  return (section, before) => clashesAmong(section, [...new Set(keysOf(section).flatMap((key) => places.get(key) || []))], before);
}

module.exports = { clashesAmong, clashesOf, clashFinder, openSectionsOf, usesOf, enrolledIn };
