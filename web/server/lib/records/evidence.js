'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const vault = require('../vault');
const { sha256 } = require('../uploads');
const { checkUpload } = require('../file-checks/pool');

const OWNER = /^[A-Za-z0-9-]{3,32}$/;
const ID = /^ev_([a-f0-9]{32})$/;
const EXTS = new Set(['pdf', 'webp']);
const AREA = 'record-evidence';
const MIME = { pdf: 'application/pdf', webp: 'image/webp' };

function createEvidenceStore(dir) {
  const root = path.resolve(dir);
  const folderOf = (owner) => {
    if (!OWNER.test(String(owner))) throw new Error('bad owner');
    return path.join(root, owner, AREA);
  };
  const fileOf = (owner, id, ext) => {
    const m = ID.exec(String(id));
    if (!m || !EXTS.has(ext)) return null;
    const full = path.join(folderOf(owner), `${m[1]}.${ext}`);
    return full.startsWith(root + path.sep) ? full : null;
  };

  async function save(owner, buffer, { room = async () => {}, alone = (fn) => fn(), turn = (write) => write() } = {}) {
    const type = await checkUpload(buffer, 'student');
    return alone(async () => {
      await room();
      if (!vault.hasKey('records')) {
        const err = new Error('records_key_missing');
        err.code = 'records_key_missing';
        throw err;
      }
      const id = `ev_${crypto.randomBytes(16).toString('hex')}`;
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

  async function read(owner, ref) {
    const full = ref ? fileOf(owner, ref.id, ref.ext) : null;
    const raw = full ? await fsp.readFile(full).catch(() => null) : null;
    if (!raw || !vault.isSealed(raw)) return null;
    try {
      const buf = vault.open('records', raw);
      return ref.sha256 && sha256(buf) !== ref.sha256 ? null : buf;
    } catch {
      return null;
    }
  }

  async function list(owner) {
    const out = [];
    for (const file of await fsp.readdir(folderOf(owner)).catch(() => [])) {
      const m = /^([a-f0-9]{32})\.(pdf|webp)$/.exec(file);
      const stat = m ? await fsp.stat(path.join(folderOf(owner), file)).catch(() => null) : null;
      if (stat) out.push({ id: `ev_${m[1]}`, ext: m[2], savedAt: stat.mtimeMs, size: stat.size });
    }
    return out;
  }

  async function remove(owner, ref) {
    const full = ref ? fileOf(owner, ref.id, ref.ext) : null;
    if (full) await fsp.rm(full, { force: true });
  }

  return { save, find, read, remove, list, mimeOf: (ext) => MIME[ext] || 'application/octet-stream', ID };
}

module.exports = { createEvidenceStore };
