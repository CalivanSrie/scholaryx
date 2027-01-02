// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const FIELDS = new Set(['twoFactor', 'passwordHash']);

function userExpectation(expect) {
  if (expect === null || expect === undefined) return {};
  if (typeof expect !== 'object' || Array.isArray(expect)) throw new TypeError('expect must be an object');
  for (const key of Object.keys(expect)) if (!FIELDS.has(key)) throw new TypeError(`cannot expect "${key}"`);
  return expect;
}

module.exports = { userExpectation };
