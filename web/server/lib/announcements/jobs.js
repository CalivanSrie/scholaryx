'use strict';

function registerJobs(ctx) {
  if (!ctx.jobs || ctx.jobs.has('announcements.fanout')) return;
  ctx.jobs.every('announcements.fanout', { minutes: 1, feature: 'announcements' }, () => {
    const x = require('./index').forCtx(ctx);
    return x.on() ? x.runFanout() : { skipped: 'off' };
  });
}

module.exports = { registerJobs };
