'use strict';

const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const Module = require('node:module');

const setup = JSON.parse(process.env.K1_FAKE_PG || '{}');
const servers = Object.fromEntries(Object.entries(setup.dbs || {}).map(([k, names]) => [k, { dbs: new Set(names), locks: new Map() }]));
let nextId = 1;

const pgError = (code, message) => Object.assign(new Error(message), { code });
const note = (entry) => fs.appendFileSync(setup.log, `${JSON.stringify(entry)}\n`);

function targetOf(connectionString) {
  const u = new URL(connectionString);
  const host = `${u.hostname.toLowerCase()}:${u.port || '5432'}`;
  return { host, server: servers[(setup.hosts || {})[host]], serverName: (setup.hosts || {})[host], name: decodeURIComponent(u.pathname.slice(1)) };
}

function client(target) {
  const id = nextId++;
  const held = new Set();
  let tx = false;
  const free = () => {
    for (const key of held) if (target.server.locks.get(key) === id) target.server.locks.delete(key);
    held.clear();
  };
  const lockKey = (k) => `${target.name}|${k}`;
  return {
    async query(text, params = []) {
      if (!target.server) throw pgError('ECONNREFUSED', 'connect ECONNREFUSED');
      if (target.name !== 'postgres' && !target.server.dbs.has(target.name)) throw pgError('3D000', `database "${target.name}" does not exist`);
      const sql = String(text).replace(/\s+/g, ' ').trim();
      note({ server: target.serverName, db: target.name, sql: sql.slice(0, 80) });
      try {
        if (sql === 'BEGIN') {
          tx = true;
          return { rows: [] };
        }
        if (sql === 'COMMIT' || sql === 'ROLLBACK') {
          tx = false;
          return { rows: [] };
        }
        if (/current_database\(\)/.test(sql)) return { rows: [{ name: target.name }] };
        if (/pg_try_advisory_xact_lock/.test(sql)) {
          const key = lockKey(params[0]);
          const owner = target.server.locks.get(key);
          if (owner && owner !== id) return { rows: [{ ok: false }] };
          target.server.locks.set(key, id);
          held.add(key);
          return { rows: [{ ok: true }] };
        }
        if (/FROM pg_database WHERE datname/.test(sql)) return { rows: target.server.dbs.has(params[0]) ? [{ '?column?': 1 }] : [] };
        const made = /^CREATE DATABASE "([^"]+)"$/.exec(sql);
        if (made) {
          target.server.dbs.add(made[1]);
          return { rows: [] };
        }
        return { rows: [{ n: 0 }] };
      } finally {
        if (!tx) free();
      }
    },
    release() {
      tx = false;
      free();
    },
  };
}

class Pool extends EventEmitter {
  constructor({ connectionString }) {
    super();
    this.target = targetOf(connectionString);
  }

  async connect() {
    if (!this.target.server) throw pgError('ECONNREFUSED', 'connect ECONNREFUSED');
    return client(this.target);
  }

  async query(text, params) {
    const c = await this.connect();
    try {
      return await c.query(text, params);
    } finally {
      c.release();
    }
  }

  async end() {}
}

const fake = { Pool };
const load = Module._load;
Module._load = function loadWithFakePg(request, ...rest) {
  if (request === 'pg') return fake;
  return load.call(this, request, ...rest);
};
