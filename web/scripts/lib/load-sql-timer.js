'use strict';

/**
 * Loaded into the server by scripts/load-test.js (node --require). It times every SQL statement the server
 * sends through `pg` and counts the statements each HTTP request makes (the request names its route in the
 * X-Load-Route header). Every few seconds and at exit it writes the totals to SCX_LOAD_SQL_OUT as JSON.
 * Nothing here changes what the server answers. Never load it on a site people use.
 */

const fs = require('node:fs');
const http = require('node:http');
const { AsyncLocalStorage, AsyncResource } = require('node:async_hooks');

const out = process.env.SCX_LOAD_SQL_OUT;
if (out) {
  const als = new AsyncLocalStorage();
  const statements = new Map();
  const routes = new Map();
  const traced = process.env.SCX_LOAD_SQL_STACK ? new RegExp(process.env.SCX_LOAD_SQL_STACK) : null;
  const shape = (text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 400);

  const pg = require('pg');
  const poolQuery = pg.Pool.prototype.query;
  pg.Pool.prototype.query = function tracedQuery(config) {
    const text = typeof config === 'string' ? config : config && config.text;
    if (traced && traced.test(String(text || '').replace(/\s+/g, ' '))) {
      const key = shape(text);
      const s = statements.get(key) || { sql: key, calls: 0, totalMs: 0, maxMs: 0, routes: {} };
      const stack = new Error().stack.split('\n').slice(2, 14).map((l) => l.trim()).join(' < ');
      s.stacks = s.stacks || {};
      s.stacks[stack] = (s.stacks[stack] || 0) + 1;
      statements.set(key, s);
    }
    return poolQuery.apply(this, arguments);
  };
  const connect = pg.Pool.prototype.connect;
  pg.Pool.prototype.connect = function boundConnect(callback) {
    return connect.call(this, typeof callback === 'function' ? AsyncResource.bind(callback) : callback);
  };
  const original = pg.Client.prototype.query;
  pg.Client.prototype.query = function timedQuery(config, values, callback) {
    const text = typeof config === 'string' ? config : config && config.text;
    const started = process.hrtime.bigint();
    const store = als.getStore();
    if (store) store.n += 1;
    const note = (err, res) => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      const key = shape(text);
      const s = statements.get(key) || { sql: key, calls: 0, totalMs: 0, maxMs: 0, routes: {} };
      s.calls += 1;
      s.rows = (s.rows || 0) + (res && Array.isArray(res.rows) ? res.rows.length : 0);
      s.totalMs += ms;
      if (ms > s.maxMs) s.maxMs = ms;
      if (store && store.route) s.routes[store.route] = (s.routes[store.route] || 0) + 1;
      statements.set(key, s);
    };
    if (typeof values === 'function') {
      const done = values;
      return original.call(this, config, (...a) => { note(...a); done(...a); });
    }
    if (typeof callback === 'function') {
      const done = callback;
      return original.call(this, config, values, (...a) => { note(...a); done(...a); });
    }
    if (config && typeof config.callback === 'function') {
      const done = config.callback;
      config.callback = (...a) => { note(...a); done(...a); };
      return original.call(this, config, values, callback);
    }
    const result = original.call(this, config, values, callback);
    if (result && typeof result.then === 'function') result.then((res) => note(null, res), (err) => note(err));
    return result;
  };

  const emit = http.Server.prototype.emit;
  http.Server.prototype.emit = function withStore(event, req, res) {
    if (event !== 'request' || !req || !res) return emit.apply(this, arguments);
    const route = String(req.headers['x-load-route'] || '').slice(0, 80);
    const store = { route, n: 0 };
    res.once('finish', () => {
      if (!route) return;
      const r = routes.get(route) || { route, requests: 0, queries: 0, maxQueries: 0 };
      r.requests += 1;
      r.queries += store.n;
      if (store.n > r.maxQueries) r.maxQueries = store.n;
      routes.set(route, r);
    });
    return als.run(store, () => emit.apply(this, arguments));
  };

  const save = () => {
    try {
      fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), statements: [...statements.values()], routes: [...routes.values()] }));
    } catch {}
  };
  setInterval(save, 3000).unref();
  process.on('exit', save);
}
