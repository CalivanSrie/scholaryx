'use strict';

const BR = require('../bookings/rules');

const CHUNK = 1000;
const DAY_MAX = 50000;
const START_HOUR = 2;

const codeOf = (err) => String((err && err.code) || 'failed').toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 40) || 'failed';

module.exports = function purge(svc) {
  const { db } = svc;
  let running = null;

  async function stopReason(kind, rule, today) {
    if (svc.mode() === 'demo' || svc.modeNow() !== svc.mode()) return 'mode_changed';
    if (!svc.on() || !svc.live(kind)) return 'feature_off';
    const fresh = await db.getRetentionRule(kind.key);
    if (!fresh || fresh.version !== rule.version || !svc.effective(fresh, today)) return 'rule_changed';
    return null;
  }

  svc.purgeKind = async (kind, rule, today = svc.today()) => {
    let removed = 0;
    let ok = true;
    let error = null;
    let cut = null;
    try {
      cut = svc.cutoff(rule.days, today);
      while (removed < DAY_MAX) {
        const stop = await stopReason(kind, rule, today);
        if (stop) {
          error = stop;
          break;
        }
        const limit = Math.min(CHUNK, DAY_MAX - removed);
        const n = await kind.purge({ db, before: cut.before, day: cut.day, limit, ctx: svc.ctx });
        if (!Number.isInteger(n) || n < 0 || n > limit) {
          const err = new Error('retention: a purge step gave a bad count');
          err.code = 'bad_count';
          throw err;
        }
        removed += n;
        if (n < limit) break;
      }
    } catch (err) {
      ok = false;
      error = codeOf(err);
      svc.log.warn(`[retention] ${kind.key} stopped for today: ${error}`);
    }
    const at = new Date(svc.clock()).toISOString();
    await db.addRetentionRun({ key: kind.key, before: cut ? cut.before : at, removed, ok, error, at });
    svc.audit({ action: 'retention_purged', name: `${kind.key} removed=${removed}${ok ? '' : ` failed=${error}`}` }, null);
    return { removed, ok, error };
  };

  svc.ranToday = async (key, today = svc.today()) => {
    const [last] = await db.listRetentionRuns({ key, limit: 1 });
    return Boolean(last) && BR.dayOf(Date.parse(last.at), svc.zone()) === today;
  };

  svc.runPurge = async () => {
    if (running) return { skipped: 'running' };
    running = (async () => {
      if (!svc.on()) return { skipped: 'off' };
      if (svc.mode() === 'demo' || svc.modeNow() !== svc.mode()) return { skipped: 'mode' };
      if (svc.hour() < START_HOUR) return { skipped: 'early' };
      const today = svc.today();
      const kinds = {};
      for (const kind of svc.liveKinds()) {
        const rule = await db.getRetentionRule(kind.key);
        if (!svc.effective(rule, today) || await svc.ranToday(kind.key, today)) continue;
        const out = await svc.purgeKind(kind, rule, today);
        kinds[kind.key] = { removed: out.removed, ok: out.ok };
      }
      return { kinds };
    })();
    try {
      return await running;
    } finally {
      running = null;
    }
  };

  svc.keepsSignIns = async () => {
    if (!svc.on()) return true;
    const kind = svc.kindOf('signIns');
    const rule = kind ? await db.getRetentionRule(kind.key) : null;
    return !rule || !(rule.status === 'held' || svc.effective(rule));
  };
};

module.exports.CHUNK = CHUNK;
module.exports.DAY_MAX = DAY_MAX;
