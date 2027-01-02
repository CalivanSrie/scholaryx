// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const net = require('node:net');

const SSL_REQUEST = 80877103;
const int16 = (n) => { const b = Buffer.alloc(2); b.writeInt16BE(n); return b; };
const int32 = (n) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
const text = (s) => Buffer.from(`${s}\0`);
const message = (type, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from(type), int32(body.length + 4), body]);
};
const READY = message('Z', Buffer.from('I'));

const typeOf = (v) => (typeof v === 'boolean' ? 16 : typeof v === 'number' ? 23 : v && typeof v === 'object' ? 3802 : 25);
const shown = (v) => (typeof v === 'boolean' ? (v ? 't' : 'f') : typeof v === 'object' ? JSON.stringify(v) : String(v));

function rowsMessage(rows, extended) {
  const names = rows.length ? Object.keys(rows[0]) : [];
  const head = names.length
    ? message('T', int16(names.length), ...names.flatMap((name) => [text(name), int32(0), int16(0), int32(typeOf(rows[0][name])), int16(-1), int32(-1), int16(0)]))
    : extended ? message('n') : Buffer.alloc(0);
  const lines = rows.map((row) => message('D', int16(names.length), ...names.flatMap((name) => {
    if (row[name] === null || row[name] === undefined) return [int32(-1)];
    const value = Buffer.from(shown(row[name]));
    return [int32(value.length), value];
  })));
  return Buffer.concat([head, ...lines, message('C', text(`SELECT ${rows.length}`))]);
}

async function startFakePostgres({ answer = () => [] } = {}) {
  const connections = new Set();
  const seen = [];
  const server = net.createServer((socket) => {
    const conn = { socket, database: '', busy: 0, cut: () => socket.destroy() };
    connections.add(conn);
    socket.on('close', () => connections.delete(conn));
    socket.on('error', () => {});
    let buffer = Buffer.alloc(0);
    let started = false;
    let sql = '';
    let turn = Promise.resolve();
    const run = (query, extended) => {
      conn.busy += 1;
      seen.push(query);
      turn = turn.then(() => answer(query, conn)).then((rows) => {
        conn.busy -= 1;
        if (socket.destroyed) return;
        socket.write(Buffer.concat([...(extended ? [message('1'), message('2')] : []), rowsMessage(rows || [], extended), READY]));
      });
    };
    const start = () => {
      if (buffer.length < 8 || buffer.length < buffer.readInt32BE(0)) return false;
      const size = buffer.readInt32BE(0);
      if (buffer.readInt32BE(4) === SSL_REQUEST) socket.write('N');
      else {
        const words = buffer.toString('utf8', 8, size).split('\0');
        conn.database = words[words.indexOf('database') + 1] || '';
        started = true;
        socket.write(Buffer.concat([message('R', int32(0)), READY]));
      }
      buffer = buffer.subarray(size);
      return true;
    };
    const next = () => {
      if (!started) return start();
      if (buffer.length < 5 || buffer.length < buffer.readInt32BE(1) + 1) return false;
      const size = buffer.readInt32BE(1) + 1;
      const type = String.fromCharCode(buffer[0]);
      const body = buffer.subarray(5, size);
      buffer = buffer.subarray(size);
      if (type === 'Q') run(body.toString('utf8', 0, body.length - 1), false);
      else if (type === 'P') {
        const from = body.indexOf(0) + 1;
        sql = body.toString('utf8', from, body.indexOf(0, from));
      } else if (type === 'S') run(sql, true);
      else if (type === 'X') socket.end();
      return true;
    };
    socket.on('data', (data) => {
      buffer = Buffer.concat([buffer, data]);
      while (next());
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();
  return {
    port,
    seen,
    connections,
    url: (database = 'scx') => `postgres://scx:hidden-word@127.0.0.1:${port}/${database}`,
    cutIdle: () => [...connections].filter((c) => !c.busy).map((c) => c.cut()).length,
    close: () => new Promise((resolve) => {
      connections.forEach((c) => c.cut());
      server.close(resolve);
    }),
  };
}

module.exports = { startFakePostgres };
