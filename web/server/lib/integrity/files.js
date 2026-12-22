'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const vault = require('../vault');
const { HttpError } = require('../http');
const { inspect, sha256 } = require('../uploads');

const OWNER = /^[A-Za-z0-9-]{3,32}$/;
const ID = /^f_([a-f0-9]{32})$/;
const EXTS = ['pdf', 'webp'];
const MIME = { pdf: 'application/pdf', webp: 'image/webp' };
const AREA = /^[a-z][a-z-]{2,30}$/;

function createFileStore(dir, area, { sealed = true, purpose = 'student' } = {}) {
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

  async function save(owner, buffer) {
    const type = inspect(buffer, purpose);
    if (sealed && !vault.hasKey('records')) throw new HttpError(503, 'records_key_missing');
    const id = `f_${crypto.randomBytes(16).toString('hex')}`;
    await fsp.mkdir(folderOf(owner), { recursive: true, mode: 0o700 });
    await fsp.writeFile(fileOf(owner, id, type.ext), sealed ? vault.seal('records', buffer) : buffer, { mode: 0o600, flag: 'wx' });
    return { id, ext: type.ext, size: buffer.length, sha256: sha256(buffer) };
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
    const ref = find(owner, id);
    const full = ref ? fileOf(owner, ref.id, ref.ext) : null;
    const raw = full ? await fsp.readFile(full).catch(() => null) : null;
    if (!raw) return null;
    if (!sealed) return { buffer: raw, mime: MIME[ref.ext], name: `${area}.${ref.ext}` };
    if (!vault.isSealed(raw)) return null;
    try {
      return { buffer: vault.open('records', raw), mime: MIME[ref.ext], name: `${area}.${ref.ext}` };
    } catch {
      return null;
    }
  }

  return { save, find, read, ID };
}

module.exports = { createFileStore, ID };
