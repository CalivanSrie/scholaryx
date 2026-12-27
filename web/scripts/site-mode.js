'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');

const envState = loadSecretsEnv(ROOT);
const { loadConfig } = require('../server/lib/config');
const sm = require('../server/lib/site-mode');
const { hostRunning } = require('../server/lib/site-host');
const { restoreDemo } = require('../server/lib/demo-reset');

const USAGE = [
  'Usage: npm run site-mode -- <command>',
  '  status   which data set the site uses, and when a demo was last put back',
  '  real     go back to the real data (the demo data stays as it is)',
  '  reset    put the demo data back to its starting copy now',
].join('\n');
const BY = 'npm run site-mode';

function realSettings(config) {
  return sm.settingsFor('real', { appConfig: config.app, envState });
}

const inThailand = (iso) => `${new Date(Date.parse(iso) + 7 * 3600e3).toISOString().slice(0, 16).replace('T', ' ')} Thai time`;

function resetLines(state) {
  const last = Date.parse(state.demoResetAt) || 0;
  const failed = (Date.parse(state.demoResetFailedAt) || 0) > last;
  return [
    `Demo reset: last ${last ? inThailand(state.demoResetAt) : 'not known'}, next ${inThailand(sm.nextNightly(state))}`,
    ...(failed ? [`Demo reset: FAILED at ${inThailand(state.demoResetFailedAt)}. The server tries again; the reason is in its log.`] : []),
  ];
}

function status(config) {
  const state = sm.readState();
  const server = hostRunning();
  const demo = sm.demoAvailable(config);
  console.log(`Data set now: ${sm.current()}${sm.lockedMode() ? ` (fixed by SCX_SITE_MODE_LOCK=${sm.lockedMode()})` : ''}`);
  if (state.changedAt) console.log(`Last change: ${state.changedAt}${state.changedBy ? ` by ${state.changedBy}` : ''}`);
  console.log(`Demo data: ${sm.manifestOf() ? 'made' : 'not made yet'}${demo.ok ? '' : ` (cannot be used: ${demo.reason})`}`);
  if (sm.current() === 'demo') for (const line of resetLines(state)) console.log(line);
  console.log(`Server: ${server ? `running (process ${server.pid}, port ${server.port})` : 'not running'}`);
}

function toReal(config) {
  if (sm.current() === 'real') {
    console.log('The site already uses the real data. Nothing changed.');
    return;
  }
  sm.writeState({ mode: 'real', changedAt: new Date().toISOString(), changedBy: BY, via: 'cli' });
  const server = hostRunning();
  if (server) {
    console.log(`The running server (process ${server.pid}) switches to the real data within a few seconds. Everyone signs in again.`);
    return;
  }
  realSettings(config).audit({ action: 'site_mode_changed', name: 'demo → real', by: 'system', byName: BY });
  fs.rmSync(path.join(sm.paths('demo', config).privateDir, 'sessions.json'), { force: true });
  console.log('The site uses the real data from its next start.');
}

async function reset(config) {
  if (!sm.manifestOf()) {
    console.error('The demo data has not been made yet: it is made the first time the site is switched to demo.');
    process.exitCode = 1;
    return;
  }
  const server = hostRunning();
  if (server) {
    sm.writeState({ resetRequestedAt: new Date().toISOString(), resetRequestedBy: BY, resetPending: true });
    console.log(`The running server (process ${server.pid}) puts the demo data back within a few seconds. Everyone in the demo signs in again.`);
    return;
  }
  await restoreDemo(config, { log: console });
  fs.rmSync(path.join(sm.paths('demo', config).privateDir, 'sessions.json'), { force: true });
  const { day, hour } = sm.bangkokDay();
  sm.writeState({ demoResetAt: new Date(Date.now()).toISOString(), ...(hour >= 3 ? { demoResetOn: day } : {}), resetPending: false });
  realSettings(config).audit({ action: 'demo_reset', name: BY, by: 'system', byName: BY });
  console.log('The demo data is back to its starting copy.');
}

async function main() {
  const command = String(process.argv[2] || '').trim().toLowerCase();
  const config = loadConfig();
  if (command === 'status' || command === '') return status(config);
  if (sm.lockedMode() && (command === 'real' || command === 'demo')) {
    console.error(`SCX_SITE_MODE_LOCK=${sm.lockedMode()} fixes the data set. Change it where the server's environment is set.`);
    process.exitCode = 1;
    return undefined;
  }
  if (command === 'real') return toReal(config);
  if (command === 'reset') return reset(config);
  console.error(USAGE);
  process.exitCode = 1;
  return undefined;
}

main().catch((err) => {
  console.error(`[site-mode] ${err.code || err.message}`);
  process.exitCode = 1;
});
