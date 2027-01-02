// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { t, hasText } from '../core/i18n.js';

export function detailOf(err) {
  try {
    return JSON.parse((err && err.data && err.data.detail) || 'null');
  } catch {
    return null;
  }
}

export const usesText = (uses) => Object.entries(uses || {})
  .map(([key, n]) => t(hasText(`academics.use.${key}`) ? `academics.use.${key}` : 'academics.use.other', { n }))
  .join(' · ');
