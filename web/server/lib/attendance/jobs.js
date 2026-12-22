'use strict';

const { forCtx } = require('./index');

function registerJobs(ctx) {
  if (!ctx.jobs || ctx.jobs.has('attendance.close')) return;
  ctx.jobs.every('attendance.close', { minutes: 5, feature: 'attendance' }, () => {
    const x = forCtx(ctx);
    return x.on() ? x.closeDue() : { skipped: 'off' };
  });
}

module.exports = { registerJobs };
