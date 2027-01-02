'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { makePrivateDir } = require('./owner-only');
const { withFileLock, renameOver, isShared, LONGEST_HOLD_MS } = require('./file-lock');

const SAVE_WAIT_MS = 500;
const FLUSH_WAIT_MS = 2000;
const CLOSE_WAIT_MS = LONGEST_HOLD_MS + 5000;
const AGAIN_MS = 2000;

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
    if (file.startsWith(`${root}${path.sep}`)) entry.flush(CLOSE_WAIT_MS);
  }
}

const own = (o, key) => Object.prototype.hasOwnProperty.call(o, key);
const nameOf = (item) => (item && typeof item === 'object' && !Array.isArray(item) && (typeof item.id === 'string' || typeof item.id === 'number') ? `id:${item.id}` : JSON.stringify(item));

function mergedList(base, mine, theirs) {
  const before = new Map(base.map((item) => [nameOf(item), JSON.stringify(item)]));
  const ours = new Set(mine.map(nameOf));
  const there = new Map(theirs.map((item) => [nameOf(item), item]));
  const added = new Map();
  let last = '';
  for (const item of theirs) {
    const name = nameOf(item);
    if (ours.has(name)) last = name;
    else if (!before.has(name)) added.set(last, [...(added.get(last) || []), item]);
  }
  const out = [...(added.get('') || [])];
  for (const item of mine) {
    const name = nameOf(item);
    const same = before.get(name) === JSON.stringify(item);
    if (there.has(name)) out.push(same ? there.get(name) : item, ...(added.get(name) || []));
    else if (!same) out.push(item);
  }
  return out;
}

function merged(base, mine, theirs) {
  if (Array.isArray(mine) && Array.isArray(theirs)) return mergedList(Array.isArray(base) ? base : [], mine, theirs);
  return mine;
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
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { data: parsed, sig, text };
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
  let text = first.text || '{}';
  const changed = new Set();
  const entry = { file, flush: (waitMs) => saveNow(waitMs) };

  function stopTimer() {
    if (timer) clearTimeout(timer);
    timer = null;
    pending.delete(entry);
  }

  function fresh() {
    if (!file) return;
    if (seen !== null && signatureOf(file) === seen) return;
    const read = readFile(file);
    if (isShared(file)) {
      if (read.sig === null) seen = null;
      else rebase(read);
      return;
    }
    if (read.sig === null && seen === null) return;
    stopTimer();
    dirty = false;
    data = read.data;
    seen = read.sig;
  }

  function note(key) {
    if (isShared(file)) changed.add(key);
  }

  function rebase(read) {
    const base = changed.size ? JSON.parse(text) : {};
    const next = read.data;
    for (const key of changed) {
      if (!own(data, key)) delete next[key];
      else next[key] = merged(own(base, key) ? base[key] : undefined, data[key], own(next, key) ? next[key] : undefined);
    }
    data = next;
    seen = read.sig;
    text = read.text || '{}';
  }

  function saveShared(waitMs) {
    if (!dirty) return;
    try {
      makePrivateDir(path.dirname(file));
      withFileLock(`${file}.lock`, (still) => {
        const read = readFile(file);
        if (read.sig === null) throw new Error('its file cannot be read now');
        if (read.sig !== seen || (read.text || '{}') !== text) rebase(read);
        const out = JSON.stringify(data);
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, out, { mode: 0o600 });
        still();
        renameOver(tmp, file);
        seen = signatureOf(file);
        text = out;
        changed.clear();
        dirty = false;
      }, { waitMs });
    } catch (err) {
      console.warn(`[store] could not save ${path.basename(file)} now, trying again: ${err.message}`);
      saveSoon(AGAIN_MS);
    }
  }

  function saveNow(waitMs = SAVE_WAIT_MS) {
    stopTimer();
    if (!file) return;
    if (isShared(file)) {
      saveShared(waitMs);
      return;
    }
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

  function saveSoon(delayMs = saveDelayMs) {
    dirty = true;
    if (!file || timer) return;
    timer = setTimeout(() => saveNow(), delayMs);
    timer.unref();
    pending.add(entry);
  }

  return {
    get(key) {
      fresh();
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : undefined;
    },
    set(key, value) {
      if (!isShared(file)) fresh();
      data[key] = value;
      note(key);
      saveSoon();
    },
    delete(key) {
      fresh();
      if (!Object.prototype.hasOwnProperty.call(data, key)) return;
      delete data[key];
      note(key);
      saveSoon();
    },
    prune(keep) {
      fresh();
      let pruned = false;
      for (const [k, v] of Object.entries(data)) {
        if (!keep(v, k)) {
          delete data[k];
          note(k);
          pruned = true;
        }
      }
      if (pruned) saveSoon();
    },
    flush: () => saveNow(FLUSH_WAIT_MS),
  };
}

module.exports = { createPrivateStore, flushStoresIn };
