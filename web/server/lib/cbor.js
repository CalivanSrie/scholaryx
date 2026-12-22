'use strict';

/**
 * Minimal CBOR decoder for the parts of WebAuthn we read (attestation object, COSE keys).
 * Definite lengths only; maps come back as Map so integer keys (COSE) are kept.
 * Any malformed or unexpected input throws HttpError 400.
 */

const { HttpError } = require('./http');

const MAX_DEPTH = 16;
const fail = () => {
  throw new HttpError(400, 'bad_passkey_data');
};

function decodeCbor(buf, start = 0) {
  let pos = start;

  const need = (n) => {
    if (pos + n > buf.length) fail();
  };

  function readLength(info) {
    if (info < 24) return info;
    if (info === 24) { need(1); return buf[pos++]; }
    if (info === 25) { need(2); const v = buf.readUInt16BE(pos); pos += 2; return v; }
    if (info === 26) { need(4); const v = buf.readUInt32BE(pos); pos += 4; return v; }
    if (info === 27) {
      need(8);
      const v = buf.readBigUInt64BE(pos);
      pos += 8;
      if (v > BigInt(Number.MAX_SAFE_INTEGER)) fail();
      return Number(v);
    }
    return fail();
  }

  function item(depth) {
    if (depth > MAX_DEPTH) fail();
    need(1);
    const byte = buf[pos++];
    const major = byte >> 5;
    const info = byte & 0x1f;

    if (major === 7) {
      if (info === 20) return false;
      if (info === 21) return true;
      if (info === 22) return null;
      return fail();
    }

    const len = readLength(info);
    switch (major) {
      case 0: return len;
      case 1: return -1 - len;
      case 2: { need(len); const v = Buffer.from(buf.subarray(pos, pos + len)); pos += len; return v; }
      case 3: { need(len); const v = buf.toString('utf8', pos, pos + len); pos += len; return v; }
      case 4: {
        if (len > buf.length - pos) fail();
        const arr = [];
        for (let i = 0; i < len; i++) arr.push(item(depth + 1));
        return arr;
      }
      case 5: {
        if (len > buf.length - pos) fail();
        const map = new Map();
        for (let i = 0; i < len; i++) {
          const key = item(depth + 1);
          map.set(key, item(depth + 1));
        }
        return map;
      }
      default:
        return fail();
    }
  }

  const value = item(0);
  return { value, end: pos };
}

module.exports = { decodeCbor };
