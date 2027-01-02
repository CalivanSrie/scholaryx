// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const os = require('node:os');
const { peerAddress, connectPeer, ownCertificate } = require('./tls-peer');

const SETTING = 'SCX_LOG_TO';
const KEPT = 5000;
const LINE_MAX = 16000;
const WAITS = [1000, 5000, 15000, 60000];
const CONNECT_MS = 10000;
const SEVERITY = { error: 3, warn: 4, info: 6 };
const FACILITY = { server: 16, history: 13 };
const ASCII_NAME = /[^\x21-\x7e]/g;

function targetOf(env = process.env) {
  const raw = String(env[SETTING] || '').trim();
  if (!raw) return null;
  const to = peerAddress(raw);
  if (!to) throw Object.assign(new Error(`${SETTING} must look like tls://logs.example.edu:6514`), { code: 'log_to' });
  if (!to.secure && !to.local) throw Object.assign(new Error(`${SETTING}: only tls:// may leave this computer; tcp:// is for a log service on this computer`), { code: 'log_to' });
  if (to.secure) ownCertificate(env);
  return to;
}

function frameOf({ source, level, text, at }, host) {
  const priority = FACILITY[source] * 8 + SEVERITY[level];
  const body = Buffer.from(text, 'utf8');
  const head = `<${priority}>1 ${at} ${host} scholaryx ${process.pid} ${source} - \ufeff`;
  const message = Buffer.concat([Buffer.from(head, 'utf8'), body.length > LINE_MAX ? body.subarray(0, LINE_MAX) : body]);
  return Buffer.concat([Buffer.from(`${message.length} `), message]);
}

function createLogForward(to, { env = process.env, log = console, host = os.hostname(), waits = WAITS, kept = KEPT } = {}) {
  const name = (host || '-').replace(ASCII_NAME, '').slice(0, 255) || '-';
  let queue = [];
  let lost = 0;
  let socket = null;
  let ready = false;
  let failures = 0;
  let timer = null;
  let closed = false;
  let told = false;

  const put = (line) => socket.write(frameOf(line, name));

  function flush() {
    if (!ready) return;
    if (lost) {
      const missing = lost;
      lost = 0;
      put({ source: 'server', level: 'warn', at: new Date().toISOString(), text: `${missing} line(s) were not sent: the connection was away for too long. They are in the log and the history on the server.` });
    }
    while (queue.length && ready) if (!put(queue.shift())) break;
  }

  function again(reason) {
    if (!socket) return;
    socket.removeAllListeners();
    socket.on('error', () => {});
    socket.destroy();
    socket = null;
    ready = false;
    if (closed) return;
    if (!told) {
      told = true;
      log.warn(`[log] the log service does not take lines (${reason}); they wait here and are sent when it is back`);
    }
    timer = setTimeout(open, waits[Math.min(failures, waits.length - 1)]);
    timer.unref();
    failures += 1;
  }

  function open() {
    timer = null;
    try {
      socket = connectPeer(to, () => {
        socket.setTimeout(0);
        ready = true;
        failures = 0;
        if (told) log.warn('[log] the log service takes lines again');
        told = false;
        flush();
      }, env);
    } catch (err) {
      socket = { removeAllListeners() {}, on() {}, destroy() {} };
      again(err.code || 'error');
      return;
    }
    socket.unref();
    socket.setTimeout(CONNECT_MS, () => again('timeout'));
    socket.on('drain', flush);
    socket.on('data', () => {});
    socket.on('error', (err) => again(err.code || 'error'));
    socket.on('close', () => again('closed'));
  }

  function send(source, level, text) {
    if (closed) return;
    if (queue.length >= kept) {
      queue.shift();
      lost += 1;
    }
    queue.push({ source, level: SEVERITY[level] === undefined ? 'info' : level, at: new Date().toISOString(), text: String(text) });
    flush();
  }

  async function close(ms = 2000) {
    if (closed) return;
    flush();
    closed = true;
    clearTimeout(timer);
    if (!socket || !ready) {
      if (socket) socket.destroy();
      return;
    }
    await new Promise((resolve) => {
      const late = setTimeout(resolve, ms);
      socket.end(() => {
        clearTimeout(late);
        resolve();
      });
    });
    socket.destroy();
  }

  open();
  return { send, close, waiting: () => queue.length };
}

module.exports = { createLogForward, targetOf, frameOf, SETTING };
