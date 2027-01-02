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
const ID = /^fs_([a-f0-9]{32})$/;
const EXTS = ['pdf', 'webp'];
const MIME = { pdf: 'application/pdf', webp: 'image/webp' };
const MAX_UNUSED = 10;

function createSlipArea(dir) {
  const root = path.resolve(dir);
  const base = path.join(root, 'step9', 'fees');
  const folderOf = (owner) => {
    if (!OWNER.test(String(owner))) throw new Error('bad owner');
    return path.join(base, owner);
  };
  const fileOf = (owner, id, ext) => {
    const m = ID.exec(String(id));
    if (!m || !EXTS.includes(ext)) return null;
    const full = path.join(folderOf(owner), `${m[1]}.${ext}`);
    return full.startsWith(root + path.sep) ? full : null;
  };

  async function list(owner) {
    const out = [];
    for (const file of await fsp.readdir(folderOf(owner)).catch(() => [])) {
      const m = /^([a-f0-9]{32})\.(pdf|webp)$/.exec(file);
      if (!m) continue;
      const st = await fsp.stat(path.join(folderOf(owner), file)).catch(() => null);
      if (st) out.push({ id: `fs_${m[1]}`, ext: m[2], at: st.mtimeMs });
    }
    return out;
  }

  async function owners() {
    return (await fsp.readdir(base).catch(() => [])).filter((n) => OWNER.test(n));
  }

  const hold = (owner, fn) => onePerOwner(folderOf(owner), fn);

  async function save(owner, buffer, usedSlips = async () => new Set(), { turn = (write) => write() } = {}) {
    const type = await checkUpload(buffer, 'student');
    if (!vault.hasKey('records')) throw Object.assign(new Error('records_key_missing'), { code: 'records_key_missing' });
    return hold(owner, async () => {
      const used = await usedSlips();
      if ((await list(owner)).filter((f) => !used.has(f.id)).length >= MAX_UNUSED) throw Object.assign(new Error('too_many_files'), { code: 'too_many_files' });
      const id = `fs_${crypto.randomBytes(16).toString('hex')}`;
      await turn(async () => {
        await fsp.mkdir(folderOf(owner), { recursive: true, mode: 0o700 });
        await fsp.writeFile(fileOf(owner, id, type.ext), vault.seal('records', buffer), { mode: 0o600, flag: 'wx' });
      });
      return { id, ext: type.ext, size: buffer.length, sha256: sha256(buffer) };
    });
  }

  function find(owner, id) {
    for (const ext of EXTS) {
      const full = fileOf(owner, id, ext);
      if (full && fs.existsSync(full)) return { id, ext };
    }
    return null;
  }

  async function read(owner, id) {
    const got = await readFirst(EXTS.map((ext) => [ext, fileOf(owner, id, ext)]));
    if (!got || !vault.isSealed(got.raw)) return null;
    try {
      return { buffer: vault.open('records', got.raw), mime: MIME[got.ext], name: `slip.${got.ext}` };
    } catch {
      return null;
    }
  }

  async function remove(owner, id, isUsed = async () => false) {
    return hold(owner, async () => {
      const ref = find(owner, id);
      if (!ref || (await isUsed())) return false;
      await fsp.unlink(fileOf(owner, ref.id, ref.ext)).catch(() => {});
      return true;
    });
  }

  return { save, find, read, list, owners, remove, hold, ID };
}

module.exports = { createSlipArea, ID };
