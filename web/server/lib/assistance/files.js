'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const vault = require('../vault');
const { sha256 } = require('../uploads');
const { checkUpload } = require('../file-checks/pool');
const { readFirst } = require('../open-once');

const OWNER = /^[A-Za-z0-9_-]{3,80}$/;
const ID = /^ef_([a-f0-9]{32})$/;
const EXTS = ['pdf', 'webp'];
const MIME = { pdf: 'application/pdf', webp: 'image/webp' };
const MAX_UNUSED = 10;

function createFileArea(dir, area) {
  const root = path.resolve(dir);
  const folderOf = (owner) => {
    if (!OWNER.test(String(owner))) throw new Error('bad owner');
    return path.join(root, 'step7', area, owner);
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
      if (m) out.push({ id: `ef_${m[1]}`, ext: m[2] });
    }
    return out;
  }

  async function save(owner, buffer, { turn = (write) => write() } = {}) {
    const type = await checkUpload(buffer, 'student');
    if (!vault.hasKey('records')) {
      const err = new Error('records_key_missing');
      err.code = 'records_key_missing';
      throw err;
    }
    return turn(async () => {
      if ((await list(owner)).length >= MAX_UNUSED * 5) {
        const err = new Error('too_many_files');
        err.code = 'too_many_files';
        throw err;
      }
      const id = `ef_${crypto.randomBytes(16).toString('hex')}`;
      await fsp.mkdir(folderOf(owner), { recursive: true, mode: 0o700 });
      await fsp.writeFile(fileOf(owner, id, type.ext), vault.seal('records', buffer), { mode: 0o600, flag: 'wx' });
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
      return { buffer: vault.open('records', got.raw), mime: MIME[got.ext], name: `evidence.${got.ext}` };
    } catch {
      return null;
    }
  }

  return { save, find, read, list, ID };
}

module.exports = { createFileArea, ID };
