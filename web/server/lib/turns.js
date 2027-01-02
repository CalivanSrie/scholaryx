// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

function createTurns({ atOnce, waitingMost, full = () => new Error('busy') }) {
  const waiting = [];
  let inside = 0;

  function leaveOnce() {
    let left = false;
    return () => {
      if (left) return;
      left = true;
      const next = waiting.shift();
      if (next) next.go(leaveOnce());
      else inside -= 1;
    };
  }

  async function enter({ first = false, patient = false }) {
    if (inside < atOnce) {
      inside += 1;
      return leaveOnce();
    }
    if (!patient && waiting.length >= waitingMost) throw full();
    return new Promise((go) => {
      const at = first ? waiting.findIndex((w) => !w.first) : -1;
      waiting.splice(at < 0 ? waiting.length : at, 0, { go, first });
    });
  }

  async function run(work, options = {}) {
    const leave = await enter(options);
    try {
      return await work();
    } finally {
      leave();
    }
  }

  return { run, inside: () => inside, waiting: () => waiting.length };
}

module.exports = { createTurns };
