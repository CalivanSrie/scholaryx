'use strict';

const { forCtx } = require('./index');

function registerJobs(ctx) {
  if (!ctx.jobs || ctx.jobs.has('evaluation.close')) return;
  ctx.jobs.every('evaluation.close', { minutes: 60, feature: 'evaluation' }, () => {
    const x = forCtx(ctx);
    return x.on() ? x.closeDue() : { skipped: 'off' };
  });
}

module.exports = { registerJobs };
