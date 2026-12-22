'use strict';

const crypto = require('node:crypto');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/issues');
const R = require('../server/lib/issues/rules');
const S = require('../server/lib/issues/settings');

const HOUR = 3600e3;
const DAY = 864e5;

const SAMPLES = [
  { title: 'Projector does not start', place: 'Lecture room, second floor', room: '201', category: 'it', priority: 'urgent', age: 2 * DAY, flow: [] },
  { title: 'Wi-Fi drops in the library', place: 'Reading area', room: '', category: 'it', priority: 'normal', age: 1 * DAY, flow: ['assign'] },
  { title: 'Air conditioner leaks water', place: 'Computer lab', room: '305', category: 'building', priority: 'high', age: 2 * DAY, flow: ['assign', 'progress'] },
  { title: 'Light is out in the corridor', place: 'Third floor corridor', room: '', category: 'utilities', priority: 'normal', age: 3 * DAY, flow: ['assign', 'progress', 'waiting'] },
  { title: 'Broken chair in the seminar room', place: 'Seminar room', room: '104', category: 'building', priority: 'low', age: 4 * DAY, flow: ['assign', 'progress', 'resolved'] },
  { title: 'Water cooler is empty', place: 'Canteen entrance', room: '', category: 'utilities', priority: 'normal', age: 12 * DAY, flow: ['assign', 'progress', 'resolved', 'confirm', 'rate5'] },
  { title: 'Rubbish not collected', place: 'Behind the engineering building', room: '', category: 'cleaning', priority: 'normal', age: 14 * DAY, flow: ['assign', 'progress', 'resolved', 'confirm', 'rate3'] },
  { title: 'Request to repaint a classroom', place: 'Classroom', room: '210', category: 'building', priority: 'low', age: 6 * DAY, flow: ['reject'] },
  { title: 'Locker door will not close', place: 'Locker area', room: '', category: 'safety', priority: 'low', age: 3 * HOUR, flow: [] },
  { title: 'Projector still dark after repair', place: 'Lecture room', room: '202', category: 'it', priority: 'normal', age: 8 * DAY, flow: ['assign', 'progress', 'resolved', 'reopen', 'progress2'] },
];

async function main() {
  const dry = process.argv.includes('--dry');
  loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo problem reports');
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no problem reports.`);
  const units = typeof db.listOrgUnits === 'function' ? await db.listOrgUnits() : [];
  const top = units.find((u) => u.kind === 'university' && !u.parentId);
  const unitId = top ? top.id : 'ou_university';
  const category = (key) => S.defaults(unitId).categories.find((c) => c.key === key);
  const some = async (roleId) => {
    const list = [...await db.listUsers({ roleId, limit: 6 }), ...await db.listUsers({ role: roleId, limit: 6 })];
    return [...new Map(list.filter((u) => u.active !== false).map((u) => [u.id, u])).values()].slice(0, 6);
  };
  const students = await some('student');
  const staff = (await some('staff')).slice(0, 3);
  if (!students.length) throw new Error('No student accounts to report as. Run the sample data script first.');
  const now = Date.now();
  let added = 0;
  for (const [i, s] of SAMPLES.entries()) {
    const ref = `IS-DEM${String(i + 1).padStart(5, '0')}`;
    if (await db.getIssueByRef(ref)) continue;
    const reporter = students[i % students.length];
    const handler = staff.length ? staff[i % staff.length] : null;
    const created = new Date(now - s.age).toISOString();
    const cat = category(s.category);
    const at = (hours) => new Date(Date.parse(created) + hours * HOUR).toISOString();
    const event = (what, extra) => ({ what, from: null, to: null, text: '', photoIds: [], internal: false, by: reporter.id, at: created, ...extra });
    const issue = {
      id: `iss_${crypto.randomUUID()}`, ref, reporterId: reporter.id, category: s.category, unitId, campusId: null, building: '', room: s.room, place: s.place, title: s.title,
      description: `${s.title}. Sample report made by the demo script.`, photoIds: [], priority: s.priority, status: 'new', assigneeId: null, dueAt: R.dueAt(created, cat.slaHours, s.priority),
      resolvedAt: null, closedAt: null, reopened: 0, rating: null, ratingNote: '', ratedAt: null, createdAt: created,
    };
    const events = [];
    const step = (flow) => {
      if (flow === 'assign' && handler) {
        issue.assigneeId = handler.id;
        issue.status = 'assigned';
        events.push(event('assigned', { from: null, to: handler.id, by: handler.id, at: at(1) }));
      } else if (flow === 'progress' && handler) {
        issue.status = 'in_progress';
        events.push(event('status', { from: 'assigned', to: 'in_progress', by: handler.id, at: at(2) }));
        events.push(event('comment', { text: 'Internal: parts ordered.', internal: true, by: handler.id, at: at(3) }));
      } else if (flow === 'progress2' && handler) {
        issue.status = 'in_progress';
        events.push(event('status', { from: 'in_progress', to: 'in_progress', by: handler.id, at: at(40) }));
      } else if (flow === 'waiting' && handler) {
        issue.status = 'waiting';
        events.push(event('status', { from: 'in_progress', to: 'waiting', text: 'Waiting for the part to arrive.', by: handler.id, at: at(4) }));
      } else if (flow === 'resolved') {
        issue.status = 'resolved';
        issue.resolvedAt = at(20);
        events.push(event('status', { from: 'in_progress', to: 'resolved', text: 'Fixed and tested.', by: handler ? handler.id : reporter.id, at: at(20) }));
      } else if (flow === 'confirm') {
        issue.status = 'closed';
        issue.closedAt = at(22);
        events.push(event('status', { from: 'resolved', to: 'closed', by: reporter.id, at: at(22) }));
      } else if (flow === 'rate5' || flow === 'rate3') {
        issue.rating = flow === 'rate5' ? 5 : 3;
        issue.ratedAt = at(23);
        events.push(event('rated', { to: String(issue.rating), at: at(23) }));
      } else if (flow === 'reject') {
        issue.status = 'rejected';
        issue.closedAt = at(5);
        events.push(event('status', { from: 'new', to: 'rejected', text: 'This is a request for a change, not a problem.', by: handler ? handler.id : reporter.id, at: at(5) }));
      } else if (flow === 'reopen') {
        issue.status = 'in_progress';
        issue.resolvedAt = null;
        issue.reopened = 1;
        events.push(event('reopened', { from: 'resolved', to: 'in_progress', text: 'It is still dark.', at: at(30) }));
      }
    };
    for (const flow of s.flow) step(flow);
    console.log(`  ${dry ? 'would add' : 'added'} ${ref} ${issue.status} ${issue.priority}`);
    added += 1;
    if (dry) continue;
    await db.addIssue(issue, event('created', { to: 'new' }));
    if (events.length) await db.saveIssue(issue, { expectedVersion: 1, events });
  }
  console.log(added ? `${added} problem report(s) ${dry ? 'would be' : 'were'} added as sample data.` : 'Everything was already there.');
  if (!dry && added && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
