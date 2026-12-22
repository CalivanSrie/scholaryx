'use strict';

const { useProbe, get } = require('../health/probes');

const SOON_DAYS = 14;

async function run(health) {
  const x = require('./index').forDb(health.db);
  if (!x || !x.on()) return { status: 'unknown', value: null, detail: ['integrations_unavailable'] };
  const today = x.today();
  const soon = x.addDays(today, SOON_DAYS);
  const keys = await x.db.listApiKeys({ statuses: ['active'], limit: 200 });
  const expiring = keys.filter((k) => k.expiresOn && k.expiresOn >= today && k.expiresOn <= soon).length;
  const value = { activeKeys: keys.length, keysExpiringSoon: expiring, webhooks: 0, webhooksFailing: 0, webhooksDisabled: 0, deliveriesDead: 0 };
  const detail = [];
  if (expiring) detail.push('keys_expiring');
  if (x.webhooksOn()) {
    const hooks = await x.db.listWebhooks({});
    value.webhooks = hooks.length;
    value.webhooksFailing = hooks.filter((w) => w.status === 'active' && w.failures > 0).length;
    value.webhooksDisabled = hooks.filter((w) => w.status === 'disabled').length;
    value.deliveriesDead = await x.db.countWebhookDeliveries({ status: 'dead' });
    if (value.webhooksFailing) detail.push('webhooks_failing');
    if (value.webhooksDisabled) detail.push('webhooks_disabled');
  }
  const status = detail.length ? 'warn' : 'ok';
  return { status, value, detail };
}

function registerProbe() {
  if (get('integrations')) return;
  useProbe({ key: 'integrations', feature: 'integrations', order: 80, name: { en: 'API keys and webhooks', th: 'คีย์ API และ webhook' }, run });
}

module.exports = { registerProbe, run };
