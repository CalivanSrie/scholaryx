// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');

const KEPT_SCRIPTS = [
  'account-holds.js', 'backup-postgres.js', 'create-admin.js', 'grant-confirm.js', 'json-to-postgres.js', 'migrate-org-rbac.js', 'organize-uploads.js', 'restore-backup.js',
  'rotate-keys.js', 'second-admin.js', 'security-check.js', 'setup-postgres.js', 'traffic-log.js', 'lib/copy-student-records.js', 'lib/npm-flags.js',
];
const KEPT = [
  '.env.example', 'LICENSE', 'NOTICE', 'SECURITY.md', 'CHANGELOG.md', 'THIRD_PARTY_LICENSES.md',
  'docs/SETUP.md', 'docs/UPDATING.md', 'docs/SECURITY-DESIGN.md', 'docs/DATA-INVENTORY.md', 'docs/DATA-CHECKS.md', 'docs/FEATURES.md',
  'web/server', 'web/public', 'web/views', 'web/config', 'web/data', 'web/package-lock.json', ...KEPT_SCRIPTS.map((name) => `web/scripts/${name}`),
];
const MANIFEST = 'web/package.json';

class PackageError extends Error {}

function git(cwd, args) {
  const run = spawnSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf', ...args], { cwd, maxBuffer: 1024 * 1024 * 1024, windowsHide: true });
  if (run.error) throw new PackageError(`git ${args[0]}: ${run.error.message}`);
  if (run.status !== 0) throw new PackageError(`git ${args[0]}: ${String(run.stderr || '').trim()}`);
  return run.stdout;
}

function trimManifest(text) {
  const manifest = JSON.parse(text);
  const kept = new Set(['server/index.js', ...KEPT_SCRIPTS.map((name) => `scripts/${name}`)]);
  manifest.scripts = Object.fromEntries(Object.entries(manifest.scripts).filter(([, command]) => {
    const [program, file, ...rest] = command.split(' ');
    return program === 'node' && kept.has(file) && !rest.length;
  }));
  return manifest;
}

function makePackage({ out, commit = 'HEAD', repo = __dirname, log = console.log } = {}) {
  if (!out) throw new PackageError('--out <folder> is needed');
  if (!/^[\w./~^-]+$/.test(String(commit)) || String(commit).startsWith('-')) throw new PackageError(`${commit} is not a commit`);
  const top = String(git(repo, ['rev-parse', '--show-toplevel'])).trim();
  const sha = String(git(top, ['rev-parse', '--verify', `${commit}^{commit}`])).trim();
  const manifest = trimManifest(String(git(top, ['show', `${sha}:${MANIFEST}`])));
  const name = `scholaryx-${manifest.version}`;
  const tar = git(top, ['archive', '--format=tar', `--prefix=${name}/`, `--add-virtual-file=${name}/${MANIFEST}:${JSON.stringify(manifest, null, 2)}\n`, sha, '--', ...KEPT]);
  const data = zlib.gzipSync(tar, { level: 9 });
  const sum = crypto.createHash('sha256').update(data).digest('hex');
  const dir = path.resolve(out);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.tar.gz`);
  fs.writeFileSync(file, data);
  fs.writeFileSync(path.join(dir, `${name}.tar.gz.sha256`), `${sum}  ${name}.tar.gz\n`);
  log(`[package] ${file}`);
  log(`[package] commit ${sha} · sha256 ${sum}`);
  return { file, name, sha, sum };
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!['--out', '--commit'].includes(argv[i]) || argv[i + 1] === undefined) throw new PackageError('use: node deploy/release/make-package.js --out <folder> [--commit <commit>]');
    opts[argv[i].slice(2)] = argv[i + 1];
  }
  return opts;
}

if (require.main === module) {
  try {
    makePackage(parseArgs(process.argv.slice(2)));
  } catch (err) {
    console.error(`[package] ${err.message}`);
    process.exitCode = 1;
  }
}

module.exports = { makePackage, trimManifest, KEPT, KEPT_SCRIPTS, PackageError };
