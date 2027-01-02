// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

function serve(answer) {
  let job = null;
  let parts = [];
  let got = 0;
  const go = () => {
    if (!job || got < job.size) return;
    const { task, options, size } = job;
    const buf = Buffer.concat(parts, got).subarray(0, size);
    job = null;
    parts = [];
    got = 0;
    process.send(answer({ task, options, buf }));
  };
  process.on('disconnect', () => process.exit(0));
  process.on('message', (message) => {
    job = message;
    go();
  });
  process.stdin.on('data', (chunk) => {
    parts.push(chunk);
    got += chunk.length;
    go();
  });
  process.send({ ready: true });
}

module.exports = { serve };
