// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

function assertOpened(as, wanted, url) {
  const { pathname } = new URL(url);
  if (as && as !== 'anon' && pathname === '/login' && wanted !== '/login') throw new Error(`${as} was sent to the sign-in page instead of ${wanted}: nothing behind the sign-in would be measured`);
}

module.exports = { AGENT, assertOpened };
