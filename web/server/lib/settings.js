'use strict';

/**
 * Settings the admin changes from the back office, plus secrets (keys, passwords).
 *
 * Everything lives in a private folder OUTSIDE the web project, so it is never served
 * and never committed: by default ../scholaryx-private next to web/.
 * Move it with the SCX_PRIVATE_DIR environment variable (e.g. /etc/scholaryx).
 *
 *   secrets.env        secrets (LOADABLE_SECRETS below), loaded into process.env at start-up
 *   settings.json      admin changes, layered over config/app.json
 *   admin-audit.log    who changed what, and when (never the secret values)
 *
 * Real environment variables always win over secrets.env and cannot be changed from the back office.
 * Switches that change how the server behaves (SCX_TRUST_PROXY, SCX_TWO_FACTOR_ROLES, SCX_PUBLIC_URL, folders…)
 * are the installer's: they are read from .env or the real environment only, never from secrets.env, so the back
 * office (which writes secrets.env) cannot turn off a protection or send reset links elsewhere.
 */

const fs = require('node:fs');
const path = require('node:path');
const { keepOwnerOnly, makePrivateDir } = require('./owner-only');
const { withFileLock, renameOver, shareFolder, LockBusyError } = require('./file-lock');
const { logSafe } = require('./log-text');
const { nowServing } = require('./request-context');
const crypto = require('node:crypto');

// What the back office may set and remove (Admin → Secrets, and the university sign-in's client secret).
const EDITABLE_SECRETS = new Set([
  'SCX_SMTP_URL', 'SCX_MAIL_FROM', 'SCX_SSO_CLIENT_SECRET', 'SCX_TURNSTILE_SITE_KEY', 'SCX_TURNSTILE_SECRET_KEY',
  'SCX_ANTHROPIC_API_KEY', 'SCX_DIRSYNC_MS_SECRET', 'SCX_DIRSYNC_GOOGLE_KEY',
]);
// What secrets.env may hold: the above, keys the server makes on first start (vault.js, signing.js, messages.js),
// and database addresses with their passwords, which only the installer writes there.
const LOADABLE_SECRETS = new Set([
  ...EDITABLE_SECRETS,
  'SCX_FILES_KEY', 'SCX_2FA_KEY', 'SCX_SIGNING_KEY', 'SCX_FORM_KEY', 'SCX_AUDIT_KEY', 'SCX_RECORDS_KEY',
  'SCX_DB_URL', 'SCX_DB_TEST_URL', 'SCX_DB_VIEWER_URL', 'SCX_RESTORE_TEST_DB_URL', 'SCX_BACKUP_KEY',
  'SCX_ADMISSIONS_KEY', 'SCX_ADMISSIONS_DB_URL', 'SCX_ADMISSIONS_DB_TEST_URL',
  'SCX_FILES_KEY_PREVIOUS', 'SCX_2FA_KEY_PREVIOUS', 'SCX_RECORDS_KEY_PREVIOUS', 'SCX_ADMISSIONS_KEY_PREVIOUS',
  'SCX_SIGNING_KEY_PREVIOUS', 'SCX_AUDIT_KEY_PREVIOUS',
]);
const ROTATING_SECRETS = new Set([
  'SCX_FILES_KEY', 'SCX_2FA_KEY', 'SCX_RECORDS_KEY', 'SCX_ADMISSIONS_KEY', 'SCX_FORM_KEY', 'SCX_SIGNING_KEY', 'SCX_AUDIT_KEY',
  'SCX_FILES_KEY_PREVIOUS', 'SCX_2FA_KEY_PREVIOUS', 'SCX_RECORDS_KEY_PREVIOUS', 'SCX_ADMISSIONS_KEY_PREVIOUS', 'SCX_SIGNING_KEY_PREVIOUS', 'SCX_AUDIT_KEY_PREVIOUS',
]);
// Names an older version kept in secrets.env and nothing reads any more: left in the file, without a warning.
const RETIRED_SECRETS = new Set(['SCX_CYBERMAIL_API_KEY']);
// Keys made on first start that lock data: uploads and two-step secrets (server/lib/vault.js), signatures (signing.js).
const LOCKED_SECRETS = new Set(['SCX_FILES_KEY', 'SCX_2FA_KEY', 'SCX_SIGNING_KEY', 'SCX_AUDIT_KEY', 'SCX_RECORDS_KEY', 'SCX_ADMISSIONS_KEY', 'SCX_FILES_KEY_PREVIOUS', 'SCX_2FA_KEY_PREVIOUS', 'SCX_RECORDS_KEY_PREVIOUS', 'SCX_ADMISSIONS_KEY_PREVIOUS', 'SCX_SIGNING_KEY_PREVIOUS', 'SCX_AUDIT_KEY_PREVIOUS']);
const AUDIT_STARTS = new Set(['audit_rotated', 'audit_key_changed']);
const AUDIT_KEY = 'SCX_AUDIT_KEY';
const AUDIT_MAX_BYTES = 20 * 1024 * 1024;
const AUDIT_KEEP_FILES = 25;
const AUDIT_FULL_CHECK_MS = 10 * 60 * 1000;
const ROTATED_AUDIT = /^admin-audit\.\d{8}T\d{9}Z\.log$/;
const WAITING_AUDIT = /^admin-audit\.\d{13}-[0-9a-f-]{36}\.wait$/;
const WAITING_AT_ONCE = 200;
const WAITING_LOOK_BACK = 1000;
const WAITING_RETRY_MS = 30 * 1000;
const SAVE_WAIT_MS = 10 * 1000;
const AUDIT_WAIT_MS = 20 * 1000;
const AUDIT_BUSY_MS = 60 * 1000;
const AUDIT_BUSY_WAIT_MS = 200;
const RETRY_AFTER_SECONDS = 10;

function privateDirFor(root) {
  return path.resolve(process.env.SCX_PRIVATE_DIR || path.join(root, '..', 'scholaryx-private'));
}

/**
 * One value of a KEY=value line. A quoted value keeps everything inside its quotes ("#" too) and may be
 * followed by a comment. An unquoted value ends at a "#" with a space before it, so "KEY=value # note" is
 * "value", while an address such as https://host/#/login or a password like pass#word stays whole.
 */
function envValue(rest) {
  if (/^\s+#/.test(rest)) return ''; // "KEY= # note": no value, only a comment
  const text = rest.trim();
  const q = text[0];
  if (q === '"' || q === "'") {
    let end = -1;
    for (let i = 1; i < text.length; i++) {
      if (q === '"' && text[i] === '\\') {
        i += 1; // an escaped character, such as \" inside the quotes
        continue;
      }
      if (text[i] === q) {
        end = i;
        break;
      }
    }
    const after = end > 0 ? text.slice(end + 1) : null;
    if (after === '' || /^\s+#/.test(after || '')) {
      const quoted = text.slice(0, end + 1);
      if (q === "'") return quoted.slice(1, -1);
      try {
        return JSON.parse(quoted);
      } catch {
        return quoted.slice(1, -1);
      }
    }
  }
  const comment = /\s#/.exec(text);
  return (comment ? text.slice(0, comment.index) : text).trim();
}

function parseEnv(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 1) continue;
    out[line.slice(0, i).trim()] = envValue(line.slice(i + 1));
  }
  return out;
}

function serializeEnv(values) {
  const lines = [
    '# Scholaryx secrets. Managed from the admin back office (/console).',
    '# Keep this file private: never inside public/, never in git.',
    ...Object.keys(values).sort().map((k) => `${k}=${JSON.stringify(values[k])}`),
  ];
  return `${lines.join('\n')}\n`;
}

/** A name secrets.env may hold (and the server may write there). */
const isSecretName = (name) => typeof name === 'string' && LOADABLE_SECRETS.has(name);
/** A name the back office may set or remove. */
const isEditableSecret = (name) => typeof name === 'string' && EDITABLE_SECRETS.has(name);

// Names an installer's .env file may set (see .env.example at the top of the repository).
const DOTENV_NAME = /^(SCX_[A-Z0-9_]{1,60}|PORT|HOST|PG_BIN)$/;

/**
 * Reads the installer's .env file: web/.env first, then .env one folder up (the repository root).
 * Only SCX_*, PORT, HOST and PG_BIN are taken, and real environment variables always win.
 * Returns the files that were read.
 */
function loadDotEnv(root) {
  const read = [];
  if (process.env.SCX_NO_DOTENV === '1') return read; // automated checks must not pick up an installer's .env
  for (const file of [path.join(root, '.env'), path.join(root, '..', '.env')]) {
    if (!fs.existsSync(file)) continue;
    read.push(file);
    for (const [key, value] of Object.entries(parseEnv(fs.readFileSync(file, 'utf8')))) {
      if (DOTENV_NAME.test(key) && process.env[key] === undefined && value !== '') process.env[key] = value;
    }
  }
  return read;
}

const FILE_SUFFIX = '_FILE';
const SECRET_FILE_BYTES = 64 * 1024;

function secretFrom(name, file) {
  const refuse = (why) => Object.assign(new Error(`${name}${FILE_SUFFIX}: ${why}`), { code: 'secret_file' });
  if (!path.isAbsolute(file)) throw refuse('give the full path of the file that holds the secret');
  let text;
  try {
    if (fs.statSync(file).size > SECRET_FILE_BYTES) throw refuse('the file is too large for a secret');
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw err.code === 'secret_file' ? err : refuse(`the file cannot be read (${err.code || 'error'})`);
  }
  const value = text.replace(/^\ufeff/, '').replace(/\r?\n$/, '');
  if (!value.trim() || value.includes('\0')) throw refuse('the file holds no usable text');
  return value;
}

function loadSecretFiles(env = process.env) {
  for (const key of Object.keys(env)) {
    const name = key.endsWith(FILE_SUFFIX) ? key.slice(0, -FILE_SUFFIX.length) : '';
    if (!isSecretName(name) || !env[key]) continue;
    const value = secretFrom(name, env[key]);
    if (env[name] && env[name] !== value) throw Object.assign(new Error(`${name} and ${key} are both set, to different secrets: keep one of them`), { code: 'secret_file' });
    env[name] = value;
  }
}

/** Call before anything reads process.env. Loads .env (installer), then the private secrets.env. */
function loadSecretsEnv(root) {
  const dotEnvFiles = loadDotEnv(root);
  loadSecretFiles();
  const dir = privateDirFor(root);
  const file = path.join(dir, 'secrets.env');
  const external = new Set(Object.keys(process.env).filter(isSecretName));
  const fileValues = fs.existsSync(file) ? parseEnv(fs.readFileSync(file, 'utf8')) : {};
  for (const [key, value] of Object.entries(fileValues)) {
    if (isSecretName(key)) {
      if (!external.has(key)) process.env[key] = value;
    } else if (!RETIRED_SECRETS.has(key)) {
      const name = key.replace(/[^\w.-]/g, '?').slice(0, 80); // only the name, never the value
      console.warn(`[settings] ${name} in secrets.env is ignored: it is not a secret (set it in .env)`);
    }
  }
  return { dir, file, external, fileValues, dotEnvFiles };
}

// Keys that reach Object.prototype (or a constructor) when merged. A saved settings file or a value sent to the
// back office must never change how every object in the server behaves, so these are dropped wherever settings
// are read, copied or merged. No real setting uses these names.
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const dropUnsafe = (key, value) => (UNSAFE_KEYS.has(key) ? undefined : value);
const clone = (v) => JSON.parse(JSON.stringify(v), dropUnsafe);

function deepMerge(base, extra) {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return base;
  for (const [k, v] of Object.entries(extra)) {
    if (UNSAFE_KEYS.has(k)) continue;
    const own = Object.prototype.hasOwnProperty.call(base, k);
    if (v && typeof v === 'object' && !Array.isArray(v) && own && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      deepMerge(base[k], v);
    } else {
      base[k] = clone(v);
    }
  }
  return base;
}

function savedView(appConfig, dir) {
  const file = path.join(dir, 'settings.json');
  const overrides = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8'), dropUnsafe) : {};
  return deepMerge(clone(appConfig), overrides);
}

class SettingsError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function settingsBusy() {
  const { HttpError } = require('./http');
  return Object.assign(new HttpError(503, 'settings_busy'), { retryAfter: RETRY_AFTER_SECONDS });
}

const secretsOfFile = new WeakMap();

function sharedSecrets(fileValues) {
  if (!secretsOfFile.has(fileValues)) secretsOfFile.set(fileValues, Object.fromEntries(Object.entries(fileValues).filter(([k]) => isSecretName(k))));
  return secretsOfFile.get(fileValues);
}

let copyHistoryTo = null;
const copyHistory = (send) => { copyHistoryTo = send; };

function createSettings({ appConfig, envState, audit: auditOptions = {}, secrets: secretsOptions = null, lock: lockOptions = {} }) {
  const { dir, file: secretsFile, external } = envState;
  const readOnlySecrets = Boolean(secretsOptions && secretsOptions.readOnly);
  const secretOf = secretsOptions && typeof secretsOptions.get === 'function' ? (name) => secretsOptions.get(name) || '' : (name) => process.env[name] || '';
  const fileSecrets = sharedSecrets(envState.fileValues);
  // Lines that are not loaded stay in the file as they were when it is written again.
  let fileOther = Object.fromEntries(Object.entries(envState.fileValues).filter(([k]) => !isSecretName(k)));
  const lockWait = (usual) => (Number(lockOptions.waitMs) >= 0 ? Number(lockOptions.waitMs) : usual);
  let secretsStillHeld = () => {};
  let auditStillHeld = () => {};
  const writeSecrets = () => {
    if (readOnlySecrets) throw new SettingsError('secrets_read_only');
    secretsStillHeld();
    writePrivate(secretsFile, serializeEnv({ ...fileOther, ...fileSecrets }));
  };
  const settingsFile = path.join(dir, 'settings.json');
  const previousSettingsFile = path.join(dir, 'settings.previous.json');
  const auditFile = path.join(dir, 'admin-audit.log');
  // Once made, these keys stay: a new value would leave every encrypted upload and two-step secret unreadable
  // (or every signature looking edited), and removing one would store new uploads unencrypted. They may be
  // filled in when missing (restoring a backup); to really change one, edit secrets.env with the server stopped.
  const isLocked = (name) => LOCKED_SECRETS.has(name) && Boolean(fileSecrets[name]);

  // Change history as a hash chain: each line's hash covers its content and the previous hash.
  const auditHash = (e) => {
    const { hash, mac, ...rest } = e; // eslint-disable-line no-unused-vars
    return crypto.createHash('sha256').update(JSON.stringify(rest)).digest('base64url');
  };
  const headFile = path.join(dir, 'admin-audit.head');
  const maxBytes = Number(auditOptions.maxBytes) > 0 ? Number(auditOptions.maxBytes) : AUDIT_MAX_BYTES;
  const keepFiles = Number.isInteger(auditOptions.keepFiles) && auditOptions.keepFiles >= 0 ? auditOptions.keepFiles : AUDIT_KEEP_FILES;
  const fullCheckMs = Number(auditOptions.fullCheckMs) >= 0 ? Number(auditOptions.fullCheckMs) : AUDIT_FULL_CHECK_MS;
  const keyNow = () => secretOf(AUDIT_KEY);
  function auditKey() {
    if (keyNow() || readOnlySecrets) return keyNow();
    try {
      changeSecrets(() => {
        if (keyNow()) return;
        const value = crypto.randomBytes(32).toString('base64url');
        fileSecrets[AUDIT_KEY] = value;
        writeSecrets();
        process.env[AUDIT_KEY] = value;
        console.log(`[settings] created ${AUDIT_KEY} in the private secrets — back up the private folder`);
      });
    } catch (err) {
      if (err.code === 'settings_busy') throw err;
      delete fileSecrets[AUDIT_KEY];
      console.warn(`[settings] could not create ${AUDIT_KEY} (${err.code || err.message}); the change history is written without a seal`);
    }
    return keyNow();
  }
  const sealOf = (key, text) => crypto.createHmac('sha256', key).update(text).digest('base64url');
  const sameText = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length
    && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const headSeal = (key, line, hash) => sealOf(key, `head|${line}|${hash}`);
  function readHead() {
    try {
      const h = JSON.parse(fs.readFileSync(headFile, 'utf8'));
      return h && Number.isInteger(h.line) && h.line > 0 && typeof h.hash === 'string' ? h : { bad: true };
    } catch (err) {
      return err.code === 'ENOENT' ? null : { bad: true };
    }
  }

  const freshScan = () => ({
    offset: 0, lines: 0, chained: 0, signed: 0, prev: '', lastHash: '', brokenAt: null, reason: '', recent: [], tail: '',
  });
  function scanLine(st, raw, key) {
    st.lines += 1;
    let e;
    try {
      e = JSON.parse(raw);
    } catch {
      e = null;
    }
    if (e && typeof e.hash === 'string') st.lastHash = e.hash;
    if (st.brokenAt !== null) return;
    const broken = (reason) => {
      st.brokenAt = st.lines;
      st.reason = reason;
    };
    if (!e || typeof e !== 'object') return broken('unreadable');
    if (!e.hash) {
      if (st.chained) broken('unchained');
      return;
    }
    if (e.mac !== undefined) {
      if (!key) return broken('key_missing');
      if (!sameText(sealOf(key, e.hash), e.mac)) return broken('bad_seal');
    } else if (st.signed) {
      return broken('unsealed');
    }
    const rotatedStart = st.lines === 1 && AUDIT_STARTS.has(e.action) && e.mac !== undefined;
    if ((e.prev !== st.prev && !rotatedStart) || auditHash(e) !== e.hash) return broken('chain');
    st.prev = e.hash;
    st.chained += 1;
    if (e.mac !== undefined) {
      st.signed += 1;
      st.recent.push([st.lines, e.hash]);
      if (st.recent.length > 16) st.recent.shift();
    }
  }
  function feedLines(st, carry, chunk, key) {
    let buf = Buffer.concat([carry, chunk]);
    let nl = buf.indexOf(10);
    while (nl >= 0) {
      const raw = buf.subarray(0, nl).toString('utf8');
      st.offset += nl + 1;
      if (raw.trim()) {
        scanLine(st, raw, key);
        st.tail = raw;
      }
      buf = buf.subarray(nl + 1);
      nl = buf.indexOf(10);
    }
    return Buffer.from(buf);
  }
  function scanFrom(st, fd, size, key) {
    const chunk = Buffer.alloc(Math.min(1024 * 1024, Math.max(1, size - st.offset)));
    let carry = Buffer.alloc(0);
    let pos = st.offset;
    while (pos < size) {
      const n = fs.readSync(fd, chunk, 0, Math.min(chunk.length, size - pos), pos);
      if (n <= 0) break;
      pos += n;
      carry = feedLines(st, carry, chunk.subarray(0, n), key);
    }
    return carry.toString('utf8');
  }
  async function scanAllInTurns(key) {
    const st = freshScan();
    const fh = await fs.promises.open(auditFile, 'r');
    try {
      const { size } = await fh.stat();
      const chunk = Buffer.alloc(Math.min(256 * 1024, Math.max(1, size)));
      let carry = Buffer.alloc(0);
      let pos = 0;
      while (pos < size) {
        const { bytesRead } = await fh.read(chunk, 0, Math.min(chunk.length, size - pos), pos);
        if (bytesRead <= 0) break;
        pos += bytesRead;
        carry = feedLines(st, carry, chunk.subarray(0, bytesRead), key);
      }
    } finally {
      await fh.close();
    }
    return st;
  }
  function checkHead(st, key) {
    if (st.brokenAt !== null) return;
    const head = readHead();
    const fail = (reason, at) => {
      st.brokenAt = at;
      st.reason = reason;
    };
    if (!head) {
      if (st.signed) fail('head_missing', st.lines + 1);
      return;
    }
    if (head.bad || !key || !sameText(headSeal(key, head.line, head.hash), head.mac)) return fail(key ? 'bad_head' : 'key_missing', st.lines + 1);
    if (head.line > st.lines) return fail('cut', st.lines + 1);
    const found = st.recent.find(([line]) => line === head.line);
    if (!found || found[1] !== head.hash) fail('cut', head.line);
  }

  let verified = null;
  let rechecking = null;
  let generation = 0;
  function recheckInTurns() {
    if (rechecking) return;
    const started = generation;
    rechecking = scanAllInTurns(keyNow())
      .then((st) => {
        if (started === generation) verified = { at: Date.now(), st };
      }, () => {
        if (started === generation) verified = null;
      })
      .finally(() => {
        rechecking = null;
      });
  }
  function scanAudit() {
    const key = keyNow();
    let fd;
    try {
      fd = fs.openSync(auditFile, 'r');
    } catch {
      return { st: freshScan(), partial: '' };
    }
    try {
      const { size } = fs.fstatSync(fd);
      const usable = verified && size >= verified.st.offset;
      const due = usable && Date.now() - verified.at >= fullCheckMs;
      let st = usable && (!due || fullCheckMs > 0) ? verified.st : null;
      if (st && st.tail) {
        const len = Buffer.byteLength(st.tail) + 1;
        const back = Buffer.alloc(len);
        fs.readSync(fd, back, 0, len, st.offset - len);
        if (back.toString('utf8') !== `${st.tail}\n`) st = null;
      }
      const full = !st;
      if (full) st = freshScan();
      const partial = scanFrom(st, fd, size, key);
      if (full) {
        generation += 1;
        verified = { at: Date.now(), st };
      } else if (due) {
        recheckInTurns();
      }
      return { st, partial };
    } finally {
      fs.closeSync(fd);
    }
  }

  let writer = null;
  let lastWritten = null;
  function writerState() {
    if (writer) return writer;
    const { st, partial } = scanAudit();
    let { lastHash, lines } = st;
    if (partial.trim()) {
      lines += 1;
      try {
        lastHash = JSON.parse(partial).hash || lastHash;
      } catch {
        lastHash = st.lastHash;
      }
    }
    let size = 0;
    try {
      size = fs.statSync(auditFile).size;
    } catch {
      size = 0;
    }
    writer = { lastHash, lines, size, endsLine: !partial };
    return writer;
  }
  function appendAudit(entry, key) {
    const line = { at: new Date().toISOString(), ...logSafe(entry), prev: writer.lastHash };
    line.hash = auditHash(line);
    if (key) line.mac = sealOf(key, line.hash);
    const text = `${writer.endsLine ? '' : '\n'}${JSON.stringify(line)}\n`;
    auditStillHeld();
    fs.appendFileSync(auditFile, text, { mode: 0o600 });
    lastWritten = entry;
    if (copyHistoryTo) copyHistoryTo(text.trim());
    writer.lastHash = line.hash;
    writer.lines += 1;
    writer.size += Buffer.byteLength(text);
    writer.endsLine = true;
    if (key) writePrivate(headFile, `${JSON.stringify({ line: writer.lines, hash: line.hash, mac: headSeal(key, writer.lines, line.hash) })}\n`);
  }
  const archiveName = () => `admin-audit.${new Date().toISOString().replace(/[-:.]/g, '')}.log`;
  const fileHash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const headFits = (key, st, head) => {
    const last = st.recent[st.recent.length - 1];
    return Boolean(head && !head.bad && key && last && last[0] === head.line && last[1] === head.hash && head.line === st.lines) && sameText(headSeal(key, head.line, head.hash), head.mac);
  };
  function scanWhole(file, key, { withHead = true } = {}) {
    const st = freshScan();
    let fd;
    try {
      fd = fs.openSync(file, 'r');
    } catch (err) {
      if (err.code === 'ENOENT') return st;
      throw err;
    }
    try {
      const partial = scanFrom(st, fd, fs.fstatSync(fd).size, key);
      if (partial.trim()) scanLine(st, partial, key);
    } finally {
      fs.closeSync(fd);
    }
    if (withHead) checkHead(st, key);
    return st;
  }
  const archives = () => fs.readdirSync(dir).filter((f) => ROTATED_AUDIT.test(f)).sort();

  function auditKeyState(now, old) {
    const head = readHead();
    const current = scanWhole(auditFile, now);
    if (current.signed && current.brokenAt === null) return { state: 'current', lines: current.lines };
    const begun = scanWhole(auditFile, now, { withHead: false });
    if (begun.lines === 1 && begun.signed && begun.brokenAt === null && begun.tail && JSON.parse(begun.tail).action === 'audit_key_changed') {
      return { state: 'head_missing', lines: 1, hash: begun.lastHash };
    }
    const before = scanWhole(auditFile, old);
    if (before.lines) return before.brokenAt === null ? { state: 'old', lines: before.lines, hash: before.lastHash } : { state: 'broken', line: before.brokenAt, reason: before.reason };
    if (!head) return { state: 'empty', lines: 0 };
    const name = archives().pop();
    const moved = name ? scanWhole(path.join(dir, name), old, { withHead: false }) : freshScan();
    if (moved.brokenAt === null && headFits(old, moved, head)) return { state: 'moved', lines: moved.lines, hash: moved.lastHash, name };
    return { state: 'broken', line: 1, reason: 'cut' };
  }

  function changeAuditKey(now, old) {
    const found = auditKeyState(now, old);
    if (found.state === 'broken') return found;
    if (found.state === 'head_missing') writePrivate(headFile, `${JSON.stringify({ line: 1, hash: found.hash, mac: headSeal(now, 1, found.hash) })}\n`);
    if (found.state === 'old' || found.state === 'moved') {
      const name = found.name || archiveName();
      const file = path.join(dir, name);
      if (found.state === 'old') fs.renameSync(auditFile, file);
      writer = { lastHash: found.hash, lines: 0, size: 0, endsLine: true };
      appendAudit({ action: 'audit_key_changed', name, count: found.lines, sha256: fileHash(file) }, now);
    }
    writer = null;
    verified = null;
    generation += 1;
    return found;
  }

  function auditArchives() {
    const key = keyNow();
    const out = [];
    const seen = new Set();
    let file = auditFile;
    for (;;) {
      let first;
      try {
        first = JSON.parse(fs.readFileSync(file, 'utf8').split('\n', 1)[0]);
      } catch {
        return out;
      }
      if (!first || !AUDIT_STARTS.has(first.action) || !ROTATED_AUDIT.test(first.name) || seen.has(first.name)) return out;
      const sealed = auditHash(first) === first.hash && Boolean(key) && sameText(sealOf(key, first.hash), first.mac);
      seen.add(first.name);
      file = path.join(dir, first.name);
      if (!fs.existsSync(file)) {
        out.push({ name: first.name, state: 'gone' });
        return out;
      }
      if (first.sha256) {
        out.push({ name: first.name, state: sealed && fileHash(file) === first.sha256 ? 'intact' : 'changed' });
        return out;
      }
      const st = scanWhole(file, key, { withHead: false });
      out.push({ name: first.name, state: sealed && st.brokenAt === null && st.lastHash === first.prev ? 'intact' : 'changed' });
    }
  }

  function rotateAudit(key) {
    const count = writer.lines;
    const name = archiveName();
    auditStillHeld();
    fs.renameSync(auditFile, path.join(dir, name));
    const old = fs.readdirSync(dir).filter((f) => ROTATED_AUDIT.test(f)).sort();
    for (const f of old.slice(0, Math.max(0, old.length - keepFiles))) fs.rmSync(path.join(dir, f), { force: true });
    Object.assign(writer, { lines: 0, size: 0, endsLine: true });
    verified = null;
    generation += 1;
    appendAudit({ action: 'audit_rotated', name, count }, key);
  }
  function tailLines(count) {
    let fd;
    try {
      fd = fs.openSync(auditFile, 'r');
    } catch {
      return [];
    }
    try {
      let pos = fs.fstatSync(fd).size;
      const chunks = [];
      let newlines = 0;
      while (pos > 0 && newlines <= count) {
        const len = Math.min(64 * 1024, pos);
        pos -= len;
        const b = Buffer.alloc(len);
        fs.readSync(fd, b, 0, len, pos);
        chunks.unshift(b);
        for (const byte of b) if (byte === 10) newlines += 1;
      }
      const lines = Buffer.concat(chunks).toString('utf8').split('\n');
      if (pos > 0) lines.shift();
      return lines.filter((l) => l.trim()).slice(-count);
    } finally {
      fs.closeSync(fd);
    }
  }

  const waitingSeal = (key, text) => sealOf(key, `waiting|${text}`);
  let waitingHere = true;
  let waitingTimer = null;
  let auditBusyUntil = 0;

  function takeInLater() {
    if (waitingTimer) return;
    waitingTimer = setTimeout(() => {
      waitingTimer = null;
      try {
        withAuditLock(writeWaiting);
      } catch {
        writer = null;
      }
      if (waitingHere) takeInLater();
    }, WAITING_RETRY_MS);
    waitingTimer.unref();
  }

  function keepForLater(entry) {
    makePrivateDir(dir);
    const id = crypto.randomUUID();
    const text = JSON.stringify({ at: new Date().toISOString(), ...entry, waited: id });
    const key = keyNow();
    const file = path.join(dir, `admin-audit.${Date.now()}-${id}.wait`);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ entry: text, ...(key ? { mac: waitingSeal(key, text) } : {}) }), { mode: 0o600, flush: true });
    renameOver(`${file}.tmp`, file);
    waitingHere = true;
    takeInLater();
  }

  function takeInWaiting(key) {
    if (!following && !waitingHere) return;
    const files = fs.readdirSync(dir).filter((f) => WAITING_AUDIT.test(f)).sort();
    waitingHere = files.length > 0;
    if (!files.length) return;
    const known = new Set(tailLines(WAITING_LOOK_BACK).map((line) => (/"waited":"([0-9a-f-]{36})"/.exec(line) || [])[1]).filter(Boolean));
    for (const name of files.slice(0, WAITING_AT_ONCE)) {
      const file = path.join(dir, name);
      let entry = null;
      let sealed = false;
      try {
        const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
        entry = JSON.parse(kept.entry, dropUnsafe);
        sealed = Boolean(key) && sameText(waitingSeal(key, kept.entry), kept.mac);
      } catch (err) {
        if (!(err instanceof SyntaxError)) throw err;
      }
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        console.warn(`[settings] ${name} holds no entry of the change history; it is kept as ${name}.unreadable`);
        renameOver(file, `${file}.unreadable`);
        continue;
      }
      for (const field of ['hash', 'mac', 'prev', 'unsealed']) delete entry[field];
      if (key && !sealed) entry.unsealed = true;
      if (!known.has(entry.waited)) appendAudit(entry, key);
      fs.rmSync(file, { force: true });
    }
    waitingHere = files.length > WAITING_AT_ONCE;
  }

  function writeWaiting() {
    if (following) writer = null;
    writerState();
    const key = auditKey();
    if (writer.size >= maxBytes && writer.lines > 0) rotateAudit(key);
    takeInWaiting(key);
    return key;
  }

  let overrides = {};
  if (fs.existsSync(settingsFile)) {
    try {
      overrides = JSON.parse(fs.readFileSync(settingsFile, 'utf8'), dropUnsafe);
    } catch (err) {
      console.warn(`[settings] ignoring unreadable ${settingsFile}: ${err.message}`);
    }
  }
  if (fs.existsSync(dir)) keepOwnerOnly(dir);
  let view = (merged) => merged;
  const build = () => view(deepMerge(clone(appConfig), overrides));
  let current = build();

  function writePrivate(file, text) {
    makePrivateDir(dir);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    renameOver(tmp, file);
  }

  let following = false;
  let seen = '';
  let seenSecrets = '';
  const stampOf = (file) => {
    try {
      const st = fs.statSync(file, { bigint: true });
      return `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
    } catch {
      return '';
    }
  };
  const stampNow = () => stampOf(settingsFile);

  function refreshSecrets() {
    const stamp = stampOf(secretsFile);
    if (!stamp || stamp === seenSecrets) return;
    let values;
    try {
      values = parseEnv(fs.readFileSync(secretsFile, 'utf8'));
    } catch (err) {
      console.warn(`[settings] could not read secrets.env, the secrets stay as they were: ${err.code || err.message}`);
      return;
    }
    for (const name of new Set([...Object.keys(fileSecrets), ...Object.keys(values).filter(isSecretName)])) {
      const value = values[name];
      if (value === undefined && LOCKED_SECRETS.has(name)) continue;
      if (!external.has(name)) {
        if (isEditableSecret(name) && value === undefined) delete process.env[name];
        else if (isEditableSecret(name) || (name === AUDIT_KEY && !process.env[name])) process.env[name] = value;
      }
      if (value === undefined) delete fileSecrets[name];
      else fileSecrets[name] = value;
    }
    fileOther = Object.fromEntries(Object.entries(values).filter(([k]) => !isSecretName(k)));
    seenSecrets = stamp;
  }

  function changeSecrets(work) {
    if (!following) return work();
    makePrivateDir(dir);
    return withSaveLock(secretsFile, (still) => {
      refreshSecrets();
      const before = { ...fileSecrets };
      secretsStillHeld = still;
      try {
        const out = work();
        seenSecrets = stampOf(secretsFile);
        return out;
      } catch (err) {
        for (const name of Object.keys(fileSecrets)) delete fileSecrets[name];
        Object.assign(fileSecrets, before);
        throw err;
      } finally {
        secretsStillHeld = () => {};
      }
    });
  }

  function withSaveLock(file, work) {
    try {
      return withFileLock(`${file}.lock`, work, { waitMs: lockWait(SAVE_WAIT_MS) });
    } catch (err) {
      if (!(err instanceof LockBusyError)) throw err;
      console.warn(`[settings] ${path.basename(file)} was not saved: ${err.message}; try again`);
      throw settingsBusy();
    }
  }

  function withAuditLock(work) {
    if (!following || !fs.existsSync(dir)) return work();
    refreshSecrets();
    const key = keyNow();
    scanAudit();
    try {
      return withFileLock(`${auditFile}.lock`, (still) => {
        auditBusyUntil = 0;
        refreshSecrets();
        if (keyNow() !== key) {
          verified = null;
          generation += 1;
        }
        auditStillHeld = still;
        try {
          return work();
        } finally {
          auditStillHeld = () => {};
        }
      }, { waitMs: Date.now() < auditBusyUntil ? AUDIT_BUSY_WAIT_MS : lockWait(AUDIT_WAIT_MS) });
    } catch (err) {
      if (err instanceof LockBusyError && Date.now() >= auditBusyUntil) auditBusyUntil = Date.now() + AUDIT_BUSY_MS;
      throw err;
    }
  }

  function refresh() {
    if (!following) return false;
    refreshSecrets();
    const stamp = stampNow();
    if (!stamp || stamp === seen) return false;
    try {
      const next = JSON.parse(fs.readFileSync(settingsFile, 'utf8'), dropUnsafe);
      if (!next || typeof next !== 'object' || Array.isArray(next)) throw new SyntaxError('not a settings file');
      overrides = next;
    } catch (err) {
      if (err instanceof SyntaxError) seen = stamp;
      console.warn(`[settings] could not read ${settingsFile}, the settings stay as they were: ${err.message}`);
      return false;
    }
    current = build();
    seen = stamp;
    return true;
  }

  function mergedWithFile(next) {
    const base = overrides;
    refresh();
    const merged = { ...overrides };
    for (const key of new Set([...Object.keys(base), ...Object.keys(next)])) {
      if (JSON.stringify(base[key]) === JSON.stringify(next[key])) continue;
      if (next[key] === undefined) delete merged[key];
      else merged[key] = next[key];
    }
    return merged;
  }

  function store(clean, still = () => {}) {
    const text = `${JSON.stringify(clean, null, 2)}\n`;
    let before = null;
    try {
      before = fs.readFileSync(settingsFile, 'utf8');
    } catch {
      before = null;
    }
    still();
    if (before !== null && before !== text) writePrivate(previousSettingsFile, before);
    still();
    writePrivate(settingsFile, text);
    overrides = clean;
    current = build();
    if (following) seen = stampNow();
  }

  return {
    privateDir: dir,
    envFiles: envState.dotEnvFiles || [],
    get: () => current,
    getOverrides() {
      refresh();
      return clone(overrides);
    },

    follow() {
      following = true;
      shareFolder(dir);
      refresh();
    },

    refresh,

    useView(fn) {
      view = typeof fn === 'function' ? fn : (merged) => merged;
      current = build();
    },

    saveOverrides(next) {
      const clean = clone(next);
      if (!following) {
        store(clean);
        return;
      }
      makePrivateDir(dir);
      withSaveLock(settingsFile, (still) => store(mergedWithFile(clean), still));
    },

    secret: secretOf,

    auditKeyState,
    changeAuditKey,
    auditArchives,

    auditKeyInPrivateFolder: () => Boolean(fileSecrets[AUDIT_KEY]),

    listSecrets() {
      const names = new Set([...Object.keys(fileSecrets), ...external]);
      return [...names].sort().map((name) => ({
        name,
        set: Boolean(secretOf(name)),
        fromServer: external.has(name),
        locked: isLocked(name),
        editable: isEditableSecret(name),
      }));
    },

    setSecret(name, value) {
      if (readOnlySecrets) throw new SettingsError('secrets_read_only');
      if (!isSecretName(name)) throw new SettingsError('bad_secret_name');
      if (external.has(name)) throw new SettingsError('secret_from_server');
      if (typeof value !== 'string' || !value || value.length > 4096 || /[\r\n\0]/.test(value)) throw new SettingsError(isLocked(name) ? 'secret_locked' : 'bad_secret_value');
      changeSecrets(() => {
        if (following && !isEditableSecret(name) && fileSecrets[name] && !process.env[name]) {
          process.env[name] = fileSecrets[name];
          return;
        }
        if (isLocked(name)) throw new SettingsError('secret_locked');
        fileSecrets[name] = value;
        writeSecrets();
        process.env[name] = value;
      });
    },

    replaceKeys(changes) {
      if (readOnlySecrets) throw new SettingsError('secrets_read_only');
      const entries = Object.entries(changes || {});
      if (!entries.length || entries.some(([name]) => !ROTATING_SECRETS.has(name))) throw new SettingsError('bad_secret_name');
      if (entries.some(([name]) => external.has(name))) throw new SettingsError('secret_from_server');
      if (entries.some(([, value]) => value !== null && (typeof value !== 'string' || !value || value.length > 4096 || /[\r\n\0]/.test(value)))) throw new SettingsError('bad_secret_value');
      changeSecrets(() => {
        for (const [name, value] of entries) {
          if (value === null) delete fileSecrets[name];
          else fileSecrets[name] = value;
        }
        writeSecrets();
      });
      for (const [name, value] of entries) {
        if (value === null) delete process.env[name];
        else process.env[name] = value;
      }
    },

    deleteSecret(name) {
      if (readOnlySecrets) throw new SettingsError('secrets_read_only');
      if (!isSecretName(name)) throw new SettingsError('bad_secret_name');
      if (external.has(name)) throw new SettingsError('secret_from_server');
      return changeSecrets(() => {
        if (!(name in fileSecrets)) return false;
        if (isLocked(name)) throw new SettingsError('secret_locked');
        delete fileSecrets[name];
        writeSecrets();
        delete process.env[name];
        return true;
      });
    },

    /**
     * Adds a line to the change history. Each line carries the hash of the line before it (`prev`)
     * and its own (`hash`), so removing or editing any line breaks the chain (see verifyAudit).
     */
    audit(given) {
      const at = nowServing();
      const entry = at ? { ...given, ...(!given.ip && at.ip ? { ip: at.ip } : {}), request: at.id } : given;
      try {
        makePrivateDir(dir);
        withAuditLock(() => appendAudit(entry, writeWaiting()));
      } catch (err) {
        writer = null;
        if (entry && lastWritten === entry) {
          console.warn(`[settings] could not write audit log: ${err.message}`);
          return;
        }
        try {
          keepForLater(entry);
          console.warn(`[settings] an entry of the change history waits in a file of its own and is added to the history soon: ${err.message}`);
        } catch (failed) {
          console.warn(`[settings] could not write audit log: ${err.message}; ${failed.message}`);
        }
      } finally {
        lastWritten = null;
      }
    },

    /**
     * Checks the whole history. Lines from before the chain existed (no hash) may only come first.
     * @returns {{ ok: boolean, lines: number, chained: number, sealed: number, legacy: number, brokenAt: number|null, reason: string }}
     */
    verifyAudit() {
      refresh();
      const look = () => {
        const key = keyNow();
        const { st, partial } = scanAudit();
        const all = { ...st, recent: [...st.recent] };
        if (partial.trim()) scanLine(all, partial, key);
        checkHead(all, key);
        return all;
      };
      let view;
      try {
        view = withAuditLock(look);
      } catch (err) {
        if (!(err instanceof LockBusyError)) throw err;
        view = look();
      }
      return {
        ok: view.brokenAt === null,
        lines: view.lines,
        chained: view.chained,
        sealed: view.signed,
        legacy: view.chained - view.signed,
        brokenAt: view.brokenAt,
        reason: view.reason,
      };
    },

    readAudit(limit = 20) {
      return tailLines(limit).reverse()
        .map((line) => {
          try {
            return JSON.parse(line);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
    },
  };
}

module.exports = { copyHistory, loadSecretsEnv, loadDotEnv, parseEnv, createSettings, isSecretName, isEditableSecret, SettingsError, privateDirFor, savedView };
