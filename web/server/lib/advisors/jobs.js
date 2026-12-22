'use strict';

const { forCtx } = require('./index');

function registerJobs(ctx) {
  if (!ctx.jobs || ctx.jobs.has('advisors.risk')) return;
  ctx.jobs.every('advisors.risk', { minutes: 60, feature: 'advisors' }, () => {
    const x = forCtx(ctx);
    return x.on() ? x.riskRun() : { skipped: 'off' };
  });
}

module.exports = { registerJobs };
