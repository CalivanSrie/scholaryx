'use strict';

/**
 * Passkey (WebAuthn) checks, using only Node's crypto.
 * Supports the key types browsers actually use: ES256 (-7), EdDSA (-8), RS256 (-257).
 * Attestation is "none": we trust the browser's user-verification flag, not the device maker.
 */

const crypto = require('node:crypto');
const net = require('node:net');
const { decodeCbor } = require('./cbor');
const { HttpError } = require('./http');
const { forwardedOf } = require('./security');
const { sameSecret } = require('./same-secret');
const { isStrict } = require('./strict-mode');

const FLAG_UP = 0x01; // user was present
const FLAG_UV = 0x04; // user was verified (fingerprint, face, device PIN)
const FLAG_BS = 0x10; // passkey is synced (backed up)
const FLAG_AT = 0x40; // attested credential data included

const RS256 = -257;
const algorithms = () => (isStrict() ? [-7, -8] : [-7, -8, RS256]);
const TRANSPORTS = new Set(['internal', 'hybrid', 'usb', 'nfc', 'ble', 'smart-card']);

const bad = (code = 'bad_passkey_data', status = 400) => new HttpError(status, code);
const b64url = (buf) => Buffer.from(buf).toString('base64url');
const sha256 = (data) => crypto.hash('sha256', data, 'buffer');

function fromB64url(value, max = 64 * 1024) {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || !/^[A-Za-z0-9_-]+$/.test(value)) throw bad();
  return Buffer.from(value, 'base64url');
}

function parseAuthData(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 37) throw bad();
  const out = {
    raw: buf,
    rpIdHash: buf.subarray(0, 32),
    flags: buf[32],
    signCount: buf.readUInt32BE(33),
  };
  if (out.flags & FLAG_AT) {
    if (buf.length < 55) throw bad();
    const idLength = buf.readUInt16BE(53);
    if (idLength < 16 || idLength > 1023 || buf.length < 55 + idLength) throw bad();
    out.credentialId = buf.subarray(55, 55 + idLength);
    out.cose = decodeCbor(buf, 55 + idLength).value;
  }
  return out;
}

/** COSE public key → { alg, jwk }. Rejects anything we cannot verify. */
function coseToJwk(cose) {
  if (!(cose instanceof Map)) throw bad();
  const kty = cose.get(1);
  const alg = cose.get(3);
  // Key parts must be byte strings; a missing one is bad data (400), not a server error.
  const part = (label) => {
    const v = cose.get(label);
    if (!Buffer.isBuffer(v) || !v.length) throw bad();
    return b64url(v);
  };
  let jwk;
  if (kty === 2 && alg === -7 && cose.get(-1) === 1) {
    jwk = { kty: 'EC', crv: 'P-256', x: part(-2), y: part(-3) };
  } else if (kty === 1 && alg === -8 && cose.get(-1) === 6) {
    jwk = { kty: 'OKP', crv: 'Ed25519', x: part(-2) };
  } else if (kty === 3 && alg === RS256 && algorithms().includes(alg)) {
    jwk = { kty: 'RSA', n: part(-1), e: part(-2) };
  } else {
    throw bad('passkey_type_not_supported');
  }
  let key;
  try {
    key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  } catch {
    throw bad();
  }
  if (jwk.kty === 'RSA' && key.asymmetricKeyDetails.modulusLength < 2048) throw bad('passkey_type_not_supported');
  return { alg, jwk };
}

function verifySignature({ alg, jwk }, data, signature) {
  if (!algorithms().includes(alg)) return false;
  try {
    const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    return crypto.verify(alg === -8 ? null : 'sha256', data, key, signature);
  } catch {
    return false;
  }
}

/** Parses clientDataJSON and checks its type and origin. Returns the parsed object. */
function readClientData(buf, { type, origins }) {
  let data;
  try {
    data = JSON.parse(buf.toString('utf8'));
  } catch {
    throw bad();
  }
  if (!data || data.type !== type || typeof data.challenge !== 'string') throw bad();
  if (!origins.includes(data.origin) || data.crossOrigin === true) throw bad('passkey_wrong_site', 403);
  return data;
}

function assertFlags(authData) {
  if (!(authData.flags & FLAG_UP) || !(authData.flags & FLAG_UV)) throw bad('passkey_not_verified');
}

function assertRpId(authData, rpId) {
  if (!sameSecret(authData.rpIdHash, sha256(rpId))) throw bad('passkey_wrong_site', 403);
}

/**
 * Which site name (rpId) and web addresses (origins) passkeys belong to.
 * Set auth.passkey.rpId and auth.passkey.origins for production; otherwise they come from the request.
 * Browsers refuse passkeys on bare IP addresses, so those are rejected with a clear code.
 */
function siteFor(req, { passkey = {}, server = {}, publicUrl = '', appOrigins = [] }) {
  const hostHeader = forwardedOf(req, 'host', server.trustProxy) || req.headers.host || '';
  const hostname = hostHeader.replace(/:\d+$/, '').replace(/^\[(.*)\]$/, '$1').toLowerCase();
  // Order: explicit passkey site name → the public address set in the back office → the browser's address.
  const publicSite = publicUrl ? new URL(publicUrl) : null;
  const rpId = passkey.rpId || (publicSite && publicSite.hostname) || hostname;
  if (!rpId || net.isIP(rpId)) throw bad('passkey_needs_name');

  const listed = Array.isArray(server.allowedOrigins) ? server.allowedOrigins : [];
  let origins = Array.isArray(passkey.origins) && passkey.origins.length ? passkey.origins : null;
  if (!origins && publicSite) origins = passkey.rpId ? [publicSite.origin, ...listed] : [publicSite.origin];
  if (!origins && hostname !== String(rpId).toLowerCase()) origins = listed;
  if (!origins) {
    const proto = forwardedOf(req, 'proto', server.trustProxy) || (server.secureCookies ? 'https' : 'http');
    origins = [`${proto}://${hostHeader}`, ...listed];
  }
  return { rpId, origins: [...origins, ...appOrigins] };
}

function cleanTransports(list) {
  return Array.isArray(list) ? [...new Set(list.filter((t) => TRANSPORTS.has(t)))] : [];
}

module.exports = {
  algorithms,
  FLAG_BS,
  b64url,
  sha256,
  fromB64url,
  parseAuthData,
  coseToJwk,
  verifySignature,
  readClientData,
  assertFlags,
  assertRpId,
  siteFor,
  cleanTransports,
};
