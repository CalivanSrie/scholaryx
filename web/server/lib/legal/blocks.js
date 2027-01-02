// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const heading = (en, th) => ({ kind: 'heading', text: { en, th } });
const paragraph = (en, th) => ({ kind: 'paragraph', text: { en, th } });
const list = (en, th) => {
  if (en.length !== th.length) throw new Error('a list has a different number of items in English and Thai');
  return { kind: 'list', text: { en: en.join('\n'), th: th.join('\n') } };
};

function sections(table) {
  return (n) => {
    const s = table[n - 1];
    return heading(`${s.number}. ${s.en}`, `${s.number}. ${s.th}`);
  };
}

const numbered = (rows) => rows.map(([en, th], i) => ({ number: i + 1, en, th }));

module.exports = { heading, paragraph, list, sections, numbered };
