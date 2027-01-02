// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { createTurns } = require('../../lib/turns');
const { HttpError } = require('../../lib/http');

const LOCK_WAIT = '20s';
const WAITING_MOST = 500;
const LOCK_TIMEOUT = '55P03';

const busy = () => Object.assign(new HttpError(503, 'try_again'), { retryAfter: 5 });

module.exports = function uploadsPostgres({ pool, poolSize }) {
  const half = Math.floor(poolSize / 2);
  const turns = createTurns({ atOnce: Math.max(1, half), waitingMost: WAITING_MOST, full: busy });

  return {
    async withUploadTurn(userId, fn) {
      if (half < 1) return fn();
      return turns.run(async () => {
        const client = await pool.connect();
        let lost;
        try {
          await client.query('BEGIN');
          await client.query(`SET LOCAL lock_timeout = '${LOCK_WAIT}'`);
          await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`upl|${userId}`]).catch((err) => {
            throw err.code === LOCK_TIMEOUT ? busy() : err;
          });
          return await fn();
        } finally {
          await client.query('ROLLBACK').catch((err) => { lost = err; });
          client.release(lost);
        }
      });
    },
  };
};
