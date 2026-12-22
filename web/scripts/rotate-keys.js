// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');

const envState = loadSecretsEnv(ROOT);
const { loadConfig } = require('../server/lib/config');
const sm = require('../server/lib/site-mode');
const vault = require('../server/lib/vault');
const R = require('../server/lib/key-rotation');
const { refuseWhileRunning, jsonFileOf } = require('../server/lib/running-server');
const { refusePlainDb } = require('../server/lib/db-transport');
const { isLive } = require('../server/lib/demo-accounts');
const { refuseNpmFlags } = require('./lib/npm-flags');

const USAGE = [
  'Usage: npm run keys:rotate -- <step> [--kind files,2fa,records] [--dry-run] [--limit N]',
  '  status   which keys are being replaced and how much data each key still seals (changes nothing)',
  '  start    make new keys; the old ones stay as *_PREVIOUS and keep reading older data',
  '  run      seal everything sealed with an old key again with the new key (stop and run again any time)',
  '  finish   check nothing needs an old key any more, then retire the old keys',
  '  --dry-run  show what would change, change nothing',
  '  --limit N  seal at most N items in this run, then stop',
  'Stop the server before start, run and finish; it may run in between.',
].join('\n');

const KIND_WORDS = { files: 'files', '2fa': 'twoFactor', twofactor: 'twoFactor', records: 'records' };

function parseArgs(argv) {
  const out = { step: 'status', kinds: [...R.KINDS], dryRun: false, limit: Infinity };
  const rest = [...argv];
  if (rest[0] && !rest[0].startsWith('--')) out.step = rest.shift();
  while (rest.length) {
    const arg = rest.shift();
    const value = () => {
      const v = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : rest.shift();
      if (v === undefined) throw usage(`${arg} needs a value`);
      return v;
    };
    if (arg === '--dry-run') out.dryRun = true;
    else if (arg.startsWith('--kind')) {
      const words = value().split(',').map((w) => w.trim().toLowerCase()).filter(Boolean);
      if (words.includes('all')) out.kinds = [...R.KINDS];
      else {
        const bad = words.filter((w) => !KIND_WORDS[w]);
        if (bad.length || !words.length) throw usage(`unknown kind: ${bad.join(', ') || '(none)'}`);
        out.kinds = [...new Set(words.map((w) => KIND_WORDS[w]))];
      }
    } else if (arg.startsWith('--limit')) {
      const n = Number(value());
      if (!Number.isInteger(n) || n < 1) throw usage('--limit needs a whole number above 0');
      out.limit = n;
    } else throw usage(`unknown option: ${arg}`);
  }
  if (!['status', 'start', 'run', 'finish'].includes(out.step)) throw usage(`unknown step: ${out.step}`);
  return out;
}

function usage(message) {
  const err = new Error(`${message}\n${USAGE}`);
  err.code = 'usage';
  return err;
}

const NAME = vault.KEY_NAMES;
const PREV = vault.PREVIOUS_NAMES;
const label = (kind) => NAME[kind];

async function openStore(mode, config, settings) {
  const dbc = sm.dbConfig(mode, config.database);
  if (dbc.adapter === 'json') {
    const file = mode === 'real' ? jsonFileOf(dbc, config.root) : sm.paths('demo', config).json;
    return fs.existsSync(file) ? { kind: 'json', file } : null;
  }
  if (dbc.adapter !== 'postgres') throw new Error(`database adapter ${dbc.adapter} is not supported here`);
  const url = (dbc.postgres || {}).url || sm.realDbUrl(config.database);
  if (!url) return null;
  refusePlainDb(url, config.database.postgres || {}, { live: mode === 'real' && isLive(settings), label: `${mode} database` });
  const pg = require('pg');
  const opts = config.database.postgres || {};
  const pool = new pg.Pool({ connectionString: url, max: 2, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  try {
    await pool.query('SELECT 1');
  } catch (err) {
    await pool.end().catch(() => {});
    if (mode === 'demo') return null;
    throw err;
  }
  return { kind: 'postgres', pool };
}

async function openSets(config) {
  const sets = [];
  for (const mode of ['real', 'demo']) {
    if (mode === 'demo' && !fs.existsSync(sm.demoDir())) continue;
    const settings = sm.settingsFor(mode, { appConfig: config.app, envState });
    const store = await openStore(mode, config, settings);
    if (mode === 'demo' && !store) continue;
    const p = sm.paths(mode, config);
    const secret = (name) => settings.secret(name) || '';
    const raws = (names) => Object.fromEntries(R.KINDS.map((k) => [k, secret(names[k])]));
    const trees = [
      { dir: p.uploads, skip: [path.join(p.uploads, 'admissions')] },
      { dir: p.privateDir, skip: [...(mode === 'real' ? [sm.demoDir()] : []), p.uploads, p.backups, path.join(p.privateDir, 'backups')] },
    ];
    sets.push({ mode, settings, store, secret, trees, privateDir: p.privateDir, current: raws(NAME), previous: raws(PREV) });
  }
  return sets;
}

async function closeSets(sets) {
  for (const s of sets) if (s.store && s.store.kind === 'postgres') await s.store.pool.end().catch(() => {});
}

function useVault(set) {
  vault.useSecrets({ secret: (name) => set.secret(name) });
}

async function pass(set, ring, { dryRun, count }) {
  const files = { seen: 0, written: 0, leftovers: 0 };
  for (const t of set.trees) {
    const got = R.rotateTree(t.dir, ring, count, { dryRun, skip: t.skip });
    for (const k of Object.keys(files)) files[k] += got[k];
    if (count.stopped) return { files, rows: null };
  }
  if (!set.store) return { files, rows: null };
  if (set.store.kind === 'json') {
    const data = R.readJsonFile(set.store.file);
    const r = R.rotateJsonData(data, ring, count, { dryRun });
    if (r.changed && !dryRun) R.writeJsonFile(set.store.file, r.value);
    return { files, rows: { written: r.changed && !dryRun ? 1 : 0 } };
  }
  return { files, rows: await R.rotatePg(set.store.pool, ring, count, { dryRun }) };
}

const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
const line = (count, key) => R.KINDS.map((k) => `${label(k)} ${count[key][k]}`).join(', ');

function report(set, count, files, { dryRun }) {
  const what = dryRun ? 'would be sealed again' : 'sealed again';
  console.log(`[${set.mode}] ${what}: ${line(count, dryRun ? 'waiting' : 'resealed')}`);
  if (!dryRun && sum(count.waiting)) console.log(`[${set.mode}] still sealed with an old key: ${line(count, 'waiting')}`);
  console.log(`[${set.mode}] sealed with the key in use: ${line(count, 'current')}`);
  if (count.other) console.log(`[${set.mode}] sealed with a key that is not one of these (left as it is): ${count.other}`);
  if (files.leftovers) console.log(`[${set.mode}] half-written copies from a stopped run ${dryRun ? 'found' : 'removed'}: ${files.leftovers}`);
}

async function storedCheck(set, kind) {
  let check = '';
  if (set.store && set.store.kind === 'json') check = R.checkOfJson(R.readJsonFile(set.store.file), kind);
  if (set.store && set.store.kind === 'postgres') check = await R.checkOfPg(set.store.pool, kind);
  return check || R.checkOfSettings(set.settings, kind);
}

function noteOf(set) {
  try {
    return JSON.parse(fs.readFileSync(path.join(set.privateDir, vault.ROTATION_NOTE), 'utf8'));
  } catch {
    return null;
  }
}

async function status(sets, args) {
  const real = sets.find((s) => s.mode === 'real');
  for (const kind of R.KINDS) {
    const state = !real.current[kind] ? 'no key yet' : real.previous[kind] ? `being replaced (old key in ${PREV[kind]})` : 'in use';
    console.log(`${label(kind)}: ${state}`);
  }
  for (const set of sets) {
    if (noteOf(set)) console.log(`[${set.mode}] finish was stopped half way: run npm run keys:rotate -- finish`);
    const count = R.createCount();
    const { files } = await pass(set, R.ringFrom(set), { dryRun: true, count });
    report(set, count, files, { dryRun: true });
  }
  return args;
}

async function start(sets, args, real) {
  if (sets.some(noteOf)) throw new Error('A finish was stopped half way. Run npm run keys:rotate -- finish first.');
  const changes = {};
  const started = [];
  for (const kind of args.kinds) {
    const now = real.current[kind];
    if (!now) {
      console.log(`${label(kind)}: no key yet, so nothing is sealed with it. Nothing to replace.`);
      continue;
    }
    if (envState.external.has(NAME[kind]) || envState.external.has(PREV[kind])) {
      throw new Error(`${NAME[kind]} is set in the server's environment, not in secrets.env. Replace it there by hand: set ${PREV[kind]} to the old value and ${NAME[kind]} to a new one.`);
    }
    if (real.previous[kind]) {
      console.log(`${label(kind)}: already being replaced. Next: npm run keys:rotate -- run`);
      continue;
    }
    const check = await storedCheck(real, kind);
    if (check && !vault.checkMatches(now, check)) {
      throw new Error(`${NAME[kind]} in secrets.env is not the key the data was sealed with. Nothing was changed. Put back the right key from the backup of the private folder first.`);
    }
    changes[PREV[kind]] = now;
    changes[NAME[kind]] = crypto.randomBytes(32).toString('base64url');
    started.push(kind);
  }
  if (!started.length) return;
  if (args.dryRun) {
    console.log(`Would make new keys for: ${started.map(label).join(', ')} (the old ones would stay as ${started.map((k) => PREV[k]).join(', ')}). Nothing was changed.`);
    return;
  }
  real.settings.replaceKeys(changes);
  real.settings.audit({ action: 'keys_rotation_started', name: started.map(label).join(', '), by: 'operator', byName: 'npm run keys:rotate' });
  console.log(`New keys made for: ${started.map(label).join(', ')}. The old keys stay in secrets.env as ${started.map((k) => PREV[k]).join(', ')} and keep reading older data.`);
  console.log('Back up the private folder now: from here on new data is sealed with the new keys.');
  console.log('Next: npm run keys:rotate -- run (the server may run in between; it reads data sealed with either key).');
}

async function run(sets, args) {
  if (!sets.some((s) => R.rotating(R.ringFrom(s)).length)) {
    console.log('No key is being replaced. Start with: npm run keys:rotate -- start');
    return;
  }
  const count = R.createCount({ limit: args.limit });
  let waiting = 0;
  for (const set of sets) {
    const mine = R.createCount();
    mine.budget = count.budget;
    const { files } = await pass(set, R.ringFrom(set), { dryRun: args.dryRun, count: mine });
    count.budget = mine.budget;
    report(set, mine, files, { dryRun: args.dryRun });
    if (mine.stopped) {
      console.log(`Stopped after ${args.limit} item(s) (--limit). Run the same command again to go on.`);
      return;
    }
    waiting += R.left(mine);
  }
  if (args.dryRun) return;
  console.log(waiting
    ? `${waiting} item(s) changed in the database meanwhile and were left as they were. Run the same command again.`
    : 'Done. Next: npm run keys:rotate -- finish');
}

async function finish(sets, args, real) {
  const kinds = R.KINDS.filter((k) => real.previous[k] && real.current[k]);
  const resumed = sets.some(noteOf);
  if (!kinds.length && !resumed) {
    console.log('No key is being replaced. Nothing to finish.');
    return;
  }
  for (const set of sets) {
    const count = R.createCount();
    await pass(set, R.ringFrom(set), { dryRun: true, count });
    if (R.left(count)) {
      throw new Error(`[${set.mode}] ${R.left(count)} item(s) are still sealed with an old key (${line(count, 'waiting')}). Run npm run keys:rotate -- run first. Nothing was changed.`);
    }
  }
  if (args.dryRun) {
    console.log(`Nothing needs the old keys any more: ${kinds.map(label).join(', ')} can be finished. Nothing was changed.`);
    return;
  }
  const at = new Date().toISOString();
  for (const set of sets) R.writeNote(set.privateDir, { stage: 'finish', kinds, at });
  for (const set of sets) {
    useVault(set);
    const ring = R.ringFrom(set);
    const checks = Object.fromEntries(kinds.map((k) => [k, vault.checkValue(set.secret(NAME[k]))]));
    let digests;
    if (set.store && set.store.kind === 'json') {
      const data = R.readJsonFile(set.store.file);
      digests = R.refreshDigestsJson(data, ring);
      for (const k of kinds) R.setCheckJson(data, k, checks[k]);
      R.writeJsonFile(set.store.file, data);
    } else if (set.store) {
      digests = await R.refreshDigestsPg(set.store.pool, ring);
      for (const k of kinds) await R.setCheckPg(set.store.pool, k, checks[k]);
    }
    for (const k of kinds) R.setCheckSettings(set.settings, k, checks[k]);
    if (digests && digests.moved) console.log(`[${set.mode}] student record changes still waiting, kept matching their record: ${digests.moved}`);
    if (digests && digests.unreadable) console.log(`[${set.mode}] record changes whose record could not be read (left as they are): ${digests.unreadable}`);
  }
  const retired = R.keepRetired(real.privateDir, kinds.map((k) => `${at} ${NAME[k]} ${real.previous[k]}`));
  if (kinds.length) real.settings.replaceKeys(Object.fromEntries(kinds.map((k) => [PREV[k], null])));
  for (const set of sets) R.dropNote(set.privateDir);
  for (const set of sets) {
    const fresh = { ...set, previous: Object.fromEntries(R.KINDS.map((k) => [k, ''])), current: Object.fromEntries(R.KINDS.map((k) => [k, set.secret(NAME[k])])) };
    const count = R.createCount();
    await pass(fresh, R.ringFrom(fresh), { dryRun: true, count });
    console.log(`[${set.mode}] check with the new keys only: ${line(count, 'current')} open, ${count.other} with another key`);
  }
  if (kinds.length) real.settings.audit({ action: 'keys_rotation_finished', name: kinds.map(label).join(', '), by: 'operator', byName: 'npm run keys:rotate' });
  console.log(`Finished: ${kinds.map(label).join(', ') || 'the stopped finish'}. The old keys are no longer in secrets.env.`);
  if (retired) console.log(`They are kept in ${retired} (owner only) for backups made before today: after restoring one, put its old key into secrets.env as ${kinds.map((k) => PREV[k]).join(' / ')}, then run npm run keys:rotate -- run and finish.`);
  console.log('Back up the private folder now.');
}

async function main() {
  refuseNpmFlags('keys:rotate', { '--dry-run': 'dry-run', '--kind': 'kind', '--limit': 'limit' }, '<step> [--kind files,2fa,records] [--dry-run] [--limit N]');
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig();
  const changes = !args.dryRun && args.step !== 'status';
  if (changes) refuseWhileRunning(config.database, config.root, 'the data sealed again');
  const sets = await openSets(config);
  const real = sets.find((s) => s.mode === 'real');
  if (!real) throw new Error('The real data set could not be opened.');
  try {
    if (args.step === 'status') await status(sets, args);
    else if (args.step === 'start') await start(sets, args, real);
    else if (args.step === 'run') await run(sets, args);
    else await finish(sets, args, real);
  } finally {
    await closeSets(sets);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.code === 'usage' ? err.message : `[keys:rotate] ${err.message}`);
    process.exit(1);
  });
}

module.exports = { parseArgs };
