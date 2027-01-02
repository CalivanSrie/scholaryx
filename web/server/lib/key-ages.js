// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const vault = require('./vault');
const { isTyped } = require('./crypto-suites');
const { changeKept, keptIn, canKeep } = require('./kept-settings');

const DAY = 24 * 60 * 60 * 1000;
const MAX_AGE_DAYS = 730;
const KEPT = 'keyDates';
const BACKUP_KEY = 'SCX_BACKUP_KEY';
const DATED = [...vault.MADE_KEYS, 'SCX_ADMISSIONS_KEY', BACKUP_KEY];
const KIND_OF = Object.fromEntries(Object.entries(vault.KEY_NAMES).map(([kind, name]) => [name, kind]));

const printOf = (raw) => `h1.${crypto.hash('sha256', `scholaryx-key-age:${raw}`, 'buffer').subarray(0, 12).toString('base64url')}`;
const markOf = (raw) => (isTyped(raw) ? vault.checkValue(raw) : printOf(raw));
const isMarkOf = (raw, mark) => (isTyped(raw) ? vault.checkMatches(raw, mark) : printOf(raw) === mark);

async function firstSeen({ name, raw, db, settings, now }) {
  const kind = KIND_OF[name];
  if (!kind || !db || typeof db.getVaultCheck !== 'function' || settings.secret(vault.PREVIOUS_NAMES[kind])) return now;
  const row = await db.getVaultCheck(kind);
  const at = row ? Date.parse(row.at) : NaN;
  return Number.isFinite(at) && at < now && vault.checkMatches(raw, row.check) ? at : now;
}

async function noteKeyDates({ settings, db = null, now = Date.now(), log = console }) {
  if (!canKeep(settings)) return {};
  const kept = keptIn(settings, KEPT);
  const fresh = {};
  for (const name of DATED) {
    const raw = settings.secret(name);
    const known = kept[name];
    if (!raw || (known && isMarkOf(raw, known.mark))) continue;
    fresh[name] = { mark: markOf(raw), since: new Date(known ? now : await firstSeen({ name, raw, db, settings, now })).toISOString() };
  }
  if (Object.keys(fresh).length) changeKept(settings, KEPT, (before) => ({ ...before, ...fresh }));
  const old = oldKeys({ ...kept, ...fresh }, { now }).filter((k) => settings.secret(k.name));
  if (old.length) log.warn(`[vault] older than ${MAX_AGE_DAYS / 365} years, so due to be replaced: ${old.map((k) => `${k.name} (${k.days} days)`).join(', ')}. ${howToReplace(old.map((k) => k.name))}`);
  return fresh;
}

function oldKeys(dates, { now = Date.now() } = {}) {
  return DATED.map((name) => ({ name, days: Math.floor((now - Date.parse((dates && dates[name] && dates[name].since) || '')) / DAY) })).filter((k) => k.days > MAX_AGE_DAYS);
}

function howToReplace(names) {
  const once = { SCX_SIGNING_KEY: 'signing', SCX_AUDIT_KEY: 'audit' };
  const kinds = names.filter((n) => once[n]).map((n) => once[n]);
  const parts = [];
  if (names.some((n) => !once[n] && n !== BACKUP_KEY)) parts.push('npm run keys:rotate -- start');
  if (kinds.length) parts.push(`npm run keys:rotate -- start --kind ${kinds.join(',')}`);
  const steps = parts.length ? `With the server stopped: ${parts.join(', then ')}.` : '';
  const backup = names.includes(BACKUP_KEY) ? `${BACKUP_KEY}: set a new one and keep the old one for the backups made with it.` : '';
  return [steps, backup].filter(Boolean).join(' ');
}

module.exports = { noteKeyDates, oldKeys, howToReplace, KEPT, DATED, MAX_AGE_DAYS };
