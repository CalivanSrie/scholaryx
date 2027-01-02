'use strict';

const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { cleanName, sha256 } = require('../uploads');
const { checkUpload } = require('../file-checks/pool');
const { sealData, sealJson, openData, readJson } = require('../sealed-files');
const { createKeyedLock } = require('../keyed-lock');

const onePerOwner = createKeyedLock();
const OWNER = /^[A-Za-z0-9_-]{3,80}$/;
const ID = /^ip_([a-f0-9]{32})$/;
const FILE = /^([a-f0-9]{32})\.webp$/;

function createFileArea(dir) {
  const root = path.resolve(dir, 'step9', 'issues');
  const inside = (full) => full.startsWith(root + path.sep);
  const folderOf = (owner) => {
    if (!OWNER.test(String(owner))) throw new Error('bad owner');
    return path.join(root, String(owner));
  };
  const pathsOf = (owner, id) => {
    const m = ID.exec(String(id));
    if (!m) return null;
    const folder = folderOf(owner);
    const meta = path.join(folder, `${m[1]}.json`);
    return inside(meta) ? { folder, hex: m[1], meta, file: path.join(folder, `${m[1]}.webp`) } : null;
  };

  async function meta(owner, id) {
    let p;
    try {
      p = pathsOf(owner, id);
    } catch {
      return null;
    }
    if (!p) return null;
    try {
      const m = await readJson(p.meta);
      return { id, name: String(m.name || 'photo.webp'), size: Number(m.size) || 0, type: 'webp', sha256: String(m.sha256 || ''), at: String(m.at || ''), owner: String(owner) };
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
      const info = await meta(owner, `ip_${m[1]}`);
      if (info) out.push(info);
    }
    return out;
  }

  async function owners() {
    return (await fsp.readdir(root, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && OWNER.test(d.name)).map((d) => d.name);
  }

  const hold = (owner, fn) => onePerOwner(folderOf(owner), fn);

  async function save(owner, buffer, rawName, { room = async () => {}, turn = (write) => write() } = {}) {
    const type = await checkUpload(buffer, 'issuePhoto');
    return hold(owner, async () => {
      await room();
      const id = `ip_${crypto.randomBytes(16).toString('hex')}`;
      const p = pathsOf(owner, id);
      const info = { name: cleanName(rawName, type.ext), size: buffer.length, sha256: sha256(buffer), at: new Date().toISOString() };
      const sealed = { file: sealData(buffer), meta: sealJson(info) };
      await turn(async () => {
        await fsp.mkdir(p.folder, { recursive: true, mode: 0o700 });
        try {
          await fsp.writeFile(p.file, sealed.file, { mode: 0o600, flag: 'wx' });
          await fsp.writeFile(p.meta, sealed.meta, { mode: 0o600, flag: 'wx' });
        } catch (err) {
          await fsp.rm(p.file, { force: true }).catch(() => {});
          await fsp.rm(p.meta, { force: true }).catch(() => {});
          throw err;
        }
      });
      return { id, name: info.name, size: info.size, type: 'webp' };
    });
  }

  async function read(owner, id) {
    const info = await meta(owner, id);
    if (!info) return null;
    const p = pathsOf(owner, id);
    const buffer = openData(await fsp.readFile(p.file).catch(() => null));
    if (!buffer || (info.sha256 && sha256(buffer) !== info.sha256)) return null;
    return { buffer, mime: 'image/webp', name: info.name };
  }

  async function remove(owner, id, isUsed = async () => false) {
    const info = await meta(owner, id);
    if (!info) return false;
    const p = pathsOf(owner, id);
    return hold(owner, async () => {
      if (await isUsed()) return false;
      await fsp.rm(p.file, { force: true }).catch(() => {});
      await fsp.rm(p.meta, { force: true }).catch(() => {});
      if (!(await fsp.readdir(p.folder).catch(() => [])).length) await fsp.rmdir(p.folder).catch(() => {});
      return true;
    });
  }

  return { save, read, meta, list, owners, remove, hold, ID };
}

module.exports = { createFileArea, ID };
