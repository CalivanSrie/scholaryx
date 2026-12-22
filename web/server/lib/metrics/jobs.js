'use strict';

function registerJobs(ctx) {
  if (!ctx.jobs || ctx.jobs.has('dashboard.compute')) return;
  ctx.jobs.every('dashboard.compute', { minutes: 60, feature: 'execDashboard' }, () => {
    const x = require('./index').forCtx(ctx);
    return x.on() ? x.runCompute() : { skipped: 'off' };
  });
}

module.exports = { registerJobs };
