// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { limitKeyOf } = require('./network');
const { sweepEvery } = require('./timers');
const { stepsShared, hashOf } = require('./signin-steps');

const MAX_TOTAL = 50000;
const PER_ADDRESS = 2000;
const PER_LISTED_ADDRESS = 10000;

function createPendingStarts({ ttlMs, maxTotal = MAX_TOTAL, db = null, kind = '' }) {
  const entries = new Map();
  const slots = new Map();

  function remove(id) {
    const entry = entries.get(id);
    if (!entry) return null;
    entries.delete(id);
    const mine = slots.get(entry.slot);
    mine.delete(id);
    if (!mine.size) slots.delete(entry.slot);
    return entry;
  }

  function dropExpired(ids, now) {
    for (const id of ids) {
      if (entries.get(id).expires > now) return;
      remove(id);
    }
  }

  const firstOf = (ids) => ids.values().next().value;
  const countOf = (slot) => (slots.has(slot) ? slots.get(slot).size : 0);
  const waitFor = (id, now) => Math.max(1, Math.ceil((entries.get(id).expires - now) / 1000));

  sweepEvery(() => dropExpired(entries.keys(), Date.now()), 60 * 1000);

  return {
    add(id, value, { slot, max, replaceOldest = false }) {
      const now = Date.now();
      if (stepsShared(db)) {
        return db.startSignInStep({ key: hashOf(id), kind, userId: hashOf(`${kind}|${slot}`), data: value, expiresAt: now + ttlMs }, { max, total: maxTotal, replaceOldest });
      }
      if (slots.has(slot)) dropExpired(slots.get(slot), now);
      while (replaceOldest && countOf(slot) >= max) remove(firstOf(slots.get(slot)));
      if (countOf(slot) >= max) return waitFor(firstOf(slots.get(slot)), now);
      if (entries.size >= maxTotal) dropExpired(entries.keys(), now);
      if (entries.size >= maxTotal) return waitFor(entries.keys().next().value, now);
      entries.set(id, { value, slot, expires: now + ttlMs });
      if (!slots.has(slot)) slots.set(slot, new Set());
      slots.get(slot).add(id);
      return 0;
    },
    take(id) {
      if (stepsShared(db)) return db.useSignInStep(kind, hashOf(id)).then((step) => (step ? step.data : null));
      const entry = remove(id);
      return entry && entry.expires > Date.now() ? entry.value : null;
    },
  };
}

function addressSlot(ip, network = null) {
  const listed = Boolean(network && typeof network.isListed === 'function' && network.isListed(ip));
  return { slot: limitKeyOf(ip), max: listed ? PER_LISTED_ADDRESS : PER_ADDRESS };
}

module.exports = { createPendingStarts, addressSlot, MAX_TOTAL, PER_ADDRESS, PER_LISTED_ADDRESS };
