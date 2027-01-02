// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { secureCookiesFrom } = require('./security');
const { areasOf } = require('./own-hosts');

const TWO_FACTOR_FLOOR = ['admin', 'staff'];
const LOOPBACK = /^(127(\.\d{1,3}){3}|::1|localhost)$/i;

const bareHost = (host) => String(host || '').trim().replace(/^\[(.*)\]$/, '$1');
const listsProxies = (server) => Array.isArray(server.trustedProxies) && server.trustedProxies.some((p) => (typeof p === 'string' ? p.trim() : p && p.address));

function liveProblems({ env = process.env, app = {}, settings = null } = {}) {
  const refuse = [];
  const warn = [];
  const server = app.server || {};
  if (env.SCX_TWO_FACTOR_ROLES !== undefined) {
    const listed = String(env.SCX_TWO_FACTOR_ROLES).split(',').map((r) => r.trim()).filter(Boolean);
    const left = TWO_FACTOR_FLOOR.filter((r) => !listed.includes(r));
    if (left.length) {
      refuse.push(`SCX_TWO_FACTOR_ROLES leaves out ${left.join(' and ')}, so they would sign in without a code. It is for automated checks only: remove it from the environment (security.twoFactor.requiredRoles in config/app.json sets the roles).`);
    }
  }
  if (env.SCX_SMTP_INSECURE === '1') refuse.push('SCX_SMTP_INSECURE=1 would send the mail password and sign-in links without encryption. Remove it, and use smtps:// or a mail server with STARTTLS.');
  if (env.SCX_WORKFLOW_DEMO === '1') refuse.push('SCX_WORKFLOW_DEMO=1 adds a made-up leave request for everyone. Remove it.');
  const translateUrl = String(env.SCX_TRANSLATE_API_URL || '').trim();
  if (translateUrl && !/^https:\/\/[^/\s]+/i.test(translateUrl)) refuse.push('SCX_TRANSLATE_API_URL is not an https address, so the Claude API key would travel without encryption. Remove it.');
  const host = bareHost(server.host);
  const everywhere = !LOOPBACK.test(host);
  if (server.trustProxy === true && everywhere && !listsProxies(server)) {
    refuse.push(`SCX_TRUST_PROXY=true while the server listens on ${host || 'every address'} with no server.trustedProxies: anyone who reaches it directly could choose their own address in X-Forwarded-For and get around the limits and the back-office address list. List your proxies in server.trustedProxies (config/app.json), or set HOST=127.0.0.1.`);
  }
  if (!secureCookiesFrom(settings, server)) {
    refuse.push('This is a live site (NODE_ENV=production) without an https address, so sign-in cookies would not be marked Secure and browsers would not be told to keep to https. Set SCX_PUBLIC_URL to the https address people open.');
  }
  const publicUrl = ((settings && settings.get().site) || {}).publicUrl;
  for (const problem of areasOf(app.ownHosts, publicUrl).problems) refuse.push(problem.text);
  if (server.trustProxy === 'cloudflare' && everywhere && !listsProxies(server)) {
    warn.push(`SCX_TRUST_PROXY=cloudflare while the server listens on ${host || 'every address'}: the visitor's address is believed only from this computer, so requests that reach it any other way skip Cloudflare. Set HOST=127.0.0.1 behind Cloudflare Tunnel.`);
  }
  if (env.SCX_IDLE_MINUTES !== undefined) warn.push('SCX_IDLE_MINUTES is set: it replaces session.idleMinutes in config/app.json (signing out after a while without use). It is meant for automated checks.');
  if (env.SCX_ALLOW_PLAIN_STORAGE === '1') warn.push('SCX_ALLOW_PLAIN_STORAGE=1 is ignored on a live site: new files and secrets are always encrypted. Remove it.');
  return { refuse, warn };
}

function refuseUnsafeLive({ env = process.env, app = {}, settings = null, log = console } = {}) {
  const { refuse, warn } = liveProblems({ env, app, settings });
  for (const line of warn) log.warn(`[security] ${line}`);
  if (!refuse.length) return { refuse, warn };
  const err = new Error(`This is a live site and these settings are not safe, so the server does not start:\n${refuse.map((line) => `  - ${line}`).join('\n')}`);
  err.code = 'unsafe_live_settings';
  throw err;
}

module.exports = { liveProblems, refuseUnsafeLive, TWO_FACTOR_FLOOR };
