// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const MAX = 5000;

async function followUps(db, appeals) {
  const out = new Map();
  const taken = (appeals || []).filter((a) => a && a.kind === 'appeal' && a.status === 'applied' && a.sectionId && (a.items || [])[0]);
  const filed = new Map();
  for (const a of taken) {
    if (!filed.has(a.sectionId)) filed.set(a.sectionId, await db.listGradeChanges({ kind: 'change', sectionId: a.sectionId, limit: MAX }));
    const { gradeId } = a.items[0];
    const states = new Set(filed.get(a.sectionId).filter((c) => c.createdAt >= a.createdAt && (c.items || []).some((x) => x.gradeId === gradeId)).map((c) => c.status));
    out.set(a.id, states.has('applied') ? 'changed' : states.has('pending') ? 'pending' : states.size ? 'closed' : 'none');
  }
  return out;
}

module.exports = { followUps };
