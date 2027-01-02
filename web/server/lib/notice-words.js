// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const path = require('node:path');
const languages = require('./languages');
const { createDictionaries } = require('./landing-page');

const dictionaries = createDictionaries(path.join(__dirname, '..', '..', 'public'));
const DAY = /\b(\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))(?![\d-])/g;
const MAX = 200;

function pick(pair, lang) {
  if (typeof pair === 'string') return pair;
  if (!pair || typeof pair !== 'object') return '';
  return String(pair[lang] || pair.en || Object.values(pair).find((v) => typeof v === 'string' && v) || '');
}

function noticeWords(n, { lang, timeZone }) {
  const dict = dictionaries(lang);
  const t = (key, vars = {}) => String(dict[key] ?? '').replace(/\{(\w+)\}/g, (_, k) => (vars[k] == null ? '' : String(vars[k])));
  const title = (pick(n.title, lang) || n.reference || '').replace(DAY, (day) => languages.formatDate(`${day}T00:00:00Z`, { lang, timeZone: 'UTC' }) || day);
  const who = n.who || '';
  const until = () => languages.formatDate(n.until, { lang, withTime: true, timeZone });
  const text = {
    status: () => t('notice.status', { title, status: t(`status.step.${n.status}`) }),
    message: () => t('notice.message', { who: who || t('msg.staff'), title }),
    signed: () => t(n.decision === 'signed' ? 'notice.signed' : 'notice.declined', { who, title }),
    to_sign: () => t('notice.toSign', { who, title }),
    student_message: () => t('notice.studentMessage', { who, title }),
    new_request: () => t('notice.newRequest', { who, title }),
    resubmitted: () => t('notice.resubmitted', { who, title }),
    announcement: () => t('notice.announcement', { title }),
    case_task: () => t('workflow.notice.task', { title }),
    case_overdue: () => t('workflow.notice.overdue', { title }),
    case_decided: () => t('workflow.notice.decided', { who, title, decision: t(`workflow.decision.${n.decision}`) }),
    case_stuck: () => t('workflow.notice.stuck', { title }),
    case_effect_stuck: () => t('approvals.notice.effectStuck', { title }),
    hold: () => t(who ? 'hold.notice.account' : 'hold.notice.system', { reason: t(`hold.reason.${n.reason}`), who, until: until() }),
    hold_source: () => t(n.paused ? 'hold.notice.sourcePaused' : 'hold.notice.source', { source: t(`hold.source.${n.source}`), who: who || t('hold.someone'), until: until() }),
    hold_source_paused: () => t('hold.notice.sourceYou', { source: t(`hold.source.${n.source}`), until: until() }),
  }[n.kind];
  const out = ((text && text()) || title || t('notice.title')).replace(/\s+/g, ' ').trim();
  return out.length > MAX ? `${Array.from(out).slice(0, MAX - 1).join('')}…` : out;
}

module.exports = { noticeWords };
