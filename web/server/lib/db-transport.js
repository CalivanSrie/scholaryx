'use strict';

const LOCAL_NAMES = new Set(['', 'localhost', '127.0.0.1', '::1']);

function parsed(url) {
  try {
    const p = require('pg-connection-string').parse(String(url || ''));
    return { host: p.host || '', sslmode: p.sslmode || '', noVerify: Boolean(p.ssl && p.ssl.rejectUnauthorized === false) };
  } catch {
    try {
      const u = new URL(String(url || ''));
      const sslmode = u.searchParams.get('sslmode') || '';
      return { host: u.searchParams.get('host') || u.hostname.replace(/^\[|\]$/g, ''), sslmode, noVerify: sslmode === 'no-verify' };
    } catch {
      return null;
    }
  }
}

function dbTransport(url, pg = {}) {
  const p = parsed(url);
  if (!p) return { known: false, local: false, plain: !pg.ssl, unverified: false };
  const host = (p.host || process.env.PGHOST || '').trim().toLowerCase();
  const local = host.startsWith('/') || LOCAL_NAMES.has(host) || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
  const sslmode = String(p.sslmode).toLowerCase();
  const plain = !pg.ssl || sslmode === 'disable';
  const unverified = !plain && (pg.sslRejectUnauthorized === false || sslmode === 'no-verify' || p.noVerify);
  return { known: true, local, plain, unverified };
}

function refusePlainDb(url, pg, { live, label = 'database' }) {
  const t = dbTransport(url, pg);
  if (t.local) return t;
  if (t.plain && live) {
    const err = new Error(`The ${label} is on another computer and its connection is not encrypted (SCX_DB_SSL=off or sslmode=disable), and this is a live site, so the server does not start with it. Set SCX_DB_SSL=on (or on-noverify while you set up the certificate), or reach PostgreSQL at 127.0.0.1.`);
    err.code = 'db_not_encrypted';
    throw err;
  }
  if (t.plain) console.warn(`[security] the ${label} is on another computer and its connection is not encrypted (SCX_DB_SSL=off). A live site refuses to start like this.`);
  else if (t.unverified) console.warn(`[security] the ${label} connection is encrypted but its certificate is not checked (SCX_DB_SSL=on-noverify). Use SCX_DB_SSL=on once the certificate is in place.`);
  return t;
}

module.exports = { dbTransport, refusePlainDb };
