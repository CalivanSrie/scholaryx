'use strict';

const { HttpError, str } = require('../lib/http');
const { RETENTION_DAYS } = require('../lib/sign-ins');
const { createJobs } = require('../lib/jobs');
const { warnOfExpiry } = require('../lib/known-secrets');

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const validMonth = (month) => MONTH.test(month) && Number(month.slice(0, 4)) >= 1970 && Number(month.slice(0, 4)) <= 9998;

function monthRange(month, offsetMinutes) {
  const [y, m] = month.split('-').map(Number);
  const shift = offsetMinutes * 60000;
  return {
    from: new Date(Date.UTC(y, m - 1, 1) - shift).toISOString(),
    to: new Date(Date.UTC(y, m, 1) - shift).toISOString(),
  };
}

function register(route, ctx) {
  const { db, settings, signIns } = ctx;
  const demo = ctx.siteMode === 'demo';
  ctx.jobs = ctx.jobs || createJobs({ privateDir: settings.privateDir, features: () => ctx.features, start: process.env.SCX_JOBS !== '0', db: ctx.db, fresh: ctx.fresh });
  if (!ctx.jobs.has('signins.cleanup')) ctx.jobs.every('signins.cleanup', { minutes: 360, feature: 'signInStats' }, () => signIns.prune());
  if (!demo && !ctx.jobs.has('signins.expiring')) ctx.jobs.every('signins.expiring', { minutes: 720 }, () => warnOfExpiry(ctx));

  const ready = () => typeof db.listSignIns === 'function' && typeof db.signInMonths === 'function';
  const offsetOf = (query) => {
    const n = Math.trunc(Number(query.get('offset')));
    return Number.isFinite(n) && Math.abs(n) <= 840 ? n : 0;
  };

  route('GET', '/api/me/sign-ins', async ({ user, query }) => {
    if (!ready()) throw new HttpError(501, 'not_available');
    const month = str(query.get('month') || '', 7);
    if (month && !validMonth(month)) throw new HttpError(400, 'invalid_fields');
    const offset = offsetOf(query);
    const months = await db.signInMonths(user.id, offset);
    const chosen = month || months[0] || '';
    const range = chosen ? monthRange(chosen, offset) : null;
    const good = chosen ? await db.listSignIns(user.id, { ...range, ok: true, limit: 500 }) : [];
    const bad = chosen && good.length < 500 ? await db.listSignIns(user.id, { ...range, ok: false, limit: 500 - good.length }) : [];
    const rows = [...good, ...bad].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    return {
      month: chosen,
      months,
      retentionDays: RETENTION_DAYS,
      ...(demo ? { bare: true } : {}),
      signIns: rows.map((r) => ({ at: r.at, ok: r.ok, reason: r.reason, method: r.method, ip: demo ? '' : r.ip, device: demo ? '' : r.device })),
    };
  }, { feature: 'signInStats' });
}

module.exports = { register };
