// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { isAllowedUrl, originOf } = require('./urls');
const { askedOrigin, writeRulesFrom } = require('./security');

const AREAS = Object.freeze([
  Object.freeze({ name: 'website', env: 'SCX_WEBSITE_URL' }),
  Object.freeze({ name: 'apply', env: 'SCX_APPLY_URL' }),
]);
const SYSTEM = 'system';
const SHARED = 'shared';
const WEBSITE_PAGES = new Set(['/', '/news', '/programs', '/units', '/contact', '/qa', '/feedback', '/sitemap']);
const SYSTEM_FILES = new Set(['/.well-known/scholaryx.json', '/.well-known/assetlinks.json']);
const SHARED_API = ['/api/branding', '/api/landing'];

const PROBLEMS = {
  bad_url: (env) => `${env} must be an https address (http only for localhost).`,
  no_public: (env) => `${env} needs SCX_PUBLIC_URL too: it is the address of the part people sign in to.`,
  other_protocol: (env) => `${env} must start the same way as SCX_PUBLIC_URL (https, or http on this computer).`,
  same_host: (env) => `${env} must have a host name of its own. Another port or folder is not enough: a browser shares cookies between them.`,
};

function readOwnHosts(env = process.env) {
  const out = {};
  for (const area of AREAS) {
    const value = String(env[area.env] || '').trim();
    if (value) out[area.name] = value;
  }
  return out;
}

function areasOf(wanted, publicUrl) {
  const on = new Map();
  const problems = [];
  const site = publicUrl ? URL.parse(publicUrl) : null;
  const taken = new Set(site ? [site.hostname] : []);
  for (const area of AREAS) {
    const value = (wanted || {})[area.name];
    if (!value) continue;
    const url = isAllowedUrl(value) ? new URL(value) : null;
    const code = !url ? 'bad_url' : !site ? 'no_public' : url.protocol !== site.protocol ? 'other_protocol' : taken.has(url.hostname) ? 'same_host' : '';
    if (code) {
      problems.push({ env: area.env, code, text: PROBLEMS[code](area.env) });
      continue;
    }
    taken.add(url.hostname);
    on.set(area.name, originOf(value));
  }
  return { on, problems };
}

const under = (pathname, top) => pathname === top || pathname.startsWith(`${top}/`);

function ownerOf(method, pathname, { folder = '', isPage = () => false } = {}) {
  if (under(pathname, '/api')) {
    if ((method === 'GET' || method === 'HEAD') && SHARED_API.some((top) => under(pathname, top))) return SHARED;
    if (under(pathname, '/api/messages')) return 'website';
    return under(pathname, '/api/apply') ? 'apply' : SYSTEM;
  }
  if (WEBSITE_PAGES.has(pathname) || (folder && under(pathname, `/${folder}`))) return 'website';
  if (under(pathname, '/apply')) return 'apply';
  return SYSTEM_FILES.has(pathname) || isPage(pathname) ? SYSTEM : SHARED;
}

function createOwnHosts({ app = {}, settings }) {
  const server = app.server || {};
  const wanted = app.ownHosts || {};
  const publicUrl = () => String((settings.get().site || {}).publicUrl || '').replace(/\/+$/, '');
  let known = null;
  const state = () => {
    const url = publicUrl();
    if (!known || known.url !== url) known = { url, ...areasOf(wanted, url) };
    return known;
  };
  const split = () => state().on.size > 0;
  const has = (area) => state().on.has(area);
  const origins = () => [...state().on.values()];
  const originAt = (area) => state().on.get(area) || publicUrl();

  function areaOf(req) {
    if (!split()) return SYSTEM;
    const asked = askedOrigin(req, server).host.toLowerCase();
    for (const [name, origin] of state().on) if (new URL(origin).host === asked) return name;
    return SYSTEM;
  }

  const homeOf = (method, pathname, options) => {
    const owner = ownerOf(method, pathname, options);
    return owner === SHARED || has(owner) ? owner : SYSTEM;
  };

  function writeRules(req) {
    const rules = writeRulesFrom(settings, server);
    if (!split()) return rules;
    const area = areaOf(req);
    if (area !== SYSTEM) return { ...rules, allowedOrigins: [originAt(area)] };
    const others = new Set(origins());
    return { ...rules, allowedOrigins: rules.allowedOrigins.filter((origin) => !others.has(origin)) };
  }

  return { split, has, origins, originAt, areaOf, homeOf, writeRules, problems: () => state().problems };
}

module.exports = { AREAS, SYSTEM, SHARED, PROBLEMS, readOwnHosts, areasOf, ownerOf, createOwnHosts };
