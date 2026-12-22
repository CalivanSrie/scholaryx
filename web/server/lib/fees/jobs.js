'use strict';

const JOBS = [
  ['fees.bill', 5, async (x) => {
    await x.seed();
    return x.billStep();
  }],
  ['fees.graduation', 15, (x) => x.graduationStep()],
  ['fees.chain', 1440, (x) => x.checkChains()],
  ['fees.cleanup', 1440, (x) => x.cleanupFiles()],
];

function registerJobs(ctx) {
  if (!ctx.jobs) return;
  for (const [name, minutes, run] of JOBS) {
    if (ctx.jobs.has(name)) continue;
    ctx.jobs.every(name, { minutes, feature: 'fees' }, () => {
      const x = require('./index').forCtx(ctx);
      return x.on() ? run(x) : { skipped: 'off' };
    });
  }
}

module.exports = { registerJobs, JOBS };
