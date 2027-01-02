'use strict';

const fsp = require('node:fs/promises');
const crypto = require('node:crypto');
const suites = require('../crypto-suites');

const MAGIC = Buffer.from('SCXB', 'latin1');
const VERSION = 2;
const CHUNK = 1024 * 1024;
const MOST_CHUNK = 16 * 1024 * 1024;
const TAG = 16;
const MAX_CHUNKS = 0xffffffff;
const SALT = 32;
const AT_VERSION = MAGIC.length;
const AT_CIPHER = AT_VERSION + 1;
const AT_CHUNK = AT_CIPHER + 1;
const AT_SALT = AT_CHUNK + 4;
const HEADER = AT_SALT + SALT;
const V1 = { prefix: 7, chunkAt: AT_VERSION + 1, prefixAt: AT_VERSION + 5, header: AT_VERSION + 12 };
const NO_PREFIX = Buffer.alloc(V1.prefix);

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
  nonce.writeUInt32BE(index, V1.prefix);
  nonce[V1.prefix + 4] = last ? 1 : 0;
  return nonce;
}

const fileKey = (key, cipher, salt) => suites.hkdf(key, salt, `scholaryx backup v2 ${cipher.name}`);

function headerOf(cipher, salt) {
  const head = Buffer.alloc(HEADER);
  MAGIC.copy(head, 0);
  head[AT_VERSION] = VERSION;
  head[AT_CIPHER] = cipher.id;
  head.writeUInt32BE(CHUNK, AT_CHUNK);
  salt.copy(head, AT_SALT);
  return head;
}

function readHeader(start, key) {
  if (start.length <= AT_VERSION || !start.subarray(0, MAGIC.length).equals(MAGIC)) return null;
  if (start[AT_VERSION] === 1 && start.length >= V1.header) {
    const head = start.subarray(0, V1.header);
    return { head, cipher: suites.cipherById(1), key, prefix: head.subarray(V1.prefixAt), chunk: head.readUInt32BE(V1.chunkAt) };
  }
  if (start[AT_VERSION] !== VERSION || start.length < HEADER) return null;
  const head = start.subarray(0, HEADER);
  const cipher = suites.cipherById(head[AT_CIPHER]);
  if (!cipher) return null;
  return { head, cipher, key: fileKey(key, cipher, head.subarray(AT_SALT)), prefix: NO_PREFIX, chunk: head.readUInt32BE(AT_CHUNK) };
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
  const cipher = suites.chosen('cipher');
  const salt = crypto.randomBytes(SALT);
  const head = headerOf(cipher, salt);
  const own = fileKey(key, cipher, salt);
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
      const { body, tag } = suites.encrypt(cipher, own, nonceOf(NO_PREFIX, index, last), plain, head);
      const len = Buffer.alloc(4);
      len.writeUInt32BE(body.length);
      await writeAll(output, Buffer.concat([len, body, tag]));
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
    const file = readHeader(await readFully(input, HEADER, 0), key);
    if (!file || file.chunk < 1 || file.chunk > MOST_CHUNK) throw fail('decrypt_failed');
    output = await fsp.open(dest, 'wx', 0o600);
    let offset = file.head.length;
    let index = 0;
    let ended = false;
    while (offset < size) {
      if (ended) throw fail('decrypt_failed');
      const lenBuf = await readFully(input, 4, offset);
      if (lenBuf.length !== 4) throw fail('decrypt_failed');
      const len = lenBuf.readUInt32BE(0);
      if (len > file.chunk || offset + 4 + len + TAG > size) throw fail('decrypt_failed');
      const body = await readFully(input, len, offset + 4);
      const tag = await readFully(input, TAG, offset + 4 + len);
      offset += 4 + len + TAG;
      const last = offset >= size;
      let plain;
      try {
        plain = suites.decrypt(file.cipher, file.key, nonceOf(file.prefix, index, last), body, tag, file.head);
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
