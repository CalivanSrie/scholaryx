'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isAllowedUrl, originOf } = require('./urls');
const { readAndroidApp, SETTING: ANDROID_APP } = require('./android-app');
const { readOwnHosts } = require('./own-hosts');

const ROOT = path.resolve(__dirname, '..', '..');
const CONFIG_DIR = path.join(ROOT, 'config');

function readJson(name) {
  const file = path.join(CONFIG_DIR, name);
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`Cannot read config/${name}: ${err.message}`);
  }
}

/**
 * This install's own values (university name, contact address, front page texts…) live outside git in
 * <private folder>/config/<name>, laid over web/config/<name>: objects merge key by key, anything else
 * (text, numbers, lists) replaces the default. The files in git stay a blank kit.
 */
function localConfigDir() {
  return path.join(path.resolve(process.env.SCX_PRIVATE_DIR || path.join(ROOT, '..', 'scholaryx-private')), 'config');
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function mergeInto(base, over) {
  for (const [key, value] of Object.entries(over)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    base[key] = isPlainObject(value) && isPlainObject(base[key]) ? mergeInto(base[key], value) : value;
  }
  return base;
}

function readLocal(name) {
  const file = path.join(localConfigDir(), name);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw new Error(`Cannot read ${file}: ${err.message}`);
  }
  try {
    const value = JSON.parse(text);
    if (!isPlainObject(value)) throw new Error('it must hold one JSON object');
    return value;
  } catch (err) {
    throw new Error(`Cannot read ${file}: ${err.message}`);
  }
}

const IDLE_MAX = 7 * 24 * 60;
function idleMinutesFrom(text, saved = {}) {
  const parts = text.split(',').map((part) => /^\s*([a-z][a-z0-9_-]*)\s*=\s*(\d+(?:\.\d+)?)\s*$/i.exec(part));
  if (parts.every((m) => m && Number(m[2]) > 0 && Number(m[2]) <= IDLE_MAX)) return { ...saved, ...Object.fromEntries(parts.map((m) => [m[1], Number(m[2])])) };
  console.warn(`[startup] SCX_IDLE_MINUTES is not in the form "admin=30,staff=30" (minutes above 0, at most ${IDLE_MAX}), so it is left out and session.idleMinutes in config/app.json stays in force.`);
  return saved;
}

const readConfig = (name) => mergeInto(readJson(name), readLocal(name));

function loadConfig() {
  const app = readConfig('app.json');
  const branding = readConfig('branding.json');
  const database = readConfig('database.json');

  if (process.env.PORT) app.server.port = Number(process.env.PORT);
  if (process.env.HOST) app.server.host = process.env.HOST;
  if (process.env.SCX_DB_ADAPTER) database.adapter = process.env.SCX_DB_ADAPTER;
  // "true" when a proxy in front sets X-Forwarded-For, "cloudflare" behind Cloudflare Tunnel (same as
  // server.trustProxy; see clientIp in server/lib/security.js). SCX_TRUST_PROXY_HOPS = server.trustProxyHops.
  if (process.env.SCX_TRUST_PROXY !== undefined) {
    const v = process.env.SCX_TRUST_PROXY.trim().toLowerCase();
    app.server.trustProxy = v === 'cloudflare' ? 'cloudflare' : v === 'true';
  }
  if (process.env.SCX_TRUST_PROXY_HOPS) app.server.trustProxyHops = Number(process.env.SCX_TRUST_PROXY_HOPS);
  if (process.env.SCX_JSON_FILE) database.json = { ...database.json, file: process.env.SCX_JSON_FILE };
  // Starting data for a new json file, and for setup-postgres (data/seed.json: categories only; the checks use
  // scripts/fixtures/seed.json, a sample university).
  if (process.env.SCX_SEED_FILE) database.json = { ...database.json, seed: process.env.SCX_SEED_FILE };
  // PostgreSQL encryption: "on" (default in database.json, checks the certificate), "on-noverify", or "off"
  // (only for a database on the same computer, reached at 127.0.0.1 / localhost).
  if (process.env.SCX_DB_SSL) {
    const v = process.env.SCX_DB_SSL.trim().toLowerCase();
    database.postgres = { ...database.postgres, ssl: v !== 'off' && v !== '0' && v !== 'false', sslRejectUnauthorized: v !== 'on-noverify' };
  }
  // Minutes without use before signing out, e.g. "admin=30,staff=30". Mostly for automated checks.
  if (process.env.SCX_IDLE_MINUTES !== undefined) {
    app.session.idleMinutes = idleMinutesFrom(process.env.SCX_IDLE_MINUTES, app.session.idleMinutes);
  }
  // Roles that must use two-step sign-in, comma-separated (empty = none). Mostly for automated checks.
  if (process.env.SCX_TWO_FACTOR_ROLES !== undefined) {
    app.security = app.security || {};
    app.security.twoFactor = { ...(app.security.twoFactor || {}), requiredRoles: process.env.SCX_TWO_FACTOR_ROLES.split(',').map((r) => r.trim()).filter(Boolean) };
  }

  app.androidApp = readAndroidApp(process.env[ANDROID_APP]);
  applySiteAddress(app);
  app.ownHosts = readOwnHosts();
  applyBrandingEnv(branding);
  return { root: ROOT, app, branding, database };
}

/**
 * SCX_PUBLIC_URL: the address people open, e.g. https://docs.your-university.ac.th.
 * One value sets the rest: allowed origin for saves, passkey domain, and (for https) cookies sent only over
 * https plus the browser rule to always use https. The back office "Site address" can still change it.
 */
function applySiteAddress(app) {
  const url = (process.env.SCX_PUBLIC_URL || '').trim();
  if (!url) return;
  if (!isAllowedUrl(url)) {
    console.warn('[config] SCX_PUBLIC_URL must be an https address (http only for localhost). Ignored.');
    return;
  }
  app.site = { ...(app.site || {}), publicUrl: originOf(url) };
  if (url.startsWith('https://') && app.server.secureCookies !== true) app.server.secureCookies = true;
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** University look from .env (SCX_UNI_NAME, SCX_PRIMARY_COLOR…), over config/branding.json. */
function applyBrandingEnv(branding) {
  const env = (name) => (process.env[name] || '').trim();
  const warn = (name) => console.warn(`[config] ${name} is not valid. Ignored.`);
  if (env('SCX_APP_NAME')) {
    branding.appName = env('SCX_APP_NAME').slice(0, 40);
    branding.wordmark = { lead: branding.appName, tail: '' };
  }
  branding.institution = { ...(branding.institution || {}) };
  if (env('SCX_UNI_NAME')) branding.institution.name = env('SCX_UNI_NAME').slice(0, 120);
  if (env('SCX_UNI_NAME_LOCAL')) branding.institution.nameLocal = env('SCX_UNI_NAME_LOCAL').slice(0, 120);
  if (env('SCX_SUPPORT_EMAIL')) {
    if (EMAIL.test(env('SCX_SUPPORT_EMAIL'))) branding.supportEmail = env('SCX_SUPPORT_EMAIL');
    else warn('SCX_SUPPORT_EMAIL');
  }
  branding.colors = { ...(branding.colors || {}) };
  for (const [name, key] of [['SCX_PRIMARY_COLOR', 'primary'], ['SCX_PRIMARY_STRONG_COLOR', 'primaryStrong'], ['SCX_ACCENT_COLOR', 'accent'], ['SCX_NAVY_COLOR', 'navy']]) {
    if (!env(name)) continue;
    if (HEX.test(env(name))) branding.colors[key] = env(name);
    else warn(name);
  }
  if (env('SCX_LOGO')) {
    // A file inside web/public (the page rules allow pictures from this site only).
    if (/^\/[\w./-]{1,200}$/.test(env('SCX_LOGO')) && !env('SCX_LOGO').includes('..')) branding.logo = env('SCX_LOGO');
    else warn('SCX_LOGO');
  }
}

module.exports = { loadConfig, ROOT };
