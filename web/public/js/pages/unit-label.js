// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { pick } from '../core/i18n.js';

const nameOf = (u) => pick(u.name) || u.code || u.id || '';

export function unitLabeller(units = []) {
  const seen = new Map();
  for (const u of units) seen.set(nameOf(u), (seen.get(nameOf(u)) || 0) + 1);
  return (u) => {
    if (!u) return '';
    const name = nameOf(u);
    return seen.get(name) > 1 && u.code ? `${name} (${u.code})` : name;
  };
}
