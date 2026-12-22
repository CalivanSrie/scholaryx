'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');

const HERE = __dirname;
const DEPLOY_DIR = 'web/deploy/demo';
const DEPLOY_FILES = ['install.sh', 'scholaryx.service', 'secrets.env.example'];
const MUST_HAVE = ['web/package.json', 'web/package-lock.json', 'web/server/index.js'];
const FORBIDDEN_DIR = /(^|\/)(scholaryx-private|scholaryx-backups|_scratch|_[^/]+_history|reports|node_modules|\.git)(\/|$)/i;
const REAL_DATA = /^web\/data\/(db\.json[^/]*|[^/]*\.server|[^/]*\.tmp|uploads|site|demo|sample|backups|private|imports|config|db|files)(\/|$)/i;
const DATA_KEEP = /^web\/data\/(db|files)\/\.gitkeep$/;
const DB_FILE = /(^|\/)[^/]*\.(sqlite[^/]*|db)$/i;
const SECRET_FILE = /(^|\/)(secrets\.env(\.[^/]*)?|site\.conf|[^/]*\.(pem|key|p12|pfx))$/i;
const SECRET_EXAMPLE = /(^|\/)secrets\.env\.example$/;
const DOT_ENV = /(^|\/)\.env(\.[^/]*)?$/i;

class BundleError extends Error {}

function forbiddenPaths(names) {
  return names.filter((name) => {
    const n = String(name).replace(/\\/g, '/').replace(/\/$/, '');
    if (!n.startsWith('web/') && n !== 'web') return true;
    if (n.split('/').some((part) => part === '..' || part === '.')) return true;
    if (FORBIDDEN_DIR.test(n) || DB_FILE.test(n)) return true;
    if (REAL_DATA.test(n) && !DATA_KEEP.test(n) && !/^web\/data\/(db|files)$/.test(n)) return true;
    if (SECRET_FILE.test(n) && !SECRET_EXAMPLE.test(n)) return true;
    return DOT_ENV.test(n) && !/(^|\/)\.env\.example$/i.test(n);
  });
}

function git(repo, args, { allowFail = false } = {}) {
  const run = spawnSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf', ...args], { cwd: repo, maxBuffer: 1024 * 1024 * 1024, windowsHide: true });
  if (run.error) throw new BundleError(`git ${args[0]}: ${run.error.message}`);
  if (run.status !== 0) {
    if (allowFail) return null;
    throw new BundleError(`git ${args.join(' ')}: ${String(run.stderr || '').trim()}`);
  }
  return run.stdout;
}

function paxPath(body) {
  let at = 0;
  let found = null;
  while (at < body.length) {
    const space = body.indexOf(0x20, at);
    if (space < 0) break;
    const len = Number(body.subarray(at, space).toString('ascii'));
    if (!Number.isInteger(len) || len <= 0) break;
    const record = body.subarray(space + 1, at + len - 1).toString('utf8');
    const eq = record.indexOf('=');
    if (eq > 0 && record.slice(0, eq) === 'path') found = record.slice(eq + 1);
    at += len;
  }
  return found;
}

function tarEntries(buf) {
  const out = [];
  let off = 0;
  let longName = null;
  let pax = null;
  while (off + 512 <= buf.length) {
    const head = buf.subarray(off, off + 512);
    if (head.every((b) => b === 0)) break;
    const text = (start, len) => {
      const raw = head.subarray(start, start + len);
      const end = raw.indexOf(0);
      return raw.subarray(0, end < 0 ? len : end).toString('utf8');
    };
    const size = parseInt(text(124, 12).trim() || '0', 8);
    if (!Number.isFinite(size) || size < 0) throw new BundleError('the archive could not be read');
    const type = text(156, 1) || '0';
    const prefix = text(345, 155);
    const name = prefix ? `${prefix}/${text(0, 100)}` : text(0, 100);
    const body = buf.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'g') continue;
    if (type === 'x') {
      pax = paxPath(body);
      continue;
    }
    if (type === 'L') {
      const end = body.indexOf(0);
      longName = body.subarray(0, end < 0 ? body.length : end).toString('utf8');
      continue;
    }
    out.push({ name: longName || pax || name, type, body });
    longName = null;
    pax = null;
  }
  return out;
}

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

function deployFile(repo, sha, name, log) {
  const fromCommit = git(repo, ['show', `${sha}:${DEPLOY_DIR}/${name}`], { allowFail: true });
  if (fromCommit) return { data: fromCommit, from: 'commit' };
  const local = path.join(HERE, name);
  if (!fs.existsSync(local)) throw new BundleError(`${DEPLOY_DIR}/${name} is in neither ${sha.slice(0, 12)} nor ${HERE}`);
  log(`[bundle] ${name} is not in ${sha.slice(0, 12)}: the copy next to this script is used`);
  return { data: Buffer.from(fs.readFileSync(local, 'utf8').replace(/\r\n?/g, '\n'), 'utf8'), from: 'here' };
}

function makeBundle({ commit = 'HEAD', out, repo = null, log = console.log } = {}) {
  if (!out) throw new BundleError('--out <folder> is needed');
  if (!/^[\w./~^@{}-]+$/.test(String(commit)) || String(commit).startsWith('-')) throw new BundleError(`${commit} is not a commit`);
  const top = String(git(repo || HERE, ['rev-parse', '--show-toplevel'])).trim();
  const sha = String(git(top, ['rev-parse', '--verify', `${commit}^{commit}`])).trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new BundleError(`${commit} is not a commit`);
  const tar = git(top, ['archive', '--format=tar', sha, 'web']);
  const entries = tarEntries(tar);
  const names = entries.map((e) => e.name);
  const bad = forbiddenPaths(names);
  if (bad.length) throw new BundleError(`the archive of ${sha.slice(0, 12)} holds files that must not leave this computer:\n  ${bad.join('\n  ')}`);
  const missing = MUST_HAVE.filter((n) => !names.includes(n));
  if (missing.length) throw new BundleError(`the archive of ${sha.slice(0, 12)} lacks ${missing.join(', ')}`);
  const deploy = DEPLOY_FILES.map((name) => ({ name, ...deployFile(top, sha, name, log) }));
  for (const f of deploy) {
    if (f.data.includes(0x0d)) throw new BundleError(`${f.name} has CR line endings`);
  }
  const dir = path.resolve(out, `scholaryx-${sha.slice(0, 12)}`);
  fs.mkdirSync(dir, { recursive: true });
  const archive = `scholaryx-${sha}.tar.gz`;
  const files = [
    { name: archive, data: zlib.gzipSync(tar, { level: 9 }) },
    { name: 'COMMIT', data: Buffer.from(`${sha}\n`, 'utf8') },
    ...deploy.map((f) => ({ name: f.name, data: f.data })),
  ];
  for (const f of files) fs.writeFileSync(path.join(dir, f.name), f.data, { mode: f.name === 'install.sh' ? 0o755 : 0o644 });
  const sums = files.map((f) => `${sha256(f.data)}  ${f.name}\n`).join('');
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), sums);
  const dirty = String(git(top, ['status', '--porcelain', '--', 'web']) || '').trim();
  if (dirty) log(`[bundle] note: web/ has changes that are not in ${sha.slice(0, 12)}; the bundle holds the commit only`);
  log(`[bundle] ${dir}`);
  log(`[bundle] commit ${sha} · ${names.length} entries · ${files[0].data.length} bytes`);
  return { dir, sha, archive, entries: names, files: [...files.map((f) => f.name), 'SHA256SUMS'] };
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--commit' || a === '--out') {
      if (i + 1 >= argv.length) throw new BundleError(`${a} needs a value`);
      opts[a.slice(2)] = argv[i + 1];
      i += 1;
    } else {
      throw new BundleError(`unknown option ${a} (use --commit <sha> --out <folder>)`);
    }
  }
  return opts;
}

if (require.main === module) {
  try {
    makeBundle(parseArgs(process.argv.slice(2)));
  } catch (err) {
    console.error(`[bundle] ${err.message}`);
    process.exitCode = 1;
  }
}

module.exports = { makeBundle, forbiddenPaths, tarEntries, BundleError };
