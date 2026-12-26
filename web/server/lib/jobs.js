'use strict';

const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { createPrivateStore } = require('./private-store');

const NAME = /^[a-z][a-z0-9_-]{0,39}(\.[a-z0-9][a-z0-9_-]{0,39}){0,2}$/;
const MAX_MINUTES = 7 * 24 * 60;
const FIRST_RUN_MS = 30 * 1000;
const MAX_RESULT = 2000;
const MAX_ERROR = 500;
const LEASE_MS = 10 * 60e3;
const RENEW_MS = 2 * 60e3;
const RETRY_MINUTES = [15, 30, 60];

const gapOf = (minutes) => minutes * 60e3 - Math.min(60e3, minutes * 6e3);
const retryMinutes = (minutes, saved) => {
  const streak = Number(saved && saved.failStreak) || 0;
  if (!saved || saved.lastOk !== false || streak < 1 || streak > RETRY_MINUTES.length) return minutes;
  return Math.min(minutes, RETRY_MINUTES[streak - 1]);
};

function safeResult(value) {
  if (value === undefined || value === null) return null;
  try {
    const text = JSON.stringify(value);
    return text.length > MAX_RESULT ? { truncated: true } : JSON.parse(text);
  } catch {
    return null;
  }
}

function createJobs({ privateDir = '', features = () => null, now = Date.now, start = true, log = console, stopWaitMs = 5000, db = null, holder = '', fresh = null } = {}) {
  const store = createPrivateStore(privateDir ? path.join(privateDir, 'jobs.json') : '', { saveDelayMs: 500 });
  const jobs = new Map();
  let stopped = false;
  const shared = db && typeof db.claimJobRun === 'function' && typeof db.endJobRun === 'function' ? db : null;
  const me = typeof holder === 'string' && holder ? holder.slice(0, 100) : `${os.hostname().slice(0, 60)}:${process.pid}:${crypto.randomBytes(6).toString('hex')}`;

  const featureOn = (key) => {
    if (!key) return true;
    const f = typeof features === 'function' ? features() : features;
    return !f || typeof f.on !== 'function' || f.on(key) !== false;
  };

  function plan(job, delay) {
    if (stopped || !start) return;
    clearTimeout(job.timer);
    job.nextRunAt = now() + delay;
    job.timer = setTimeout(async () => {
      let out = null;
      try {
        if (typeof fresh === 'function') await fresh();
        if (!stopped) out = await runJob(job, { scheduled: true });
      } catch (err) {
        log.warn(`[jobs] ${job.name}: ${err.message}`);
      }
      plan(job, retryMinutes(job.minutes, out) * 60e3);
    }, delay);
    if (typeof job.timer.unref === 'function') job.timer.unref();
  }

  function every(name, { minutes, feature = null } = {}, fn) {
    if (typeof name !== 'string' || !NAME.test(name)) throw new Error(`jobs: bad name "${name}"`);
    if (jobs.has(name)) throw new Error(`jobs: "${name}" is already set`);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES) throw new Error(`jobs: "${name}" needs whole minutes from 1 to ${MAX_MINUTES}`);
    if (typeof fn !== 'function') throw new Error(`jobs: "${name}" needs a function`);
    const job = { name, minutes, feature: typeof feature === 'string' && feature ? feature : null, fn, running: null, timer: null, nextRunAt: null };
    jobs.set(name, job);
    const saved = store.get(name) || {};
    const last = Date.parse(saved.lastRunAt || '');
    const due = Number.isFinite(last) ? last + retryMinutes(minutes, saved) * 60e3 - now() : 0;
    plan(job, Math.min(minutes * 60e3, Math.max(FIRST_RUN_MS, due)));
    return job;
  }

  async function claim(job, scheduled) {
    if (!shared) return true;
    return shared.claimJobRun(job.name, { holder: me, leaseMs: LEASE_MS, gapMs: scheduled ? gapOf(job.minutes) : 0, now: now() });
  }

  async function execute(job, { scheduled = false } = {}) {
    const startedAt = now();
    let entry;
    let claimed = false;
    let renew = null;
    try {
      claimed = await claim(job, scheduled);
      if (!claimed) return { skipped: 'elsewhere' };
      if (shared && typeof shared.renewJobRun === 'function') {
        renew = setInterval(() => {
          shared.renewJobRun(job.name, { holder: me, leaseMs: LEASE_MS, now: now() }).catch((err) => log.warn(`[jobs] ${job.name}: could not keep its run (${err.message})`));
        }, RENEW_MS);
        if (typeof renew.unref === 'function') renew.unref();
      }
      const result = await job.fn();
      entry = { lastRunAt: new Date(startedAt).toISOString(), lastOk: true, lastResult: safeResult(result), lastError: '', durationMs: Math.max(0, now() - startedAt) };
    } catch (err) {
      entry = { lastRunAt: new Date(startedAt).toISOString(), lastOk: false, lastResult: null, lastError: String((err && err.message) || err).slice(0, MAX_ERROR), durationMs: Math.max(0, now() - startedAt) };
      log.warn(`[jobs] ${job.name} failed: ${entry.lastError}`);
    } finally {
      if (renew) clearInterval(renew);
    }
    if (claimed && shared) {
      await shared.endJobRun(job.name, { holder: me, ok: entry.lastOk, now: now() }).catch((err) => log.warn(`[jobs] ${job.name}: could not end its run (${err.message})`));
    }
    const before = store.get(job.name) || {};
    entry.failStreak = entry.lastOk ? 0 : (Number(before.failStreak) || 0) + 1;
    if (!stopped) store.set(job.name, { ...before, ...entry });
    return entry;
  }

  async function runJob(job, options) {
    if (job.running) return { skipped: 'running' };
    if (!featureOn(job.feature)) return { skipped: 'feature_off' };
    job.running = execute(job, options);
    try {
      return await job.running;
    } finally {
      job.running = null;
    }
  }

  async function run(name) {
    const job = jobs.get(name);
    if (!job) throw new Error(`jobs: no job "${name}"`);
    return runJob(job, { scheduled: false });
  }

  function status() {
    return [...jobs.values()].map((job) => {
      const saved = store.get(job.name) || {};
      return {
        name: job.name,
        minutes: job.minutes,
        feature: job.feature,
        on: featureOn(job.feature),
        running: Boolean(job.running),
        lastRunAt: saved.lastRunAt || null,
        lastOk: saved.lastOk === undefined ? null : saved.lastOk,
        lastResult: saved.lastResult === undefined ? null : saved.lastResult,
        lastError: saved.lastError || '',
        durationMs: saved.durationMs || 0,
        failStreak: Number(saved.failStreak) || 0,
        nextRunAt: job.nextRunAt && !stopped ? new Date(job.nextRunAt).toISOString() : null,
      };
    });
  }

  async function stop() {
    stopped = true;
    for (const job of jobs.values()) clearTimeout(job.timer);
    store.flush();
    const running = [...jobs.values()].map((job) => job.running).filter(Boolean);
    if (!running.length) return true;
    let timer = null;
    const waited = new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), stopWaitMs);
    });
    const idle = await Promise.race([Promise.allSettled(running).then(() => true), waited]);
    clearTimeout(timer);
    return idle;
  }

  async function settled() {
    await Promise.allSettled([...jobs.values()].map((job) => job.running).filter(Boolean));
  }

  return { every, run, status, stop, settled, has: (name) => jobs.has(name) };
}

module.exports = { createJobs };
