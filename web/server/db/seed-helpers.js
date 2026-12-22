'use strict';

const crypto = require('node:crypto');

const ORDER = ['submitted', 'processing', 'approved'];

/** Turns a seed entry ({ status, daysAgo, ... }) into a full request with history. */
function buildSeedRequest(r, now = Date.now()) {
  const created = now - (r.daysAgo || 0) * 864e5;
  const steps = r.status === 'attention' ? ['submitted', 'processing', 'attention'] : ORDER.slice(0, ORDER.indexOf(r.status) + 1);
  const gap = steps.length > 1 ? Math.min(864e5, (now - created) / steps.length) : 0;
  const history = steps.map((status, i) => ({
    status,
    at: new Date(created + i * gap).toISOString(),
    ...(status === 'attention' && r.note ? { note: r.note } : {}),
  }));
  const id = r.id || crypto.randomUUID();
  return {
    id,
    reference: `SCX-${id.replace(/-/g, '').slice(0, 8).toUpperCase()}`,
    userId: r.userId,
    itemId: r.itemId,
    status: r.status,
    note: r.note || '',
    history,
    createdAt: history[0].at,
    updatedAt: history[history.length - 1].at,
  };
}

module.exports = { buildSeedRequest };
