// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const PAGE = 1000;
const AT_ONCE = 100;

async function eachRow(load, visit) {
  for (let offset = 0; ; offset += PAGE) {
    const part = await load({ limit: PAGE, offset });
    for (const row of part) await visit(row);
    if (part.length < PAGE) return;
  }
}

async function findUnused({ db, files, named, before, restore = false }) {
  const old = [];
  for (const owner of await files.owners()) {
    const list = (await files.list(owner, { restore })).filter((f) => f.at < before);
    if (!list.length) continue;
    const person = await db.findUserByLogin(owner);
    if (!person || person.studentId !== owner) continue;
    old.push(...list.map((f) => ({ ...f, owner })));
  }
  if (!old.length) return [];
  const used = await named();
  return old.filter((f) => !used.has(f.id));
}

const countUnused = async (place) => (await findUnused(place)).length;

async function removeUnused({ limit, ...place }) {
  const found = (await findUnused({ ...place, restore: true })).slice(0, limit);
  let removed = 0;
  for (let i = 0; i < found.length; i += AT_ONCE) {
    const aside = [];
    try {
      for (const f of found.slice(i, i + AT_ONCE)) {
        const held = await place.files.setAside(f.owner, f, { before: place.before });
        if (held) aside.push({ id: f.id, ...held });
      }
      const used = await place.named();
      while (aside.length) {
        const f = aside[0];
        if (used.has(f.id)) await f.back();
        else {
          await f.remove();
          removed += 1;
        }
        aside.shift();
      }
    } finally {
      for (const f of aside) await f.back().catch(() => {});
    }
  }
  return removed;
}

module.exports = { countUnused, removeUnused, eachRow };
