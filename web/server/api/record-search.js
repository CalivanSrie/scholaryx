'use strict';

const { HttpError, str } = require('../lib/http');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const approvals = require('../lib/approvals');
const R = require('../lib/records/rights');
const { facultyNames } = require('../lib/org');

const SEARCHES_PER_MINUTE = 60;
const MIN_QUERY = 2;
const SCAN = 5000;
const SHOWN = 20;

function register(route, ctx) {
  const { db, access } = ctx;
  const searches = createRateLimiter({ max: SEARCHES_PER_MINUTE, windowMinutes: 1 });
  const records = () => {
    const r = approvals.attach(ctx).records;
    if (!r.on()) throw new HttpError(404, 'not_found');
    return r;
  };
  const mayLook = (user) => access.can(user, 'records.view') || access.can(user, 'records.income') || access.is.teacher(user);

  route('GET', '/api/record-students', async ({ res, user, query }) => {
    records();
    if (!mayLook(user)) throw new HttpError(404, 'not_found');
    const wait = searches.take(user.id);
    if (wait) throw new RateLimited('too_many_requests', wait);
    res.setHeader('Cache-Control', 'no-store');
    const q = str(query.get('q'), 80).trim();
    if (q.length < MIN_QUERY) return { students: [] };
    const found = await db.listUsers({ q, active: true, limit: SCAN });
    const tree = access.tree();
    const students = found.filter((u) => R.canOpen(access, user, u)).slice(0, SHOWN)
      .map((u) => ({ id: u.id, name: u.name, studentId: u.studentId, faculty: u.faculty || '', facultyName: facultyNames(u, tree) }));
    return { students };
  }, { feature: 'studentRecords' });
}

module.exports = { register };
