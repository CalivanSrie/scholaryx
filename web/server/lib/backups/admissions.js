'use strict';

const fs = require('node:fs');
const path = require('node:path');
const PG = require('./pg');
const C = require('./crypt');
const { moveToNew } = require('../open-once');

const FOLDER = 'admissions';
const NAME = /^scholaryx-admissions-\d{8}-\d{6}\.(dump|json)(\.enc)?$/;
const CODE = /^[a-z][a-z0-9_]{1,59}$/;

function sourceOf({ driver, env = process.env, admissionsDb = null }) {
  if (!driver) return null;
  if (driver.name === 'postgres') {
    const url = String(env.SCX_ADMISSIONS_DB_URL || '').trim();
    return url ? { kind: 'postgres', url, ext: 'dump', minBytes: 100 } : null;
  }
  if (driver.name === 'json' && admissionsDb && typeof admissionsDb.snapshotTo === 'function') return { kind: 'json', db: admissionsDb, ext: 'json', minBytes: 2 };
  return null;
}

function codeError(code) {
  const err = new Error(code);
  err.code = code;
  return err;
}

function putNew(from, to) {
  try {
    moveToNew(from, to);
  } catch (err) {
    throw err.code === 'EEXIST' ? codeError('backup_exists') : err;
  }
}

function rotate(dir, keep) {
  const files = fs.readdirSync(dir).filter((n) => NAME.test(n)).sort();
  const gone = files.slice(0, Math.max(0, files.length - keep));
  for (const f of gone) fs.rmSync(path.join(dir, f), { force: true });
  return gone.length;
}

async function makeAdmissions({ backupsDir, stamp, driver, env = process.env, admissionsDb = null, opts = {}, key = { state: 'none' }, keep = 14, spawnImpl = undefined }) {
  const source = sourceOf({ driver, env, admissionsDb });
  if (!source || !backupsDir) return null;
  const dir = path.join(path.resolve(backupsDir), FOLDER);
  const name = `scholaryx-admissions-${stamp}.${source.ext}`;
  const part = path.join(dir, `.${name}.part`);
  const encPart = path.join(dir, `.${name}.enc.part`);
  try {
    if (key.state === 'invalid') throw codeError('backup_key_invalid');
    PG.makeBackupDir(dir);
    if (source.kind === 'postgres') {
      PG.startDumpFile(dir, name);
      const run = await PG.runTool(PG.pgDump(), PG.dumpArgs(source.url, part), PG.childEnv(source.url, opts, env), { spawnImpl });
      if (!run.ok) throw codeError(run.code === 'not_started' ? 'dump_not_started' : 'dump_failed');
    } else {
      fs.rmSync(part, { force: true });
      await source.db.snapshotTo(part);
    }
    fs.chmodSync(part, 0o600);
    if (fs.statSync(part).size < source.minBytes) throw codeError('backup_too_small');
    let ready = part;
    let file = name;
    if (key.state === 'ok') {
      fs.rmSync(encPart, { force: true });
      await C.encryptFile(part, encPart, key.key);
      fs.rmSync(part, { force: true });
      ready = encPart;
      file = `${name}.enc`;
    }
    const target = path.join(dir, file);
    putNew(ready, target);
    const size = fs.statSync(target).size;
    const removed = rotate(dir, Math.max(1, Number(keep) || 14));
    return { ok: true, file: path.join(FOLDER, file), size, removed };
  } catch (err) {
    fs.rmSync(part, { force: true });
    fs.rmSync(encPart, { force: true });
    return { ok: false, error: err && typeof err.code === 'string' && CODE.test(err.code) ? err.code : 'backup_failed' };
  }
}

module.exports = { FOLDER, NAME, sourceOf, putNew, makeAdmissions };
