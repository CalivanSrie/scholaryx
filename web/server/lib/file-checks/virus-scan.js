// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const net = require('node:net');
const { HttpError } = require('../http');
const { UploadRejected } = require('../uploads');
const { peerAddress, connectPeer } = require('../tls-peer');
const { isStrict } = require('../strict-mode');

const SETTING = 'SCX_CLAMAV';
const DEFAULT_PORT = 3310;
const LIMITS = { connectMs: 5000, scanMs: 50000, pingMs: 2000, atOnce: 8, answerBytes: 4096, chunkBytes: 1024 * 1024 };

function targetOf(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  if (/^\/[^\0]+$/.test(text)) return { path: text };
  const peer = /^tls:/i.test(text) ? peerAddress(text) : null;
  if (peer) return peer;
  const m = /^(?:\[([0-9a-f:.]+)\]|([a-z0-9](?:[a-z0-9._-]{0,251}[a-z0-9])?))(?::(\d{1,5}))?$/i.exec(text);
  const port = m && m[3] ? Number(m[3]) : DEFAULT_PORT;
  if (!m || port < 1 || port > 65535) return { invalid: true };
  return { host: m[1] || m[2], port };
}

function ask(target, write, { connectMs, totalMs, answerBytes }) {
  return new Promise((resolve, reject) => {
    let text = '';
    let connecting = null;
    let total = null;
    const connected = () => {
      clearTimeout(connecting);
      write(socket);
    };
    const socket = target.secure ? connectPeer(target, connected) : net.connect(target, connected);
    const finish = (err) => {
      clearTimeout(connecting);
      clearTimeout(total);
      socket.destroy();
      if (err) reject(err);
      else resolve(text.split('\0', 1)[0].trim());
    };
    const failed = (code) => finish(Object.assign(new Error(code), { code }));
    connecting = setTimeout(() => failed('connect_timeout'), connectMs);
    total = setTimeout(() => failed('answer_timeout'), totalMs);
    socket.on('data', (chunk) => {
      text += chunk.toString('latin1');
      if (text.includes('\0')) finish();
      else if (text.length > answerBytes) failed('answer_too_long');
    });
    socket.on('error', (err) => failed(err.code || 'connection_error'));
    socket.on('close', () => failed('no_answer'));
  });
}

function sendFile(socket, buf, chunkBytes) {
  socket.write('zINSTREAM\0');
  for (let at = 0; at < buf.length; at += chunkBytes) {
    const part = buf.subarray(at, at + chunkBytes);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(part.length);
    socket.write(size);
    socket.write(part);
  }
  socket.write(Buffer.alloc(4));
}

function createVirusScan({ env = process.env, log = console, ...given } = {}) {
  const limits = { ...LIMITS, ...given };
  let active = 0;
  const target = () => targetOf(env[SETTING]);
  const plain = (text) => String(text).replace(/[^\x20-\x7e]/g, '?').slice(0, 200);
  const down = (reason) => {
    log.error(`[virus-scan] a file was not accepted, the virus scanner did not check it: ${plain(reason)}`);
    return new HttpError(503, 'virus_scan_down');
  };

  async function scan(buf) {
    const to = target();
    if (!to && isStrict(env)) throw down(`strict mode takes no file while ${SETTING} is empty`);
    if (!to) return;
    if (to.invalid) throw down(`${SETTING} is not an address`);
    if (active >= limits.atOnce) throw new HttpError(503, 'file_check_busy');
    active += 1;
    let answer;
    try {
      answer = await ask(to, (socket) => sendFile(socket, buf, limits.chunkBytes), { connectMs: limits.connectMs, totalMs: limits.scanMs, answerBytes: limits.answerBytes });
    } catch (err) {
      throw down(err.code);
    } finally {
      active -= 1;
    }
    if (answer === 'stream: OK') return;
    const found = /^stream: (.+) FOUND$/.exec(answer);
    if (!found) throw down(answer || 'no_answer');
    log.warn(`[virus-scan] an upload was refused: ${plain(found[1])}`);
    throw new UploadRejected(422, 'file_infected');
  }

  async function state() {
    const to = target();
    if (!to) return null;
    if (to.invalid) return 'virus_scan_bad_setting';
    try {
      const answer = await ask(to, (socket) => socket.write('zPING\0'), { connectMs: limits.pingMs, totalMs: limits.pingMs, answerBytes: limits.answerBytes });
      return answer === 'PONG' ? 'virus_scan_ok' : 'virus_scan_bad_answer';
    } catch {
      return 'virus_scan_unreachable';
    }
  }

  return { scan, state };
}

module.exports = { createVirusScan, targetOf, SETTING, LIMITS };
