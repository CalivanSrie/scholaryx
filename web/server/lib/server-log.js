// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const util = require('node:util');
const { logText } = require('./log-text');
const { nowServing } = require('./request-context');

const LEVELS = { log: 'info', info: 'info', warn: 'warn', error: 'error' };
const MAX = 20000;
const CAUSES = 5;
const SIGN_IN_PART = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/]*@/gi;

const briefOf = (err) => `${err.message || err.name}${typeof err.code === 'string' || typeof err.code === 'number' ? ` [code ${err.code}]` : ''}`;

function errorText(err, { stack = true } = {}) {
  const say = (e) => logText(e instanceof Error && !stack ? briefOf(e) : e);
  const parts = [];
  for (let e = err; parts.length < CAUSES; e = e.cause) {
    const several = e && Array.isArray(e.errors) ? e.errors.slice(0, CAUSES).map(say) : [];
    parts.push([say(e), ...several].join(' · '));
    if (!(e instanceof Error) || e.cause === undefined || e.cause === null) break;
  }
  return parts.join(' · caused by: ').replace(SIGN_IN_PART, '$1***@');
}

function lineOf(level, args, now = new Date(), { json = process.env.SCX_LOG_JSON === '1' } = {}) {
  const parts = util.format(...args).slice(0, MAX).split(/\r\n|\n/).map((part) => logText(part, MAX));
  const at = nowServing();
  if (json) return JSON.stringify({ at: now.toISOString(), level, ...(at ? { request: at.id } : {}), text: parts.join('\n') });
  if (at) parts[0] += ` (request ${at.id})`;
  return `${now.toISOString()} ${level} ${parts.join('\n    ')}`;
}

let copyTo = null;
const copyServerLog = (send) => { copyTo = send; };

function useServerLog(target = console) {
  const before = {};
  for (const [name, level] of Object.entries(LEVELS)) {
    before[name] = target[name];
    const write = target[name].bind(target);
    target[name] = (...args) => {
      const line = lineOf(level, args);
      write('%s', line);
      if (copyTo) copyTo(level, line);
    };
  }
  return () => Object.assign(target, before);
}

module.exports = { lineOf, useServerLog, copyServerLog, errorText };
