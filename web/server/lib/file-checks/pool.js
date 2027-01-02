// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const { HttpError } = require('../http');
const { inspect, POLICIES, TYPES, UploadRejected } = require('../uploads');
const { Broken } = require('../imports/xlsx');
const { createVirusScan } = require('./virus-scan');
const { askAboutDetails } = require('./details');

const LIMITS = { size: Math.max(1, Math.min(2, os.availableParallelism() - 1)), runMs: 5000, bootMs: 15000, waitMs: 15000, maxWaiting: 16, idleMs: 60000, memoryMb: 512 };
const FILE = path.join(__dirname, 'worker.js');
const DEEP_TYPES = ['pdf', 'docx', 'xlsx', 'webm'];

const busy = () => new HttpError(503, 'file_check_busy');
const tooComplex = () => new UploadRejected(422, 'file_unsafe', 'too_complex');
const outOfMemory = (code, signal) => signal === 'SIGABRT' || code === 134;

const CODE = path.join(__dirname, '..');
const onlyOwnCode = (file) => ['--permission', `--allow-fs-read=${path.join(CODE, '*')}`, `--allow-fs-read=${file}`];

const running = new Set();
let watching = false;

function track(child) {
  running.add(child);
  child.once('exit', () => running.delete(child));
  if (watching) return;
  watching = true;
  process.on('exit', () => {
    for (const c of running) c.kill('SIGKILL');
  });
}

function createPool({ file = FILE, log = console, ...given } = {}) {
  const limits = { ...LIMITS, ...given };
  const slots = new Set();
  const waiting = [];
  let closing = 0;

  function drop(slot, err) {
    if (!slots.delete(slot)) return;
    clearTimeout(slot.timer);
    const { job } = slot;
    slot.job = null;
    if (job) job.reject(err);
    if (slot.gone) {
      next();
      return;
    }
    closing += 1;
    slot.child.once('exit', () => {
      closing -= 1;
      next();
    });
    hold(slot, true);
    slot.child.kill('SIGKILL');
  }

  function hold(slot, on) {
    const { child } = slot;
    for (const x of [child, child.channel, child.stdin]) {
      if (x && typeof x.ref === 'function') x[on ? 'ref' : 'unref']();
    }
  }

  function rest(slot) {
    hold(slot, false);
    slot.timer = setTimeout(() => drop(slot, null), limits.idleMs);
    slot.timer.unref();
  }

  function open() {
    const child = fork(file, [], { env: {}, execArgv: [`--max-old-space-size=${limits.memoryMb}`, '--max-semi-space-size=16', ...onlyOwnCode(file)], serialization: 'advanced', stdio: ['pipe', 'ignore', 'ignore', 'ipc'] });
    const slot = { child, job: null, timer: null, ready: false, gone: false };
    track(child);
    slots.add(slot);
    child.stdin.on('error', () => {});
    child.on('message', (result) => {
      if (!slot.ready) {
        slot.ready = true;
        if (slot.job) send(slot);
        return;
      }
      const { job } = slot;
      if (!job) return;
      clearTimeout(slot.timer);
      slot.job = null;
      rest(slot);
      job.resolve(result);
      next();
    });
    child.on('error', (err) => {
      log.error(`[file-checks] a file check stopped: ${(err && (err.code || err.name)) || 'error'}`);
      if (child.pid === undefined) slot.gone = true;
      drop(slot, busy());
    });
    child.on('exit', (code, signal) => {
      slot.gone = true;
      if (!slots.has(slot)) return;
      const full = outOfMemory(code, signal);
      if (!full && slot.job) log.error(`[file-checks] a file check stopped: ${signal || `exit ${code}`}`);
      drop(slot, full ? tooComplex() : busy());
    });
    return slot;
  }

  function send(slot) {
    const { job, child } = slot;
    clearTimeout(slot.timer);
    slot.timer = setTimeout(() => drop(slot, tooComplex()), limits.runMs);
    child.send({ task: job.task, options: job.options, size: job.buf.length }, (err) => {
      if (err) drop(slot, busy());
    });
    child.stdin.write(job.buf);
  }

  function start(slot, job) {
    clearTimeout(slot.timer);
    clearTimeout(job.timer);
    slot.job = job;
    hold(slot, true);
    if (slot.ready) send(slot);
    else slot.timer = setTimeout(() => drop(slot, busy()), limits.bootMs);
  }

  function next() {
    while (waiting.length) {
      let slot = [...slots].find((s) => !s.job);
      if (!slot && slots.size + closing >= limits.size) return;
      const job = waiting.shift();
      try {
        slot = slot || open();
        start(slot, job);
      } catch (err) {
        log.error(`[file-checks] a file check could not start: ${(err && (err.code || err.name)) || 'error'}`);
        clearTimeout(job.timer);
        if (slot) drop(slot, busy());
        job.reject(busy());
      }
    }
  }

  function run(task, buf, options = {}) {
    return new Promise((resolve, reject) => {
      if (waiting.length >= limits.maxWaiting) {
        reject(busy());
        return;
      }
      const job = { task, buf, options, resolve, reject, timer: null };
      job.timer = setTimeout(() => {
        const at = waiting.indexOf(job);
        if (at < 0) return;
        waiting.splice(at, 1);
        reject(busy());
      }, limits.waitMs);
      waiting.push(job);
      next();
    }).then((result) => {
      if (result.rejected) throw new UploadRejected(result.rejected.status, result.rejected.code, result.rejected.reason);
      if (result.broken) throw new Broken(result.broken);
      return result.value;
    });
  }

  return { run, limits, state: () => ({ threads: slots.size, waiting: waiting.length, closing }) };
}

const pool = createPool();
const scanner = createVirusScan();

function needsThread(buf, purpose) {
  const policy = POLICIES[purpose];
  if (!policy || !Buffer.isBuffer(buf) || !buf.length || buf.length > policy.maxBytes) return false;
  return DEEP_TYPES.some((k) => policy.types.includes(k) && TYPES[k].looksLike(buf));
}

async function checkUpload(buf, purpose, { by = pool, virusScan = scanner } = {}) {
  const type = needsThread(buf, purpose) ? await by.run('inspect', buf, { purpose }) : inspect(buf, purpose);
  askAboutDetails(type);
  await virusScan.scan(buf);
  return type;
}

async function readSheet(buf, { maxRows, by = pool } = {}) {
  return by.run('sheet', buf, { maxRows });
}

module.exports = { checkUpload, readSheet, createPool, LIMITS };
