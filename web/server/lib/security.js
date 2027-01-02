'use strict';

const net = require('node:net');
const { HttpError, STRICT_TRANSPORT } = require('./http');
const { normalizeIp, buildList } = require('./network');

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'",
  'report-uri /csp-report',
].join('; ');

const BROWSER_FEATURES = ['camera', 'microphone', 'geolocation', 'payment'];
const permissionsPolicy = (own = []) => BROWSER_FEATURES.map((f) => `${f}=(${own.includes(f) ? 'self' : ''})`).join(', ');

function applySecurityHeaders(res, { secureCookies }) {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', permissionsPolicy());
  if (secureCookies) res.setHeader('Strict-Transport-Security', STRICT_TRANSPORT);
}

/**
 * Blocks cross-site writes: state-changing requests must be JSON and,
 * when the browser sends an Origin header, come from this site.
 *
 * "This site" is the Host header (or X-Forwarded-Host when trustProxy is on), plus any
 * address in allowedOrigins (the public address, needed behind proxies that rewrite Host).
 * The list only adds addresses, so a wrong entry can never lock the admin out.
 */
function assertSafeWrite(req, rules = {}) {
  const type = req.headers['content-type'] || '';
  if (!/^application\/json\s*(;|$)/i.test(type)) {
    throw new HttpError(415, 'json_required');
  }
  assertSameSite(req, rules);
}

/**
 * File uploads are raw bytes, not JSON. They must carry the X-Scholaryx-Upload header:
 * another website cannot add a custom header without the browser asking us first (CORS),
 * and we never say yes, so cross-site uploads are blocked the same way as JSON writes.
 */
function assertSafeUpload(req, rules = {}) {
  if (req.headers['x-scholaryx-upload'] !== '1') throw new HttpError(400, 'upload_header_missing');
  const type = req.headers['content-type'] || '';
  if (!/^application\/octet-stream\s*(;|$)/i.test(type)) throw new HttpError(415, 'octet_stream_required');
  assertSameSite(req, rules);
}

function assertSameSite(req, { trustProxy = false, allowedOrigins = [] } = {}) {
  const origin = req.headers.origin;
  if (!origin) return;
  if (allowedOrigins.includes(origin)) return;

  let host;
  try {
    host = new URL(origin).host;
  } catch {
    throw new HttpError(403, 'bad_origin');
  }
  if (host !== req.headers.host && host !== (forwardedOf(req, 'host', trustProxy) || null)) throw new HttpError(403, 'bad_origin');
}

/**
 * How the visitor's address is found, from config/app.json → server (SCX_TRUST_PROXY, SCX_TRUST_PROXY_HOPS):
 *   trustProxy false         the computer that connects
 *   trustProxy true          behind your own proxies: the entry trustProxyHops from the end of X-Forwarded-For
 *                            (1 = the last, the one the nearest proxy added; 2 when two proxies each add one)
 *   trustProxy "cloudflare"  behind Cloudflare (Tunnel, maybe through a web server on this computer):
 *                            CF-Connecting-IP, which Cloudflare sets and a visitor cannot
 *   trustedProxies           addresses of your proxies besides this computer. Headers are believed only from
 *                            this computer or these with "cloudflare", and only from these when the list is
 *                            not empty with true.
 */
function proxySettingsOf(server = {}) {
  const t = server.trustProxy;
  const hops = Number(server.trustProxyHops);
  const trusted = Array.isArray(server.trustedProxies) ? server.trustedProxies : [];
  return {
    mode: t === 'cloudflare' ? 'cloudflare' : t ? 'forwarded' : 'off',
    hops: Number.isInteger(hops) && hops >= 1 ? Math.min(hops, 10) : 1,
    trusted: trusted.length ? buildList(trusted.map((address) => ({ address }))) : null,
  };
}

// What `clientIp(req, true)` means: the routes pass Boolean(server.trustProxy), so the server sets the
// actual way once at start (useProxySettings, from server/router.js).
let configured = proxySettingsOf({ trustProxy: true });
function useProxySettings(server = {}) {
  const settings = proxySettingsOf(server);
  if (settings.mode !== 'off') configured = settings;
}

const isLoopback = (ip) => ip === '::1' || /^127\./.test(ip);
const familyOf = (ip) => (net.isIP(ip) === 6 ? 'ipv6' : 'ipv4');
const fromList = (ip, list) => Boolean(list && net.isIP(ip) && list.check(ip, familyOf(ip)));
const believed = (peer, p) => p.mode !== 'off' && (isLoopback(peer) || fromList(peer, p.trusted) || (p.mode === 'forwarded' && !p.trusted));
const proxyOf = (trustProxy) => (typeof trustProxy === 'object' ? trustProxy
  : trustProxy === true || (trustProxy === 'cloudflare') === (configured.mode === 'cloudflare') ? configured
    : proxySettingsOf({ trustProxy }));

/** The X-Forwarded-For entry `hops` from the end, or '' (no header, or not an address). */
function forwardedFor(req, hops) {
  const fwd = req.headers['x-forwarded-for'];
  const parts = typeof fwd === 'string' ? fwd.split(',').map((p) => p.trim()).filter(Boolean) : [];
  if (!parts.length) return '';
  // Fewer entries than proxies: every entry was added by a proxy, so the first is the furthest one's.
  const ip = normalizeIp(parts[Math.max(0, parts.length - hops)]);
  return net.isIP(ip) ? ip : '';
}

/**
 * The visitor's address. With trustProxy off, headers are never read. Behind proxies, only what your own
 * proxy added is used: earlier X-Forwarded-For entries are whatever the visitor sent and can be made up
 * (that would let anyone pretend to be on the allowlist or get around the limits).
 * `trustProxy`: false, true (the way set at start), "cloudflare", or settings from proxySettingsOf.
 */
function clientIp(req, trustProxy) {
  const peer = normalizeIp(req.socket && req.socket.remoteAddress) || 'unknown';
  if (!trustProxy) return peer;
  // The raw setting ("cloudflare") gets the full settings set at start too (hops, trustedProxies).
  const p = proxyOf(trustProxy);
  if (p.mode === 'cloudflare') {
    // Only Cloudflare's connector (here, or through the web server on this computer) may say who the visitor is.
    if (!believed(peer, p)) return peer;
    const cf = normalizeIp(typeof req.headers['cf-connecting-ip'] === 'string' ? req.headers['cf-connecting-ip'] : '');
    if (net.isIP(cf)) return cf;
    // Not through Cloudflare (a check on this computer): what the local web server added, if anything.
    return forwardedFor(req, 1) || peer;
  }
  if (p.mode !== 'forwarded' || !believed(peer, p)) return peer;
  return forwardedFor(req, p.hops) || peer;
}

const PRIVATE_V4 = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/;
const isNearby = (ip) => isLoopback(ip) || PRIVATE_V4.test(ip) || /^f[cd][0-9a-f]{2}:/i.test(ip) || /^fe80:/i.test(ip);

function proxyHeadersIgnored(req, trustProxy) {
  const h = req.headers || {};
  if (typeof h['cf-connecting-ip'] !== 'string' && typeof h['x-forwarded-for'] !== 'string') return false;
  const peer = normalizeIp(req.socket && req.socket.remoteAddress) || '';
  if (!peer || !isNearby(peer)) return false;
  return clientIp(req, trustProxy) === peer;
}

const LOOPBACK_HOST = /^(localhost|[^:]+\.localhost|127(\.\d{1,3}){3}|::1)$/;
const isLocalHost = (host) => LOOPBACK_HOST.test(host.toLowerCase().replace(/:\d+$/, '').replace(/^\[(.*)\]$/, '$1'));

function forwardedOf(req, what, trustProxy) {
  if (!trustProxy) return '';
  const p = proxyOf(trustProxy);
  const peer = normalizeIp(req.socket && req.socket.remoteAddress) || '';
  const value = req.headers[`x-forwarded-${what}`];
  if (typeof value !== 'string' || !believed(peer, p)) return '';
  if (what === 'host' && p.mode === 'cloudflare' && !isLocalHost(String(req.headers.host || ''))) return '';
  const parts = value.split(',').map((part) => part.trim()).filter(Boolean);
  return parts.length ? parts[Math.max(0, parts.length - (p.mode === 'cloudflare' ? 1 : p.hops))] : '';
}

function askedOrigin(req, server) {
  const proto = forwardedOf(req, 'proto', server.trustProxy) || (server.secureCookies || (req.socket && req.socket.encrypted) ? 'https' : 'http');
  const host = forwardedOf(req, 'host', server.trustProxy) || String(req.headers.host || '');
  return { proto, host };
}

function plainHttpTarget(req, url, publicUrl, trustProxy) {
  if (typeof publicUrl !== 'string' || !publicUrl.startsWith('https://')) return '';
  let site;
  try {
    site = new URL(publicUrl);
  } catch {
    return '';
  }
  const proto = forwardedOf(req, 'proto', trustProxy).toLowerCase();
  if (proto === 'https' || (!proto && req.socket && req.socket.encrypted)) return '';
  const host = (forwardedOf(req, 'host', trustProxy) || String(req.headers.host || '')).toLowerCase();
  if (isLocalHost(host)) return '';
  if (proto !== 'http' && host === site.host) return '';
  return `${site.origin}${url.pathname}${url.search}`;
}

/**
 * What counts as "this site" for writes, read on every request so changes made in the back office apply at once:
 * the Host header (or X-Forwarded-Host with trustProxy), the listed allowedOrigins and the public address.
 */
function writeRulesFrom(settings, serverConfig = {}) {
  const s = settings.get();
  const listed = Array.isArray((s.server || {}).allowedOrigins) ? s.server.allowedOrigins : [];
  const publicUrl = (s.site || {}).publicUrl;
  return {
    trustProxy: Boolean(serverConfig.trustProxy),
    allowedOrigins: listed.length || publicUrl ? [...listed, ...(publicUrl ? [publicUrl] : [])] : [],
  };
}

function secureCookiesFrom(settings, serverConfig = {}) {
  if (serverConfig.secureCookies === true) return true;
  const publicUrl = ((settings && settings.get().site) || {}).publicUrl;
  return typeof publicUrl === 'string' && publicUrl.startsWith('https://');
}

/**
 * A plain HTML form sent to this site (the contact pages work without JavaScript). Such a form cannot carry a
 * custom header or JSON, so it is checked the other way: the browser's Origin must be this site, and a browser
 * that says the request comes from another site (Sec-Fetch-Site: cross-site) is refused even without Origin.
 * The form also carries a signed time stamp (server/lib/messages.js).
 */
function assertSameSiteForm(req, rules = {}) {
  const type = req.headers['content-type'] || '';
  if (!/^application\/x-www-form-urlencoded\s*(;|$)/i.test(type)) throw new HttpError(415, 'form_required');
  if (req.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'bad_origin');
  assertSameSite(req, rules);
}

/**
 * The same policy, also letting the page show frames from these origins (a faculty page's map, the bot check)
 * and run scripts from these (the bot check's own script).
 */
function cspWith({ frames = [], scripts = [] } = {}) {
  const base = scripts.length ? CSP.replace("script-src 'self'", `script-src 'self' ${scripts.join(' ')}`) : CSP;
  return frames.length ? `${base}; frame-src ${[...new Set(frames)].join(' ')}` : base;
}
const cspWithFrames = (origins) => cspWith({ frames: origins });

module.exports = { permissionsPolicy, cspWith, cspWithFrames, applySecurityHeaders, assertSafeWrite, assertSafeUpload, assertSameSiteForm, writeRulesFrom, secureCookiesFrom, plainHttpTarget, forwardedOf, askedOrigin, clientIp, proxySettingsOf, useProxySettings, proxyHeadersIgnored };
