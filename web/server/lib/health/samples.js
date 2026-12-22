'use strict';

const path = require('node:path');
const { createPrivateStore } = require('../private-store');

const RING = 2016;
const EVENTS_MAX = 200;
const FILE = 'health-samples.json';
const FIELDS = ['diskMinPercent', 'dbMs', 'mailWaiting', 'jobsFailing', 'rssMb', 'loopP99Ms'];

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);

function createSampleStore(privateDir, { saveDelayMs = 2000 } = {}) {
  const store = createPrivateStore(privateDir ? path.join(privateDir, FILE) : '', { saveDelayMs });
  const arr = (key) => {
    const v = store.get(key);
    return Array.isArray(v) ? v : [];
  };
  return {
    samples: () => arr('samples'),
    add(row) {
      const clean = { at: new Date(Date.parse(row.at)).toISOString() };
      for (const f of FIELDS) clean[f] = num(row[f]);
      const next = [...arr('samples'), clean];
      store.set('samples', next.length > RING ? next.slice(next.length - RING) : next);
      return clean;
    },
    alerts: () => {
      const v = store.get('alerts');
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    },
    setAlerts: (v) => store.set('alerts', v),
    events: () => arr('events'),
    addEvents(list) {
      if (!list.length) return;
      const next = [...arr('events'), ...list];
      store.set('events', next.length > EVENTS_MAX ? next.slice(next.length - EVENTS_MAX) : next);
    },
    flush: () => store.flush(),
  };
}

function sampleOf(result) {
  const by = Object.fromEntries(result.probes.map((p) => [p.key, p]));
  const v = (key) => (by[key] && by[key].value) || {};
  return {
    at: result.at,
    diskMinPercent: v('disk').minPercent,
    dbMs: v('database').ms,
    mailWaiting: v('mail').waiting,
    jobsFailing: v('jobs').failing,
    rssMb: v('runtime').rssMb,
    loopP99Ms: v('runtime').loopP99Ms,
  };
}

module.exports = { createSampleStore, sampleOf, RING, EVENTS_MAX, FIELDS, FILE };
