'use strict';

const { limitKeyOf } = require('./network');
const { sweepEvery } = require('./timers');

const NAME_MAX = 120;

function createDenialLog({ audit, windowMs = 60 * 1000, maxPerWindow = 60, maxKeys = 10000, now = Date.now, timer = true }) {
  const windows = new Map();
  let budget = { start: now(), written: 0, over: 0 };

  const write = (entry) => {
    if (budget.written >= maxPerWindow) return false;
    budget.written += 1;
    audit(entry);
    return true;
  };
  const close = (w) => {
    const more = w.count - w.logged;
    if (more <= 0) return;
    if (!write({ ...w.last, name: `${w.last.name} ×${more}`, count: more })) budget.over += more;
  };

  function tick(t = now(), all = false) {
    for (const [key, w] of windows) {
      if (!all && t - w.start < windowMs) continue;
      windows.delete(key);
      close(w);
    }
    if (!all && t - budget.start < windowMs) return;
    const { over } = budget;
    budget = { start: t, written: 0, over: 0 };
    if (over) audit({ action: 'access_denied', name: `many addresses ×${over}`, count: over });
  }

  function record({ ip, method, path, code, by, byName }) {
    const t = now();
    tick(t);
    const key = `${limitKeyOf(ip) || 'unknown'}|${by || ''}`;
    const entry = {
      action: 'access_denied',
      name: `${method} ${String(path).slice(0, NAME_MAX)} (${code})`,
      by,
      byName,
      ip,
    };
    const w = windows.get(key);
    if (w) {
      w.count += 1;
      w.last = entry;
      return false;
    }
    if (windows.size >= maxKeys) {
      budget.over += 1;
      return false;
    }
    const logged = write(entry) ? 1 : 0;
    windows.set(key, { start: t, count: 1, logged, last: entry });
    return logged === 1;
  }

  if (timer) sweepEvery(() => tick(), windowMs);

  return { record, tick, flush: () => tick(now(), true) };
}

module.exports = { createDenialLog };
