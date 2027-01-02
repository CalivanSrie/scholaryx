'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const vault = require('../vault');
const { HttpError } = require('../http');
const { sha256 } = require('../uploads');
const { checkUpload } = require('../file-checks/pool');

const OWNER = /^[A-Za-z0-9-]{3,32}$/;
const ID = /^f_([a-f0-9]{32})$/;
const EXTS = ['pdf', 'webp'];
const MIME = { pdf: 'application/pdf', webp: 'image/webp' };
const AREA = /^[a-z][a-z-]{2,30}$/;
const ASIDE = '.unused';
const SAVED = /^([a-f0-9]{32})\.(pdf|webp)(\.unused)?$/;

function createFileStore(dir, area, { olderPlain = false, purpose = 'student' } = {}) {
  if (!AREA.test(area)) throw new Error('bad area');
  const root = path.resolve(dir);
  const folderOf = (owner) => {
    if (!OWNER.test(String(owner))) throw new HttpError(404, 'not_found');
    return path.join(root, String(owner), area);
  };
  const fileOf = (owner, id, ext) => {
    const m = ID.exec(String(id));
    if (!m || !EXTS.includes(ext)) return null;
    const full = path.join(folderOf(owner), `${m[1]}.${ext}`);
    return full.startsWith(root + path.sep) ? full : null;
  };

  async function save(owner, buffer, { turn = (write) => write() } = {}) {
    const type = await checkUpload(buffer, purpose);
    if (!vault.hasKey('records')) throw new HttpError(503, 'records_key_missing');
    const id = `f_${crypto.randomBytes(16).toString('hex')}`;
    await turn(async () => {
      await fsp.mkdir(folderOf(owner), { recursive: true, mode: 0o700 });
      await fsp.writeFile(fileOf(owner, id, type.ext), vault.seal('records', buffer), { mode: 0o600, flag: 'wx' });
    });
    return { id, ext: type.ext, size: buffer.length, sha256: sha256(buffer) };
  }

  async function owners() {
    const out = [];
    for (const d of await fsp.readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (!d.isDirectory() || !OWNER.test(d.name)) continue;
      if (await fsp.stat(path.join(root, d.name, area)).then((s) => s.isDirectory(), () => false)) out.push(d.name);
    }
    return out;
  }

  async function list(owner, { restore = false } = {}) {
    const folder = folderOf(owner);
    const out = [];
    for (const name of await fsp.readdir(folder).catch(() => [])) {
      const m = SAVED.exec(name);
      if (!m || (m[3] && !restore)) continue;
      const full = path.join(folder, `${m[1]}.${m[2]}`);
      if (m[3]) await fsp.rename(path.join(folder, name), full).catch(() => {});
      const stat = await fsp.stat(full).catch(() => null);
      if (stat) out.push({ id: `f_${m[1]}`, ext: m[2], at: stat.mtimeMs, size: stat.size });
    }
    return out;
  }

  async function keep(owner, id) {
    const ref = find(owner, id);
    if (!ref) return false;
    const now = new Date();
    return fsp.utimes(fileOf(owner, ref.id, ref.ext), now, now).then(() => true, () => Boolean(find(owner, id)));
  }

  async function setAside(owner, ref, { before }) {
    const full = fileOf(owner, ref.id, ref.ext);
    if (!full) return null;
    const aside = `${full}${ASIDE}`;
    if (!(await fsp.rename(full, aside).then(() => true, () => false))) return null;
    const back = () => fsp.rename(aside, full);
    const at = await fsp.stat(aside).then((s) => s.mtimeMs, () => Infinity);
    if (at < before) return { back, remove: () => fsp.rm(aside, { force: true }) };
    await back();
    return null;
  }

  function find(owner, id) {
    if (!OWNER.test(String(owner))) return null;
    for (const ext of EXTS) {
      const full = fileOf(owner, id, ext);
      if (full && fs.existsSync(full)) return { id, ext };
    }
    return null;
  }

  async function read(owner, id) {
    if (!OWNER.test(String(owner))) return null;
    for (const ext of EXTS) {
      const full = fileOf(owner, id, ext);
      const raw = full ? await fsp.readFile(full).catch(() => fsp.readFile(`${full}${ASIDE}`)).catch(() => null) : null;
      if (!raw) continue;
      if (!vault.isSealed(raw) && !olderPlain) return null;
      try {
        return { buffer: vault.open('records', raw), mime: MIME[ext], name: `${area}.${ext}` };
      } catch {
        return null;
      }
    }
    return null;
  }

  return { save, find, read, keep, owners, list, setAside, ID };
}

module.exports = { createFileStore, ID };
