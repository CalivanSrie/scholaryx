// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const tls = require('node:tls');

const FILES = { ca: 'SCX_TLS_CA', cert: 'SCX_TLS_CERT', key: 'SCX_TLS_KEY' };
const LISTEN = 'SCX_HTTPS';
const RENEW_MS = 10 * 60 * 1000;
const ADDRESS =/^(tls|tcp):\/\/(?:\[([0-9a-f:.]+)\]|([a-z0-9](?:[a-z0-9._-]{0,251}[a-z0-9])?)):(\d{1,5})$/i;
const LOCAL = /^(?:localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|::1)$/i;

function wrong(text) {
  return Object.assign(new Error(text), { code: 'tls_setting' });
}

function peerAddress(raw) {
  const m = ADDRESS.exec(String(raw || '').trim());
  if (!m) return null;
  const host = m[2] || m[3];
  const port = Number(m[4]);
  if (port < 1 || port > 65535) return null;
  return { secure: m[1].toLowerCase() === 'tls', host, port, local: LOCAL.test(host) };
}

function ownCertificate(env = process.env) {
  const out = {};
  for (const [part, name] of Object.entries(FILES)) {
    const file = String(env[name] || '').trim();
    if (!file) continue;
    if (!path.isAbsolute(file)) throw wrong(`${name}: give the full path of the file`);
    try {
      out[part] = fs.readFileSync(file);
    } catch (err) {
      throw wrong(`${name}: the file cannot be read (${err.code || 'error'})`);
    }
  }
  if (Boolean(out.cert) !== Boolean(out.key)) throw wrong(`${FILES.cert} and ${FILES.key} belong together: set both or none`);
  if (out.ca) out.ca = [...tls.getCACertificates('default'), out.ca.toString('utf8')];
  return out;
}

const databaseTls = (opts = {}, env = process.env) => (opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false, ...ownCertificate(env) } : false);

function connectPeer({ secure, host, port }, onReady, env = process.env) {
  if (!secure) {
    const socket = net.connect({ host, port });
    socket.once('connect', onReady);
    return socket;
  }
  const { ca, ...own } = ownCertificate(env);
  const socket = tls.connect({ host, port, minVersion: 'TLSv1.2', rejectUnauthorized: true, ...(net.isIP(host) ? {} : { servername: host }), ...(ca ? { ca } : {}), ...own });
  socket.once('secureConnect', onReady);
  return socket;
}

function listenTls(env = process.env) {
  const wanted = String(env[LISTEN] || '').trim().toLowerCase();
  if (!wanted || wanted === '0') return null;
  if (wanted !== '1' && wanted !== 'proxy') throw wrong(`${LISTEN} must be 1, proxy or empty`);
  const { ca, ...own } = ownCertificate(env);
  if (!own.cert) throw wrong(`${LISTEN} needs ${FILES.cert} and ${FILES.key}`);
  if (wanted === 'proxy' && !ca) throw wrong(`${LISTEN}=proxy needs ${FILES.ca}: the authority that signed the certificate of your proxy`);
  return { ...own, minVersion: 'TLSv1.2', ...(wanted === 'proxy' ? { ca: ca.at(-1), requestCert: true, rejectUnauthorized: true } : {}) };
}

function stampOf(env) {
  return Object.values(FILES).map((name) => String(env[name] || '').trim()).filter(Boolean).map((file) => {
    const { mtimeMs, size } = fs.statSync(file);
    return `${mtimeMs}:${size}`;
  }).join(' ');
}

function renewListener(server, { env = process.env, log = console, everyMs = RENEW_MS } = {}) {
  let last = stampOf(env);
  const timer = setInterval(() => {
    try {
      const now = stampOf(env);
      if (now === last) return;
      server.setSecureContext(listenTls(env));
      last = now;
      log.log('[tls] the new certificate of this server is in use');
    } catch (err) {
      log.warn(`[tls] the new certificate of this server could not be used, so the one before it stays: ${err.message}`);
    }
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

module.exports = { peerAddress, ownCertificate, databaseTls, connectPeer, listenTls, renewListener, FILES };
