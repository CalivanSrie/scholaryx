// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const TABLES = { ClassListViews: 'scx_class_list_views', AssistViews: 'scx_assist_views', IntegrityViews: 'scx_integrity_views' };

module.exports = function viewHistoryPostgres({ one }) {
  const out = {};
  for (const [name, table] of Object.entries(TABLES)) {
    out[`count${name}Before`] = async ({ before }) => (await one(`SELECT count(*)::int AS n FROM ${table} WHERE at < $1::timestamptz`, [before])).n;
    out[`delete${name}Before`] = async ({ before, limit }) => (await one(`WITH d AS (DELETE FROM ${table} WHERE id IN (SELECT id FROM ${table} WHERE at < $1::timestamptz ORDER BY at LIMIT $2) RETURNING 1)
      SELECT count(*)::int AS n FROM d`, [before, Math.max(0, Math.floor(Number(limit) || 0))])).n;
  }
  return out;
};
