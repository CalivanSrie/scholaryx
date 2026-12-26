'use strict';

const { forCtx } = require('./index');

const HOURS = 24;

async function cleanup(svc) {
  if (!svc.files) return { removed: 0 };
  const cutoff = svc.clock() - HOURS * 3600e3;
  let removed = 0;
  for (const sectionId of await svc.files.sections()) {
    const used = await svc.usedFiles(sectionId);
    for (const owner of await svc.files.owners(sectionId)) {
      for (const f of await svc.files.list(sectionId, owner)) {
        if (used.has(f.id) || !(Date.parse(f.at) < cutoff)) continue;
        if (await svc.files.remove(sectionId, owner, f.id, async () => (await svc.usedFiles(sectionId)).has(f.id))) removed += 1;
      }
    }
  }
  return { removed };
}

function registerJobs(ctx) {
  if (!ctx.jobs || ctx.jobs.has('assignments.cleanup')) return;
  ctx.jobs.every('assignments.cleanup', { minutes: 1440, feature: 'assignments' }, () => {
    const x = forCtx(ctx);
    return x.on() ? cleanup(x) : { skipped: 'off' };
  });
}

module.exports = { registerJobs, cleanup };
