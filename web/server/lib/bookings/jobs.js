'use strict';

function registerJobs(ctx) {
  if (!ctx.jobs || ctx.jobs.has('bookings.expire')) return;
  ctx.jobs.every('bookings.expire', { minutes: 15, feature: 'bookings' }, () => {
    const x = require('./index').forCtx(ctx);
    return x.on() ? x.expireDue() : { skipped: 'off' };
  });
}

module.exports = { registerJobs };
