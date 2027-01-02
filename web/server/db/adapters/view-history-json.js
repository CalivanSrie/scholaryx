// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const LISTS = { ClassListViews: 'classListViews', AssistViews: 'assistViews', IntegrityViews: 'integrityViews' };

module.exports = function viewHistoryJson({ data, persist }) {
  const out = {};
  for (const [name, key] of Object.entries(LISTS)) {
    out[`count${name}Before`] = async ({ before }) => data[key].filter((v) => v.at < before).length;
    out[`delete${name}Before`] = async ({ before, limit }) => {
      const gone = new Set(data[key].filter((v) => v.at < before).slice(0, Math.max(0, Math.floor(Number(limit) || 0))));
      if (!gone.size) return 0;
      data[key] = data[key].filter((v) => !gone.has(v));
      await persist();
      return gone.size;
    };
  }
  return out;
};
