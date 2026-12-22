'use strict';

const { ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');

const envState = loadSecretsEnv(ROOT);
const { loadConfig } = require('../server/lib/config');
const sm = require('../server/lib/site-mode');
const { createDb } = require('../server/db');
const { createAccess } = require('../server/lib/access');
const { refuseWhileRunning } = require('../server/lib/running-server');
const grants = require('../server/lib/grants');
const { createResolver } = require('../server/lib/workflow/resolve');
const { shown, quoted } = require('../server/lib/plain-text');

const BY = 'npm run grant:confirm';
const USAGE = [
  'Usage: npm run grant:confirm -- <command>',
  '  list                 protected rights waiting for a confirmation, and whether anyone can still confirm them',
  '  confirm <reference>  show what a waiting case gives and its code, when nobody in the system can confirm it any more',
  '  confirm <reference> --yes=<code>  give it, after checking what it shows (the code printed with it)',
].join('\n');

const RIGHTS_ROWS = new Set(['Rights', 'Rights to add']);
const VALUE_MAX = 160;
const RIGHTS_MAX = 4000;
const rowsOf = (c, max) => grants.describe(c, 'en', max).map((r) => `    ${shown(r.label.en)}: ${quoted(r.value, RIGHTS_ROWS.has(r.label.en) ? RIGHTS_MAX : VALUE_MAX)}`).join('\n');
const codeOf = (c) => String(c.version || '').slice(0, 8);
const headOf = (c) => `${quoted(c.reference, 60)} (${quoted((c.payload || {}).kind, 40)}, since ${shown(String(c.createdAt || '').slice(0, 10))}`;

async function open(config) {
  const mode = sm.current();
  const database = sm.dbConfig(mode, config.database);
  refuseWhileRunning(database, config.root, 'the confirmation');
  const settings = sm.settingsFor(mode, { appConfig: config.app, envState });
  const db = await createDb(database, { root: config.root });
  const access = createAccess(config.app);
  await access.reload(db);
  return { mode, settings, db, access, flow: grants.attach({ db, settings, access, mail: null }) };
}

async function confirmersOf(site, c) {
  const resolver = createResolver({ db: site.db, access: site.access });
  const exclude = new Set([c.subjectUserId, c.createdBy].filter(Boolean));
  return resolver.resolve(c, grants.STEPS[0].approvers, exclude, async (id) => site.flow.eligible(c, await site.db.findUserById(id)));
}

const waiting = async (db) => (await db.listCases({ type: grants.TYPE, status: 'pending', limit: 5000 }));

async function list(site) {
  const cases = await waiting(site.db);
  if (!cases.length) {
    console.log('Nothing is waiting for a confirmation.');
    return;
  }
  for (const c of cases) {
    const who = await confirmersOf(site, c);
    console.log(`${headOf(c)}): ${who.length ? `${who.length} person(s) can confirm it in the app` : 'NOBODY can confirm it'}\n${rowsOf(c)}`);
  }
}

async function confirm(site, ref, yes) {
  const c = (await waiting(site.db)).find((x) => x.reference === ref || x.id === ref);
  if (!c) {
    console.error(`No waiting confirmation ${quoted(ref, 60)}. Run: npm run grant:confirm -- list`);
    process.exitCode = 1;
    return;
  }
  const who = await confirmersOf(site, c);
  if (who.length) {
    console.error(`${shown(c.reference)} can still be confirmed in the app by ${who.length} person(s) (Approvals). This script is only for when nobody can.`);
    process.exitCode = 1;
    return;
  }
  if (await site.flow.staleOf(c)) {
    console.error(`${shown(c.reference)} no longer matches what it asked for (the account, role or unit changed). Ask again in the app instead.`);
    process.exitCode = 1;
    return;
  }
  const people = new Set((c.payload.items || []).map((i) => i.userId)).size;
  const code = codeOf(c);
  console.log(`${headOf(c)}${people > 1 ? `, ${people} accounts` : ''}) gives:\n${rowsOf(c, Infinity)}\n    Code: ${shown(code)}`);
  const again = `npm run grant:confirm -- confirm ${shown(c.reference)} --yes=${shown(code)}`;
  if (yes === null) {
    console.log(`Nothing was changed. Check the accounts, roles, units and rights above, then run: ${again}`);
    return;
  }
  if (!code || yes !== code) {
    console.error(`Nothing was changed. ${yes ? `${quoted(yes, 60)} is not the code of what is shown above` : '--yes needs the code of what is shown above'}. Check it, then run: ${again}`);
    process.exitCode = 1;
    return;
  }
  const at = new Date().toISOString();
  const steps = c.steps.map((s) => (s.status === 'active' ? { ...s, status: 'done', doneAt: at } : s.status === 'waiting' ? { ...s, status: 'skipped', doneAt: at } : s));
  const key = `${c.round}:approved`;
  const history = [...c.history, { at, action: 'approved', by: '', byName: BY, note: 'confirmed on the server: nobody in the system could confirm it' }];
  const saved = await site.db.updateCase(c.id, { status: 'approved', steps, history }, { expectedUpdatedAt: c.updatedAt });
  await site.flow.onDecided(saved, { recovery: true });
  await site.db.updateCase(c.id, { history: [...saved.history, { at: new Date().toISOString(), action: 'effect', key, state: 'done' }] });
  site.settings.audit({ action: 'grant_confirmed_on_server', name: `${c.reference} ${c.payload.kind}`, by: 'system', byName: BY });
  console.log(`${shown(c.reference)} is confirmed. The people it names get the right at their next request; every admin can see it in the change history.`);
}

async function main() {
  const args = process.argv.slice(2).map((s) => String(s).trim());
  const yesArgs = args.filter((a) => a === '--yes' || a.startsWith('--yes='));
  const yes = yesArgs.length === 1 ? yesArgs[0].slice('--yes='.length) : null;
  const [command = 'list', ref = '', ...rest] = args.filter((a) => !yesArgs.includes(a));
  const config = loadConfig();
  if ((command !== 'list' && command !== 'confirm') || rest.length || yesArgs.length > 1 || (yesArgs.length && command !== 'confirm') || ref.startsWith('-')) {
    console.log(USAGE);
    process.exitCode = command === 'help' ? 0 : 1;
    return;
  }
  const site = await open(config);
  try {
    if (command === 'list') await list(site);
    else if (!ref) {
      console.log(USAGE);
      process.exitCode = 1;
    } else await confirm(site, ref, yes);
  } finally {
    if (typeof site.db.close === 'function') await site.db.close();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
