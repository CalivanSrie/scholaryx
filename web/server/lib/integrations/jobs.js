'use strict';

function registerJobs(ctx) {
  if (!ctx.jobs || ctx.jobs.has('integrations.deliver')) return;
  ctx.jobs.every('integrations.deliver', { minutes: 1, feature: 'integrations' }, () => {
    const x = require('./index').forCtx(ctx);
    return x.on() ? x.runDeliveries() : { skipped: 'off' };
  });
  ctx.jobs.every('integrations.expire', { minutes: 60, feature: 'integrations' }, () => {
    const x = require('./index').forCtx(ctx);
    return x.on() ? x.runExpire() : { skipped: 'off' };
  });
}

module.exports = { registerJobs };
