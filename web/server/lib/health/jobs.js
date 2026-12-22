'use strict';

function registerJobs(ctx) {
  if (!ctx.jobs || ctx.jobs.has('health.sample')) return;
  ctx.jobs.every('health.sample', { minutes: 5, feature: 'systemHealth' }, () => {
    const x = require('./index').forCtx(ctx);
    return x.on() ? x.sample() : { skipped: 'off' };
  });
}

module.exports = { registerJobs };
