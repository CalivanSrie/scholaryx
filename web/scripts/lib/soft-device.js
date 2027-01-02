// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');

function cbor(v) {
  const head = (major, n) => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 256) return Buffer.from([(major << 5) | 24, n]);
    const b = Buffer.alloc(3);
    b[0] = (major << 5) | 25;
    b.writeUInt16BE(n, 1);
    return b;
  };
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === 'string') { const b = Buffer.from(v); return Buffer.concat([head(3, b.length), b]); }
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  throw new Error('cbor: unsupported value');
}

function softDevice(rpId, origin) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const credId = crypto.randomBytes(32);
  const sha = (d) => crypto.createHash('sha256').update(d).digest();
  const b64 = (b) => Buffer.from(b).toString('base64url');
  let counter = 0;
  const clientData = (type, challenge, o = origin) => Buffer.from(JSON.stringify({ type, challenge, origin: o, crossOrigin: false }));
  return {
    id: b64(credId),
    register(challenge, { flags = 0x45, o } = {}) {
      const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]));
      const idLen = Buffer.alloc(2);
      idLen.writeUInt16BE(credId.length);
      const authData = Buffer.concat([sha(rpId), Buffer.from([flags]), Buffer.alloc(4), Buffer.alloc(16), idLen, credId, cose]);
      return {
        id: b64(credId),
        clientDataJSON: b64(clientData('webauthn.create', challenge, o)),
        attestationObject: b64(cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]))),
        transports: ['internal'],
        label: 'Test device',
      };
    },
    signIn(challenge, { flags = 0x05, keepCounter = false, tamper = false } = {}) {
      if (!keepCounter) counter += 1;
      const count = Buffer.alloc(4);
      count.writeUInt32BE(counter);
      const authData = Buffer.concat([sha(rpId), Buffer.from([flags]), count]);
      const cd = clientData('webauthn.get', challenge);
      let signature = crypto.sign('sha256', Buffer.concat([authData, sha(cd)]), privateKey);
      if (tamper) signature = Buffer.from(signature.map((x, i) => (i === 10 ? x ^ 1 : x)));
      return { id: b64(credId), clientDataJSON: b64(cd), authenticatorData: b64(authData), signature: b64(signature), userHandle: null };
    },
  };
}

module.exports = { softDevice };
