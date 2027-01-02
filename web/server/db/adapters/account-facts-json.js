// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { factsOf } = require('../../lib/account-facts');

module.exports = function accountFactsJson({ data, copy }) {
  return {
    async listAccountFacts({ role = '', roleId = '', active, afterId = '', limit = 1000 } = {}) {
      return data.users
        .filter((u) => u.id > afterId && (!role || u.role === role) && (!roleId || (u.roles || []).some((a) => a.roleId === roleId)) && (active === undefined || (u.active !== false) === active))
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .slice(0, limit)
        .map((u) => copy(factsOf(u)));
    },

    async twoFactorSecrets({ startsWith, limit = 20 }) {
      return data.users.flatMap((u) => [u.twoFactor && u.twoFactor.secret, u.twoFactor && u.twoFactor.pending]).filter((s) => typeof s === 'string' && s.startsWith(startsWith)).slice(0, limit);
    },
  };
};
