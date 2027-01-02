// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { HttpError, str } = require('../lib/http');
const { createProof } = require('../lib/proof');

function register(route, { db, auth, settings, access, mail = null, secondAdmin = null }) {
  const proof = createProof({ db, auth, mail, access, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const need = (user) => {
    access.require(user, 'admin.settings');
    if (!secondAdmin || !secondAdmin.ready()) throw new HttpError(404, 'not_available');
  };

  route('GET', '/api/admin/confirmations', async ({ user }) => {
    access.require(user, 'admin.settings');
    return { items: secondAdmin ? await secondAdmin.list(user) : [] };
  }, { feature: 'admin' });

  route('POST', '/api/admin/confirmations/:id', async ({ req, user, params, body }) => {
    need(user);
    if (!['confirm', 'refuse'].includes(body.decision)) throw new HttpError(400, 'invalid_fields');
    await proof.proveBoth(req, user, body);
    await secondAdmin.decide(user, str(params.id, 60), body.decision === 'confirm');
    return { items: await secondAdmin.list(user) };
  }, { feature: 'admin' });
}

module.exports = { register };
