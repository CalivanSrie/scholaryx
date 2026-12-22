'use strict';

function registerJobs(ctx) {
  if (!ctx.jobs || ctx.jobs.has('retention.purge')) return;
  ctx.jobs.every('retention.purge', { minutes: 60, feature: 'retention' }, () => {
    const x = require('./index').forCtx(ctx);
    return x.on() ? x.runPurge() : { skipped: 'off' };
  });
}

module.exports = { registerJobs };
