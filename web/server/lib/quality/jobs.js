'use strict';

function registerJobs(ctx) {
  if (!ctx.jobs || ctx.jobs.has('quality.scan')) return;
  ctx.jobs.every('quality.scan', { minutes: 1440, feature: 'dataQuality' }, () => {
    const x = require('./index').forCtx(ctx);
    return x.on() ? x.runScan() : { skipped: 'off' };
  });
}

module.exports = { registerJobs };
