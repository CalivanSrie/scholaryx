// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const MOST = 64;
const LONG = new RegExp(`\\p{M}{${MOST}}`, 'u');
const REST = new RegExp(`(\\p{M}{${MOST - 1}})\\p{M}+`, 'gu');

const hasLongMarks = (text) => typeof text === 'string' && text.length >= MOST && LONG.test(text);
const withoutLongMarks = (text) => (hasLongMarks(text) ? text.replace(REST, '$1') : text);

module.exports = { hasLongMarks, withoutLongMarks, MOST };
