// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const WAIT_MS = 20000;
const UNKNOWN_HOLDER_MS = 10000;
const LONGEST_HOLD_MS = 60000;
const PAUSE_MS = [2, 12];
const WINDOWS = process.platform === 'win32';
const REFUSED = new Set(['EPERM', 'EACCES', 'EBUSY']);
const held = new Set();
const cell = new Int32Array(new SharedArrayBuffer(4));
const pause = () => Atomics.wait(cell, 0, 0, crypto.randomInt(PAUSE_MS[0], PAUSE_MS[1]));

function processSpace() {
  try {
    return `${os.hostname()} ${fs.readlinkSync('/proc/self/ns/pid')}`;
  } catch {
    return os.hostname();
  }
}

const here = processSpace();

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code !== 'ESRCH';
  }
}

const ageOf = (file) => Date.now() - fs.statSync(file).mtimeMs;

function leftBehind(file) {
  const [pid, space] = fs.readFileSync(file, 'utf8').split('\n');
  const age = ageOf(file);
  if (!/^[1-9]\d*$/.test(pid) || space !== here) return age > UNKNOWN_HOLDER_MS;
  if (Number(pid) === process.pid) return !held.has(file);
  return age > LONGEST_HOLD_MS || !isRunning(Number(pid));
}

function removeLeftBehind(file) {
  const guard = `${file}.clear`;
  let fd = null;
  try {
    if (!leftBehind(file)) return;
    try {
      fd = fs.openSync(guard, 'wx', 0o600);
    } catch {
      if (ageOf(guard) > UNKNOWN_HOLDER_MS) fs.rmSync(guard, { force: true });
      return;
    }
    if (leftBehind(file)) fs.rmSync(file, { force: true });
  } catch {
    return;
  } finally {
    if (fd !== null) {
      fs.closeSync(fd);
      release(guard);
    }
  }
}

function retried(work, waitMs) {
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      return work();
    } catch (err) {
      if (!WINDOWS || !REFUSED.has(err.code) || Date.now() >= until) throw err;
      pause();
    }
  }
}

function release(file, ino = null, log = console) {
  try {
    retried(() => {
      const there = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
      if (there && (ino === null || there.ino === ino)) fs.rmSync(file, { force: true });
    }, 1000);
  } catch (err) {
    log.warn(`[store] could not remove ${path.basename(file)}: ${err.message}`);
  }
}

function take(file, waitMs, log) {
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      return fs.openSync(file, 'wx', 0o600);
    } catch (err) {
      if (err.code !== 'EEXIST' && !REFUSED.has(err.code)) throw err;
      if (Date.now() >= until) {
        log.warn(`[store] ${path.basename(file)} is still held by another process; going on without it`);
        return null;
      }
      removeLeftBehind(file);
      pause();
    }
  }
}

function withFileLock(file, work, { waitMs = WAIT_MS, log = console } = {}) {
  const fd = take(file, waitMs, log);
  if (fd === null) return work();
  held.add(file);
  try {
    try {
      fs.writeSync(fd, `${process.pid}\n${here}\n`);
    } catch (err) {
      log.warn(`[store] could not write in ${path.basename(file)}: ${err.message}`);
    }
    return work();
  } finally {
    const { ino } = fs.fstatSync(fd, { bigint: true });
    fs.closeSync(fd);
    release(file, ino, log);
    held.delete(file);
  }
}

function renameOver(from, to, { waitMs = 5000 } = {}) {
  retried(() => fs.renameSync(from, to), waitMs);
}

module.exports = { withFileLock, renameOver };
