// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const PAGE = 1000;
const EVERYONE = 1000000;
const PLAIN = ['id', 'studentId', 'email', 'name', 'faculty', 'role', 'directoryId', 'signedUp', 'advisorId', 'advisorRecords', 'orgUnitId', 'roles', 'withheld', 'confirmed', 'createdAt'];

function factsOf(u) {
  const out = {};
  for (const k of PLAIN) out[k] = u[k] === undefined ? null : u[k];
  return {
    ...out,
    roles: out.roles || [],
    withheld: out.withheld || [],
    confirmed: out.confirmed || [],
    active: u.active !== false,
    staffFaculties: Array.isArray(u.staffFaculties) ? u.staffFaculties : null,
    mustChangePassword: u.mustChangePassword === true,
    invited: Boolean(u.invitedAt),
    hasPassword: Boolean(u.passwordHash),
    twoFactor: { enabled: Boolean(u.twoFactor && u.twoFactor.enabled) },
  };
}

async function* eachAccount(db, filter = {}) {
  if (typeof db.listAccountFacts !== 'function') {
    for (const u of await db.listUsers({ ...filter, limit: EVERYONE })) yield factsOf(u);
    return;
  }
  for (let afterId = ''; ;) {
    const page = await db.listAccountFacts({ ...filter, afterId, limit: PAGE });
    yield* page;
    if (page.length < PAGE) return;
    afterId = page[page.length - 1].id;
  }
}

async function allAccounts(db, filter = {}, wanted = () => true) {
  const out = [];
  for await (const u of eachAccount(db, filter)) if (wanted(u)) out.push(u);
  return out;
}

const byName = (a, b) => String(a.name).localeCompare(String(b.name), 'th');

module.exports = { eachAccount, allAccounts, factsOf, byName };
