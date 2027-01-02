'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const vault = require('../vault');
const { sha256 } = require('../uploads');
const { checkUpload } = require('../file-checks/pool');
const { createKeyedLock } = require('../keyed-lock');
const { readFirst } = require('../open-once');

const onePerOwner = createKeyedLock();
const OWNER = /^[A-Za-z0-9_-]{3,80}$/;
const ID = /^af_([a-f0-9]{32})$/;
const EXTS = ['pdf', 'webp'];
const MIME = { pdf: 'application/pdf', webp: 'image/webp' };
const MAX_UNUSED = 10;

const hasKey = () => vault.hasKey('records');

function createFileArea(dir) {
  const root = path.resolve(dir);
  const base = path.join(root, 'step9', 'activities');
  const folderOf = (owner) => {
    if (!OWNER.test(String(owner))) throw new Error('bad owner');
    return path.join(base, String(owner));
  };
  const fileOf = (owner, id, ext) => {
    const m = ID.exec(String(id));
    if (!m || !EXTS.includes(ext)) return null;
    const full = path.join(folderOf(owner), `${m[1]}.${ext}`);
    return full.startsWith(base + path.sep) ? full : null;
  };

  async function list(owner) {
    const out = [];
    let folder;
    try {
      folder = folderOf(owner);
    } catch {
      return out;
    }
    for (const file of await fsp.readdir(folder).catch(() => [])) {
      const m = /^([a-f0-9]{32})\.(pdf|webp)$/.exec(file);
      if (!m) continue;
      const stat = await fsp.stat(path.join(folder, file)).catch(() => null);
      if (stat) out.push({ id: `af_${m[1]}`, ext: m[2], at: stat.mtimeMs });
    }
    return out;
  }

  async function owners() {
    return (await fsp.readdir(base, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && OWNER.test(d.name)).map((d) => d.name);
  }

  const hold = (owner, fn) => onePerOwner(folderOf(owner), fn);

  async function save(owner, buffer, { isUsed = async () => false, turn = (write) => write() } = {}) {
    const type = await checkUpload(buffer, 'student');
    if (!hasKey()) {
      const err = new Error('records_key_missing');
      err.code = 'records_key_missing';
      throw err;
    }
    return hold(owner, async () => {
      let unused = 0;
      for (const f of await list(owner)) if (!(await isUsed(f.id))) unused += 1;
      if (unused >= MAX_UNUSED) {
        const err = new Error('too_many_files');
        err.code = 'too_many_files';
        throw err;
      }
      const id = `af_${crypto.randomBytes(16).toString('hex')}`;
      await turn(async () => {
        await fsp.mkdir(folderOf(owner), { recursive: true, mode: 0o700 });
        await fsp.writeFile(fileOf(owner, id, type.ext), vault.seal('records', buffer), { mode: 0o600, flag: 'wx' });
      });
      return { id, ext: type.ext, size: buffer.length, sha256: sha256(buffer) };
    });
  }

  function find(owner, id) {
    for (const ext of EXTS) {
      let full = null;
      try {
        full = fileOf(owner, id, ext);
      } catch {
        return null;
      }
      if (full && fs.existsSync(full)) return { id, ext };
    }
    return null;
  }

  async function read(owner, id) {
    if (!OWNER.test(String(owner))) return null;
    const got = await readFirst(EXTS.map((ext) => [ext, fileOf(owner, id, ext)]));
    if (!got || !vault.isSealed(got.raw)) return null;
    try {
      return { buffer: vault.open('records', got.raw), mime: MIME[got.ext], name: `evidence.${got.ext}` };
    } catch {
      return null;
    }
  }

  async function remove(owner, id, isUsed = async () => false) {
    if (!OWNER.test(String(owner))) return false;
    const folder = folderOf(owner);
    return hold(owner, async () => {
      const ref = find(owner, id);
      if (!ref || (await isUsed())) return false;
      await fsp.rm(fileOf(owner, ref.id, ref.ext), { force: true }).catch(() => {});
      if (!(await fsp.readdir(folder).catch(() => [])).length) await fsp.rmdir(folder).catch(() => {});
      return true;
    });
  }

  return { save, find, read, list, owners, remove, hold, ID };
}

module.exports = { createFileArea, hasKey, ID, MAX_UNUSED };
