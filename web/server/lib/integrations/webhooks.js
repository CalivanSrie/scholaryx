'use strict';

const crypto = require('node:crypto');
const appEvents = require('../events');
const { createKeyedLock } = require('../keyed-lock');

const ID = /^wh_[0-9a-f-]{36}$/;
const DELIVERY = /^wd_[0-9a-f-]{36}$/;
const STATUSES = ['active', 'paused', 'disabled'];
const DELIVERY_STATUSES = ['pending', 'sent', 'failed', 'dead'];
const CREATE_KEYS = ['name', 'url', 'events', 'password', 'code'];
const EDIT_KEYS = ['name', 'url', 'events', 'version', 'password', 'code'];
const CHANGE_KEYS = ['version', 'password', 'code'];
const DATA_MAX = 4096;
const RESEND_MS = 60 * 60 * 1000;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

const eventNames = () => [...appEvents.NAMES, 'ping'];

module.exports = function webhooks(svc) {
  const { db } = svc;
  const clean = (v, max) => svc.text(typeof v === 'string' ? v.replace(CONTROL, ' ') : '', max);
  const bodyOf = (body, allowed) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw svc.invalid({ body: 'invalid' });
    const fields = {};
    for (const k of Object.keys(body)) if (!allowed.includes(k)) fields[k] = 'unknown_setting';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return body;
  };
  const versionOf = (body) => {
    if (!Number.isInteger(body.version) || body.version < 1) throw svc.invalid({ version: 'invalid' });
    return body.version;
  };
  const oneAtATime = createKeyedLock();
  const note = (action, w, user, extra = '') => svc.audit({ action, name: `${w.id}${extra}` }, user);

  svc.EVENT_NAMES = eventNames;
  svc.requireWebhooks = (user) => {
    if (!svc.webhooksOn()) throw svc.fail(404, 'not_found');
    svc.requireManager(user);
  };

  svc.webhookView = (w) => ({
    id: w.id, name: w.name, url: w.url, events: [...w.events], status: w.status, failures: w.failures, createdAt: w.createdAt, updatedAt: w.updatedAt,
    disabledAt: w.disabledAt || null, version: w.version,
  });
  svc.deliveryView = (d) => ({
    id: d.id, webhookId: d.webhookId, eventId: d.eventId, event: d.event, data: d.data, status: d.status, attempts: d.attempts, nextAt: d.nextAt, lastCode: d.lastCode,
    lastError: d.lastError || null, lastAt: d.lastAt, createdAt: d.createdAt, canResend: d.status === 'dead' && (!d.resentAt || Date.parse(d.resentAt) + RESEND_MS <= svc.clock()),
  });

  function readHook(body) {
    const fields = {};
    const name = clean(body.name, 61);
    if (!name || Array.from(name).length > 60) fields.name = name ? 'too_long' : 'required';
    const target = svc.egress.checkUrl(typeof body.url === 'string' ? body.url.trim() : '', svc.hosts());
    if (target.error) fields.url = target.error;
    const all = eventNames();
    let events = [];
    if (!Array.isArray(body.events) || !body.events.length || body.events.length > all.length) fields.events = 'required';
    else {
      events = [...new Set(body.events.filter((e) => typeof e === 'string'))];
      if (events.length !== body.events.length || events.some((e) => !all.includes(e))) fields.events = 'invalid';
      events = all.filter((e) => events.includes(e));
    }
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return { name, url: target.url, events };
  }

  async function hookOr404(id) {
    if (typeof id !== 'string' || !ID.test(id)) throw svc.fail(404, 'not_found');
    const w = await db.getWebhook(id);
    if (!w) throw svc.fail(404, 'not_found');
    return w;
  }

  svc.listHooks = async (user) => {
    svc.requireWebhooks(user);
    const list = await db.listWebhooks({});
    return { webhooks: list.map(svc.webhookView), events: eventNames(), hosts: svc.hosts(), settings: svc.config() };
  };

  svc.createHook = async (user, body, { prove }) => {
    svc.requireWebhooks(user);
    bodyOf(body, CREATE_KEYS);
    const given = readHook(body);
    const room = async () => {
      if (await db.countWebhooks({}) >= svc.config().maxWebhooks) throw svc.fail(409, 'too_many_webhooks');
    };
    await room();
    await prove();
    const secret = `whsec_${crypto.randomBytes(32).toString('base64url')}`;
    const at = svc.nowIso();
    const saved = await oneAtATime('create', async () => {
      await room();
      return db.saveWebhook({
        id: `wh_${crypto.randomUUID()}`, ...given, secretSealed: require('../vault').sealText('files', secret), status: 'active', failures: 0, createdBy: user.id,
        createdAt: at, updatedAt: at, disabledAt: null,
      }, { expectedVersion: 0 });
    });
    note('webhook_created', saved, user, ` events=${saved.events.length}`);
    return { webhook: svc.webhookView(saved), secret };
  };

  svc.editHook = async (user, id, body, { prove }) => {
    svc.requireWebhooks(user);
    bodyOf(body, EDIT_KEYS);
    const version = versionOf(body);
    const w = await hookOr404(id);
    const given = readHook(body);
    if (w.version !== version) throw svc.fail(409, 'webhook_changed');
    await prove();
    const saved = await db.saveWebhook({ ...w, ...given, updatedAt: svc.nowIso() }, { expectedVersion: w.version });
    note('webhook_changed', saved, user, ` events=${saved.events.length}`);
    return { webhook: svc.webhookView(saved) };
  };

  async function setStatus(user, id, body, prove, from, to, action) {
    svc.requireWebhooks(user);
    bodyOf(body, CHANGE_KEYS);
    const version = versionOf(body);
    const w = await hookOr404(id);
    if (w.version !== version) throw svc.fail(409, 'webhook_changed');
    if (!from.includes(w.status)) throw svc.fail(409, 'webhook_state');
    await prove();
    const saved = await db.saveWebhook({ ...w, status: to, failures: to === 'active' ? 0 : w.failures, disabledAt: to === 'active' ? null : w.disabledAt, updatedAt: svc.nowIso() }, { expectedVersion: w.version });
    note(action, saved, user);
    return { webhook: svc.webhookView(saved) };
  }

  svc.pauseHook = (user, id, body, { prove }) => setStatus(user, id, body, prove, ['active'], 'paused', 'webhook_paused');
  svc.resumeHook = (user, id, body, { prove }) => setStatus(user, id, body, prove, ['paused', 'disabled'], 'active', 'webhook_resumed');

  svc.cleanData = (event, data) => {
    const keys = event === 'ping' ? ['webhookId'] : appEvents.EVENTS[event] || [];
    const src = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    const out = {};
    for (const k of keys) {
      const v = src[k];
      out[k] = typeof v === 'string' && /^[A-Za-z0-9._:-]{1,120}$/.test(v) ? v : null;
    }
    return JSON.stringify(out).length <= DATA_MAX ? out : {};
  };

  svc.enqueue = async (event, hooks) => {
    const at = svc.nowIso();
    const rows = hooks.map((w) => ({
      id: `wd_${crypto.randomUUID()}`, webhookId: w.id, eventId: event.id, event: event.event, data: svc.cleanData(event.event, event.data), status: 'pending', attempts: 0, nextAt: at,
      lastCode: null, lastError: null, lastAt: null, resentAt: null, createdAt: at,
    }));
    if (rows.length) await db.addWebhookDeliveries(rows);
    return rows;
  };

  svc.ping = async (user, id, body, { prove }) => {
    svc.requireWebhooks(user);
    bodyOf(body || {}, ['password', 'code']);
    const w = await hookOr404(id);
    if (w.status !== 'active') throw svc.fail(409, 'webhook_state');
    await prove();
    const [row] = await svc.enqueue({ id: `ev_${crypto.randomUUID()}`, event: 'ping', at: svc.nowIso(), data: { webhookId: w.id } }, [w]);
    note('webhook_pinged', w, user);
    return { delivery: svc.deliveryView(row) };
  };

  svc.listDeliveries = async (user, id, query) => {
    svc.requireWebhooks(user);
    const w = await hookOr404(id);
    const status = svc.get(query, 'status');
    if (status && !DELIVERY_STATUSES.includes(status)) throw svc.invalid({ status: 'invalid' });
    const { limit, offset } = svc.pageOf(query);
    const filter = { webhookId: w.id, status: status || undefined };
    const [list, total] = await Promise.all([db.listWebhookDeliveries({ ...filter, limit, offset }), db.countWebhookDeliveries(filter)]);
    return { deliveries: list.map(svc.deliveryView), total, limit, offset };
  };

  svc.resend = async (user, id, body, { prove }) => {
    svc.requireWebhooks(user);
    bodyOf(body || {}, ['password', 'code']);
    if (typeof id !== 'string' || !DELIVERY.test(id)) throw svc.fail(404, 'not_found');
    const d = await db.getWebhookDelivery(id);
    if (!d) throw svc.fail(404, 'not_found');
    if (d.status !== 'dead') throw svc.fail(409, 'delivery_not_dead');
    if (d.resentAt && Date.parse(d.resentAt) + RESEND_MS > svc.clock()) throw svc.fail(409, 'resent_recently');
    await prove();
    const at = svc.nowIso();
    const saved = await db.updateWebhookDelivery(d.id, { status: 'pending', attempts: 0, nextAt: at, resentAt: at }, { fromStatus: 'dead' });
    if (!saved) throw svc.fail(409, 'delivery_not_dead');
    svc.audit({ action: 'webhook_resent', name: `${d.webhookId} ${d.id}` }, user);
    return { delivery: svc.deliveryView(saved) };
  };

  svc.onEvent = async (event) => {
    if (!svc.webhooksOn() || svc.mode() === 'demo' || svc.modeNow() === 'demo') return 0;
    if (!event || !appEvents.NAMES.includes(event.event)) return 0;
    const hooks = (await db.listWebhooks({ statuses: ['active'] })).filter((w) => w.events.includes(event.event));
    return (await svc.enqueue(event, hooks)).length;
  };

  let offs = [];
  svc.listen = () => {
    if (offs.length) return;
    offs = appEvents.NAMES.map((name) => appEvents.on(name, (event) => svc.onEvent(event)));
  };
  svc.stopListening = () => {
    for (const off of offs) off();
    offs = [];
  };
};

module.exports.STATUSES = STATUSES;
module.exports.DELIVERY_STATUSES = DELIVERY_STATUSES;
