'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { keepOwnerOnly } = require('../owner-only');
const { samplePg } = require('./sealed-sample');
const { errorText } = require('../server-log');
const { WAIT_MS } = require('../../db/pool');
const { databaseTls } = require('../tls-peer');

function binary(name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const candidates = [
    process.env.PG_BIN && path.join(process.env.PG_BIN, exe),
    ...(process.platform === 'win32'
      ? ['17', '16', '15'].map((v) => path.join('C:\\Program Files\\PostgreSQL', v, 'bin', exe))
      : []),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || exe;
}

function pgDump() {
  return binary('pg_dump');
}

function pgRestore() {
  return binary('pg_restore');
}

function dumpSslEnv(opts, env = process.env) {
  if (!opts.ssl) return { PGSSLMODE: 'disable' };
  const own = env.SCX_TLS_CERT && env.SCX_TLS_KEY ? { PGSSLCERT: env.SCX_TLS_CERT, PGSSLKEY: env.SCX_TLS_KEY } : {};
  if (opts.sslRejectUnauthorized === false) return { PGSSLMODE: 'require', ...own };
  return { PGSSLMODE: 'verify-full', PGSSLROOTCERT: env.PGSSLROOTCERT || env.SCX_TLS_CA || 'system', ...own };
}

function makeBackupDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  keepOwnerOnly(dir);
}

function startDumpFile(dir, name) {
  const part = path.join(dir, `.${name}.part`);
  fs.rmSync(part, { force: true });
  fs.closeSync(fs.openSync(part, 'wx', 0o600));
  return part;
}

function badUrl() {
  const err = new Error('bad_db_url');
  err.code = 'bad_db_url';
  return err;
}

function target(raw) {
  const m = /^(postgres(?:ql)?:\/\/)([^/?#]*)([^#]*)$/i.exec(String(raw || ''));
  if (!m) throw badUrl();
  const [, scheme, authority, tail] = m;
  const at = authority.lastIndexOf('@');
  const userinfo = at < 0 ? '' : authority.slice(0, at);
  const hosts = at < 0 ? authority : authority.slice(at + 1);
  const colon = userinfo.indexOf(':');
  const user = colon < 0 ? userinfo : userinfo.slice(0, colon);
  const decode = (v) => {
    try {
      return decodeURIComponent(v);
    } catch {
      throw badUrl();
    }
  };
  let password = colon < 0 ? '' : decode(userinfo.slice(colon + 1));
  const q = tail.indexOf('?');
  const pathPart = q < 0 ? tail : tail.slice(0, q);
  const params = q < 0 ? [] : tail.slice(q + 1).split('&').filter(Boolean);
  const kept = params.filter((p) => {
    const eq = p.indexOf('=');
    if (decode(eq < 0 ? p : p.slice(0, eq)) !== 'password') return true;
    if (!password) password = decode((eq < 0 ? '' : p.slice(eq + 1)).replace(/\+/g, ' '));
    return false;
  });
  const dbname = `${scheme}${user ? `${user}@` : ''}${hosts}${pathPart}${kept.length ? `?${kept.join('&')}` : ''}`;
  return { dbname, password };
}

function dumpArgs(raw, part) {
  return ['--format=custom', '--compress=6', '--no-owner', `--file=${part}`, `--dbname=${target(raw).dbname}`];
}

function testRestoreArgs(raw, file) {
  return ['--clean', '--if-exists', '--no-owner', `--dbname=${target(raw).dbname}`, file];
}

function liveRestoreArgs(raw, file) {
  return ['--clean', '--if-exists', '--single-transaction', `--dbname=${target(raw).dbname}`, file];
}

function childEnv(raw, opts = {}, env = process.env) {
  const { password } = target(raw);
  return { ...env, ...(password ? { PGPASSWORD: password } : {}), ...dumpSslEnv(opts, env) };
}

function runTool(file, args, env, { spawnImpl = spawn, timeoutMs = 6 * 60 * 60 * 1000 } = {}) {
  return new Promise((resolve) => {
    let child;
    let settled = false;
    const finish = (out) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(out);
    };
    const timer = setTimeout(() => {
      try {
        if (child) child.kill('SIGTERM');
      } catch {
        child = null;
      }
      finish({ ok: false, code: 'timed_out' });
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    try {
      child = spawnImpl(file, args, { env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    } catch {
      finish({ ok: false, code: 'not_started' });
      return;
    }
    if (child.stderr && typeof child.stderr.on === 'function') child.stderr.on('data', () => {});
    child.on('error', () => finish({ ok: false, code: 'not_started' }));
    child.on('close', (status) => finish(status === 0 ? { ok: true, code: '' } : { ok: false, code: 'exit_failed' }));
  });
}

function openClient(raw, opts = {}) {
  const { Client } = require('pg');
  const client = new Client({ connectionString: raw, ssl: databaseTls(opts), connectionTimeoutMillis: WAIT_MS });
  client.on('error', (err) => console.error(`[backups] a connection to the database was lost: ${errorText(err, { stack: false })}`));
  return client;
}

const TABLE = /^scx_[a-z0-9_]{1,60}$/;

async function countTables(client) {
  const listed = await client.query("SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name LIKE 'scx\\_%' ORDER BY table_name");
  const tables = {};
  for (const row of listed.rows) {
    const name = String(row.name);
    if (!TABLE.test(name)) continue;
    const r = await client.query(`SELECT count(*)::bigint AS n FROM "${name}"`);
    tables[name] = Number(r.rows[0].n) || 0;
  }
  return tables;
}

function schemaTables(file) {
  const text = fs.readFileSync(file, 'utf8');
  return [...new Set([...text.matchAll(/CREATE TABLE IF NOT EXISTS (scx_[a-z0-9_]+)/gi)].map((m) => m[1].toLowerCase()))].sort();
}

function codeError(code) {
  const err = new Error(code);
  err.code = code;
  return err;
}

async function withClient(clientImpl, raw, opts, fn) {
  const client = clientImpl(raw, opts);
  const close = () => Promise.resolve().then(() => client.end()).catch(() => null);
  try {
    await client.connect();
  } catch {
    await close();
    return fn(null);
  }
  try {
    return await fn(client);
  } finally {
    await close();
  }
}

const driver = {
  name: 'postgres',
  ext: 'dump',
  minBytes: 100,
  supported: (db) => Boolean(db) && db.name === 'postgres',
  async make({ part, url, opts = {}, spawnImpl, clientImpl = openClient, env = process.env }) {
    const run = await runTool(pgDump(), dumpArgs(url, part), childEnv(url, opts, env), { spawnImpl });
    if (!run.ok) throw codeError(run.code === 'not_started' ? 'dump_not_started' : 'dump_failed');
    const tables = await withClient(clientImpl, url, opts, async (client) => {
      if (!client) return {};
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const out = await countTables(client);
        await client.query('COMMIT');
        return out;
      } catch {
        try {
          await client.query('ROLLBACK');
        } catch {
          return {};
        }
        return {};
      }
    });
    return { tables };
  },
  async test({ file, url, opts = {}, spawnImpl, clientImpl = openClient, schemaFile, expectName, env = process.env }) {
    const expected = schemaTables(schemaFile);
    return withClient(clientImpl, url, opts, async (client) => {
      if (!client) return { ok: false, tables: {}, missing: [], error: 'test_db_unreachable' };
      const named = await client.query('SELECT current_database() AS name');
      if (!named.rows[0] || named.rows[0].name !== expectName) return { ok: false, tables: {}, missing: [], error: 'wrong_database' };
      const empty = () => client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
      await empty();
      try {
        const run = await runTool(pgRestore(), testRestoreArgs(url, file), childEnv(url, opts, env), { spawnImpl });
        const tables = await countTables(client);
        const missing = expected.filter((t) => !(t in tables));
        const error = !run.ok ? (run.code === 'not_started' ? 'restore_not_started' : 'restore_failed') : missing.length ? 'tables_missing' : null;
        if (error) return { ok: false, tables, missing, error };
        const sealed = await samplePg(client);
        return { ok: sealed.failed === 0, tables, missing, error: sealed.failed ? 'sealed_unreadable' : null, sealed };
      } finally {
        await empty();
      }
    });
  },
};

module.exports = {
  pgDump, pgRestore, dumpSslEnv, makeBackupDir, startDumpFile, target, dumpArgs, testRestoreArgs, liveRestoreArgs, childEnv, runTool, openClient, countTables, schemaTables, TABLE, driver,
};
