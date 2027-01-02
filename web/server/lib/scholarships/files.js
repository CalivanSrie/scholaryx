'use strict';

const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const vault = require('../vault');
const { sha256 } = require('../uploads');
const { checkUpload } = require('../file-checks/pool');
const { createKeyedLock } = require('../keyed-lock');

const onePerOwner = createKeyedLock();
const OWNER = /^[A-Za-z0-9_-]{3,80}$/;
const ID = /^sf_([a-f0-9]{32})$/;
const FILE = /^([a-f0-9]{32})\.(pdf|webp)$/;
const MIME = { pdf: 'application/pdf', webp: 'image/webp' };
const MAX_UNUSED = 10;

function fail(code) {
  const err = new Error(code);
  err.code = code;
  return err;
}

function createFileArea(dir) {
  const root = path.resolve(dir, 'step9', 'scholarships');
  const inside = (full) => full.startsWith(root + path.sep);
  const folderOf = (owner) => {
    if (!OWNER.test(String(owner))) throw fail('bad_owner');
    return path.join(root, String(owner));
  };
  const pathsOf = (owner, id) => {
    const m = ID.exec(String(id));
    if (!m) return null;
    let folder;
    try {
      folder = folderOf(owner);
    } catch {
      return null;
    }
    const meta = path.join(folder, `${m[1]}.json`);
    return inside(meta) ? { folder, hex: m[1], meta } : null;
  };

  async function meta(owner, id) {
    const p = pathsOf(owner, id);
    if (!p) return null;
    try {
      const m = JSON.parse(await fsp.readFile(p.meta, 'utf8'));
      if (!MIME[m.ext]) return null;
      const file = path.join(p.folder, `${p.hex}.${m.ext}`);
      await fsp.access(file);
      return { id: String(id), ext: m.ext, size: Number(m.size) || 0, sha256: String(m.sha256 || ''), at: String(m.at || ''), file };
    } catch {
      return null;
    }
  }

  async function list(owner) {
    let folder;
    try {
      folder = folderOf(owner);
    } catch {
      return [];
    }
    const out = [];
    for (const name of await fsp.readdir(folder).catch(() => [])) {
      const m = FILE.exec(name);
      if (!m) continue;
      const info = await meta(owner, `sf_${m[1]}`);
      if (info) out.push(info);
    }
    return out;
  }

  async function owners() {
    return (await fsp.readdir(root, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && OWNER.test(d.name)).map((d) => d.name);
  }

  const hold = (owner, fn) => onePerOwner(path.join(root, String(owner)), fn);

  async function save(owner, buffer, usedFiles = async () => new Set(), { turn = (write) => write() } = {}) {
    const type = await checkUpload(buffer, 'student');
    if (!vault.hasKey('records')) throw fail('records_key_missing');
    return hold(owner, async () => {
      const used = await usedFiles();
      if ((await list(owner)).filter((f) => !used.has(f.id)).length >= MAX_UNUSED) throw fail('too_many_files');
      const id = `sf_${crypto.randomBytes(16).toString('hex')}`;
      const p = pathsOf(owner, id);
      const file = path.join(p.folder, `${p.hex}.${type.ext}`);
      const info = { ext: type.ext, size: buffer.length, sha256: sha256(buffer), at: new Date().toISOString() };
      await turn(async () => {
        await fsp.mkdir(p.folder, { recursive: true, mode: 0o700 });
        try {
          await fsp.writeFile(file, vault.seal('records', buffer), { mode: 0o600, flag: 'wx' });
          await fsp.writeFile(p.meta, JSON.stringify(info), { mode: 0o600, flag: 'wx' });
        } catch (err) {
          await fsp.rm(file, { force: true }).catch(() => {});
          await fsp.rm(p.meta, { force: true }).catch(() => {});
          throw err;
        }
      });
      return { id, name: `document.${type.ext}`, size: info.size, type: type.ext };
    });
  }

  async function read(owner, id, name = 'document') {
    const info = await meta(owner, id);
    if (!info) return null;
    const raw = await fsp.readFile(info.file).catch(() => null);
    if (!raw || !vault.isSealed(raw)) return null;
    let buffer;
    try {
      buffer = vault.open('records', raw);
    } catch {
      return null;
    }
    if (info.sha256 && sha256(buffer) !== info.sha256) return null;
    return { buffer, mime: MIME[info.ext], name: `${name}.${info.ext}` };
  }

  async function remove(owner, id, usedFiles = async () => new Set()) {
    return hold(owner, async () => {
      const info = await meta(owner, id);
      if (!info || (await usedFiles()).has(id)) return false;
      const p = pathsOf(owner, id);
      await fsp.rm(info.file, { force: true }).catch(() => {});
      await fsp.rm(p.meta, { force: true }).catch(() => {});
      if (!(await fsp.readdir(p.folder).catch(() => [])).length) await fsp.rmdir(p.folder).catch(() => {});
      return true;
    });
  }

  return { save, read, meta, list, owners, remove, hold, ID, MAX_UNUSED };
}

module.exports = { createFileArea, ID, MAX_UNUSED };
