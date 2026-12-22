'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { makePrivateDir } = require('./owner-only');

function signatureOf(file) {
  const st = fs.statSync(file, { throwIfNoEntry: false });
  return st ? `${st.ino}:${st.size}:${st.mtimeMs}` : '';
}

const pending = new Set();
const sameCase = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));

function flushStoresIn(dir) {
  if (!dir) return;
  const root = sameCase(dir);
  for (const entry of [...pending]) {
    const file = sameCase(entry.file);
    if (file.startsWith(`${root}${path.sep}`)) entry.flush();
  }
}

function readFile(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
  } catch (err) {
    if (err.code === 'ENOENT') return { data: {}, sig: '' };
    console.warn(`[store] could not read ${path.basename(file)}, trying again on next use: ${err.message}`);
    return { data: {}, sig: null };
  }
  try {
    const st = fs.fstatSync(fd);
    const sig = `${st.ino}:${st.size}:${st.mtimeMs}`;
    let text;
    try {
      text = fs.readFileSync(fd, 'utf8');
    } catch (err) {
      console.warn(`[store] could not read ${path.basename(file)}, trying again on next use: ${err.message}`);
      return { data: {}, sig: null };
    }
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { data: parsed, sig };
    } catch (err) {
      console.warn(`[store] could not read ${path.basename(file)}, starting empty: ${err.message}`);
    }
    return { data: {}, sig };
  } finally {
    fs.closeSync(fd);
  }
}

function createPrivateStore(file, { saveDelayMs = 2000 } = {}) {
  const first = file ? readFile(file) : { data: {}, sig: '' };
  let seen = first.sig;
  let data = first.data;
  let dirty = false;
  let timer = null;
  const entry = { file, flush: () => saveNow() };

  function stopTimer() {
    if (timer) clearTimeout(timer);
    timer = null;
    pending.delete(entry);
  }

  function fresh() {
    if (!file) return;
    if (seen !== null && signatureOf(file) === seen) return;
    const read = readFile(file);
    if (read.sig === null && seen === null) return;
    stopTimer();
    dirty = false;
    data = read.data;
    seen = read.sig;
  }

  function saveNow() {
    stopTimer();
    if (!file) return;
    fresh();
    if (!dirty || seen === null) return;
    try {
      makePrivateDir(path.dirname(file));
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
      fs.renameSync(tmp, file);
      seen = signatureOf(file);
      dirty = false;
    } catch (err) {
      console.warn(`[store] could not save ${path.basename(file)}: ${err.message}`);
    }
  }

  function saveSoon() {
    dirty = true;
    if (!file || timer) return;
    timer = setTimeout(saveNow, saveDelayMs);
    timer.unref();
    pending.add(entry);
  }

  return {
    get(key) {
      fresh();
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : undefined;
    },
    set(key, value) {
      fresh();
      data[key] = value;
      saveSoon();
    },
    delete(key) {
      fresh();
      if (!Object.prototype.hasOwnProperty.call(data, key)) return;
      delete data[key];
      saveSoon();
    },
    prune(keep) {
      fresh();
      let changed = false;
      for (const [k, v] of Object.entries(data)) {
        if (!keep(v, k)) {
          delete data[k];
          changed = true;
        }
      }
      if (changed) saveSoon();
    },
    flush: saveNow,
  };
}

module.exports = { createPrivateStore, flushStoresIn };
