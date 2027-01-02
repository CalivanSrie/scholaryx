// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { pipeline } = require('node:stream/promises');
const zlib = require('node:zlib');
const { deviceLabel } = require('./device');
const { logText } = require('./log-text');
const { requestIdOf } = require('./request-context');
const { personOf } = require('./request-person');
const { sameSecret } = require('./same-secret');

const SETTING = 'SCX_TRAFFIC_LOG_DAYS';
const LEAST_DAYS = 90;
const MOST_DAYS = 730;
const FOLDER = 'traffic';
const KEY_FILE = 'traffic.key';
const FLUSH_MS = 1000;
const TIDY_MS = 6 * 3600e3;
const WARN_EVERY_MS = 10 * 60e3;
const MOST_WAITING = 20000;
const LINKED_DAYS = 2;
const DAY_MS = 24 * 3600e3;
const BANGKOK_MS = 7 * 3600e3;
const FILE = /^(\d{4}-\d{2}-\d{2})\.([0-9a-z]+-[0-9a-f]{6})\.log(\.gz)?$/;
const SECRET_PARTS = [/^(\/api\/calendar\/feed\/)[^/]+/i, /^(\/api\/(?:v1\/)?verify\/)[^/]+/i];
const REFRESHES = new Set(['/api/me', '/api/me/notifications', '/api/notifications', '/api/workflow/summary', '/api/activities/me/code', '/api/imports/types']);
const PAGE_FILES = /\.(?:js|mjs|css|map|json|woff2?|png|jpe?g|webp|avif|svg|ico|gif|mp4|webm)$/i;

function trafficDays(env = process.env) {
  const given = String(env[SETTING] || '').trim();
  if (!given) return 0;
  const days = Number(given);
  if (!/^\d{1,3}$/.test(given) || days < LEAST_DAYS || days > MOST_DAYS) {
    throw new Error(`${SETTING} must be a whole number of days from ${LEAST_DAYS} to ${MOST_DAYS}, or empty to keep no record of visits, not "${given.slice(0, 20)}".`);
  }
  return days;
}

const dayOf = (ms) => new Date(ms + BANGKOK_MS).toISOString().slice(0, 10);
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
const plainName = (name) => name.replace(/\.gz$/, '');

function withoutKeys(where) {
  const url = URL.parse(where.replace(/^[\\/]+/, '/'), 'http://localhost');
  const plain = url ? url.pathname.replace(/\/{2,}/g, '/') : where;
  const hidden = SECRET_PARTS.reduce((text, secret) => text.replace(secret, '$1…'), plain);
  return hidden === plain ? where : hidden;
}

function addressOf(target) {
  const text = String(target || '').slice(0, 2000);
  const cut = text.indexOf('?');
  const where = logText(withoutKeys(cut < 0 ? text : text.slice(0, cut)).slice(0, 300));
  const names = cut < 0 ? [] : [...new Set(new URLSearchParams(text.slice(cut + 1)).keys())].slice(0, 12).map((n) => logText(n, 30));
  return names.length ? `${where}?${names.join('&')}` : where;
}

function worthKeeping(req, status) {
  if (status >= 400 || (req.method !== 'GET' && req.method !== 'HEAD')) return true;
  const where = String(req.url || '').split('?', 1)[0];
  if (req.headers['x-scholaryx-background'] === '1' && REFRESHES.has(where)) return false;
  if (where.startsWith('/api/')) return !where.startsWith('/api/health/');
  return !where.startsWith('/i18n/') && !PAGE_FILES.test(where);
}

function keyIn(dir, { make = false } = {}) {
  const file = path.join(dir, KEY_FILE);
  try {
    const saved = fs.readFileSync(file, 'utf8').trim();
    if (saved) return saved;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (!make) return '';
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const key = crypto.randomBytes(32).toString('base64url');
  try {
    fs.writeFileSync(file, `${key}\n`, { mode: 0o600, flag: 'wx' });
    return key;
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    return fs.readFileSync(file, 'utf8').trim();
  }
}

const hmac = (key, text) => crypto.createHmac('sha256', key).update(text).digest('base64url');
const sealOf = (key, before, body) => hmac(key, `${before}\n${body}`).slice(0, 27);

function filesIn(dir) {
  let names = [];
  try {
    names = fs.readdirSync(path.join(dir, FOLDER));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  return names.map((name) => ({ name, match: FILE.exec(name) })).filter((f) => f.match)
    .map(({ name, match }) => ({ name, day: match[1], packed: Boolean(match[3]) }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}

function createTrafficLog({ dir, days, clock = Date.now, log = console, flushMs = FLUSH_MS, tidyMs = TIDY_MS }) {
  const folder = path.join(dir, FOLDER);
  const me = `${process.pid.toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  let key = '';
  let day = '';
  let name = '';
  let fd = null;
  let before = '';
  let count = 0;
  let waiting = [];
  let timer = null;
  let sweeper = null;
  let failing = false;
  let warnedAt = 0;
  let lastAt = null;
  let work = Promise.resolve();

  function trouble(what, err) {
    failing = true;
    if (clock() - warnedAt < WARN_EVERY_MS) return;
    warnedAt = clock();
    log.error(`[traffic] ${what}: ${err.message}. The record of visits is not complete until this is fixed.`);
  }

  function add(entry) {
    const body = JSON.stringify(entry);
    before = sealOf(key, before, body);
    waiting.push(`${before} ${body}\n`);
    count += 1;
    if (waiting.length > MOST_WAITING) waiting.shift();
    if (!timer) {
      timer = setTimeout(flush, flushMs);
      timer.unref();
    }
  }

  function flush() {
    clearTimeout(timer);
    timer = null;
    if (!waiting.length) return;
    try {
      if (fd === null) {
        fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
        fd = fs.openSync(path.join(folder, name), 'a', 0o600);
      }
      const bytes = Buffer.from(waiting.join(''), 'utf8');
      let at = 0;
      while (at < bytes.length) at += fs.writeSync(fd, bytes, at);
      waiting = [];
      failing = false;
      lastAt = clock();
    } catch (err) {
      trouble('could not be written', err);
      if (fd !== null) {
        try { fs.closeSync(fd); } catch { fd = null; }
        fd = null;
      }
    }
  }

  function endFile() {
    if (!day) return;
    add({ end: new Date(clock()).toISOString(), lines: count });
    flush();
    if (fd !== null) fs.closeSync(fd);
    fd = null;
    const done = name;
    day = '';
    later(() => pack(done));
  }

  function partsBefore(wanted) {
    try {
      return filesIn(dir).filter((f) => daysBetween(f.day, wanted) <= LINKED_DAYS).map((f) => plainName(f.name));
    } catch (err) {
      trouble('could not be read', err);
      return [];
    }
  }

  function turnTo(wanted) {
    if (wanted === day) return;
    endFile();
    const after = partsBefore(wanted);
    day = wanted;
    name = `${day}.${me}.log`;
    before = '';
    count = 0;
    add({ start: new Date(clock()).toISOString(), file: name, after, days });
    later(tidy);
  }

  function later(job) {
    work = work.then(job).catch((err) => trouble('an older part could not be packed or removed', err));
  }

  async function pack(file) {
    const from = path.join(folder, file);
    if (!fs.existsSync(from)) return;
    const part = `${from}.gz.part`;
    await pipeline(fs.createReadStream(from), zlib.createGzip(), fs.createWriteStream(part, { mode: 0o600 }));
    fs.renameSync(part, `${from}.gz`);
    fs.unlinkSync(from);
  }

  async function tidy() {
    const today = dayOf(clock());
    for (const f of filesIn(dir)) {
      const age = daysBetween(f.day, today);
      if (age > days) fs.unlinkSync(path.join(folder, f.name));
      else if (!f.packed && age > 1 && f.name !== name) await pack(f.name);
    }
  }

  function note(req, res, { ip, at }) {
    const status = res.headersSent ? res.statusCode : 0;
    if (!worthKeeping(req, status)) return;
    const agent = String(req.headers['user-agent'] || '').slice(0, 400);
    const who = personOf(req);
    turnTo(dayOf(clock()));
    add({
      at: new Date(at).toISOString(), ip, visitor: hmac(key, `visitor|${ip}|${agent}`).slice(0, 10),
      ...(who ? { user: who.user, role: who.role, session: who.session } : {}),
      device: deviceLabel(agent), method: req.method, address: addressOf(req.url), status,
      ...(requestIdOf(req) ? { request: requestIdOf(req) } : {}),
    });
  }

  function watch(req, res, ip) {
    const at = clock();
    res.once('close', () => {
      try {
        note(req, res, { ip, at });
      } catch (err) {
        trouble('could not take in a request', err);
      }
    });
  }

  function start() {
    key = keyIn(dir, { make: true });
    turnTo(dayOf(clock()));
    flush();
    sweeper = setInterval(() => later(tidy), tidyMs);
    sweeper.unref();
    log.log(`[traffic] visits are recorded for ${days} days in ${folder}`);
  }

  async function close() {
    clearInterval(sweeper);
    endFile();
    await work;
  }

  return { start, watch, flush, close, settled: () => work, state: () => ({ days, failing, lastAt: lastAt ? new Date(lastAt).toISOString() : null }) };
}

async function readFile(dir, file, key, each) {
  const from = fs.createReadStream(path.join(dir, FOLDER, file.name));
  const input = file.packed ? from.pipe(zlib.createGunzip()) : from;
  const found = { file: file.name, day: file.day, lines: 0, brokenAt: null, ended: false, after: [] };
  let before = '';
  let failed = null;
  from.on('error', (err) => { failed = err; });
  input.on('error', (err) => { failed = err; });
  for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
    if (!line) continue;
    found.lines += 1;
    const cut = line.indexOf(' ');
    const body = line.slice(cut + 1);
    const right = Boolean(key) && cut > 0 && sameSecret(sealOf(key, before, body), line.slice(0, cut));
    if (!right && found.brokenAt === null) found.brokenAt = found.lines;
    before = line.slice(0, Math.max(0, cut));
    let entry = null;
    try {
      entry = JSON.parse(body);
    } catch {
      if (found.brokenAt === null) found.brokenAt = found.lines;
      continue;
    }
    if (entry.start) found.after = Array.isArray(entry.after) ? entry.after.map(String) : [];
    else if (entry.end) found.ended = entry.lines === found.lines - 1;
    else if (each) each(entry, { file: file.name, line: found.lines });
  }
  if (failed && found.brokenAt === null) found.brokenAt = found.lines + 1;
  return found;
}

async function readTraffic(dir, { from = '', to = '', each = null } = {}) {
  const all = filesIn(dir);
  const key = keyIn(dir);
  const names = new Set(all.map((f) => plainName(f.name)));
  const first = all.length ? all[0].day : '';
  const files = [];
  for (const f of all) {
    if ((from && f.day < from) || (to && f.day > to)) continue;
    const found = await readFile(dir, f, key, each);
    found.missing = found.after.filter((n) => !names.has(n) && n.slice(0, 10) >= first);
    files.push(found);
  }
  return { key: Boolean(key), files };
}

module.exports = { createTrafficLog, readTraffic, trafficDays, addressOf, withoutKeys, worthKeeping, filesIn, SETTING, LEAST_DAYS, MOST_DAYS, FOLDER, KEY_FILE, SECRET_PARTS };
