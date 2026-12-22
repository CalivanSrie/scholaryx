'use strict';

function registerJobs(ctx) {
  if (!ctx.jobs) return;
  const service = () => require('./index').forCtx(ctx);
  if (!ctx.jobs.has('activities.close')) {
    ctx.jobs.every('activities.close', { minutes: 60, feature: 'activities' }, () => {
      const x = service();
      return x.on() ? x.closeDue() : { skipped: 'off' };
    });
  }
  if (!ctx.jobs.has('activities.cleanup')) {
    ctx.jobs.every('activities.cleanup', { minutes: 1440, feature: 'activities' }, () => {
      const x = service();
      return x.on() ? x.cleanup() : { skipped: 'off' };
    });
  }
}

module.exports = { registerJobs };
