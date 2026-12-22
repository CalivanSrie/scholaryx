'use strict';

const { ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');

const envState = loadSecretsEnv(ROOT);
const { loadConfig } = require('../server/lib/config');
const { createDb } = require('../server/db');
const sm = require('../server/lib/site-mode');
const { hostRunning } = require('../server/lib/site-host');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { summarize, newId, LOAD_DAYS, SOURCES } = require('../server/lib/protected-holds');
const { refuseNpmFlags } = require('./lib/npm-flags');

const USAGE = [
  'Usage: npm run account-holds -- <command> [--demo]',
  '  status                  the pauses in force now (the default)',
  '  lift <ID or email>      end the pause of one account now',
  '  lift-source <source>    end the pause after a sign-in source change now (sso, directory or mail)',
  '  lift-all                end every pause now',
  '  --demo                  the demo data set instead of the real one',
  'Stop the server first: it keeps the pauses in memory.',
].join('\n');
const BY = 'npm run account-holds';

const at = (ms) => new Date(ms).toISOString();

async function open(mode, config) {
  const db = await createDb(sm.dbConfig(mode, config.database), { root: config.root });
  if (typeof db.listProtectedHolds !== 'function' || typeof db.addProtectedHold !== 'function') {
    throw new Error('This database adapter keeps no pauses (listProtectedHolds, addProtectedHold).');
  }
  return db;
}

async function current(db) {
  const rows = await db.listProtectedHolds({ since: at(Date.now() - LOAD_DAYS * 24 * 3600e3) });
  const { accounts, sources } = summarize(rows);
  const now = Date.now();
  const live = (map) => [...map].filter(([, until]) => until > now);
  return { accounts: live(accounts), sources: live(sources) };
}

async function status(db) {
  const { accounts, sources } = await current(db);
  if (!accounts.length && !sources.length) {
    console.log('Nothing is paused.');
    return;
  }
  for (const [userId, until] of accounts) {
    const u = await db.findUserById(userId);
    console.log(`account ${u ? `${u.studentId} (${u.name})` : userId}: paused until ${at(until)}`);
  }
  for (const [source, until] of sources) console.log(`sign-in source ${source}: paused until ${at(until)}`);
}

async function lift(db, settings, targets) {
  if (!targets.length) {
    console.log('Nothing to lift: it is not paused.');
    return;
  }
  for (const t of targets) {
    await db.addProtectedHold({
      id: newId(), kind: 'lift', userId: t.userId || null, source: t.source || null, reason: 'lifted', at: at(Date.now()), until: at(Date.now()), by: 'system', byName: BY, fields: [],
    });
    settings.audit({ action: 'protected_hold_lifted', name: t.label, by: 'system', byName: BY });
    console.log(`Lifted: ${t.label}`);
  }
}

async function main() {
  refuseNpmFlags('account-holds', { '--demo': 'demo' }, '<command> --demo');
  const args = process.argv.slice(2).filter((a) => a !== '--demo');
  const mode = process.argv.includes('--demo') ? 'demo' : 'real';
  const command = String(args[0] || 'status').trim().toLowerCase();
  if (!['status', 'lift', 'lift-source', 'lift-all'].includes(command)) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  const config = loadConfig();
  const server = hostRunning();
  if (server && command !== 'status') {
    console.error(`Scholaryx is running (process ${server.pid}${server.port ? `, port ${server.port}` : ''}). Stop it first: it keeps the pauses in memory and would not see the change.`);
    process.exitCode = 1;
    return;
  }
  if (command !== 'status') refuseWhileRunning(sm.dbConfig(mode, config.database), config.root, 'the lifted pause');
  const db = await open(mode, config);
  try {
    if (command === 'status') return await status(db);
    const settings = sm.settingsFor(mode, { appConfig: config.app, envState });
    const { accounts, sources } = await current(db);
    if (command === 'lift-all') {
      const targets = [];
      for (const [userId] of accounts) {
        const u = await db.findUserById(userId);
        targets.push({ userId, label: `account ${u ? u.studentId : userId}` });
      }
      for (const [source] of sources) targets.push({ source, label: `sign-in source ${source}` });
      return await lift(db, settings, targets);
    }
    const what = String(args[1] || '').trim();
    if (command === 'lift-source') {
      if (!SOURCES.includes(what)) throw new Error(`Name the source: ${SOURCES.join(', ')}.`);
      return await lift(db, settings, sources.some(([s]) => s === what) ? [{ source: what, label: `sign-in source ${what}` }] : []);
    }
    const u = what ? await db.findUserByLogin(what.toLowerCase()) : null;
    if (!u) throw new Error('No account has that ID or email.');
    return await lift(db, settings, accounts.some(([id]) => id === u.id) ? [{ userId: u.id, label: `account ${u.studentId}` }] : []);
  } finally {
    if (typeof db.close === 'function') await db.close();
  }
}

main().catch((err) => {
  console.error(`[account-holds] ${err.message}`);
  process.exitCode = 1;
});
