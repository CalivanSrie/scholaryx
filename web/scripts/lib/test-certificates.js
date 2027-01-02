// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');

const DAY = 24 * 60 * 60 * 1000;

function der(tag, ...parts) {
  const body = Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p))));
  const size = [];
  for (let n = body.length; n > 0; n = Math.floor(n / 256)) size.unshift(n % 256);
  return Buffer.concat([Buffer.from([tag]), body.length < 128 ? Buffer.from([body.length]) : Buffer.from([0x80 | size.length, ...size]), body]);
}

function oid(text) {
  const [a, b, ...rest] = text.split('.').map(Number);
  const out = [a * 40 + b];
  for (const n of rest) {
    const part = [n & 0x7f];
    for (let v = n >> 7; v > 0; v >>= 7) part.unshift((v & 0x7f) | 0x80);
    out.push(...part);
  }
  return der(0x06, out);
}

const seq = (...parts) => der(0x30, ...parts);
const nameOf = (text) => seq(der(0x31, seq(oid('2.5.4.3'), der(0x0c, text))));
const timeOf = (ms) => der(0x18, `${new Date(ms).toISOString().slice(0, 19).replace(/[-:T]/g, '')}Z`);
const ECDSA_SHA256 = seq(oid('1.2.840.10045.4.3.2'));
const extension = (id, critical, value) => seq(oid(id), ...(critical ? [der(0x01, [0xff])] : []), der(0x04, value));
const pem = (bytes) => `-----BEGIN CERTIFICATE-----\n${bytes.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;

function makeCertificate(name, issuer = null) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const now = Date.now();
  const serial = Buffer.concat([Buffer.from([0x01]), crypto.randomBytes(15)]);
  const extensions = [
    extension('2.5.29.19', true, issuer ? seq() : seq(der(0x01, [0xff]))),
    extension('2.5.29.17', false, seq(der(0x82, 'localhost'), der(0x87, [127, 0, 0, 1]))),
  ];
  const body = seq(
    der(0xa0, der(0x02, [2])), der(0x02, serial), ECDSA_SHA256, nameOf(issuer ? issuer.name : name), seq(timeOf(now - DAY), timeOf(now + DAY)), nameOf(name),
    publicKey.export({ type: 'spki', format: 'der' }), der(0xa3, seq(...extensions)),
  );
  const signature = crypto.sign('sha256', body, issuer ? issuer.privateKey : privateKey);
  return { name, privateKey, cert: pem(seq(body, ECDSA_SHA256, der(0x03, [0], signature))), key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}

module.exports = { makeCertificate };
