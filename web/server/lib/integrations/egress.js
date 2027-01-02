'use strict';

const net = require('node:net');
const dns = require('node:dns');
const https = require('node:https');
const crypto = require('node:crypto');
const { isStrict } = require('../strict-mode');

const HOST = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/;
const PATH = /^\/(?:[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*\/?)?$/;
const URL_MAX = 300;
const TIMEOUT_MS = 10000;
const BODY_MAX = 1024;
const MAX_HOSTS = 50;

function parseHosts(raw) {
  const out = [];
  for (const part of String(raw || '').split(',')) {
    const [name, ...rest] = part.trim().split('/');
    const host = name.toLowerCase().replace(/\.$/, '');
    const entry = rest.length ? `${host}/${rest.join('/')}` : host;
    if (!host || net.isIP(host) || !HOST.test(host) || /^[0-9.]+$/.test(host) || out.includes(entry)) continue;
    if (rest.length ? !PATH.test(entry.slice(host.length)) : isStrict()) continue;
    out.push(entry);
    if (out.length >= MAX_HOSTS) break;
  }
  return out;
}

function covers(entry, host, pathname) {
  const at = entry.indexOf('/');
  if (at < 0) return entry === host;
  const under = entry.slice(at);
  if (entry.slice(0, at) !== host || /%2f|%5c|%2e/i.test(pathname)) return false;
  return pathname === under || pathname.startsWith(under.endsWith('/') ? under : `${under}/`);
}

function checkUrl(text, hosts) {
  if (typeof text !== 'string' || !text || text.length > URL_MAX || /[\s\u0000-\u001f\u007f]/.test(text)) return { error: 'invalid' };
  let u;
  try {
    u = new URL(text);
  } catch {
    return { error: 'invalid' };
  }
  if (u.protocol !== 'https:') return { error: 'https_only' };
  if (u.username || u.password) return { error: 'no_credentials' };
  if (u.hash || text.includes('#')) return { error: 'no_fragment' };
  if (u.port && u.port !== '443') return { error: 'port_443_only' };
  const host = u.hostname.toLowerCase();
  if (!hosts.some((entry) => covers(entry, host, u.pathname))) return { error: 'host_not_listed' };
  return { url: `https://${host}${u.pathname}${u.search}`, host, path: `${u.pathname}${u.search}` || '/' };
}

const V4_BLOCKED = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.31.196.0', 24], ['192.52.193.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['192.175.48.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
].map(([a, n]) => [v4Number(a), n]);

function v4Number(text) {
  const parts = String(text).split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || Number(p) > 255) return null;
    n = n * 256 + Number(p);
  }
  return n;
}

function v4Public(text) {
  const n = v4Number(text);
  if (n === null) return false;
  return !V4_BLOCKED.some(([base, bits]) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(base / 2 ** (32 - bits)));
}

function v6Groups(text) {
  let s = String(text).toLowerCase();
  if (s.includes('%')) return null;
  let tail = [];
  const dotted = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (dotted) {
    const n = v4Number(dotted[1]);
    if (n === null) return null;
    tail = [Math.floor(n / 65536), n % 65536];
    s = s.slice(0, -dotted[1].length);
    if (s.endsWith(':') && !s.endsWith('::')) s = s.slice(0, -1);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const read = (h) => (h ? h.split(':') : []).map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  const head = read(halves[0]);
  const back = halves.length === 2 ? read(halves[1]) : [];
  if ([...head, ...back].some(Number.isNaN)) return null;
  const known = head.length + back.length + tail.length;
  if (halves.length === 2 ? known > 7 : known !== 8) return null;
  return [...head, ...Array(8 - known).fill(0), ...back, ...tail];
}

const V6_BLOCKED = [
  ['::', 96], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23], ['2001:db8::', 32], ['2002::', 16],
  ['3fff::', 20], ['5f00::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
].map(([a, n]) => [v6Big(v6Groups(a)), n]);

function v6Big(groups) {
  return groups.reduce((acc, g) => (acc << 16n) + BigInt(g), 0n);
}

function v6Public(text) {
  const g = v6Groups(text);
  if (!g) return false;
  const n = v6Big(g);
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return false;
  if (n >> 125n !== 1n) return false;
  return !V6_BLOCKED.some(([base, bits]) => n >> BigInt(128 - bits) === base >> BigInt(128 - bits));
}

function isPublicAddress(address) {
  const kind = net.isIP(String(address || ''));
  if (kind === 4) return v4Public(address);
  if (kind === 6) return v6Public(address);
  return false;
}

async function systemResolve(host) {
  return dns.promises.lookup(host, { all: true, verbatim: true });
}

async function resolvePublic(host, resolve = systemResolve) {
  let list;
  try {
    list = await resolve(host);
  } catch {
    return { error: 'dns_failed' };
  }
  const found = (Array.isArray(list) ? list : []).filter((a) => a && typeof a.address === 'string' && net.isIP(a.address));
  if (!found.length) return { error: 'dns_failed' };
  if (found.some((a) => !isPublicAddress(a.address))) return { error: 'address_not_public' };
  const first = found[0];
  return { address: first.address, family: net.isIP(first.address) };
}

function sign(secret, body, unixSeconds) {
  const v1 = crypto.createHmac('sha256', String(secret)).update(`${unixSeconds}.${body}`).digest('hex');
  return `t=${unixSeconds},v1=${v1}`;
}

function verify(secret, body, header, { now = Date.now(), toleranceSeconds = 300 } = {}) {
  const m = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(String(header || ''));
  if (!m) return false;
  if (Math.abs(Math.floor(now / 1000) - Number(m[1])) > toleranceSeconds) return false;
  const want = Buffer.from(sign(secret, body, m[1]).split('v1=')[1], 'hex');
  const got = Buffer.from(m[2], 'hex');
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

function httpsConnect({ host, path, address, family, headers, body, timeoutMs }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (out) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(out);
    };
    const lookup = (name, opts, cb) => {
      const callback = typeof opts === 'function' ? opts : cb;
      const all = typeof opts === 'object' && opts && opts.all;
      if (all) callback(null, [{ address, family }]);
      else callback(null, address, family);
    };
    const req = https.request({
      hostname: host, servername: host, port: 443, path, method: 'POST', headers: { ...headers, Host: host, 'Content-Length': Buffer.byteLength(body) },
      lookup, agent: false, autoSelectFamily: false, maxHeaderSize: 16384,
    }, (res) => {
      let read = 0;
      res.on('data', (chunk) => {
        read += chunk.length;
        if (read > BODY_MAX) res.destroy();
      });
      res.on('error', () => {});
      res.on('close', () => finish({ status: res.statusCode || 0 }));
      res.on('end', () => finish({ status: res.statusCode || 0 }));
    });
    const timer = setTimeout(() => {
      req.destroy();
      finish({ status: 0, error: 'timeout' });
    }, timeoutMs);
    req.on('error', () => finish({ status: 0, error: 'connect_failed' }));
    req.end(body);
  });
}

async function send({ url, hosts, event, deliveryId, body, secret, resolve = systemResolve, connect = httpsConnect, now = Date.now(), timeoutMs = TIMEOUT_MS }) {
  const target = checkUrl(url, hosts);
  if (target.error) return { status: 0, error: target.error };
  const where = await resolvePublic(target.host, resolve);
  if (where.error) return { status: 0, error: where.error };
  const unix = Math.floor(now / 1000);
  const headers = {
    'Content-Type': 'application/json', 'User-Agent': 'Scholaryx-Webhooks/1', 'X-Scholaryx-Event': event, 'X-Scholaryx-Delivery': deliveryId,
    'X-Scholaryx-Signature': sign(secret, body, unix),
  };
  let out;
  try {
    out = await connect({ host: target.host, path: target.path, address: where.address, family: where.family, headers, body, timeoutMs });
  } catch {
    out = { status: 0, error: 'connect_failed' };
  }
  const status = Number.isInteger(out && out.status) ? out.status : 0;
  return { status, ok: status >= 200 && status < 300, error: out && out.error ? String(out.error).slice(0, 40) : status >= 300 && status < 400 ? 'redirect_refused' : null };
}

module.exports = { parseHosts, checkUrl, isPublicAddress, resolvePublic, sign, verify, send, httpsConnect, URL_MAX, TIMEOUT_MS, BODY_MAX };
