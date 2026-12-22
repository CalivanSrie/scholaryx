'use strict';

function registerJobs(ctx) {
  if (!ctx.jobs || ctx.jobs.has('access-log.heavy')) return;
  ctx.jobs.every('access-log.heavy', { minutes: 1440, feature: 'accessLog' }, () => {
    const x = require('./index').forCtx(ctx);
    return x.on() ? x.runHeavy() : { skipped: 'off' };
  });
}

module.exports = { registerJobs };
