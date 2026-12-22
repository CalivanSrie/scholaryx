'use strict';

const crypto = require('node:crypto');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv, createSettings } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { initVault, hasKey, sealText } = require('../server/lib/vault');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/integrations');
const E = require('../server/lib/integrations/egress');
const BR = require('../server/lib/bookings/rules');
const AR = require('../server/lib/academics/rules');

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const NAME = 'Library system (sample)';
const ROUTES = ['/api/v1/org/units', '/api/v1/courses', '/api/v1/sections', '/api/v1/terms'];

const newPrefix = () => Array.from(crypto.randomBytes(8), (b) => CROCKFORD[b & 31]).join('');

async function main() {
  const dry = process.argv.includes('--dry');
  const envState = loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo connections');
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no API keys or webhooks.`);
  initVault(createSettings({ appConfig: config.app, envState }));
  const staff = (await db.listUsers({ role: 'admin', active: true, limit: 1 })).filter((u) => u.id);
  const by = staff.length ? staff[0].id : 'demo';
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  const today = BR.dayOf(now, AR.DEFAULT_SETTINGS.timezone);
  let added = 0;
  const say = (text) => {
    console.log(`  ${dry ? 'would add' : 'added'} ${text}`);
    added += 1;
  };

  const keys = await db.listApiKeys({ limit: 200 });
  let key = keys.find((k) => k.name === NAME);
  if (!key) {
    say(`the API key "${NAME}" (read units, terms, courses and sections; it was never shown, so rotate it on /integrations to get one to use)`);
    if (!dry) {
      const prefix = newPrefix();
      const hidden = `scx_${prefix}_${crypto.randomBytes(32).toString('base64url')}`;
      key = await db.saveApiKey({
        id: `ak_${crypto.randomUUID()}`, name: NAME, note: 'Reads the course list every night.', prefix, secretHash: crypto.createHash('sha256').update(hidden).digest('hex'),
        scopes: ['org.read', 'academics.read'], unitId: null, allowFrom: [], ratePerMinute: 60, expiresOn: BR.addDays(today, 180), status: 'active', caseId: null, revealUntil: null,
        createdBy: by, approvedBy: null, createdAt: iso(now), lastUsedAt: iso(now - 3600 * 1000),
      }, { expectedVersion: 0 });
    }
  }
  if (key && !(await db.countApiCalls({ keyId: key.id }))) {
    say('12 sample calls of that key over the last day');
    if (!dry) {
      for (let i = 0; i < 12; i += 1) {
        await db.addApiCall({ keyId: key.id, method: 'GET', route: ROUTES[i % ROUTES.length], status: i === 7 ? 429 : 200, ms: 8 + (i % 5) * 3, ip: '203.0.113.20', rows: i === 7 ? 0 : 20 + i, at: iso(now - (12 - i) * 2 * 3600 * 1000) });
      }
    }
  }

  const hosts = E.parseHosts(process.env.SCX_WEBHOOK_HOSTS);
  if (!hosts.length || !hasKey('files')) {
    console.log('  no sample webhook: set SCX_WEBHOOK_HOSTS and the files key first');
  } else if (!(await db.countWebhooks({}))) {
    say(`a paused webhook to https://${hosts[0]}/scholaryx (paused, so nothing is sent until someone turns it on)`);
    if (!dry) {
      await db.saveWebhook({
        id: `wh_${crypto.randomUUID()}`, name: 'Student information sync (sample)', url: `https://${hosts[0]}/scholaryx`, events: ['account.created', 'account.deactivated'],
        secretSealed: sealText('files', `whsec_${crypto.randomBytes(32).toString('base64url')}`), status: 'paused', failures: 0, createdBy: by, createdAt: iso(now), updatedAt: iso(now), disabledAt: null,
      }, { expectedVersion: 0 });
    }
  }

  console.log(added ? `${added} sample item(s) ${dry ? 'would be' : 'were'} added. Turn on Connections in Admin → Systems and grant admin.integrations to see them.` : 'Everything was already there.');
  if (!dry && added && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
