'use strict';

async function followSubject(ctx, userId, log = console) {
  const engine = ctx.workflow;
  if (!engine || typeof engine.followSubject !== 'function') return;
  try {
    await engine.followSubject(userId);
  } catch (err) {
    log.warn(`[workflow] the cases of a moved account wait for the next sweep (${err.code || err.message})`);
  }
}

module.exports = { followSubject };
