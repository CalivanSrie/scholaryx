// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');

const people = new WeakMap();

const sessionMark = (token) => (token ? crypto.hash('sha256', String(token), 'base64url').slice(0, 10) : '');

function rememberPerson(req, { id, role = '', token = '' }) {
  if (!req || typeof req !== 'object' || !id) return;
  people.set(req, { user: String(id), role: String(role || ''), session: sessionMark(token) });
}

const personOf = (req) => people.get(req) || null;

module.exports = { rememberPerson, personOf, sessionMark };
