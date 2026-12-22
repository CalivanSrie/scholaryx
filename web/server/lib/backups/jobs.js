'use strict';

function registerJobs(ctx) {
  if (!ctx.jobs) return;
  const x = () => require('./index').forCtx(ctx);
  if (!ctx.jobs.has('backups.schedule')) ctx.jobs.every('backups.schedule', { minutes: 15, feature: 'backups' }, () => x().tick());
  if (!ctx.jobs.has('backups.rotate')) ctx.jobs.every('backups.rotate', { minutes: 1440, feature: 'backups' }, () => x().rotate());
  const sweep = setTimeout(() => {
    if (ctx.features && typeof ctx.features.on === 'function' && !ctx.features.on('backups')) return;
    Promise.resolve().then(() => x().sweep()).catch(() => null);
  }, 5000);
  if (typeof sweep.unref === 'function') sweep.unref();
}

module.exports = { registerJobs };
