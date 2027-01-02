'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { createDb } = require('../db');
const { createAccess } = require('./access');
const { createNetwork, limitKeyOf } = require('./network');
const { createRateLimiter, createFailureLock } = require('./rate-limit');
const { createPrivateStore } = require('./private-store');
const { useCookieSpace, useSiteSecure, readAuthCookie } = require('./http');
const { applySecurityHeaders, secureCookiesFrom, clientIp } = require('./security');
const { createTrafficLog, trafficDays } = require('./traffic-log');
const { createJobs } = require('./jobs');
const { markSessionsReset } = require('./session-db');
const { withTimers } = require('./timers');
const { recordsSealed, refusesPlain } = require('./vault');
const sm = require('./site-mode');
const { ROOT } = require('./config');
const { installNote, isLive, identityOfThisProcess } = require('./running-server');
const { prepareDemo, renewDemo, weekPassed, putLastWeekBack, restoreDemo, assertDemoDatabase, manifestFits, halfRestored } = require('./demo-reset');

const DRAIN_MS = 10000;
const WATCH_MS = 2000;
const RETRY_MS = 5000;
const DOWN_RETRY_MAX_MS = 60 * 1000;
const SWITCH_RETRY_MAX_MS = 15 * 60 * 1000;
const RESET_RETRY_MAX_MS = 60 * 60 * 1000;
const LOCKED_RETRY_MS = 15 * 60 * 1000;
const OWNER_LOCK = { maxFailures: 5, firstWaitMinutes: 15, maxWaitMinutes: 23 * 60 };
const OWNER_WINDOW_MINUTES = 24 * 60;
const OWNER_LOCK_KEYS = 5000;
const KNOWN_MS = 90 * 24 * 60 * 60 * 1000;
const PUBLIC_STATUS_MS = 1000;
const DEVICE_MS = 90 * 24 * 60 * 60 * 1000;
const DEVICES_KEPT = 20;
const DEVICES_PER_OWNER = 5;
const OWNER_COOKIE = 'scholaryx_owner';
const DEMO_SIGN_INS = { max: 30, windowMinutes: 10 };

const noteFile = () => installNote(ROOT);

function hostRunning() {
  try {
    const info = JSON.parse(fs.readFileSync(noteFile(), 'utf8'));
    return info && info.pid !== process.pid && isLive(info) ? info : null;
  } catch {
    return null;
  }
}

function createRetry({ firstMs, soonMs }) {
  let last = null;
  const countOf = (key) => (last && last.key === key ? last.count : 0);
  return {
    due: (key) => !last || last.key !== key || Date.now() >= last.at,
    later(key, maxMs) {
      const count = countOf(key);
      last = { key, count: count + 1, at: Date.now() + Math.min(firstMs * 2 ** Math.min(count, 20), maxMs) };
    },
    soon(key) {
      last = { key, count: countOf(key), at: Date.now() + soonMs };
    },
    wait(key, ms) {
      last = { key, count: countOf(key) + 1, at: Date.now() + ms };
    },
    clear() {
      last = null;
    },
  };
}

function createSiteHost({ open, config, envState, log = console, watchMs = WATCH_MS, retryMs = RETRY_MS, lockedRetryMs = LOCKED_RETRY_MS, makePool }) {
  let site = null;
  let active = '';
  let resume = '';
  let busy = false;
  let queued = 0;
  let stopped = false;
  const running = new Set();
  const stopper = new AbortController();
  const timersOf = new WeakMap();
  const modeOf = new WeakMap();
  const lateJobs = new Map();
  let auditedAt = '';
  let queue = Promise.resolve();
  let watcher = null;
  let jobs = null;
  let realRules = null;
  const switchRetry = createRetry({ firstMs: retryMs, soonMs: watchMs });
  const resetRetry = createRetry({ firstMs: retryMs, soonMs: watchMs });
  const addressLimit = createRateLimiter({ max: 5, windowMinutes: 30 });
  const quickTryLimit = createRateLimiter({ max: 60, windowMinutes: 10 });
  const demoSignInLimit = createRateLimiter({ max: DEMO_SIGN_INS.max, windowMinutes: DEMO_SIGN_INS.windowMinutes });
  const keepVisits = trafficDays();
  const traffic = keepVisits ? createTrafficLog({ dir: sm.privateRoot(), days: keepVisits, log }) : null;
  const fails = createPrivateStore(path.join(sm.privateRoot(), 'site-mode-locks.json'), { saveDelayMs: 200 });
  fails.prune((value, key) => key === 'locks' || key === 'devices');
  const ownerLock = createFailureLock({
    settings: () => OWNER_LOCK,
    windowMinutes: OWNER_WINDOW_MINUTES,
    maxKeys: OWNER_LOCK_KEYS,
    saved: fails.get('locks'),
    onChange: () => fails.set('locks', ownerLock),
    evictable: (key) => key.startsWith('name:'),
  });

  const deviceHash = (token) => crypto.createHash('sha256').update(String(token)).digest('base64url');
  const liveDevices = () => {
    const rows = fails.get('devices');
    const now = Date.now();
    return (Array.isArray(rows) ? rows : []).filter((r) => Array.isArray(r) && typeof r[0] === 'string' && typeof r[1] === 'string' && Number(r[2]) > now);
  };
  const ownerDevice = {
    issue(userId, replaceId = null) {
      const token = crypto.randomBytes(32).toString('base64url');
      const owner = String(userId);
      const kept = liveDevices().filter((r) => r[0] !== replaceId);
      const mine = kept.filter((r) => r[1] === owner);
      const dropped = new Set(mine.slice(0, Math.max(0, mine.length - DEVICES_PER_OWNER + 1)).map((r) => r[0]));
      const rows = [...kept.filter((r) => !dropped.has(r[0])), [deviceHash(token), owner, Date.now() + DEVICE_MS]].slice(-DEVICES_KEPT);
      fails.set('devices', rows);
      return { token, maxAge: DEVICE_MS / 1000 };
    },
    forget(id) {
      fails.set('devices', liveDevices().filter((r) => r[0] !== id));
    },
    find(token) {
      if (typeof token !== 'string' || token.length < 40 || token.length > 64) return null;
      const hash = deviceHash(token);
      const row = liveDevices().find((r) => r[0].length === hash.length && crypto.timingSafeEqual(Buffer.from(r[0]), Buffer.from(hash)));
      return row ? { id: row[0], userId: row[1] } : null;
    },
    fromRequest(req, secure) {
      return ownerDevice.find(readAuthCookie(req, OWNER_COOKIE, secure));
    },
    live(req, secure) {
      if (!req || typeof req !== 'object') return Promise.resolve(null);
      if (!liveChecks.has(req)) liveChecks.set(req, liveDevice(ownerDevice.fromRequest(req, secure)));
      return liveChecks.get(req);
    },
  };
  const liveChecks = new WeakMap();
  async function liveDevice(found) {
    if (!found) return null;
    let holds;
    try {
      holds = await withReal(async ({ db, access }) => {
        const owner = db ? await db.findUserById(found.userId) : null;
        return Boolean(owner) && owner.active !== false && access.can(owner, 'system.mode') && Boolean(owner.twoFactor && owner.twoFactor.enabled);
      });
    } catch {
      return null;
    }
    if (holds) return found;
    ownerDevice.forget(found.id);
    return null;
  }

  let resetOwed = false;
  const realBarred = () => {
    const lock = sm.lockedMode();
    return Boolean(lock) && lock !== 'real';
  };
  const realSettings = () => sm.settingsFor('real', { appConfig: config.app, envState });
  const liveReal = () => (active === 'real' && site ? site.settings : null);
  const switchKey = (mode, state = sm.readState()) => `${mode}|${state.changedAt || ''}`;

  function auditReal(entry) {
    (liveReal() || realSettings()).audit(entry);
  }

  function savedReal() {
    const st = fs.statSync(path.join(sm.paths('real', config).privateDir, 'settings.json'), { throwIfNoEntry: false });
    const version = st ? `${st.mtimeMs}:${st.size}` : '';
    if (!realRules || realRules.version !== version) {
      const settings = realSettings();
      realRules = { version, settings, network: createNetwork({ settings }) };
    }
    return realRules;
  }

  function realNetwork() {
    const live = liveReal();
    if (live) return createNetwork({ settings: live });
    return savedReal().network;
  }

  function secureNow() {
    try {
      return secureCookiesFrom(site ? site.settings : savedReal().settings, config.app && config.app.server);
    } catch {
      return true;
    }
  }
  useSiteSecure(secureNow);

  function knownAddress(userId, ip) {
    try {
      const { known } = JSON.parse(fs.readFileSync(path.join(sm.paths('real', config).privateDir, 'login-locks.json'), 'utf8'));
      const [, addresses] = known.find((row) => row[0] === userId) || [];
      const key = limitKeyOf(ip);
      return Array.isArray(addresses) && addresses.some(([address, at]) => address === key && Date.now() - at < KNOWN_MS);
    } catch {
      return false;
    }
  }

  function clearSessions(mode) {
    const dir = sm.paths(mode, config).privateDir;
    fs.rmSync(path.join(dir, 'sessions.json'), { force: true });
    markSessionsReset(dir);
  }

  async function settle(ms) {
    const until = Date.now() + ms;
    while (running.size > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    return running.size === 0;
  }

  async function drain() {
    if (await settle(DRAIN_MS)) return true;
    for (const req of running) if (req.socket) req.socket.destroy();
    if (await settle(DRAIN_MS)) return true;
    log.error(`[site-mode] ${running.size} request(s) still running: the data set stays as it is and the change is tried again`);
    return false;
  }

  async function standStill() {
    busy = true;
    if (!(await drain())) throw new sm.SiteModeError('requests_running');
  }

  async function openSet(mode, hostApi) {
    const timers = [];
    try {
      const opened = await withTimers(timers, () => open(mode, hostApi));
      timersOf.set(opened, timers);
      modeOf.set(opened, mode);
      return opened;
    } catch (err) {
      timers.forEach((timer) => clearInterval(timer));
      throw err;
    }
  }

  function keepLateJobs(set, out) {
    const late = out && out.lingering;
    if (!late || typeof late.then !== 'function') return;
    const done = Promise.resolve(late).catch(() => {}).finally(() => lateJobs.delete(done));
    lateJobs.set(done, modeOf.get(set) || '');
  }

  function assertNoLateJobs(mode) {
    if ([...lateJobs.values()].includes(mode)) throw new sm.SiteModeError('jobs_running');
  }

  async function closeSet(set) {
    try {
      keepLateJobs(set, await set.close());
    } finally {
      (timersOf.get(set) || []).forEach((timer) => clearInterval(timer));
    }
  }

  async function closeSite() {
    const old = site;
    site = null;
    if (!old) return;
    try {
      await closeSet(old);
    } catch (err) {
      log.warn(`[site-mode] closing the ${active} data set: ${err.message}`);
    }
  }

  async function openMode(mode) {
    if (mode === 'real' && realBarred()) throw new sm.SiteModeError('mode_locked');
    useCookieSpace(mode === 'demo' ? 'demo' : '');
    const from = active;
    if (from && from !== mode && mode !== resume) clearSessions(mode);
    site = await openSet(mode, api);
    active = mode;
    if (mode === resume) resume = '';
    if (!from || from === mode) return;
    try {
      clearSessions(from);
    } catch (err) {
      log.warn(`[site-mode] ending the ${from} sessions: ${err.message}`);
    }
  }

  async function tryDatabase(mode) {
    if (config.database.adapter === 'json' && !fs.existsSync(sm.paths(mode, config).json)) return;
    const db = await createDb(sm.dbConfig(mode, config.database), { root: config.root });
    if (typeof db.close === 'function') await db.close();
  }

  const tryDemo = async () => closeSet(await openSet('demo', null));

  async function makeReady(mode, stepAside, resetFirst = false) {
    let fresh = false;
    if (mode === 'demo') {
      assertNoLateJobs('demo');
      const avail = sm.demoAvailable(config);
      if (!avail.ok) throw new sm.SiteModeError(avail.reason);
      if (sm.DERIVED_SECRETS.some((name) => !process.env[name])) {
        const real = liveReal() || realSettings();
        const recordsFree = Boolean(process.env.SCX_RECORDS_KEY) || !(await withReal(({ db }) => recordsSealed({ db, settings: real })).catch(() => true));
        sm.ensureRealKeys(real, { recordsFree });
      }
      await putLastWeekBack(config);
      const prepared = await prepareDemo(config, {
        log,
        makePool,
        signal: stopper.signal,
        warmUp: async () => {
          try {
            await stepAside();
          } catch (err) {
            if (config.database.adapter === 'json') fs.rmSync(sm.paths('demo', config).json, { force: true });
            throw err;
          }
          await closeSet(await openSet('demo', null));
        },
      });
      fresh = Boolean(prepared && prepared.created);
      if (halfRestored(config)) {
        assertNoLateJobs('demo');
        const state = sm.readState();
        const by = (state.resetPending && state.resetRequestedBy) || 'system';
        await restoreDemo(config, { log, makePool, signal: stopper.signal });
        resetDone(state.resetRequestedAt || '');
        auditReal({ action: 'demo_reset', name: by, by: 'system', byName: by });
        fresh = true;
      }
      if (resetFirst) {
        if (!fresh && weekPassed()) {
          await stepAside();
          fresh = (await renewDemo(config, { log, makePool, signal: stopper.signal, warmUp: tryDemo })).renewed;
          if (fresh) auditReal({ action: 'demo_reset', name: 'week', by: 'system', byName: 'week' });
        }
        if (!fresh) await resetAtStart();
        resetOwed = false;
        fresh = true;
      }
    }
    await tryDatabase(mode);
    return fresh;
  }

  const resetOnStart = () => process.env.SCX_DEMO_RESET_ON_START === '1';

  async function resetAtStart() {
    const asked = sm.readState().resetRequestedAt || '';
    await checkStartingCopy();
    assertNoLateJobs('demo');
    await restoreDemo(config, { log, makePool, signal: stopper.signal });
    resetDone(asked);
    auditReal({ action: 'demo_reset', name: 'start', by: 'system', byName: 'start' });
    log.log('[site-mode] demo data put back to its starting copy as the server started');
  }

  async function checkStartingCopy() {
    const json = config.database.adapter === 'json';
    if (!manifestFits(sm.manifestOf(), config) || !fs.existsSync(path.join(sm.paths('demo', config).snapshot, json ? 'db.json' : 'pg.json'))) {
      throw new sm.SiteModeError('demo_not_prepared');
    }
    if (!json) await assertDemoDatabase(config, { makePool });
  }

  function serial(fn) {
    queued += 1;
    const run = queue.then(fn).finally(() => {
      queued -= 1;
    });
    queue = run.catch(() => {});
    return run;
  }

  function switchTo() {
    return serial(async () => {
      const mode = sm.current();
      const key = switchKey(mode);
      if (stopped || (site && mode === active) || !switchRetry.due(key)) return;
      const from = active;
      let closed = false;
      const stillWanted = () => {
        if (sm.current() !== mode) throw new sm.SiteModeError('mode_changed');
      };
      const stepAside = async () => {
        stillWanted();
        await standStill();
        if (site) closed = true;
        await closeSite();
      };
      try {
        await makeReady(mode, stepAside, mode === 'demo' && resetOwed);
        await stepAside();
        stillWanted();
        await openMode(mode);
        switchRetry.clear();
        log.log(`[site-mode] now using the ${mode} data set`);
      } catch (err) {
        log.error(`[site-mode] could not open the ${mode} data set: ${err.message}`);
        if (stopped) return;
        if (!site && from && from !== mode && !(from === 'real' && realBarred()) && !(from === 'demo' && halfRestored(config))) {
          try {
            await openMode(from);
          } catch (again) {
            log.error(`[site-mode] could not open the ${from} data set again: ${again.message}`);
          }
        }
        if (err.code === 'mode_changed') {
          switchRetry.clear();
          return;
        }
        if (err.code === 'requests_running' || err.code === 'jobs_running') {
          switchRetry.soon(key);
          return;
        }
        const toDemo = mode === 'demo' && from === 'real';
        if (toDemo && closed && site) switchRetry.wait(key, lockedRetryMs);
        else switchRetry.later(key, site ? SWITCH_RETRY_MAX_MS : DOWN_RETRY_MAX_MS);
        if (!toDemo) return;
        if (sm.lockedMode()) {
          if (closed && site) log.error(`[site-mode] the real data stays in use: fix the demo data set; it is tried again in ${Math.ceil(lockedRetryMs / 60000)} minute(s)`);
        } else if (switchKey(sm.current()) === key) {
          resume = '';
          sm.writeState({ mode: 'real', changedAt: new Date().toISOString(), changedBy: 'system' });
        }
      } finally {
        busy = false;
      }
    });
  }

  function resetDone(asked) {
    clearSessions('demo');
    resetOwed = false;
    const { day, hour } = sm.bangkokDay();
    const patch = { demoResetAt: new Date().toISOString(), ...(hour >= 3 ? { demoResetOn: day } : {}) };
    if ((sm.readState().resetRequestedAt || '') === asked) patch.resetPending = false;
    sm.writeState(patch);
    resetRetry.clear();
  }

  function resetNow(by) {
    return serial(async () => {
      if (stopped) return false;
      const asked = sm.readState().resetRequestedAt || '';
      const inUse = active === 'demo';
      let done = false;
      try {
        await checkStartingCopy();
        if (inUse) {
          await standStill();
          await closeSite();
        }
        assertNoLateJobs('demo');
        const renewed = by === 'nightly' && weekPassed() && (await renewDemo(config, { log, makePool, signal: stopper.signal, warmUp: tryDemo })).renewed;
        if (!renewed) await restoreDemo(config, { log, makePool, signal: stopper.signal });
        done = true;
        resetDone(asked);
      } catch (err) {
        log.error(`[site-mode] demo reset: ${err.message}; it is tried again`);
        if (err.code === 'requests_running' || err.code === 'jobs_running') resetRetry.soon(asked);
        else {
          resetRetry.later(asked, RESET_RETRY_MAX_MS);
          sm.writeState({ demoResetFailedAt: new Date().toISOString() });
        }
      } finally {
        if (inUse && !site && !stopped && !halfRestored(config)) {
          try {
            await openMode('demo');
          } catch (err) {
            log.error(`[site-mode] could not open the demo data set after the reset: ${err.message}`);
          }
        }
        if (done) auditReal({ action: 'demo_reset', name: by || 'system', by: 'system', byName: by || 'system' });
        busy = false;
      }
      return done;
    });
  }

  function tick() {
    if (stopped || queued) return;
    const state = sm.readState();
    const wanted = sm.current();
    if (site && wanted === active) resume = '';
    else if (switchRetry.due(switchKey(wanted, state))) {
      if (wanted !== active && !sm.lockedMode() && state.via === 'cli' && auditedAt !== state.changedAt) {
        auditedAt = state.changedAt;
        auditReal({ action: 'site_mode_changed', name: `${active} → ${wanted}`, by: 'system', byName: 'npm run site-mode' });
      }
      switchTo().catch((err) => log.error(`[site-mode] ${err.message}`));
      return;
    }
    if (state.resetPending && resetRetry.due(state.resetRequestedAt || '')) {
      resetNow(state.resetRequestedBy || 'npm run site-mode').catch((err) => log.error(`[site-mode] demo reset: ${err.message}`));
    }
  }

  function request(mode, by) {
    if (sm.lockedMode()) return false;
    resume = '';
    sm.writeState({ mode, changedAt: new Date().toISOString(), changedBy: String(by || '').slice(0, 120), via: 'web' });
    setImmediate(tick);
    return true;
  }

  function markReset(by) {
    sm.writeState({ resetRequestedAt: new Date().toISOString(), resetRequestedBy: String(by || '').slice(0, 120), resetPending: true });
  }

  function requestReset(by) {
    markReset(by);
    setImmediate(tick);
    return true;
  }

  function watch() {
    watcher = setInterval(tick, watchMs);
    watcher.unref();
    if (process.env.SCX_JOBS !== '0') {
      jobs = createJobs({ privateDir: '', start: true, log });
      jobs.every('sitemode.nightly', { minutes: 5 }, async () => {
        const state = sm.readState();
        if (active !== 'demo' || queued || state.resetPending || !sm.nightlyDue(state)) return { skipped: true };
        markReset('nightly');
        return { reset: await resetNow('nightly') };
      });
    }
  }

  function markNote(port) {
    const note = noteFile();
    const other = hostRunning();
    try {
      fs.mkdirSync(path.dirname(note), { recursive: true, mode: 0o700 });
      fs.writeFileSync(note, `${JSON.stringify({ pid: process.pid, port, startedAt: new Date().toISOString(), ...identityOfThisProcess() })}\n`, { mode: 0o600 });
    } catch (err) {
      throw new Error(`could not write ${note} (${err.message}). Without it the server scripts cannot tell that Scholaryx runs, so it does not start. Fix that file or folder, then start again.`);
    }
    process.on('exit', () => {
      try {
        const now = JSON.parse(fs.readFileSync(note, 'utf8'));
        if (now.pid !== process.pid) return;
        if (other && isLive(other)) fs.writeFileSync(note, `${JSON.stringify(other)}\n`, { mode: 0o600 });
        else fs.unlinkSync(note);
      } catch {
        return;
      }
    });
  }

  function start() {
    return serial(async () => {
      if (stopped) return;
      if (traffic) traffic.start();
      const wanted = sm.current();
      resetOwed = wanted === 'demo' && resetOnStart();
      try {
        if (wanted === 'demo') await makeReady('demo', async () => {}, resetOwed);
        if (stopped) return;
        await openMode(wanted);
      } catch (err) {
        if (stopped) return;
        if (wanted === 'real') throw err;
        if (realBarred()) {
          log.error(`[site-mode] could not open the demo data set: ${err.message}; the site is locked to the demo, so it stays closed (503) and the demo is tried again`);
          switchRetry.later(switchKey(wanted), DOWN_RETRY_MAX_MS);
        } else {
          log.error(`[site-mode] could not open the demo data set: ${err.message}; starting with the real data`);
          await openMode('real');
          resume = 'demo';
          switchRetry.later(switchKey(wanted), SWITCH_RETRY_MAX_MS);
        }
      }
      if (!stopped) watch();
    });
  }

  async function handle(req, res) {
    if (traffic) traffic.watch(req, res, clientIp(req, Boolean(config.app.server.trustProxy)));
    if (!site || busy || (active === 'real' && realBarred())) {
      applySecurityHeaders(res, { secureCookies: secureNow() });
      res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Retry-After': '5', 'Cache-Control': 'no-store', Connection: 'close' });
      res.end(JSON.stringify({ error: 'site_mode_switching' }));
      return;
    }
    running.add(req);
    let left = 2;
    const finish = () => {
      left -= 1;
      if (left === 0) running.delete(req);
    };
    res.once('close', finish);
    try {
      await site.handle(req, res);
    } finally {
      finish();
    }
  }

  async function close() {
    stopped = true;
    stopper.abort();
    if (watcher) clearInterval(watcher);
    if (jobs) jobs.stop();
    fails.flush();
    await serial(closeSite);
    if (traffic) await traffic.close();
  }

  function flushNow() {
    fails.flush();
    if (traffic) traffic.flush();
    if (site && typeof site.flush === 'function') site.flush();
  }

  async function withReal(fn) {
    if (active === 'real' && site) return fn({ db: site.db, access: site.access, live: true });
    const p = sm.paths('real', config);
    if (config.database.adapter === 'json' && !fs.existsSync(p.json)) return fn({ db: null, access: null, live: false });
    const db = await createDb(config.database, { root: config.root });
    try {
      const access = createAccess(config.app);
      await access.reload(db);
      return await fn({ db, access, live: false });
    } finally {
      if (typeof db.close === 'function') await db.close();
    }
  }

  let ownerQueue = Promise.resolve();
  function withOwnerCode(userId, fn) {
    const run = ownerQueue.then(() => withReal(fn));
    ownerQueue = run.catch(() => {});
    return run;
  }

  function demoStatus() {
    const avail = sm.demoAvailable(config);
    const manifest = sm.manifestOf();
    return {
      available: avail.ok,
      reason: avail.reason,
      prepared: Boolean(manifest),
      createdAt: manifest ? manifest.createdAt : null,
      resetOn: sm.readState().demoResetOn || null,
    };
  }

  let shown = null;
  function publicStatus() {
    if (!shown || shown.mode !== active || Date.now() - shown.at >= PUBLIC_STATUS_MS) {
      const status = demoStatus();
      shown = { at: Date.now(), mode: active, value: { mode: active, demoPrepared: status.prepared, demoAvailable: status.available } };
    }
    return { ...shown.value };
  }

  const api = {
    mode: () => active,
    publicStatus,
    locked: () => sm.lockedMode(),
    request,
    requestReset,
    auditReal,
    withReal,
    withOwnerCode,
    realNetwork,
    realSealedOnly: (kind) => refusesPlain(kind, 'text', liveReal() || savedReal().settings),
    knownAddress,
    demoStatus,
    addressLimit,
    quickTryLimit,
    demoSignInLimit,
    ownerLock,
    ownerDevice,
    busy: () => busy,
    traffic: () => (traffic ? traffic.state() : null),
  };

  return { start, handle, close, flush: flushNow, switchTo, resetNow, markNote, api, current: () => site, mode: () => active };
}

module.exports = { createSiteHost, hostRunning, noteFile, OWNER_COOKIE };
