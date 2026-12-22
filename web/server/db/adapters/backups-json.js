'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const KEY = /^[A-Za-z][A-Za-z0-9_]{0,59}$/;
const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function collectionsOf(data) {
  const tables = {};
  if (!isPlain(data)) return tables;
  for (const [k, v] of Object.entries(data)) {
    if (!KEY.test(k)) continue;
    if (Array.isArray(v)) tables[k] = v.length;
    else if (isPlain(v)) for (const [sub, w] of Object.entries(v)) if (KEY.test(sub) && Array.isArray(w)) tables[`${k}.${sub}`] = w.length;
  }
  return tables;
}

module.exports = function backupsJson({ data }) {
  return {
    async snapshotTo(file) {
      const target = path.resolve(String(file || ''));
      const text = JSON.stringify(data);
      const tables = collectionsOf(data);
      const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${crypto.randomBytes(6).toString('hex')}.tmp`);
      const fh = await fsp.open(tmp, 'wx', 0o600);
      try {
        await fh.writeFile(text, 'utf8');
        await fh.sync();
      } catch (err) {
        await fh.close();
        await fsp.rm(tmp, { force: true });
        throw err;
      }
      await fh.close();
      try {
        await fsp.chmod(tmp, 0o600);
        await fsp.link(tmp, target);
      } finally {
        await fsp.rm(tmp, { force: true });
      }
      if (fs.statSync(target).mode & 0o077) await fsp.chmod(target, 0o600);
      return { bytes: Buffer.byteLength(text), tables };
    },
  };
};

module.exports.collectionsOf = collectionsOf;
