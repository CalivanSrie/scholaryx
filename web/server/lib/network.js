'use strict';

/**
 * Allowed network addresses (allowlist) and limits the admin can change from the back office.
 *
 * Settings (config/app.json, changed in /console → Network and limits, saved in the private settings.json):
 *   network.allowlist               [{ address: "203.0.113.0/24" | "198.51.100.7" | "2001:db8::/48", note }]
 *   network.adminOnlyFromAllowlist  the back office (/api/admin/*) answers only to listed addresses
 *   network.listedLimits            limits per address for listed addresses (a campus behind one address)
 *       apiPerAddress    API calls a minute while signed out
 *       loginPerAddress  wrong sign-ins (password or fingerprint/face) per window
 *   security.*                      the general limits (see server/lib/rate-limits.js)
 *   security.loginAccountLock       wrong passwords for one account from all addresses together (server/api/auth.js)
 *
 * Everything is read on each request, so a change applies at once. Time windows stay in config/app.json.
 */

const net = require('node:net');
const P = require('./permissions');

const MAX_ENTRIES = 100;
// Wider ranges than these are refused: they would let in a large part of the internet.
const MIN_PREFIX = { ipv4: 8, ipv6: 16 };

/** "::ffff:203.0.113.7" → "203.0.113.7"; trims and drops an IPv6 zone. */
function normalizeIp(ip) {
  let s = typeof ip === 'string' ? ip.trim() : '';
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  s = s.replace(/%.*$/, '');
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(s);
  return mapped ? mapped[1] : s;
}

/**
 * The key an address is counted under in the rate limits. One home or phone line gets a whole IPv6 /64
 * (2^64 addresses), so IPv6 addresses count per /64: "2001:db8:1:2:a:b:c:d" → "2001:db8:1:2::/64".
 * IPv4 and anything else stay as they are. Only for counting: the allowlist and the change history use the
 * exact address.
 */
function limitKeyOf(ip) {
  const address = normalizeIp(ip);
  if (net.isIP(address) !== 6) return address;
  const groups = (text) => (text ? text.split(':') : []).flatMap((g) => (g.includes('.') ? ['0', '0'] : [g]));
  const [head, tail] = address.split('::');
  const front = groups(head);
  const all = tail === undefined ? front : [...front, ...Array(8 - front.length - groups(tail).length).fill('0'), ...groups(tail)];
  return `${all.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}

/**
 * Reads one allowlist entry (an address or a range in a/len form).
 * Returns { address, prefix|null, family } or { error: 'bad_address' | 'too_wide' }.
 */
function parseEntry(text) {
  const raw = typeof text === 'string' ? text.trim() : '';
  const [addrPart, prefixPart, extra] = raw.split('/');
  if (extra !== undefined) return { error: 'bad_address' };
  const address = normalizeIp(addrPart);
  const kind = net.isIP(address);
  if (!kind) return { error: 'bad_address' };
  const family = kind === 4 ? 'ipv4' : 'ipv6';
  if (prefixPart === undefined) return { address, prefix: null, family };
  if (!/^\d{1,3}$/.test(prefixPart)) return { error: 'bad_address' };
  const prefix = Number(prefixPart);
  if (prefix > (family === 'ipv4' ? 32 : 128)) return { error: 'bad_address' };
  if (prefix < MIN_PREFIX[family]) return { error: 'too_wide' };
  return { address, prefix, family };
}

/** A saved number (or a number written as text); anything else is NaN, never an error. */
const asNumber = (v) => (typeof v === 'number' || typeof v === 'string' ? Number(v) : NaN);

const entryText = (e) => (e.prefix === null ? e.address : `${e.address}/${e.prefix}`);

function buildList(entries) {
  const list = new net.BlockList();
  for (const item of Array.isArray(entries) ? entries : []) {
    const e = parseEntry(item && item.address);
    if (e.error) continue;
    if (e.prefix === null) list.addAddress(e.address, e.family);
    else list.addSubnet(e.address, e.prefix, e.family);
  }
  return list;
}

function createNetwork({ settings }) {
  let cacheKey = null;
  let cacheList = null;

  const current = () => settings.get().network || {};
  const security = () => settings.get().security || {};

  function list() {
    const entries = current().allowlist || [];
    const key = JSON.stringify(entries);
    if (key !== cacheKey) {
      cacheKey = key;
      cacheList = buildList(entries);
    }
    return cacheList;
  }

  /** True when the address is on the allowlist. */
  function isListed(ip) {
    const address = normalizeIp(ip);
    const kind = net.isIP(address);
    if (!kind) return false;
    return list().check(address, kind === 4 ? 'ipv4' : 'ipv6');
  }

  const num = (v, fallback) => (Number.isFinite(asNumber(v)) && asNumber(v) > 0 ? asNumber(v) : fallback);
  const listedLimit = (name, fallback) => num((current().listedLimits || {})[name], fallback);

  /** Live limits. Address-based ones take the address, and use the listed limit when it is listed. */
  const limits = {
    apiPerAccount: () => num(((security().rateLimits || {}).api || {}).perAccount, 300),
    apiPerAddress: (ip) => {
      const base = num(((security().rateLimits || {}).api || {}).perAddress, 600);
      return isListed(ip) ? listedLimit('apiPerAddress', base) : base;
    },
    uploads: () => num(((security().rateLimits || {}).uploads || {}).maxPerWindow ?? (security().uploads || {}).maxPerWindow, 60),
    downloads: () => num(((security().rateLimits || {}).downloads || {}).maxPerWindow, 300),
    avatarChanges: () => num(((security().rateLimits || {}).avatarChanges || {}).maxPerWindow, 20),
    loginPerAccount: () => num(security().loginMaxAttempts, 10),
    loginPerAddress: (ip) => {
      const base = num(security().loginMaxAttemptsPerAddress, 100);
      return isListed(ip) ? listedLimit('loginPerAddress', base) : base;
    },
    // A campus behind one listed address shares it, so it gets 20 times as many (like the contact messages).
    passwordResetsPerAddress: (ip) => {
      const base = num(((security().rateLimits || {}).passwordResets || {}).perAddress, 10);
      return isListed(ip) ? base * 20 : base;
    },
    // Wrong passwords for one account from all addresses together, then a wait that doubles each time.
    loginAccountLock: () => {
      const lock = security().loginAccountLock || {};
      const firstWaitMinutes = num(lock.firstWaitMinutes, 5);
      return { maxFailures: num(lock.maxFailures, 20), firstWaitMinutes, maxWaitMinutes: Math.max(firstWaitMinutes, num(lock.maxWaitMinutes, 60)) };
    },
  };

  /** Whether this address may use the back office. */
  const adminAllowed = (ip) => current().adminOnlyFromAllowlist !== true || isListed(ip);

  return { isListed, adminAllowed, limits };
}

function actsAsAdmin(access, user) {
  return access.heldPermissions(user).some((key) => key.startsWith('admin.') || (P.byKey.has(key) && P.byKey.get(key).group === 'admin'));
}

module.exports = { createNetwork, actsAsAdmin, parseEntry, entryText, normalizeIp, limitKeyOf, buildList, asNumber, MAX_ENTRIES };
