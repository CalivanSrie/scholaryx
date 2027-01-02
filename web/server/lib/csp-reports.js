// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { readRawBody, HttpError } = require('./http');
const { createRateLimiter } = require('./rate-limit');
const { limitKeyOf } = require('./network');
const { withoutKeys } = require('./traffic-log');
const { logText } = require('./log-text');

const PLACE = '/csp-report';
const MOST_BYTES = 8 * 1024;
const MOST_KINDS = 20;
const WINDOW_MS = 60 * 1000;
const PER_MINUTE = 30;
const TYPES = /^application\/(?:csp-report|json)\s*(;|$)/i;
const KEYWORD = /^(?:inline|eval|wasm-eval|self|data|blob)$/;

const part = (value, max) => logText(String(value).slice(0, max));

function blockedOf(value) {
  const text = String(value || '');
  if (KEYWORD.test(text)) return text;
  const url = URL.parse(text);
  return url && /^(?:https?|wss?):$/.test(url.protocol) ? url.origin : '';
}

function pageOf(value, hosts) {
  const url = URL.parse(String(value || ''));
  return url && /^https?:$/.test(url.protocol) && hosts.includes(url.host) ? withoutKeys(url.pathname) : '';
}

function summaryOf(text, hosts) {
  let report;
  try {
    report = JSON.parse(text)['csp-report'];
  } catch {
    return '';
  }
  if (!report || typeof report !== 'object') return '';
  const rule = /^[a-z-]{3,30}/.exec(String(report['effective-directive'] || report['violated-directive'] || ''));
  const blocked = blockedOf(report['blocked-uri']);
  const page = pageOf(report['document-uri'], hosts);
  return rule && blocked && page ? `${rule[0]} stopped ${part(blocked, 120)} on ${part(page, 120)}` : '';
}

function createCspReports({ log = console, windowMs = WINDOW_MS, perMinute = PER_MINUTE } = {}) {
  const limiter = createRateLimiter({ max: perMinute, windowMinutes: 1 });
  let seen = null;

  function tell() {
    const { kinds, more } = seen;
    seen = null;
    for (const [what, n] of kinds) log.warn(`[csp] a browser reports: ${what}${n > 1 ? ` ×${n}` : ''}`);
    if (more) log.warn(`[csp] ${more} more report(s) of other kinds in the same minute`);
  }

  function note(what) {
    if (!seen) {
      seen = { kinds: new Map(), more: 0 };
      setTimeout(tell, windowMs).unref();
    }
    if (seen.kinds.has(what) || seen.kinds.size < MOST_KINDS) seen.kinds.set(what, (seen.kinds.get(what) || 0) + 1);
    else seen.more += 1;
  }

  async function take(req, { ip, hosts }) {
    if (!TYPES.test(String(req.headers['content-type'] || ''))) throw new HttpError(415, 'json_required');
    const wait = limiter.take(limitKeyOf(ip) || 'unknown');
    if (wait) throw Object.assign(new HttpError(429, 'too_many_requests'), { retryAfter: wait, close: true });
    const what = summaryOf((await readRawBody(req, MOST_BYTES)).toString('utf8'), hosts);
    if (what) note(what);
  }

  return { take, note };
}

module.exports = { createCspReports, summaryOf, PLACE };
