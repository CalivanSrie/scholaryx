// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const CHAIN = new Set(['hash', 'mac', 'prev']);
const shownEntry = (entry) => Object.fromEntries(Object.entries(entry).filter(([field]) => !CHAIN.has(field)));

module.exports = { shownEntry };
