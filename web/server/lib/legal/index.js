// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const { privacyNotice, SECTIONS: PRIVACY_SECTIONS } = require('./privacy');
const { termsOfUse, SECTIONS: TERMS_SECTIONS } = require('./terms');
const { cookieNotice, SECTIONS: COOKIE_SECTIONS } = require('./cookies');
const { ownTexts } = require('./own-texts');

const KINDS = ['privacy', 'terms', 'cookies'];
const PAGES = { privacy: '/privacy-notice', terms: '/terms', cookies: '/cookies' };
const BUILDERS = { privacy: privacyNotice, terms: termsOfUse, cookies: cookieNotice };
const SECTIONS = { privacy: PRIVACY_SECTIONS, terms: TERMS_SECTIONS, cookies: COOKIE_SECTIONS };
const SYSTEM = 'system';
const HISTORY_MAX = 5000;

const modeOf = (mode) => (mode === 'demo' ? 'demo' : 'real');
const visitDays = () => Number(process.env.SCX_TRAFFIC_LOG_DAYS) || 0;
const standardText = (kind, mode) => BUILDERS[kind](modeOf(mode), { visitDays: visitDays() });
let siteTexts;

function documentOf(kind, mode) {
  if (modeOf(mode) !== 'demo') return standardText(kind, mode);
  if (siteTexts === undefined) siteTexts = ownTexts();
  return (siteTexts && siteTexts[kind]) || standardText(kind, mode);
}

const documents = (mode) => Object.fromEntries(KINDS.map((k) => [k, documentOf(k, mode)]));

const pair = (t) => ({ en: String((t && t.en) || ''), th: String((t && t.th) || '') });
const contentOf = (doc) => JSON.stringify({
  title: pair(doc && doc.title),
  blocks: (Array.isArray(doc && doc.blocks) ? doc.blocks : []).map((b) => ({ kind: String(b && b.kind), text: pair(b && b.text) })),
});
const templateOf = (kind, mode, doc) => `${modeOf(mode)}:${kind}:${crypto.createHash('sha256').update(contentOf(doc)).digest('hex').slice(0, 32)}`;

function hasNotices(db) {
  return Boolean(db) && ['listPrivacyNotices', 'savePrivacyNotice', 'publishPrivacyNotice'].every((m) => typeof db[m] === 'function');
}

async function newDraft(db, kind, doc, template, at) {
  return db.savePrivacyNotice({
    id: `pn_${crypto.randomUUID()}`, kind, audience: 'everyone', number: null, title: doc.title, blocks: doc.blocks, status: 'draft', template,
    publishedAt: null, publishedBy: null, createdBy: SYSTEM, createdAt: at, updatedAt: at,
  }, { expectedVersion: 0 });
}

async function withOwnEdition(db, n, edition) {
  if (!edition) return n;
  try {
    return await db.savePrivacyNotice({ ...n, number: edition.number, publishedAt: edition.at }, { expectedVersion: n.version });
  } catch (err) {
    if (err && err.code === 'SCX_CONFLICT') return n;
    throw err;
  }
}

async function publishCurrent(db, kind, doc, template, at, audit) {
  const draft = await newDraft(db, kind, doc, template, at);
  const n = await withOwnEdition(db, await db.publishPrivacyNotice({ id: draft.id, expectedVersion: draft.version, by: SYSTEM, at }), doc.edition);
  audit({ action: 'privacy_notice_published', name: `${n.id} number=${n.number} audience=everyone kind=${kind}`, by: SYSTEM, byName: SYSTEM });
  return n;
}

async function offerDraft(db, kind, doc, template, at) {
  const history = await db.listPrivacyNotices({ kind, audience: 'everyone', limit: HISTORY_MAX });
  const want = contentOf(doc);
  if (history.some((n) => n.template === template || (n.status === 'draft' && contentOf(n) === want))) return null;
  for (const n of history) {
    const untouched = n.status === 'draft' && n.createdBy === SYSTEM && typeof n.template === 'string' && n.template.startsWith(`real:${kind}:`) && n.updatedAt === n.createdAt;
    if (untouched) await db.savePrivacyNotice({ ...n, status: 'retired', updatedAt: at }, { expectedVersion: n.version });
  }
  return newDraft(db, kind, doc, template, at);
}

async function migrateLegalAtStart({ db, mode, audit = () => {}, log = console, now = () => new Date().toISOString() } = {}) {
  const done = { published: [], drafted: [] };
  if (!hasNotices(db)) return done;
  for (const kind of KINDS) {
    const doc = documentOf(kind, mode);
    const template = templateOf(kind, mode, doc);
    const latest = (await db.listPrivacyNotices({ kind, audience: 'everyone', status: 'published', limit: 1 }))[0];
    if (latest && contentOf(latest) === contentOf(doc)) continue;
    const at = now();
    if (modeOf(mode) === 'demo') {
      const n = await publishCurrent(db, kind, doc, template, at, audit);
      done.published.push({ kind, number: n.number });
    } else if (await offerDraft(db, kind, doc, template, at)) {
      done.drafted.push(kind);
    }
  }
  if (done.published.length) log.log(`[legal] published the current ${done.published.map((p) => `${p.kind} (edition ${p.number})`).join(', ')}`);
  if (done.drafted.length) log.log(`[legal] ready-to-publish drafts for the privacy office: ${done.drafted.join(', ')}`);
  return done;
}

module.exports = { KINDS, PAGES, SECTIONS, SYSTEM, documents, documentOf, standardText, contentOf, templateOf, migrateLegalAtStart };
