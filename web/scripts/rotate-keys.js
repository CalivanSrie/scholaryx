// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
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
const suites = require('../server/lib/crypto-suites');
const R = require('../server/lib/key-rotation');
const { refuseWhileRunning, jsonFileOf } = require('../server/lib/running-server');
const { refusePlainDb } = require('../server/lib/db-transport');
const { isLive } = require('../server/lib/demo-accounts');
const { keyProblem: admissionsKeyProblem } = require('../server/lib/admissions');
const { refuseNpmFlags } = require('./lib/npm-flags');

const USAGE = [
  'Usage: npm run keys:rotate -- <step> [--kind files,2fa,records,admissions,form | signing,audit] [--dry-run] [--limit N]',
  '  status   which keys are being replaced and how much data each key still seals (changes nothing)',
  '  start    make new keys; the old ones stay as *_PREVIOUS and keep reading older data',
  '  run      seal everything sealed with an old key again with the new key (stop and run again any time)',
  '  finish   check nothing needs an old key any more, then retire the old keys',
  '  The form key (SCX_FORM_KEY) seals nothing that is kept, so start replaces it at once.',
  '  --kind signing,audit  only when named: start replaces the key of teacher signatures and grade approvals, or of the change',
  '             history, at once and for good. Signatures that are valid now are marked as checked; the history goes on in a new file.',
  '  --dry-run  show what would change, change nothing',
  '  --limit N  seal at most N items in this run, then stop',
  'Stop the server before start, run and finish; it may run in between.',
].join('\n');

const FORM = 'form';
const FORM_KEY = 'SCX_FORM_KEY';
const ALL = [...R.KINDS, FORM];
const ONCE = ['signing', 'audit'];
const ONCE_KEY = { signing: 'SCX_SIGNING_KEY', audit: 'SCX_AUDIT_KEY' };
const oncePrevious = (kind) => `${ONCE_KEY[kind]}_PREVIOUS`;
const KIND_WORDS = {
  signing: 'signing', audit: 'audit',
  files: 'files', '2fa': 'twoFactor', twofactor: 'twoFactor', records: 'records', admissions: 'admissions', form: FORM,
};

function parseArgs(argv) {
  const out = { step: 'status', kinds: [...ALL], named: false, dryRun: false, limit: Infinity };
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
      if (words.includes('all')) {
        out.kinds = [...ALL];
        out.named = false;
      } else {
        const bad = words.filter((w) => !KIND_WORDS[w]);
        if (bad.length || !words.length) throw usage(`unknown kind: ${bad.join(', ') || '(none)'}`);
        out.kinds = [...new Set(words.map((w) => KIND_WORDS[w]))];
        out.named = true;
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

const NAME = R.KEY_NAMES;
const PREV = R.PREVIOUS_NAMES;
const label = (kind) => (kind === FORM ? FORM_KEY : ONCE_KEY[kind] || NAME[kind]);

function poolFor(url, config) {
  const pg = require('pg');
  const opts = config.database.postgres || {};
  return new pg.Pool({ connectionString: url, max: 2, ssl: require('../server/lib/tls-peer').databaseTls(opts) });
}

async function openAdmissions(config, settings) {
  const dbc = sm.dbConfig('real', config.database);
  if (dbc.adapter === 'json') {
    const file = sm.admissionsJsonFile('real', config);
    return fs.existsSync(file) ? { kind: 'json', file } : { kind: 'none' };
  }
  const url = sm.admissionsDbUrl('real');
  if (!url) return null;
  sm.assertAdmissionsSeparate(config, 'real');
  refusePlainDb(url, config.database.postgres || {}, { live: isLive(settings), label: 'admissions database' });
  const pool = poolFor(url, config);
  try {
    await pool.query('SELECT 1');
  } catch (err) {
    await pool.end().catch(() => {});
    throw new Error(`The admissions database cannot be opened (${err.code || err.message}). Nothing was changed.`, { cause: err });
  }
  return { kind: 'postgres', pool };
}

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
  const pool = poolFor(url, config);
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
    const current = raws(NAME);
    const set = { mode, settings, store, admissions: null, secret, trees: [], privateDir: p.privateDir, current, previous: raws(PREV) };
    sets.push(set);
    if (current.admissions) {
      try {
        set.admissions = await openAdmissions(config, settings);
      } catch (err) {
        await closeSets(sets);
        throw err;
      }
    }
    set.trees = [
      { dir: p.uploads, skip: current.admissions ? [] : [path.join(p.uploads, 'admissions')] },
      { dir: p.privateDir, skip: [...(mode === 'real' ? [sm.demoDir()] : []), p.uploads, p.backups, path.join(p.privateDir, 'backups')] },
    ];
  }
  return sets;
}

const storesOf = (set) => [set.store, set.admissions].filter((s) => s && s.kind !== 'none');

async function closeSets(sets) {
  for (const set of sets) for (const s of storesOf(set)) if (s.kind === 'postgres') await s.pool.end().catch(() => {});
}

function useVault(set) {
  vault.useSecrets({ secret: (name) => set.secret(name) });
}

async function pass(set, ring, { dryRun, count }) {
  const files = { seen: 0, written: 0, leftovers: 0 };
  for (const t of set.trees) {
    const got = R.rotateTree(t.dir, ring, count, { dryRun, skip: t.skip });
    for (const k of Object.keys(files)) files[k] += got[k];
    if (count.stopped) return { files };
  }
  for (const store of storesOf(set)) {
    if (count.stopped) break;
    if (store.kind === 'json') {
      const data = R.readJsonFile(store.file);
      const r = R.rotateJsonData(data, ring, count, { dryRun });
      if (r.changed && !dryRun) R.writeJsonFile(store.file, r.value);
    } else await R.rotatePg(store.pool, ring, count, { dryRun });
  }
  return { files };
}

function refuseUnreachable(set) {
  if (set.current.admissions && set.previous.admissions && admissionsKeyProblem(set.current.admissions)) {
    throw new Error(`${NAME.admissions} is not a key made of 32 random bytes, so the server would not read the applicants' data sealed with it. Put a random key there (.env.example shows how to make one). Nothing was changed.`);
  }
  if (set.current.admissions && set.previous.admissions && !set.admissions) {
    throw new Error(`${NAME.admissions} is being replaced, but SCX_ADMISSIONS_DB_URL is not set, so the applicants' data cannot be reached. Set it first. Nothing was changed.`);
  }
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
  console.log(`${FORM_KEY}: ${real.secret(FORM_KEY) ? 'in use (start replaces it at once)' : 'no key yet'}`);
  for (const kind of ONCE) {
    const state = !real.secret(ONCE_KEY[kind]) ? 'no key yet' : real.secret(oncePrevious(kind)) ? 'being replaced: run npm run keys:rotate -- finish' : `in use (start --kind ${kind} replaces it)`;
    console.log(`${ONCE_KEY[kind]}: ${state}`);
  }
  for (const set of sets) {
    for (const a of set.settings.auditArchives()) console.log(`[${set.mode}] older history file ${a.name}: ${{ intact: 'unchanged', changed: 'CHANGED since it was closed', gone: 'no longer in the private folder' }[a.state]}`);
    if (noteOf(set)) console.log(`[${set.mode}] finish was stopped half way: run npm run keys:rotate -- finish`);
    const count = R.createCount();
    const { files } = await pass(set, R.ringFrom(set), { dryRun: true, count });
    report(set, count, files, { dryRun: true });
  }
  return args;
}

async function opensNothing(set, kind) {
  const count = R.createCount();
  await pass({ ...set, store: null, trees: [{ dir: path.join(set.trees[0].dir, 'admissions'), skip: [] }] }, R.ringFrom({ current: { [kind]: set.current[kind] } }), { dryRun: true, count });
  return count.other > 0 && count.current[kind] === 0;
}

function newFormKey(real, args) {
  if (!real.secret(FORM_KEY)) {
    console.log(`${FORM_KEY}: no key yet. Nothing to replace.`);
    return {};
  }
  if (envState.external.has(FORM_KEY)) {
    const text = `${FORM_KEY} is set in the server's environment, not in secrets.env. Put a new value there by hand.`;
    if (args.named) throw new Error(text);
    console.log(text);
    return {};
  }
  return { [FORM_KEY]: crypto.randomBytes(32).toString('base64url') };
}

async function carrySignatures(set, keys, { dryRun }) {
  if (!set.store) return { carried: 0, current: 0, invalid: 0 };
  if (set.store.kind === 'postgres') return R.carrySignaturesPg(set.store.pool, keys, { dryRun });
  const data = R.readJsonFile(set.store.file);
  const count = R.carrySignaturesJson(data, keys);
  if (count.carried && !dryRun) R.writeJsonFile(set.store.file, data);
  return count;
}

function tellSignatures(set, count, { dryRun }) {
  console.log(`[${set.mode}] signatures valid with the old key, ${dryRun ? 'to be ' : ''}marked as checked: ${count.carried}`);
  if (count.invalid) console.log(`[${set.mode}] signatures that ${dryRun ? 'are' : 'were'} not valid before the change either (left as they are, and shown as not valid): ${count.invalid}`);
}

function historyOrFail(set, found) {
  if (found.state === 'broken') {
    throw new Error(`[${set.mode}] the change history is not whole (line ${found.line}: ${found.reason}), so a new file would hide that. Look into it first; keep a copy of admin-audit.log and admin-audit.head. Nothing was changed.`);
  }
  return found;
}

const onceKeys = (set, kind) => ({ now: set.secret(ONCE_KEY[kind]), old: set.secret(oncePrevious(kind)) });

async function applyOnce(sets, kinds, real) {
  const at = new Date().toISOString();
  const told = [];
  for (const kind of kinds) {
    for (const set of sets) {
      const { now, old } = onceKeys(set, kind);
      if (kind === 'signing') {
        const count = await carrySignatures(set, { now, old, at }, { dryRun: false });
        tellSignatures(set, count, { dryRun: false });
        told.push([set, { action: 'signing_key_changed', name: `checked=${count.carried + count.current} not_valid=${count.invalid}` }]);
      } else {
        historyOrFail(set, set.settings.changeAuditKey(now, old));
        const { ok, brokenAt, reason } = set.settings.verifyAudit();
        if (!ok) throw new Error(`[${set.mode}] the new history file does not check (line ${brokenAt}: ${reason}). The old key is kept as ${oncePrevious(kind)}.`);
        console.log(`[${set.mode}] the change history goes on in a new file, which holds the fingerprint of the old one.`);
      }
    }
  }
  const mine = kinds.filter((k) => !envState.external.has(oncePrevious(k)));
  const retired = R.keepRetired(real.privateDir, mine.map((k) => `${at} ${ONCE_KEY[k]} ${real.secret(oncePrevious(k))}`));
  if (mine.length) real.settings.replaceKeys(Object.fromEntries(mine.map((k) => [oncePrevious(k), null])));
  for (const [set, entry] of told) set.settings.audit({ ...entry, by: 'operator', byName: 'npm run keys:rotate' });
  console.log(`Replaced for good: ${kinds.map(label).join(', ')}.${retired ? ` The old key is kept in ${retired} only to read a backup made before today; it no longer makes anything valid.` : ''}`);
  for (const k of kinds.filter((x) => !mine.includes(x))) console.log(`Now remove ${oncePrevious(k)} from the server's environment.`);
}

async function startOnce(sets, kinds, args, real) {
  for (const kind of kinds) {
    if (!real.secret(ONCE_KEY[kind])) throw new Error(`${ONCE_KEY[kind]}: no key yet. Nothing to replace.`);
    if (real.secret(oncePrevious(kind))) throw new Error(`${ONCE_KEY[kind]} is already being replaced. Run npm run keys:rotate -- finish.`);
    if (envState.external.has(ONCE_KEY[kind])) {
      throw new Error(`${ONCE_KEY[kind]} is set in the server's environment, not in secrets.env. With the server stopped, set ${oncePrevious(kind)} there to the old value and ${ONCE_KEY[kind]} to a new one, then run npm run keys:rotate -- finish with the same environment. Nothing was changed.`);
    }
  }
  for (const set of sets) {
    if (kinds.includes('signing')) tellSignatures(set, await carrySignatures(set, { now: '', old: set.secret(ONCE_KEY.signing), at: '' }, { dryRun: true }), { dryRun: true });
    if (kinds.includes('audit')) historyOrFail(set, set.settings.auditKeyState('', set.secret(ONCE_KEY.audit)));
  }
  if (args.dryRun) {
    console.log(`Would replace for good: ${kinds.map(label).join(', ')}. Nothing was changed.`);
    return;
  }
  for (const set of sets) R.writeNote(set.privateDir, { stage: 'start', kinds, at: new Date().toISOString() });
  real.settings.replaceKeys(Object.fromEntries(kinds.flatMap((k) => [[oncePrevious(k), real.secret(ONCE_KEY[k])], [ONCE_KEY[k], crypto.randomBytes(32).toString('base64url')]])));
  await applyOnce(sets, kinds, real);
  for (const set of sets) R.dropNote(set.privateDir);
  console.log('Back up the private folder and the database now.');
}

async function start(sets, args, real) {
  if (sets.some(noteOf)) throw new Error('A key change was stopped half way. Run npm run keys:rotate -- finish first.');
  const once = args.kinds.filter((k) => ONCE.includes(k));
  if (once.length) {
    if (once.length !== args.kinds.length) throw new Error('Replace signing and audit on their own: npm run keys:rotate -- start --kind signing,audit');
    await startOnce(sets, once, args, real);
    return;
  }
  const changes = {};
  const started = [];
  for (const kind of args.kinds.filter((k) => k !== FORM)) {
    const now = real.current[kind];
    if (!now) {
      console.log(`${label(kind)}: no key yet, so nothing is sealed with it. Nothing to replace.`);
      continue;
    }
    if (envState.external.has(NAME[kind]) || envState.external.has(PREV[kind])) {
      const text = `${NAME[kind]} is set in the server's environment, not in secrets.env. Replace it there by hand: set ${PREV[kind]} to the old value and ${NAME[kind]} to a new one.`;
      if (kind !== 'admissions' || args.named) throw new Error(text);
      console.log(`${text} It is left as it is now.`);
      continue;
    }
    if (kind === 'admissions' && !real.admissions) {
      const text = `${NAME[kind]}: SCX_ADMISSIONS_DB_URL is not set, so the applicants' data cannot be reached.`;
      if (args.named) throw new Error(`${text} Nothing was changed.`);
      console.log(`${text} The key is left as it is.`);
      continue;
    }
    if (real.previous[kind]) {
      console.log(`${label(kind)}: already being replaced. Next: npm run keys:rotate -- run`);
      continue;
    }
    const check = await storedCheck(real, kind);
    if (check ? !vault.checkMatches(now, check) : kind === 'admissions' && await opensNothing(real, kind)) {
      throw new Error(`${NAME[kind]} in secrets.env is not the key the data was sealed with. Nothing was changed. Put back the right key from the backup of the private folder first.`);
    }
    changes[PREV[kind]] = now;
    changes[NAME[kind]] = crypto.randomBytes(32).toString('base64url');
    started.push(kind);
  }
  const again = !started.length && R.KINDS.some((k) => real.previous[k]);
  const form = args.kinds.includes(FORM) && !(again && !args.named) ? newFormKey(real, args) : {};
  if (!started.length && !form[FORM_KEY]) return;
  if (args.dryRun) {
    if (started.length) console.log(`Would make new keys for: ${started.map(label).join(', ')} (the old ones would stay as ${started.map((k) => PREV[k]).join(', ')}). Nothing was changed.`);
    if (form[FORM_KEY]) console.log(`Would replace ${FORM_KEY} at once. Nothing was changed.`);
    return;
  }
  real.settings.replaceKeys({ ...changes, ...form });
  real.settings.audit({ action: 'keys_rotation_started', name: [...started, ...(form[FORM_KEY] ? [FORM] : [])].map(label).join(', '), by: 'operator', byName: 'npm run keys:rotate' });
  if (form[FORM_KEY]) console.log(`${FORM_KEY} is replaced. Contact forms open in a browser now must be opened again; nothing else is needed for it.`);
  if (!started.length) {
    console.log('Back up the private folder now.');
    return;
  }
  console.log(`New keys made for: ${started.map(label).join(', ')}. The old keys stay in secrets.env as ${started.map((k) => PREV[k]).join(', ')} and keep reading older data.`);
  console.log('Back up the private folder now: from here on new data is sealed with the new keys.');
  console.log('Next: npm run keys:rotate -- run (the server may run in between; it reads data sealed with either key).');
}

async function run(sets, args) {
  if (!sets.some((s) => R.rotating(R.ringFrom(s)).length)) {
    console.log('No key is being replaced. Start with: npm run keys:rotate -- start');
    return;
  }
  sets.forEach(refuseUnreachable);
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

async function emailHashes(set, ring, { dryRun = false } = {}) {
  const store = set.admissions;
  if (!store || store.kind === 'none') return { checked: 0, moved: 0, unreadable: 0 };
  if (store.kind === 'postgres') return R.refreshEmailHashesPg(store.pool, ring, { dryRun });
  const data = R.readJsonFile(store.file);
  const out = R.refreshEmailHashesJson(data, ring);
  if (out.moved && !dryRun) R.writeJsonFile(store.file, data);
  return out;
}

async function finish(sets, args, real) {
  const once = ONCE.filter((k) => real.secret(ONCE_KEY[k]) && real.secret(oncePrevious(k)));
  const begun = sets.some((s) => (noteOf(s) || {}).stage === 'start');
  if (once.length) {
    if (args.dryRun) {
      for (const set of sets) if (once.includes('signing')) tellSignatures(set, await carrySignatures(set, { ...onceKeys(set, 'signing'), at: '' }, { dryRun: true }), { dryRun: true });
      console.log(`Would replace for good: ${once.map(label).join(', ')}. Nothing was changed.`);
      return;
    }
    if (once.includes('audit')) for (const set of sets) historyOrFail(set, set.settings.auditKeyState(onceKeys(set, 'audit').now, onceKeys(set, 'audit').old));
    await applyOnce(sets, once, real);
  }
  if (begun) {
    if (args.dryRun) return;
    for (const set of sets) if ((noteOf(set) || {}).stage === 'start') R.dropNote(set.privateDir);
    if (!once.length) console.log('The stopped change had nothing left to do. See npm run keys:rotate -- status.');
  }
  const kinds = R.KINDS.filter((k) => real.previous[k] && real.current[k]);
  const resumed = sets.some(noteOf);
  if ((once.length || begun) && !kinds.length && !resumed) {
    console.log('Back up the private folder and the database now.');
    return;
  }
  if (!kinds.length && !resumed) {
    console.log('No key is being replaced. Nothing to finish.');
    return;
  }
  sets.forEach(refuseUnreachable);
  for (const set of sets) {
    const count = R.createCount();
    await pass(set, R.ringFrom(set), { dryRun: true, count });
    if (R.left(count)) {
      throw new Error(`[${set.mode}] ${R.left(count)} item(s) are still sealed with an old key (${line(count, 'waiting')}). Run npm run keys:rotate -- run first. Nothing was changed.`);
    }
    const { unreadable } = await emailHashes(set, R.ringFrom(set), { dryRun: true });
    if (unreadable) {
      throw new Error(`[${set.mode}] the email of ${unreadable} applicant(s) cannot be read, so they could not sign in after the change. The old keys stay and the server can run with them. Put these rows right (or delete the applicants), then run npm run keys:rotate -- finish again. Nothing was changed.`);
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
    const checked = kinds.filter((k) => k !== 'admissions');
    const checks = Object.fromEntries(checked.map((k) => [k, vault.checkValue(set.secret(NAME[k]))]));
    let digests;
    if (set.store && set.store.kind === 'json') {
      const data = R.readJsonFile(set.store.file);
      digests = R.refreshDigestsJson(data, ring);
      for (const k of checked) R.setCheckJson(data, k, checks[k]);
      R.writeJsonFile(set.store.file, data);
    } else if (set.store) {
      digests = await R.refreshDigestsPg(set.store.pool, ring);
      for (const k of checked) await R.setCheckPg(set.store.pool, k, checks[k]);
    }
    const emails = await emailHashes(set, ring);
    if (emails.moved) console.log(`[${set.mode}] applicants found by their email with the new key: ${emails.moved}`);
    for (const k of checked) R.setCheckSettings(set.settings, k, checks[k]);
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
  refuseNpmFlags('keys:rotate', { '--dry-run': 'dry-run', '--kind': 'kind', '--limit': 'limit' }, '<step> [--kind files,2fa,records,admissions,form] [--dry-run] [--limit N]');
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig();
  const changes = !args.dryRun && args.step !== 'status';
  if (changes) refuseWhileRunning(config.database, config.root, 'the data sealed again');
  const sets = await openSets(config);
  const real = sets.find((s) => s.mode === 'real');
  if (!real) throw new Error('The real data set could not be opened.');
  try {
    if (changes) suites.keepSalts(real.settings, vault.SALTED_KEYS);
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
