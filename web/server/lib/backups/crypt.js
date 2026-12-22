'use strict';

const fsp = require('node:fs/promises');
const crypto = require('node:crypto');

const MAGIC = Buffer.from('SCXB', 'latin1');
const VERSION = 1;
const CHUNK = 1024 * 1024;
const PREFIX = 7;
const HEADER = MAGIC.length + 1 + 4 + PREFIX;
const TAG = 16;
const MAX_CHUNKS = 0xffffffff;

function keyFrom(text) {
  const raw = typeof text === 'string' ? text.trim() : '';
  if (!raw) return { state: 'none', key: null };
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(raw)) return { state: 'invalid', key: null };
  const key = Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  return key.length === 32 ? { state: 'ok', key } : { state: 'invalid', key: null };
}

function nonceOf(prefix, index, last) {
  const nonce = Buffer.alloc(12);
  prefix.copy(nonce, 0);
  nonce.writeUInt32BE(index, PREFIX);
  nonce[PREFIX + 4] = last ? 1 : 0;
  return nonce;
}

function headerOf(prefix) {
  const head = Buffer.alloc(HEADER);
  MAGIC.copy(head, 0);
  head[MAGIC.length] = VERSION;
  head.writeUInt32BE(CHUNK, MAGIC.length + 1);
  prefix.copy(head, MAGIC.length + 5);
  return head;
}

async function readFully(fh, length, position) {
  const buf = Buffer.alloc(length);
  let got = 0;
  while (got < length) {
    const { bytesRead } = await fh.read(buf, got, length - got, position + got);
    if (bytesRead === 0) break;
    got += bytesRead;
  }
  return got === length ? buf : buf.subarray(0, got);
}

async function writeAll(fh, buf) {
  let done = 0;
  while (done < buf.length) {
    const { bytesWritten } = await fh.write(buf, done, buf.length - done);
    done += bytesWritten;
  }
}

async function encryptFile(src, dest, key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('backup key must be 32 bytes');
  const prefix = crypto.randomBytes(PREFIX);
  const head = headerOf(prefix);
  const size = (await fsp.stat(src)).size;
  const input = await fsp.open(src, 'r');
  let output = null;
  try {
    output = await fsp.open(dest, 'wx', 0o600);
    await writeAll(output, head);
    let index = 0;
    let offset = 0;
    for (;;) {
      const plain = await readFully(input, Math.min(CHUNK, size - offset), offset);
      offset += plain.length;
      const last = offset >= size || plain.length === 0;
      if (index >= MAX_CHUNKS) throw new Error('backup too large');
      const cipher = crypto.createCipheriv('aes-256-gcm', key, nonceOf(prefix, index, last));
      cipher.setAAD(head);
      const body = Buffer.concat([cipher.update(plain), cipher.final()]);
      const len = Buffer.alloc(4);
      len.writeUInt32BE(body.length);
      await writeAll(output, Buffer.concat([len, body, cipher.getAuthTag()]));
      index += 1;
      if (last) break;
    }
    await output.sync();
  } catch (err) {
    if (output !== null) {
      await output.close();
      output = null;
      await fsp.rm(dest, { force: true });
    }
    throw err;
  } finally {
    await input.close();
    if (output !== null) await output.close();
  }
}

function fail(code) {
  const err = new Error(code);
  err.code = code;
  return err;
}

async function decryptFile(src, dest, key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw fail('decrypt_failed');
  const size = (await fsp.stat(src)).size;
  const input = await fsp.open(src, 'r');
  let output = null;
  try {
    const head = await readFully(input, HEADER, 0);
    if (head.length !== HEADER || !head.subarray(0, MAGIC.length).equals(MAGIC) || head[MAGIC.length] !== VERSION) throw fail('decrypt_failed');
    const chunk = head.readUInt32BE(MAGIC.length + 1);
    if (chunk < 1 || chunk > 16 * 1024 * 1024) throw fail('decrypt_failed');
    const prefix = head.subarray(MAGIC.length + 5, HEADER);
    output = await fsp.open(dest, 'wx', 0o600);
    let offset = HEADER;
    let index = 0;
    let ended = false;
    while (offset < size) {
      if (ended) throw fail('decrypt_failed');
      const lenBuf = await readFully(input, 4, offset);
      if (lenBuf.length !== 4) throw fail('decrypt_failed');
      const len = lenBuf.readUInt32BE(0);
      if (len > chunk || offset + 4 + len + TAG > size) throw fail('decrypt_failed');
      const body = await readFully(input, len, offset + 4);
      const tag = await readFully(input, TAG, offset + 4 + len);
      offset += 4 + len + TAG;
      const last = offset >= size;
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonceOf(prefix, index, last));
      decipher.setAAD(head);
      decipher.setAuthTag(tag);
      let plain;
      try {
        plain = Buffer.concat([decipher.update(body), decipher.final()]);
      } catch {
        throw fail('decrypt_failed');
      }
      await writeAll(output, plain);
      index += 1;
      ended = last;
    }
    if (!ended) throw fail('decrypt_failed');
    await output.sync();
  } catch (err) {
    if (output !== null) {
      await output.close();
      output = null;
      await fsp.rm(dest, { force: true });
    }
    throw err.code === 'decrypt_failed' ? err : fail('decrypt_failed');
  } finally {
    await input.close();
    if (output !== null) await output.close();
  }
}

module.exports = { keyFrom, encryptFile, decryptFile, CHUNK, HEADER, MAGIC, VERSION };
