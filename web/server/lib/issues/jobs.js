'use strict';

const { forCtx } = require('./index');
const R = require('./rules');

const HOURS = 24;
const BATCH = 500;

async function close(svc) {
  const now = svc.clock();
  const closed = await svc.db.closeResolvedIssues({ before: new Date(now - svc.config().autoCloseDays * R.DAY).toISOString(), at: new Date(now).toISOString() });
  return { closed };
}

async function cleanup(svc) {
  if (!svc.files) return { removed: 0 };
  const cutoff = svc.clock() - HOURS * 3600e3;
  let removed = 0;
  for (const owner of await svc.files.owners()) {
    const old = (await svc.files.list(owner)).filter((f) => Date.parse(f.at) < cutoff);
    for (let i = 0; i < old.length; i += BATCH) {
      const part = old.slice(i, i + BATCH);
      const used = new Set(await svc.db.issuePhotoUse({ ids: part.map((f) => f.id) }));
      const isUsed = async (id) => (await svc.db.issuePhotoUse({ ids: [id] })).length > 0;
      for (const f of part) if (!used.has(f.id) && await svc.files.remove(owner, f.id, () => isUsed(f.id))) removed += 1;
    }
  }
  return { removed };
}

function registerJobs(ctx) {
  if (!ctx.jobs || ctx.jobs.has('issues.close')) return;
  ctx.jobs.every('issues.close', { minutes: 60, feature: 'issues' }, () => {
    const x = forCtx(ctx);
    return x.on() ? close(x) : { skipped: 'off' };
  });
  ctx.jobs.every('issues.cleanup', { minutes: 1440, feature: 'issues' }, () => {
    const x = forCtx(ctx);
    return x.on() ? cleanup(x) : { skipped: 'off' };
  });
}

module.exports = { registerJobs, close, cleanup };
