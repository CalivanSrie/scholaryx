// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');

loadSecretsEnv(ROOT);
const sm = require('../server/lib/site-mode');
const { readTraffic, trafficDays, filesIn, SETTING, FOLDER } = require('../server/lib/traffic-log');
const { toCsv } = require('../server/lib/csv');
const { refuseNpmFlags } = require('./lib/npm-flags');

const USAGE = [
  'Usage: npm run traffic -- [command] [options]',
  '  status                  what is kept, and whether anyone changed it (the default)',
  '  people                  one line per visitor: address, device, accounts and roles used, first and last visit',
  '  list                    every recorded request',
  '  --from 2026-12-01       first day, Thai time (default: 7 days ago)',
  '  --to 2026-12-31         last day (default: today)',
  '  --ip <address>          only this address',
  '  --account <ID>          only this account',
  '  --visitor <code>        only this visitor (the code from "people")',
  '  --out <new file.csv>    save for Excel instead of printing',
  'Nothing is changed. Hand records over only to officials who show their authority, or to the person they are about.',
].join('\n');
const COMMANDS = ['status', 'people', 'list'];
const OPTIONS = ['from', 'to', 'ip', 'account', 'visitor', 'out'];
const HOURS_7 = 7 * 3600e3;
const LIST_HEAD = ['Time (Thailand)', 'Address', 'Visitor', 'Account', 'Role', 'Session', 'Device', 'Request', 'Page or call', 'Answer'];
const PEOPLE_HEAD = ['Visitor', 'Address', 'Device', 'First visit (Thailand)', 'Last visit (Thailand)', 'Requests', 'Accounts used', 'Most opened'];
const PRINTED = 200;

const thai = (value) => new Date(Date.parse(value) + HOURS_7).toISOString().replace('T', ' ').slice(0, 19);
const dayText = (ms) => new Date(ms + HOURS_7).toISOString().slice(0, 10);

function read(argv) {
  const opt = { command: 'status' };
  const rest = [...argv];
  if (rest.length && !rest[0].startsWith('--')) opt.command = rest.shift();
  if (!COMMANDS.includes(opt.command)) throw new Error(USAGE);
  while (rest.length) {
    const name = rest.shift().replace(/^--/, '');
    if (!OPTIONS.includes(name) || !rest.length) throw new Error(USAGE);
    opt[name] = rest.shift();
  }
  for (const k of ['from', 'to']) if (opt[k] && !/^\d{4}-\d{2}-\d{2}$/.test(opt[k])) throw new Error(`--${k} is a day such as 2026-12-31.`);
  if (opt.out && fs.existsSync(opt.out)) throw new Error(`${opt.out} exists. Give a new file name.`);
  return opt;
}

const wanted = (opt) => (e) => (!opt.ip || e.ip === opt.ip) && (!opt.account || e.user === opt.account) && (!opt.visitor || e.visitor === opt.visitor);
const listRow = (e) => [thai(e.at), e.ip, e.visitor, e.user || '', e.role || '', e.session || '', e.device, e.method, e.address, e.status || 'cut off'];

function countIn(map, key) {
  if (map.has(key) || map.size < 500) map.set(key, (map.get(key) || 0) + 1);
}

const most = (map, n) => [...map].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, c]) => `${k} (${c})`).join(', ');

function visitors() {
  const all = new Map();
  return {
    take(e) {
      const v = all.get(e.visitor) || { ip: e.ip, device: e.device, first: e.at, last: e.at, count: 0, accounts: new Map(), pages: new Map() };
      v.first = e.at < v.first ? e.at : v.first;
      v.last = e.at > v.last ? e.at : v.last;
      v.count += 1;
      if (e.user) countIn(v.accounts, `${e.user} ${e.role}`);
      countIn(v.pages, e.address);
      all.set(e.visitor, v);
    },
    rows: () => [...all].sort((a, b) => (a[1].last < b[1].last ? 1 : -1))
      .map(([code, v]) => [code, v.ip, v.device, thai(v.first), thai(v.last), v.count, most(v.accounts, 20), most(v.pages, 5)]),
  };
}

function save(file, head, rows) {
  const line = (cells) => toCsv(cells, []).slice(1);
  const fd = fs.openSync(file, 'wx', 0o600);
  try {
    fs.writeSync(fd, toCsv(head, []));
    for (let i = 0; i < rows.length; i += 1000) fs.writeSync(fd, rows.slice(i, i + 1000).map(line).join(''));
  } finally {
    fs.closeSync(fd);
  }
  console.log(`${rows.length} lines saved in ${path.resolve(file)}`);
}

function print(head, rows) {
  const shown = rows.slice(0, PRINTED).map((r) => r.map(String));
  const widths = head.map((h, i) => Math.min(48, Math.max(h.length, ...shown.map((r) => r[i].length))));
  for (const r of [head, ...shown]) console.log(r.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd());
  console.log(rows.length > PRINTED ? `… ${rows.length - PRINTED} more. Use --out <file.csv> to get them all.` : `${rows.length} lines.`);
}

function problemsOf({ key, files }) {
  const found = [];
  if (files.length && !key) found.push('The key that seals the record (traffic.key in the private folder) is missing, so nothing can be checked.');
  for (const f of files) {
    if (key && f.brokenAt !== null) found.push(`${f.file}: changed or damaged from line ${f.brokenAt} on.`);
    for (const gone of f.missing) found.push(`${gone} is gone. It was there when ${f.file} was started.`);
  }
  return [...new Set(found)];
}

async function status(dir) {
  const days = trafficDays();
  console.log(days ? `Visits are recorded for ${days} days.` : `Visits are not recorded: ${SETTING} is empty in .env.`);
  const all = filesIn(dir);
  if (!all.length) {
    console.log('Nothing has been recorded yet.');
    return true;
  }
  const bytes = all.reduce((n, f) => n + fs.statSync(path.join(dir, FOLDER, f.name)).size, 0);
  const result = await readTraffic(dir);
  const lines = result.files.reduce((n, f) => n + f.lines, 0);
  console.log(`${all[0].day} to ${all.at(-1).day}: ${lines} lines in ${all.length} files, ${(bytes / 1e6).toFixed(1)} MB, in ${path.join(dir, FOLDER)}`);
  const problems = problemsOf(result);
  for (const p of problems) console.log(`PROBLEM  ${p}`);
  if (!problems.length) console.log('Every line is as it was written.');
  return !problems.length;
}

async function main() {
  refuseNpmFlags('traffic', Object.fromEntries(OPTIONS.map((o) => [`--${o}`, o])), 'people --from 2026-12-01');
  const opt = read(process.argv.slice(2));
  const dir = sm.privateRoot();
  if (opt.command === 'status') {
    if (!(await status(dir))) process.exitCode = 1;
    return;
  }
  const to = opt.to || dayText(Date.now());
  const from = opt.from || dayText(Date.now() - 7 * 24 * 3600e3);
  const keep = wanted(opt);
  const people = visitors();
  const rows = [];
  const result = await readTraffic(dir, { from, to, each: (e) => {
    if (!keep(e)) return;
    if (opt.command === 'people') people.take(e);
    else rows.push(listRow(e));
  } });
  for (const p of problemsOf(result)) console.log(`PROBLEM  ${p}`);
  const [head, body] = opt.command === 'people' ? [PEOPLE_HEAD, people.rows()] : [LIST_HEAD, rows];
  if (opt.out) save(opt.out, head, body);
  else print(head, body);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
