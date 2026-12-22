'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const SYSTEM_SID = 'S-1-5-18';
const ADMINS_SID = 'S-1-5-32-544';
const SDDL_ALIASES = { SY: SYSTEM_SID, BA: ADMINS_SID };

const system32 = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const run = (exe, args, timeout = 30000) => execFileSync(path.join(system32(), exe), args, { encoding: 'utf8', windowsHide: true, timeout, stdio: ['ignore', 'pipe', 'pipe'] });

let ownSid = '';
function currentUserSid() {
  if (!ownSid) {
    const m = /"(S-1-[\d-]+)"\s*$/.exec(run('whoami.exe', ['/user', '/fo', 'csv', '/nh']).trim());
    if (!m) throw new Error('whoami did not name this account');
    ownSid = m[1];
  }
  return ownSid;
}

const couldNot = (warn, target, err) => warn(`[private] could not make ${target} readable by this account only: ${String(err.message).split('\n')[0]}`);

function keepOwnerOnly(target, { warn = console.warn } = {}) {
  try {
    const st = fs.statSync(target);
    const isDir = st.isDirectory();
    if (process.platform !== 'win32') {
      if (st.mode & 0o077) fs.chmodSync(target, isDir ? 0o700 : 0o600);
      return true;
    }
    const flags = isDir ? '(OI)(CI)F' : 'F';
    run('icacls.exe', [target, '/reset', ...(isDir ? ['/T', '/C'] : []), '/Q'], isDir ? 600000 : 30000);
    run('icacls.exe', [target, '/inheritance:r', '/grant:r', ...[currentUserSid(), SYSTEM_SID, ADMINS_SID].map((sid) => `*${sid}:${flags}`), '/Q'], isDir ? 600000 : 30000);
    return true;
  } catch (err) {
    couldNot(warn, target, err);
    return false;
  }
}

function makePrivateDir(dir) {
  if (fs.existsSync(dir)) return;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  keepOwnerOnly(dir);
}

function savedAcls(target, deep) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-acl-'));
  try {
    const file = path.join(tmp, 'acl.txt');
    run('icacls.exe', [target, '/save', file, ...(deep ? ['/T'] : []), '/Q']);
    const lines = fs.readFileSync(file, 'utf16le').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
    const out = [];
    for (let i = 0; i + 1 < lines.length; i += 2) out.push({ name: lines[i], sddl: lines[i + 1] });
    return out;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function ownerOnlyProblems(target, { deep = true } = {}) {
  const problems = [];
  if (process.platform !== 'win32') {
    const walk = (p) => {
      const st = fs.lstatSync(p);
      if (st.mode & 0o077) problems.push(`${p}: mode ${(st.mode & 0o777).toString(8)}`);
      if (deep && st.isDirectory()) for (const n of fs.readdirSync(p)) walk(path.join(p, n));
    };
    walk(target);
    return problems;
  }
  const allowed = new Set([currentUserSid(), SYSTEM_SID, ADMINS_SID]);
  const acls = savedAcls(target, deep);
  if (!acls.length) return [`${target}: no access list read`];
  acls.forEach(({ name, sddl }, i) => {
    const dacl = /D:([A-Z]*)((?:\([^)]*\))*)/.exec(sddl);
    if (!dacl) return problems.push(`${name}: no access list`);
    if (i === 0 && !dacl[1].includes('P')) problems.push(`${name}: still takes rights from the folder above`);
    for (const ace of dacl[2].match(/\([^)]*\)/g) || []) {
      const [type, , , , , sid] = ace.slice(1, -1).split(';');
      if (type !== 'A' && type !== 'OA') continue;
      const who = sid === 'LA' && currentUserSid().endsWith('-500') ? currentUserSid() : SDDL_ALIASES[sid] || sid;
      if (!allowed.has(who)) problems.push(`${name}: open to ${sid}`);
    }
  });
  return problems;
}

function closeWhereOpen(dir) {
  const walk = (p) => {
    const st = fs.lstatSync(p);
    if (st.isSymbolicLink()) return;
    if (st.mode & 0o077) fs.chmodSync(p, st.isDirectory() ? 0o700 : 0o600);
    if (st.isDirectory()) for (const n of fs.readdirSync(p)) walk(path.join(p, n));
  };
  walk(dir);
}

function closeIfOpen(dir, { warn = console.warn } = {}) {
  let open;
  try {
    open = ownerOnlyProblems(dir, { deep: false }).length > 0;
  } catch {
    open = true;
  }
  if (!open) return 'closed';
  if (process.platform === 'win32') return keepOwnerOnly(dir, { warn }) ? 'fixed' : false;
  try {
    closeWhereOpen(dir);
    return 'fixed';
  } catch (err) {
    couldNot(warn, dir, err);
    return false;
  }
}

const inside = (outer, inner) => {
  const rel = path.relative(outer, inner);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

function keepDataPrivate(dirs, { root, warn = console.warn, log = console.log } = {}) {
  const shared = [os.homedir(), os.tmpdir()].map((d) => path.resolve(d));
  const done = [];
  for (const dir of [...new Set(dirs.filter(Boolean).map((d) => path.resolve(d)))].sort((a, b) => a.length - b.length)) {
    if (done.some((d) => inside(d, dir))) continue;
    if (path.parse(dir).root === dir || shared.some((s) => inside(dir, s)) || (root && inside(dir, path.resolve(root)))) {
      warn(`[private] ${dir} holds more than Scholaryx's data, so its rights were left as they are: set them yourself`);
      continue;
    }
    try {
      if (!fs.existsSync(dir)) makePrivateDir(dir);
      else if (closeIfOpen(dir, { warn }) === 'fixed') log(`[private] ${dir} is now readable by this account only`);
      done.push(dir);
    } catch (err) {
      couldNot(warn, dir, err);
    }
  }
  return done;
}

module.exports = { keepOwnerOnly, makePrivateDir, ownerOnlyProblems, closeIfOpen, keepDataPrivate };
