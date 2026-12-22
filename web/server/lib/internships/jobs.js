'use strict';

function registerJobs(ctx) {
  if (!ctx.jobs || ctx.jobs.has('internships.close')) return;
  ctx.jobs.every('internships.close', { minutes: 60, feature: 'internships' }, () => {
    const x = require('./index').forCtx(ctx);
    return x.on() ? x.closeDue() : { skipped: 'off' };
  });
}

module.exports = { registerJobs };
