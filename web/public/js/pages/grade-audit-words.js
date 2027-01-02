// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { t, pick } from '../core/i18n.js';

const STATES = ['open', 'submitted', 'approved', 'published'];
const MODES = ['letter', 'su'];
const SETTINGS = { mode: 'gradestaff.setup.mode', cutoffs: 'gradestaff.setup.cutoffs', showScores: 'gradestaff.audit.showScores' };
const REASONS = { incomplete_deadline: 'gradestaff.audit.reason.incomplete', sheet_changed: 'gradestaff.returned.system', import: 'gradestaff.changes.kind.import' };

function parsed(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const settingOf = (value) => /^(mode|cutoffs|showScores):([^]*)$/.exec(String(value == null ? '' : value));

function partsText(value) {
  const list = parsed(value);
  if (!Array.isArray(list)) return t('gradestaff.audit.edited');
  if (!list.length) return t('gradestaff.audit.noParts');
  return list.map((c) => `${pick(c && c.name) || t('gradestaff.audit.component')} ${t('gradestaff.grid.weightMax', { weight: c.weight, max: c.max })}`).join(' · ');
}

function settingText(name, raw) {
  const value = parsed(raw);
  if (name === 'mode' && MODES.includes(value)) return t(`gradestaff.mode.${value}`);
  if (name === 'showScores' && typeof value === 'boolean') return t(value ? 'gradestaff.audit.on' : 'gradestaff.audit.off');
  if (name === 'cutoffs' && value && typeof value === 'object') {
    const cuts = Object.entries(value).sort((a, b) => b[1] - a[1]).map(([letter, min]) => `${letter} ${min}`);
    return cuts.length ? cuts.join(' · ') : t('gradestaff.audit.usualCutoffs');
  }
  return t('gradestaff.audit.edited');
}

function valueText(what, value) {
  if (value === null || value === undefined || value === '') return '–';
  const text = String(value);
  if (what === 'component') return partsText(text);
  if (what === 'score') return text.slice(text.indexOf(':') + 1);
  if (what !== 'sheet') return text;
  if (STATES.includes(text)) return t(`gradestaff.status.${text}`);
  const setting = settingOf(text);
  return setting ? settingText(setting[1], setting[2]) : t('gradestaff.audit.edited');
}

function whatText(item) {
  const setting = item.what === 'sheet' ? settingOf(item.to) || settingOf(item.from) : null;
  if (setting) return t(SETTINGS[setting[1]]);
  const part = item.what === 'score' ? pick(item.part) : '';
  return part ? `${t('gradestaff.audit.score')}: ${part}` : t(`gradestaff.audit.${item.what}`);
}

export function auditWords(item) {
  const name = item.by && item.by.name;
  return {
    by: !name || name === 'system' ? t('gradestaff.audit.system') : name,
    what: whatText(item),
    from: valueText(item.what, item.from),
    to: valueText(item.what, item.to),
    reason: REASONS[item.reason] ? t(REASONS[item.reason]) : item.reason || '',
  };
}
