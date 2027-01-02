// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');

module.exports = function togetherPostgres({ pool, ConflictError }) {
  const current = new AsyncLocalStorage();

  const stepNow = () => {
    const step = current.getStore();
    return step && !step.over ? step : null;
  };

  const within = (q, fn) => {
    const step = { q, tail: Promise.resolve(), over: false };
    return current.run(step, async () => {
      try {
        return await fn();
      } finally {
        await step.tail;
        step.over = true;
      }
    });
  };

  function inTurn(step, fn) {
    const run = step.tail.then(async () => {
      await step.q('SAVEPOINT scx_step');
      try {
        const out = await fn(step.q);
        await step.q('RELEASE SAVEPOINT scx_step');
        return out;
      } catch (err) {
        await step.q('ROLLBACK TO SAVEPOINT scx_step').catch(() => {});
        throw err;
      }
    });
    step.tail = run.catch(() => {});
    return run;
  }

  const rows = (text, params) => {
    const step = stepNow();
    return step ? inTurn(step, (q) => q(text, params)) : pool.query(text, params).then((r) => r.rows);
  };

  async function inTransaction(fn) {
    const step = stepNow();
    if (step) {
      await inTurn(step, (q) => within(q, () => fn(q)));
      return;
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await fn((text, params) => client.query(text, params).then((r) => r.rows));
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  const saveTogether = (own) => async (steps) => {
    const out = [];
    await inTransaction((q) => within(q, async () => {
      for (const [name, ...args] of steps) {
        const saved = await own[name](...args);
        if (name === 'updateCase' && !saved) throw new ConflictError('case');
        out.push(saved);
        if (out.length === 1 && saved && saved.existing === true) return;
      }
    }));
    return out;
  };

  return { rows, inTransaction, saveTogether };
};
