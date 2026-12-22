'use strict';

const RETRY_MINUTES = [1, 5, 30, 120, 720];
const BATCH = 200;
const PARALLEL = 4;
const DISABLE_AFTER = 20;

module.exports = function deliver(svc) {
  const { db } = svc;
  let running = null;
  const chains = new Map();
  const serial = (id, fn) => {
    const next = (chains.get(id) || Promise.resolve()).then(fn, fn);
    const kept = next.catch(() => {});
    chains.set(id, kept);
    kept.then(() => {
      if (chains.get(id) === kept) chains.delete(id);
    });
    return next;
  };
  svc.RETRY_MINUTES = RETRY_MINUTES;
  svc.DISABLE_AFTER = DISABLE_AFTER;
  svc.resolve = undefined;
  svc.connect = undefined;

  async function secretOf(w) {
    try {
      return require('../vault').openText('files', w.secretSealed);
    } catch {
      return null;
    }
  }

  async function noteFailure(w, user) {
    const cur = await db.getWebhook(w.id);
    if (!cur) return;
    const failures = (Number(cur.failures) || 0) + 1;
    const disable = failures >= DISABLE_AFTER && cur.status === 'active';
    const at = svc.nowIso();
    try {
      await db.saveWebhook({ ...cur, failures, status: disable ? 'disabled' : cur.status, disabledAt: disable ? at : cur.disabledAt || null, updatedAt: cur.updatedAt }, { expectedVersion: cur.version });
      if (disable) svc.audit({ action: 'webhook_disabled', name: `${cur.id} failures=${failures}` }, user);
    } catch (err) {
      if (!svc.conflict(err)) throw err;
    }
  }

  async function noteSuccess(w) {
    const cur = await db.getWebhook(w.id);
    if (!cur || !cur.failures) return;
    try {
      await db.saveWebhook({ ...cur, failures: 0 }, { expectedVersion: cur.version });
    } catch (err) {
      if (!svc.conflict(err)) throw err;
    }
  }

  async function one(d, hooks) {
    const w = hooks.get(d.webhookId);
    if (!w || w.status !== 'active') return 'waiting';
    const secret = await secretOf(w);
    if (!secret) return 'waiting';
    const body = JSON.stringify({ id: d.eventId, event: d.event, at: d.createdAt, data: d.data || {} });
    const out = await svc.egress.send({
      url: w.url, hosts: svc.hosts(), event: d.event, deliveryId: d.id, body, secret, now: svc.clock(),
      ...(svc.resolve ? { resolve: svc.resolve } : {}), ...(svc.connect ? { connect: svc.connect } : {}),
    });
    const at = svc.nowIso();
    const attempts = (Number(d.attempts) || 0) + 1;
    if (out.ok) {
      await db.updateWebhookDelivery(d.id, { status: 'sent', attempts, lastCode: out.status, lastError: null, lastAt: at, nextAt: null }, { fromStatus: d.status });
      await serial(w.id, () => noteSuccess(w));
      return 'sent';
    }
    const dead = attempts > RETRY_MINUTES.length;
    const nextAt = dead ? null : new Date(svc.clock() + RETRY_MINUTES[attempts - 1] * 60000).toISOString();
    await db.updateWebhookDelivery(d.id, { status: dead ? 'dead' : 'failed', attempts, lastCode: out.status || null, lastError: out.error || null, lastAt: at, nextAt }, { fromStatus: d.status });
    await serial(w.id, () => noteFailure(w, null));
    return dead ? 'dead' : 'failed';
  }

  svc.runDeliveries = async () => {
    if (running) return running;
    running = (async () => {
      if (!svc.on()) return { skipped: 'off' };
      if (svc.mode() === 'demo' || svc.modeNow() === 'demo') return { skipped: 'mode' };
      if (!svc.webhooksOn()) return { skipped: 'no_hosts' };
      const counts = { sent: 0, failed: 0, dead: 0, waiting: 0 };
      const hooks = new Map((await db.listWebhooks({ statuses: ['active'] })).map((w) => [w.id, w]));
      if (!hooks.size) return counts;
      const due = await db.dueWebhookDeliveries({ now: svc.nowIso(), webhookIds: [...hooks.keys()], limit: BATCH });
      if (!due.length) return counts;
      let i = 0;
      const worker = async () => {
        while (i < due.length) {
          const d = due[i];
          i += 1;
          if (!svc.on() || svc.modeNow() === 'demo') return;
          const fresh = hooks.get(d.webhookId) ? await db.getWebhook(d.webhookId) : null;
          if (fresh) hooks.set(fresh.id, fresh);
          try {
            counts[await one(d, hooks)] += 1;
          } catch (err) {
            svc.log.warn(`[integrations] a webhook delivery failed: ${(err && err.code) || 'error'}`);
          }
        }
      };
      await Promise.all(Array.from({ length: PARALLEL }, worker));
      return counts;
    })();
    try {
      return await running;
    } finally {
      running = null;
    }
  };
};

module.exports.RETRY_MINUTES = RETRY_MINUTES;
