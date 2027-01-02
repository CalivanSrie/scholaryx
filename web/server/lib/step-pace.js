// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { RateLimited } = require('./rate-limits');
const { sweepEvery } = require('./timers');

const MIN_STEP_MS = 500;
const MOST_MS = 5000;
const MOST_WAITING = 3;

const FINAL_STEPS = new Set([
  'POST /api/registration/me/cart/submit',
  'POST /api/registration/requests/:id/confirm',
  'POST /api/registration/me/waitlist',
  'POST /api/bookings',
  'POST /api/advisors/me/appointments/:id/book',
  'POST /api/activities/:id/sign-up',
  'POST /api/activities/claims',
  'POST /api/fees/me/slips',
  'POST /api/fees/office/payments',
  'POST /api/scholarships/applications/:id/submit',
  'POST /api/internships/:id/submit',
  'POST /api/transfer/me/submit',
  'POST /api/graduation/me/apply',
  'POST /api/grades/sheets/:sectionId/submit',
  'POST /api/grades/changes',
  'POST /api/workflow/cases/:id/decide',
  'POST /api/apply/applications/:id/send',
  'POST /api/apply/applications/:id/confirm',
]);

const areaOf = (pathname) => pathname.split('/')[2] || '';
const AREAS = new Set([...FINAL_STEPS].map((step) => areaOf(step.split(' ')[1])));

const sleep = (ms) => new Promise((go) => { setTimeout(go, ms); });

function createStepPace({ minMs = MIN_STEP_MS, now = Date.now, wait = sleep } = {}) {
  const gap = Number.isFinite(minMs) && minMs >= 0 && minMs <= MOST_MS ? minMs : MIN_STEP_MS;
  const last = new Map();
  if (gap) {
    sweepEvery(() => {
      const t = now();
      for (const [key, at] of last) if (at + gap < t) last.delete(key);
    }, 30000);
  }
  const keyOf = (who, pathname) => (gap && who && AREAS.has(areaOf(pathname)) ? `${who}|${areaOf(pathname)}` : null);

  async function finalStep(who, pathname) {
    const key = keyOf(who, pathname);
    if (!key) return;
    const t = now();
    const start = Math.max(t, last.has(key) ? last.get(key) + gap : 0);
    if (start - t > gap * MOST_WAITING) throw new RateLimited('too_many_requests', Math.max(1, Math.ceil((start - t) / 1000)));
    last.set(key, start);
    if (start > t) await wait(start - t);
  }

  function stepDone(who, pathname) {
    const key = keyOf(who, pathname);
    if (key) last.set(key, Math.max(last.get(key) || 0, now()));
  }

  return { finalStep, stepDone, kept: () => last.size };
}

module.exports = { createStepPace, FINAL_STEPS, MIN_STEP_MS };
