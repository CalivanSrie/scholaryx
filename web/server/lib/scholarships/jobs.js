'use strict';

function registerJobs(ctx) {
  if (!ctx.jobs || ctx.jobs.has('scholarships.close')) return;
  const run = (name) => () => {
    const x = require('./index').forCtx(ctx);
    return x.on() ? x[name]() : { skipped: 'off' };
  };
  ctx.jobs.every('scholarships.close', { minutes: 60, feature: 'scholarships' }, run('closeDue'));
  ctx.jobs.every('scholarships.cleanup', { minutes: 1440, feature: 'scholarships' }, run('cleanup'));
}

module.exports = { registerJobs };
