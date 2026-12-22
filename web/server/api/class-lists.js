'use strict';

const { HttpError } = require('../lib/http');
const { downloadHeaders } = require('../lib/uploads');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { forCtx } = require('../lib/class-lists');

const opt = { feature: 'classLists' };
const STUDENT_PER_MINUTE = 30;
const STAFF_PER_MINUTE = 120;
const EXPORTS_PER_HOUR = 10;

function register(route, ctx) {
  const lists = forCtx(ctx);
  const students = createRateLimiter({ max: STUDENT_PER_MINUTE, windowMinutes: 1 });
  const staffReads = createRateLimiter({ max: STAFF_PER_MINUTE, windowMinutes: 1 });
  const exportsLimit = createRateLimiter({ max: EXPORTS_PER_HOUR, windowMinutes: 60 });
  const take = (limiter, user) => {
    const wait = limiter.take(user.id);
    if (wait) throw new RateLimited('too_many_requests', wait);
  };
  const ready = () => {
    if (!lists.on()) throw new HttpError(404, 'not_found');
    return lists;
  };
  const send = (res, file) => {
    res.writeHead(200, downloadHeaders({ mime: file.mime, size: file.buffer.length, name: file.name }));
    res.end(file.buffer);
  };

  route('GET', '/api/class-lists/filters', async ({ user }) => ready().filters(user), opt);

  route('GET', '/api/class-lists', async ({ user, query }) => {
    const l = ready();
    take(l.staff(user) ? staffReads : students, user);
    return l.list(user, query);
  }, opt);

  route('GET', '/api/class-lists/export.xlsx', async ({ user, query, res }) => {
    const l = ready();
    if (!l.staff(user)) throw new HttpError(403, 'forbidden');
    take(exportsLimit, user);
    send(res, await l.exportXlsx(user, query));
    return undefined;
  }, { ...opt, download: true });

  route('GET', '/api/class-lists/export.docx', async ({ user, query, res }) => {
    const l = ready();
    if (!l.staff(user)) throw new HttpError(403, 'forbidden');
    take(exportsLimit, user);
    send(res, await l.exportDocx(user, query));
    return undefined;
  }, { ...opt, download: true });
}

module.exports = { register };
