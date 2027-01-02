// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { errorText } = require('../lib/server-log');
const { givenUp } = require('../lib/job-run');
const { databaseTls } = require('../lib/tls-peer');

function watchPool(pool, label, log = console) {
  const told = new WeakSet();
  const lost = (err, client) => {
    if (client && told.has(client)) return;
    if (client) told.add(client);
    log.error(`[${label}] a connection to the database was lost; the server carries on and opens a new one when it needs it: ${errorText(err, { stack: false })}`);
  };
  pool.on('connect', (client) => client.on('error', (err) => lost(err, client)));
  pool.on('error', (err, client) => lost(err, client));
  return pool;
}

const WAIT_MS = 15 * 1000;
const NO_CONNECTION = /^(?:timeout exceeded when trying to connect|Connection terminated due to connection timeout)$/;
const isPoolBusy = (err) => err instanceof Error && NO_CONNECTION.test(err.message);

function openPool({ url, max, ssl, sslRejectUnauthorized, label, waitMs = WAIT_MS, log = console }) {
  const pg = require('pg');
  return stopLeftBehind(watchPool(new pg.Pool({
    connectionString: url,
    max,
    connectionTimeoutMillis: waitMs,
    ssl: databaseTls({ ssl, sslRejectUnauthorized }),
  }), label, log));
}

function stopLeftBehind(pool) {
  for (const name of ['query', 'connect']) {
    const from = Object.hasOwn(pool, name) ? { [name]: pool[name] } : Object.getPrototypeOf(pool);
    pool[name] = function askUnlessGivenUp(...args) {
      const err = givenUp();
      if (!err) return from[name].apply(this, args);
      const done = args.at(-1);
      if (typeof done !== 'function') return Promise.reject(err);
      done(err);
      return undefined;
    };
  }
  return pool;
}

module.exports = { openPool, watchPool, stopLeftBehind, isPoolBusy, WAIT_MS };
