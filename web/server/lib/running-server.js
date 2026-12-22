'use strict';

/**
 * The json database lives in the server's memory, and the server writes the whole file again on every change.
 * A script that writes the same file while the server runs (create-admin, uploads:organize, reset-demo) would
 * have its change overwritten a moment later. So the server leaves a note next to the file
 * (<file>.server: its process number and port) while it runs, and those scripts refuse to start while it is there.
 * A note left by a server that was killed is ignored: its process no longer exists, or the number now belongs to
 * another process (a process number is reused, most often on Windows). The note therefore also carries the start
 * time of the server's process, and a note whose start time differs from the live process's is stale.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { privateDirFor } = require('./settings');

/** The json database file in use (the same rule as server/db/adapters/json.js), or '' for another database. */
function jsonFileOf(database, root) {
  if (!database || database.adapter !== 'json') return '';
  return path.resolve(root, (database.json && database.json.file) || 'data/db.json');
}

const noteFor = (jsonFile) => `${jsonFile}.server`;

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM'; // it exists, but belongs to another user
  }
}

function startTimeOf(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return '';
  try {
    if (process.platform === 'linux') {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
      let boot = '';
      try {
        boot = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
      } catch {
        boot = '';
      }
      return ticks ? `${boot}:${ticks}` : '';
    }
    const run = process.platform === 'win32'
      ? spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`], { encoding: 'utf8', timeout: 20000, windowsHide: true })
      : spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 10000, env: { ...process.env, LC_ALL: 'C' } });
    return run.status === 0 && typeof run.stdout === 'string' ? run.stdout.trim() : '';
  } catch {
    return '';
  }
}

let ownStart = null;
const startOfThisProcess = () => {
  if (ownStart === null) ownStart = startTimeOf(process.pid);
  return ownStart;
};

function isLive(info) {
  if (!info || !alive(info.pid)) return false;
  if (typeof info.started !== 'string' || !info.started) return true;
  const now = startTimeOf(info.pid);
  return !now || now === info.started;
}

const identityOfThisProcess = () => {
  const started = startOfThisProcess();
  return started ? { started } : {};
};

const marked = new Set();

function unmarkRunning(jsonFile) {
  if (!jsonFile) return;
  marked.delete(jsonFile);
  try {
    const now = JSON.parse(fs.readFileSync(noteFor(jsonFile), 'utf8'));
    if (now.pid === process.pid) fs.unlinkSync(noteFor(jsonFile));
  } catch {
    return;
  }
}

/** Writes the note for this server and removes it when the process ends. */
function markRunning(jsonFile, { port }) {
  if (!jsonFile) return;
  const note = noteFor(jsonFile);
  try {
    fs.mkdirSync(path.dirname(note), { recursive: true });
    fs.writeFileSync(note, `${JSON.stringify({ pid: process.pid, port, startedAt: new Date().toISOString(), ...identityOfThisProcess() })}\n`);
  } catch (err) {
    console.warn(`[db:json] could not write ${note}: ${err.message}`);
    return;
  }
  if (marked.has(jsonFile)) return;
  marked.add(jsonFile);
  process.on('exit', () => {
    if (!marked.has(jsonFile)) return;
    try {
      const now = JSON.parse(fs.readFileSync(note, 'utf8'));
      if (now.pid === process.pid) fs.unlinkSync(note);
    } catch {
      // already gone, or another server's note
    }
  });
}

/** { pid, port } of a running server that uses this json file, or null. */
function runningServer(jsonFile) {
  if (!jsonFile) return null;
  let info;
  try {
    info = JSON.parse(fs.readFileSync(noteFor(jsonFile), 'utf8'));
  } catch {
    return null;
  }
  return info && info.pid !== process.pid && isLive(info) ? info : null;
}

const installNote = (root) => path.join(privateDirFor(root), 'site-mode.server');

function installServer(root) {
  const note = installNote(root);
  let text;
  try {
    text = fs.readFileSync(note, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    return { note, unknown: true };
  }
  let info;
  try {
    info = JSON.parse(text);
  } catch {
    return { note, unknown: true };
  }
  if (!info || typeof info !== 'object' || !Number.isInteger(info.pid)) return { note, unknown: true };
  return info.pid !== process.pid && isLive(info) ? { ...info, note } : null;
}

function refused(message) {
  const err = new Error(message);
  err.code = 'SCX_SERVER_RUNNING';
  return err;
}

/** Stops a script with a clear message while a server uses the json database file, or any server of this install runs. */
function refuseWhileRunning(database, root, what) {
  const file = jsonFileOf(database, root);
  const info = runningServer(file);
  if (info) {
    throw refused(`Scholaryx is running (process ${info.pid}${info.port ? `, port ${info.port}` : ''}) with the json database `
      + `${path.relative(root, file) || file}. It keeps that database in memory and would overwrite ${what}. `
      + `Stop the server first, then run this again. (If no server is running, delete ${noteFor(file)}.)`);
  }
  const server = installServer(root);
  if (!server) return;
  if (server.unknown) {
    throw refused(`Cannot tell whether Scholaryx is running: ${server.note} cannot be read. A running server would overwrite ${what}. `
      + `Stop the server first, then run this again. (If no server is running, delete ${server.note}.)`);
  }
  throw refused(`Scholaryx is running (process ${server.pid}${server.port ? `, port ${server.port}` : ''}) for this installation, `
    + `whatever its database. It would overwrite ${what}, and both would write the signed change history. `
    + `Stop the server first, then run this again. (If no Scholaryx server is running, delete ${server.note}.)`);
}

module.exports = { alive, isLive, startTimeOf, identityOfThisProcess, jsonFileOf, markRunning, unmarkRunning, runningServer, refuseWhileRunning, installNote, installServer };
