// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

function createKeyedLock() {
  const chains = new Map();
  return async function oneAtATime(key, fn) {
    const before = chains.get(key) || Promise.resolve();
    let release;
    const mine = new Promise((r) => { release = r; });
    const chain = before.then(() => mine);
    chains.set(key, chain);
    await before;
    try {
      return await fn();
    } finally {
      release();
      if (chains.get(key) === chain) chains.delete(key);
    }
  };
}

function holdOwnFiles(svc, names) {
  for (const name of names) {
    const run = svc[name];
    svc[name] = async (user, ...given) => (svc.files && user ? svc.files.hold(user.id, () => run(user, ...given)) : run(user, ...given));
  }
}

module.exports = { createKeyedLock, holdOwnFiles };
