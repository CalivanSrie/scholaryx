'use strict';

const { isConfirmedAdvisor } = require('../advisor-rule');
const TTL_MS = 5 * 60e3;
const SAMPLE = 5;

function createAdviseeCheck({ now = Date.now } = {}) {
  const seen = new Map();
  return async function hasAdvisees(db, user, access = null) {
    if (access && typeof access.isHeld === 'function' && access.isHeld(user)) return false;
    const known = seen.get(user.id);
    if (known && now() - known.at < TTL_MS) return known.value;
    const people = await db.listUsers({ advisorId: user.id, advisorRecords: user.id, active: true, limit: SAMPLE });
    const value = people.some((u) => isConfirmedAdvisor(user, u));
    seen.set(user.id, { at: now(), value });
    return value;
  };
}

module.exports = { createAdviseeCheck };
