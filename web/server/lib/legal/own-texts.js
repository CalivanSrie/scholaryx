// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { heading, paragraph, list } = require('./blocks');

const FILE = path.join(__dirname, '..', '..', '..', 'scripts', 'fixtures', 'site', 'legal.json');
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DATES = {
  en: new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }),
  th: new Intl.DateTimeFormat('th-TH-u-ca-buddhist-nu-latn', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }),
};

function dayOf(edition) {
  const at = new Date(`${edition.date}T05:00:00.000Z`);
  if (!DAY.test(edition.date) || Number.isNaN(at.getTime())) throw new Error(`legal texts: bad date "${edition.date}"`);
  return at;
}

function editionsList(editions) {
  const line = (e, i, lang, word) => `${word} ${i + 1}, ${DATES[lang].format(dayOf(e))}: ${e[lang]}`;
  return list(editions.map((e, i) => line(e, i, 'en', 'Edition')), editions.map((e, i) => line(e, i, 'th', 'ฉบับที่')));
}

const markOf = (doc) => crypto.createHash('sha256').update(JSON.stringify([doc.title, doc.sections])).digest('hex').slice(0, 16);

function documentFrom(doc) {
  const part = (p) => {
    if (p === 'editions') return editionsList(doc.editions);
    return Array.isArray(p) ? list(p.map((x) => x.en), p.map((x) => x.th)) : paragraph(p.en, p.th);
  };
  const last = doc.editions.at(-1);
  return {
    title: doc.title,
    blocks: doc.sections.flatMap((s, i) => [heading(`${i + 1}. ${s.en}`, `${i + 1}. ${s.th}`), ...s.parts.map(part)]),
    edition: { number: doc.editions.length, at: dayOf(last).toISOString(), mark: last.mark },
  };
}

function ownTexts(file = FILE) {
  if (!fs.existsSync(file)) return null;
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  return Object.fromEntries(Object.entries(data).map(([kind, doc]) => [kind, documentFrom(doc)]));
}

module.exports = { FILE, ownTexts, markOf };
