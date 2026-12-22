'use strict';

const BUILD = 'dataexport.build';
const CLEANUP = 'dataexport.cleanup';

function registerJobs(ctx) {
  if (!ctx.jobs || ctx.jobs.has(BUILD)) return;
  ctx.jobs.every(BUILD, { minutes: 2, feature: 'dataExport' }, () => require('./index').forCtx(ctx).runBuild());
  ctx.jobs.every(CLEANUP, { minutes: 60, feature: 'dataExport' }, () => require('./index').forCtx(ctx).runCleanup());
}

module.exports = { registerJobs, BUILD, CLEANUP };
