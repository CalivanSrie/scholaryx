'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const vault = require('../vault');

const OWNER = /^[A-Za-z0-9_-]{3,80}$/;
const FILE_ID = /^dxf_([a-f0-9]{32})$/;

const hasKey = () => vault.hasKey('files');

function createExportArea(privateDir) {
  const base = path.join(path.resolve(privateDir), 'step10', 'exports');
  const folderOf = (owner) => {
    if (!OWNER.test(String(owner))) throw new Error('data export: bad owner');
    const dir = path.join(base, String(owner));
    if (!dir.startsWith(base + path.sep)) throw new Error('data export: bad owner');
    return dir;
  };
  const fileOf = (owner, fileId) => {
    const m = FILE_ID.exec(String(fileId));
    if (!m) return null;
    const full = path.join(folderOf(owner), `${m[1]}.zip.sealed`);
    return full.startsWith(base + path.sep) ? full : null;
  };

  async function save(owner, buffer) {
    if (!hasKey()) {
      const err = new Error('storage_key_missing');
      err.code = 'storage_key_missing';
      throw err;
    }
    const sealed = vault.seal('files', buffer);
    if (!vault.isSealed(sealed)) throw Object.assign(new Error('storage_key_missing'), { code: 'storage_key_missing' });
    const fileId = `dxf_${crypto.randomBytes(16).toString('hex')}`;
    await fsp.mkdir(folderOf(owner), { recursive: true, mode: 0o700 });
    await fsp.writeFile(fileOf(owner, fileId), sealed, { mode: 0o600, flag: 'wx' });
    return { fileId, size: buffer.length, sha256: crypto.createHash('sha256').update(buffer).digest('hex') };
  }

  async function read(owner, fileId) {
    let full = null;
    try {
      full = fileOf(owner, fileId);
    } catch {
      return null;
    }
    const raw = full ? await fsp.readFile(full).catch(() => null) : null;
    if (!raw || !vault.isSealed(raw)) return null;
    try {
      return vault.open('files', raw);
    } catch {
      return null;
    }
  }

  async function remove(owner, fileId) {
    let full = null;
    try {
      full = fileOf(owner, fileId);
    } catch {
      return false;
    }
    if (!full) return false;
    const had = fs.existsSync(full);
    await fsp.rm(full, { force: true }).catch(() => {});
    const folder = path.dirname(full);
    if (!(await fsp.readdir(folder).catch(() => ['x'])).length) await fsp.rmdir(folder).catch(() => {});
    return had;
  }

  const exists = (owner, fileId) => {
    try {
      const full = fileOf(owner, fileId);
      return Boolean(full) && fs.existsSync(full);
    } catch {
      return false;
    }
  };

  return { save, read, remove, exists, base, pathOf: fileOf };
}

module.exports = { createExportArea, hasKey, FILE_ID, OWNER };
