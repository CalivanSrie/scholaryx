'use strict';

const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/exams');
const { assignSeats } = require('../server/lib/exams/seats');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const clock = require('./lib/demo-clock');

const TERMS = clock.terms();
const TERM = arg('term', TERMS.now.id);
const TIMES = [['09:00', '12:00'], ['13:00', '16:00']];
const PER_DAY = 2;

const weekend = (date) => [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());

function daysOf(term, kind, events) {
  const own = events.find((e) => e.kind === kind && !e.unitId);
  const [from, to] = own ? [own.startsOn, own.endsOn] : kind === 'midterm' ? [clock.plus(term.startsOn, 56), clock.plus(term.startsOn, 62)] : [clock.plus(term.endsOn, -11), term.endsOn];
  const holidays = events.filter((e) => e.kind === 'holiday');
  const days = [];
  for (let date = from; date <= to; date = clock.plus(date, 1)) if (!weekend(date) && !holidays.some((h) => h.startsOn <= date && date <= h.endsOn)) days.push(date);
  return days;
}

function placeFor(days, ids, used) {
  for (const late of [false, true]) {
    for (const date of days) {
      for (const [start, end] of TIMES) {
        const key = `${date} ${start}`;
        const clash = ids.some((id) => used.seats.has(`${id} ${key}`) || (!late && (used.days.get(`${id} ${date}`) || 0) >= PER_DAY));
        if (!clash && (used.rooms.get(key) || 0) < 20) return { date, start, end };
      }
    }
  }
  return null;
}

function take(used, ids, { date, start }) {
  const key = `${date} ${start}`;
  used.rooms.set(key, (used.rooms.get(key) || 0) + 1);
  for (const id of ids) {
    used.seats.add(`${id} ${key}`);
    used.days.set(`${id} ${date}`, (used.days.get(`${id} ${date}`) || 0) + 1);
  }
}

async function timetable({ db, term, dry, only }) {
  const sections = await db.listSections({ termId: term.id, limit: 200 });
  const have = (await db.listExamSlots({ termId: term.id, limit: 5000 })).filter((x) => x.status !== 'cancelled');
  if (only && have.length) return 0;
  const events = await db.listCalendarEvents({ termId: term.id });
  const rosters = new Map();
  for (const s of sections) rosters.set(s.id, (await db.listSectionEnrollments({ sectionId: s.id })).filter((e) => e.status === 'enrolled' || e.status === 'audit').map((e) => e.userId));
  const used = { seats: new Set(), days: new Map(), rooms: new Map() };
  for (const x of have) take(used, rosters.get(x.sectionId) || [], x);
  const order = sections.filter((s) => rosters.get(s.id).length).sort((a, b) => rosters.get(b.id).length - rosters.get(a.id).length || a.id.localeCompare(b.id));
  let added = 0;
  for (const kind of ['midterm', 'final']) {
    const days = daysOf(term, kind, events);
    for (const s of order) {
      if (have.some((x) => x.sectionId === s.id && x.kind === kind)) continue;
      const ids = rosters.get(s.id);
      const when = placeFor(days, ids, used);
      if (!when) continue;
      const n = used.rooms.get(`${when.date} ${when.start}`) || 0;
      take(used, ids, when);
      const { date, start, end } = when;
      const rooms = [{ room: `${301 + n}`, building: 'A', campusId: '', capacity: Math.max(ids.length, Number(s.seats) || 40), assist: false }, { room: `${321 + n}`, building: 'A', campusId: '', capacity: 4, assist: true }];
      console.log(`  ${dry ? 'would add' : 'added'} ${s.courseCode} ${s.section} ${kind} ${date} ${start}`);
      added += 1;
      if (dry) continue;
      const at = new Date(Math.min(Date.now(), Date.parse(`${term.startsOn}T03:00:00Z`) + 28 * 864e5)).toISOString();
      const slot = await db.saveExamSlot({
        termId: term.id, sectionId: s.id, unitId: s.unitId || null, kind, date, start, end, rooms, invigilatorIds: [], forUserIds: [], note: { en: '', th: '' },
        status: 'published', round: 1, editors: [], batchId: null, published: { date, start, end, rooms, invigilatorIds: [], forUserIds: [], note: { en: '', th: '' } }, cancel: false, publishedAt: at,
      }, { expectedVersion: 0 });
      const users = [];
      for (const id of ids) users.push(await db.findUserById(id));
      await db.replaceExamSeats(slot.id, assignSeats(users.filter(Boolean), rooms));
    }
  }
  return added;
}

async function main() {
  const dry = process.argv.includes('--dry');
  loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo exam timetable');
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no exam timetable.`);
  const terms = await db.listTerms();
  const term = terms.find((t) => t.id === TERM);
  if (!term) throw new Error(`No term ${TERM}: run node scripts/demo-academics.js first, or name another with --term <id>.`);
  let added = await timetable({ db, term, dry, only: false });
  const last = TERM === TERMS.now.id ? terms.find((t) => t.id === TERMS.past[2].id) : null;
  if (last && last.startsOn) added += await timetable({ db, term: last, dry, only: true });
  console.log(added ? `${added} exam(s) ${dry ? 'would be' : 'were'} added as published sample data.` : 'Everything was already there.');
  if (!dry && added && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
