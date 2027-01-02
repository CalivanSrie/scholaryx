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
const ID = /^af_([a-f0-9]{32})$/;
const FILE = /^([a-f0-9]{32})\.(pdf|docx|webp)$/;
const EXTS = ['pdf', 'docx', 'webp'];
const MIME = {
  pdf: 'application/pdf', webp: 'image/webp', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
const SECTION = (id) => (typeof id === 'string' && id.length > 0 && id.length <= 100 ? Buffer.from(id, 'utf8').toString('base64url') : null);

function createFileArea(dir) {
  const root = path.resolve(dir, 'step8', 'assignments');
  const inside = (full) => full.startsWith(root + path.sep);
  const sectionDir = (sectionId) => {
    const s = SECTION(sectionId);
    if (!s) throw new Error('bad section');
    return path.join(root, s);
  };
  const folderOf = (sectionId, owner) => {
    if (!OWNER.test(String(owner))) throw new Error('bad owner');
    return path.join(sectionDir(sectionId), String(owner));
  };
  const pathsOf = (sectionId, owner, id) => {
    const m = ID.exec(String(id));
    if (!m) return null;
    const folder = folderOf(sectionId, owner);
    const meta = path.join(folder, `${m[1]}.json`);
    return inside(meta) ? { folder, hex: m[1], meta } : null;
  };

  async function meta(sectionId, owner, id) {
    let p;
    try {
      p = pathsOf(sectionId, owner, id);
    } catch {
      return null;
    }
    if (!p) return null;
    try {
      const m = await readJson(p.meta);
      if (!EXTS.includes(m.ext)) return null;
      return { id, name: String(m.name || `file.${m.ext}`), size: Number(m.size) || 0, type: m.ext, sha256: String(m.sha256 || ''), at: String(m.at || ''), owner: String(owner) };
    } catch {
      return null;
    }
  }

  async function list(sectionId, owner) {
    let folder;
    try {
      folder = folderOf(sectionId, owner);
    } catch {
      return [];
    }
    const out = [];
    for (const name of await fsp.readdir(folder).catch(() => [])) {
      const m = FILE.exec(name);
      if (!m) continue;
      const info = await meta(sectionId, owner, `af_${m[1]}`);
      if (info) out.push(info);
    }
    return out;
  }

  async function owners(sectionId) {
    let base;
    try {
      base = sectionDir(sectionId);
    } catch {
      return [];
    }
    return (await fsp.readdir(base, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && OWNER.test(d.name)).map((d) => d.name);
  }

  async function sections() {
    const out = [];
    for (const d of await fsp.readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (!d.isDirectory() || !/^[A-Za-z0-9_-]{1,140}$/.test(d.name)) continue;
      const id = Buffer.from(d.name, 'base64url').toString('utf8');
      if (SECTION(id) === d.name) out.push(id);
    }
    return out;
  }

  const hold = (owner, fn) => onePerOwner(path.join(root, String(owner)), fn);

  async function save(sectionId, owner, buffer, rawName, { room = async () => {}, turn = (write) => write() } = {}) {
    const type = await checkUpload(buffer, 'submission');
    return hold(owner, async () => {
      await room();
      const id = `af_${crypto.randomBytes(16).toString('hex')}`;
      const p = pathsOf(sectionId, owner, id);
      const info = { name: cleanName(rawName, type.ext), size: buffer.length, ext: type.ext, sha256: sha256(buffer), at: new Date().toISOString() };
      const sealed = { file: sealData(buffer), meta: sealJson(info) };
      const file = path.join(p.folder, `${p.hex}.${type.ext}`);
      await turn(async () => {
        await fsp.mkdir(p.folder, { recursive: true, mode: 0o700 });
        try {
          await fsp.writeFile(file, sealed.file, { mode: 0o600, flag: 'wx' });
          await fsp.writeFile(p.meta, sealed.meta, { mode: 0o600, flag: 'wx' });
        } catch (err) {
          await fsp.rm(file, { force: true }).catch(() => {});
          await fsp.rm(p.meta, { force: true }).catch(() => {});
          throw err;
        }
      });
      return { id, name: info.name, size: info.size, type: info.ext };
    });
  }

  async function read(sectionId, owner, id) {
    const info = await meta(sectionId, owner, id);
    if (!info) return null;
    const p = pathsOf(sectionId, owner, id);
    const buffer = openData(await fsp.readFile(path.join(p.folder, `${p.hex}.${info.type}`)).catch(() => null));
    if (!buffer || (info.sha256 && sha256(buffer) !== info.sha256)) return null;
    return { buffer, mime: MIME[info.type], name: info.name };
  }

  async function remove(sectionId, owner, id, isUsed = async () => false) {
    const info = await meta(sectionId, owner, id);
    if (!info) return false;
    const p = pathsOf(sectionId, owner, id);
    return hold(owner, async () => {
      if (await isUsed()) return false;
      await fsp.rm(path.join(p.folder, `${p.hex}.${info.type}`), { force: true }).catch(() => {});
      await fsp.rm(p.meta, { force: true }).catch(() => {});
      if (!(await fsp.readdir(p.folder).catch(() => [])).length) await fsp.rmdir(p.folder).catch(() => {});
      return true;
    });
  }

  return { save, read, meta, list, owners, sections, remove, hold, ID };
}

module.exports = { createFileArea, ID };
