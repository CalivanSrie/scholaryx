// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function stripComment(text) {
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '#' && (i === 0 || /\s/.test(text[i - 1]))) {
      return text.slice(0, i).trimEnd();
    }
  }
  return text;
}

function scalar(text) {
  const t = text.trim();
  if (t === '{}') return {};
  if (t === '[]') return [];
  if (/^\[.*\]$/.test(t)) return t.slice(1, -1).split(',').map((x) => scalar(x));
  if (/^".*"$/.test(t) || /^'.*'$/.test(t)) return t.slice(1, -1);
  if (t === 'true' || t === 'false') return t === 'true';
  if (t === 'null' || t === '~') return null;
  if (/^-?\d+$/.test(t)) return Number(t);
  if (/^[[{]/.test(t)) throw new Error(`unsupported flow value "${t}"`);
  return t;
}

function parseYaml(src) {
  const raw = String(src).replace(/\r\n/g, '\n').split('\n');
  const lines = [];
  raw.forEach((t, i) => {
    if (/^\s*(#.*)?$/.test(t)) return;
    const lead = t.match(/^[ \t]*/)[0];
    if (lead.includes('\t')) throw new Error(`line ${i + 1}: a tab in the indentation`);
    lines.push({ n: i + 1, indent: lead.length, text: stripComment(t.trim()) });
  });
  let pos = 0;
  const KEY = /^("[^"]*"|'[^']*'|[^\s:"'][^:]*?):(?:\s+(.*))?$/;
  const isItem = (l) => l.text === '-' || l.text.startsWith('- ');

  function blockScalar(indicator, parentIndent) {
    const parts = [];
    while (pos < lines.length && lines[pos].indent > parentIndent) parts.push(lines[pos++].text);
    const text = indicator.startsWith('|') ? parts.join('\n') : parts.join(' ');
    return indicator.endsWith('-') ? text : `${text}\n`;
  }

  function value(rest, indent) {
    if (rest === undefined || rest === '') {
      const next = lines[pos];
      if (next && next.indent > indent) return node(next.indent);
      if (next && next.indent === indent && isItem(next)) return sequence(indent);
      return null;
    }
    if (/^[>|][-+]?$/.test(rest)) return blockScalar(rest, indent);
    return scalar(rest);
  }

  function mapping(indent) {
    const out = {};
    while (pos < lines.length && lines[pos].indent === indent && !isItem(lines[pos])) {
      const line = lines[pos];
      const m = KEY.exec(line.text);
      if (!m) throw new Error(`line ${line.n}: expected "key: value", found "${line.text}"`);
      const key = String(scalar(m[1]));
      if (Object.prototype.hasOwnProperty.call(out, key)) throw new Error(`line ${line.n}: "${key}" twice`);
      pos++;
      out[key] = value(m[2], indent);
    }
    if (pos < lines.length && lines[pos].indent > indent) throw new Error(`line ${lines[pos].n}: unexpected indentation`);
    return out;
  }

  function sequence(indent) {
    const out = [];
    while (pos < lines.length && lines[pos].indent === indent && isItem(lines[pos])) {
      const line = lines[pos];
      const rest = line.text.slice(1).trim();
      if (!rest) {
        pos++;
        out.push(value('', indent));
      } else if (KEY.test(rest) && !/^["']/.test(rest)) {
        const inner = indent + line.text.indexOf(rest);
        lines[pos] = { n: line.n, indent: inner, text: rest };
        out.push(mapping(inner));
      } else {
        pos++;
        out.push(scalar(rest));
      }
    }
    return out;
  }

  function node(indent) {
    return isItem(lines[pos]) ? sequence(indent) : mapping(indent);
  }

  if (!lines.length) return null;
  if (lines[0].indent !== 0) throw new Error(`line ${lines[0].n}: the document must start at column 1`);
  const doc = node(0);
  if (pos !== lines.length) throw new Error(`line ${lines[pos].n}: not read`);
  return doc;
}

function walk(value, at, visit) {
  visit(value, at);
  if (Array.isArray(value)) value.forEach((v, i) => walk(v, [...at, i], visit));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, [...at, k], visit);
}

const dbName = (url) => decodeURIComponent(new URL(url).pathname.slice(1));

function ciProblems(text) {
  const problems = [];
  const wf = parseYaml(text);
  const keys = Object.keys(wf);
  if (JSON.stringify(wf.permissions) !== '{}') problems.push('permissions: {} at the top');
  if (keys.indexOf('permissions') < 0 || keys.indexOf('permissions') > keys.indexOf('jobs')) problems.push('top permissions before jobs');
  const on = wf.on || {};
  if (JSON.stringify(Object.keys(on).sort()) !== JSON.stringify(['workflow_dispatch'])) problems.push('triggers are workflow_dispatch only, until the owner turns on runs after a push');
  if (/pull_request/.test(text)) problems.push('no pull_request or pull_request_target trigger');
  if (!wf.concurrency || !wf.concurrency.group) problems.push('concurrency group set');
  for (const line of text.split('\n').filter((l) => /^\s*(?:-\s+)?uses:/.test(l))) {
    if (!/uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/.test(line)) problems.push(`action pinned to a full commit SHA with its version: ${line.trim()}`);
  }
  walk(wf, [], (v, at) => {
    if (typeof v !== 'string' || !v.includes('${{')) return;
    if (at[at.length - 1] === 'run') problems.push(`no expression inside a run script (${at.join('.')})`);
    if (/\bgithub\./.test(v) && at[at.length - 2] !== 'env') problems.push(`github.* only through env: (${at.join('.')})`);
  });
  for (const [name, job] of Object.entries(wf.jobs || {})) {
    const perms = job.permissions;
    if (!perms || typeof perms !== 'object' || Array.isArray(perms)) problems.push(`${name}: permissions set per job`);
    else for (const [k, v] of Object.entries(perms)) if (v !== 'read' || k !== 'contents') problems.push(`${name}: only contents: read (${k}: ${v})`);
    if (typeof job['timeout-minutes'] !== 'number') problems.push(`${name}: timeout-minutes`);
    for (const step of job.steps || []) {
      if (/^actions\/checkout@/.test(step.uses || '') && !(step.with && step.with['persist-credentials'] === false)) problems.push(`${name}: checkout with persist-credentials: false`);
    }
  }
  return { wf, problems };
}

const runs = (job, cmd) => (job.steps || []).some((s) => typeof s.run === 'string' && s.run.trim() === cmd && s['working-directory'] === 'web');

async function ciChecks({ check, top }) {
  const ciFile = path.join(top, '.github', 'workflows', 'ci.yml');

  await check('s13c oss: the YAML reader used by these checks reads nested maps, lists, flow values, comments and folded text, and refuses tabs and repeated keys', () => {
    const doc = parseYaml('a: 1\nb:\n  c: [x, "y z"]\n  d: {}\n  e: "#not a comment" # a comment\nlist:\n  - k: v\n    m: >-\n      one\n      two\n  - plain\nsame:\n- 1\n- 2\n');
    assert.deepEqual(doc, { a: 1, b: { c: ['x', 'y z'], d: {}, e: '#not a comment' }, list: [{ k: 'v', m: 'one two' }, 'plain'], same: [1, 2] });
    assert.throws(() => parseYaml('a:\n\tb: 1\n'), /tab/);
    assert.throws(() => parseYaml('a: 1\na: 2\n'), /twice/);
  });

  await check('s13c oss: the CI workflow parses and keeps the supply-chain rules: no rights at the top, read-only rights per job, actions pinned to full commit SHAs with their version, no stored token, github.* values only through env:, manual runs only until the owner turns on runs after a push, one run at a time', () => {
    assert.ok(fs.existsSync(ciFile), '.github/workflows/ci.yml exists');
    const { problems } = ciProblems(fs.readFileSync(ciFile, 'utf8'));
    assert.deepEqual(problems, []);
  });

  await check('s13c oss: the workflow that makes the release package keeps the same rules, and may besides only sign a proof of origin for what it made', () => {
    const { wf, problems } = ciProblems(fs.readFileSync(path.join(top, '.github', 'workflows', 'package.yml'), 'utf8'));
    assert.deepEqual(problems, ['package: only contents: read (id-token: write)', 'package: only contents: read (attestations: write)']);
    const steps = wf.jobs.package.steps;
    const at = (test) => steps.findIndex((s) => test(s.uses || '', s.run || ''));
    const order = [at((uses, run) => run.includes('refs/tags/v')), at((uses, run) => run.includes('make-package.js --out dist')), at((uses, run) => run.startsWith('npm sbom')), at((uses) => uses.startsWith('actions/attest-build-provenance@'))];
    assert.ok(order.every((n) => n >= 0), JSON.stringify(order));
    assert.deepEqual(order, [...order].sort((a, b) => a - b), 'the proof covers what was made before it');
    assert.equal(steps[order[3]].with['subject-path'], 'dist/*');
  });

  await check('s13c oss: the static CI rules catch a workflow that breaks them', () => {
    const bad = [
      'on:',
      '  pull_request_target:',
      'jobs:',
      '  x:',
      '    runs-on: ubuntu-latest',
      '    permissions:',
      '      contents: write',
      '    steps:',
      '      - uses: actions/checkout@v4',
      '      - run: echo ${{ github.event.head_commit.message }}',
      'permissions: write-all',
    ].join('\n');
    const { problems } = ciProblems(bad);
    for (const want of ['permissions: {} at the top', 'top permissions before jobs', 'triggers are workflow_dispatch only', 'no pull_request', 'concurrency', 'full commit SHA', 'no expression inside a run script', 'github.* only through env:', 'only contents: read', 'timeout-minutes', 'persist-credentials: false']) {
      assert.ok(problems.some((p) => p.includes(want)), `caught: ${want}`);
    }
  });

  await check('s13c oss: CI runs npm ci and npm run check in web/ on Node 24 and 26, npm run check:postgres on a PostgreSQL service with _test and _admissions_test databases and SCX_DB_SSL=off, and the gitleaks secret scan on the full history', () => {
    const { wf } = ciProblems(fs.readFileSync(ciFile, 'utf8'));
    const jobs = Object.values(wf.jobs);
    const checkJob = jobs.find((j) => runs(j, 'npm run check'));
    assert.ok(checkJob, 'a job runs npm run check in web/');
    assert.deepEqual(checkJob.strategy.matrix.node, [24, 26]);
    assert.ok((checkJob.steps || []).some((s) => /^npm ci\b/.test(s.run || '') && s['working-directory'] === 'web'), 'npm ci in web/');
    assert.ok((checkJob.steps || []).some((s) => /^actions\/setup-node@/.test(s.uses || '') && s.with['node-version'] === '${{ matrix.node }}'));
    const pg = jobs.find((j) => runs(j, 'npm run check:postgres'));
    assert.ok(pg, 'a job runs npm run check:postgres in web/');
    assert.match(pg.services.postgres.image, /^postgres:\d+/);
    const main = dbName(pg.env.SCX_DB_TEST_URL);
    const admissions = dbName(pg.env.SCX_ADMISSIONS_DB_TEST_URL);
    assert.match(main, /_test$/);
    assert.doesNotMatch(main, /_admissions_test$/);
    assert.match(admissions, /_admissions_test$/);
    assert.notEqual(main, admissions);
    assert.doesNotMatch(`${main} ${admissions}`, /^scholaryx_|\sscholaryx_/, 'never a scholaryx_* database name');
    assert.equal(pg.services.postgres.env.POSTGRES_DB, main, 'the service creates the main test database');
    assert.ok((pg.steps || []).some((s) => typeof s.run === 'string' && s.run.trim() === `createdb ${admissions}`), 'the admissions test database is created');
    assert.equal(pg.env.SCX_DB_SSL, 'off');
    assert.ok((pg.steps || []).some((s) => /^npm ci\b/.test(s.run || '') && s['working-directory'] === 'web'), 'npm ci in web/ before the PostgreSQL run');
    const leaks = jobs.find((j) => (j.steps || []).some((s) => /^gitleaks\/gitleaks-action@[0-9a-f]{40}$/.test(s.uses || '')));
    assert.ok(leaks, 'a job runs the pinned gitleaks action');
    const co = leaks.steps.find((s) => /^actions\/checkout@/.test(s.uses || ''));
    assert.equal(co.with['fetch-depth'], 0, 'gitleaks sees the whole history');
  });

  await check('s13c oss: Dependabot looks weekly at npm in web/ and app/ and at the GitHub actions, in groups', () => {
    const dep = parseYaml(fs.readFileSync(path.join(top, '.github', 'dependabot.yml'), 'utf8'));
    assert.equal(dep.version, 2);
    const seen = dep.updates.map((u) => `${u['package-ecosystem']} ${u.directory}`).sort();
    assert.deepEqual(seen, ['github-actions /', 'npm /app', 'npm /web']);
    for (const u of dep.updates) {
      assert.equal(u.schedule.interval, 'weekly', u.directory);
      const groups = Object.values(u.groups || {});
      assert.ok(groups.length && groups.every((g) => Array.isArray(g.patterns) && g.patterns.length), `${u['package-ecosystem']} ${u.directory} is grouped`);
    }
  });

  await check('s13c oss: nothing starts by itself from a pull request, so a private copy can take them, and the guides say the public project takes none for now, not that a bot closes them', () => {
    const dir = path.join(top, '.github', 'workflows');
    const files = fs.readdirSync(dir).filter((name) => /\.ya?ml$/.test(name));
    assert.ok(files.includes('ci.yml'));
    for (const name of files) {
      const { on } = parseYaml(fs.readFileSync(path.join(dir, name), 'utf8'));
      const events = typeof on === 'string' ? [on] : Array.isArray(on) ? on : Object.keys(on || {});
      assert.ok(events.length, `${name} has a trigger`);
      assert.deepEqual(events.filter((e) => /^(pull_request|workflow_run|issue_comment)/.test(e)), [], name);
    }
    for (const name of ['README.md', 'CONTRIBUTING.md', path.join('web', 'README.md'), path.join('.github', 'pull_request_template.md')]) {
      const text = fs.readFileSync(path.join(top, name), 'utf8').replace(/\n>?\s*/g, ' ');
      assert.match(text, /does not accept pull requests at the moment/, name);
      assert.doesNotMatch(text, /permanently closed|now or later|A bot closes|closed automatically/, name);
    }
  });
}

async function secretScanChecks({ check, top }) {
  await check('s13c oss: the secret scan keeps every default rule, and passes over only made-up values in the automated checks and the sample data, and names of settings', () => {
    const text = fs.readFileSync(path.join(top, '.gitleaks.toml'), 'utf8');
    assert.match(text, /^\[extend\]\nuseDefault = true$/m);
    assert.deepEqual([...text.matchAll(/^id = "([^"]+)"$/gm)].map((m) => m[1]), ['generic-api-key'], 'only the rule for passwords of no known kind is narrowed');
    assert.doesNotMatch(text, /disabledRules|^\[allowlist\]|^\[\[allowlists\]\]/m, 'nothing is passed over for every rule');
    const patterns = (key) => [...text.match(new RegExp(`^${key} = \\[([\\s\\S]*?)\\]$`, 'm'))[1].matchAll(/'''(.+?)'''/g)].map((m) => new RegExp(m[1]));
    const paths = patterns('paths');
    for (const p of ['web/scripts/checks/roles.js', 'web/scripts/smoke-test.js', 'web/scripts/fixtures/seed.json']) assert.ok(paths.some((re) => re.test(p)), p);
    for (const p of ['web/server/index.js', 'web/config/app.json', '.env', 'web/scripts/create-admin.js', 'app/capacitor.config.json']) assert.ok(!paths.some((re) => re.test(p)), p);
    const values = patterns('regexes');
    assert.ok(values.some((re) => re.test('SCX_2FA_KEY_PREVIOUS')));
    assert.ok(!values.some((re) => re.test('SCX_2FA_KEY=q83vEjRWeJA') || re.test('q83vEjRWeJA')));
  });
}

async function localChecks({ check, root }) {
  const file = path.join(__dirname, 's13c-public.js');
  if (fs.existsSync(file)) await require(file).s13cPublicChecks({ check, root });
}

async function docChecks({ check, root, top }) {
  await check('s13c oss: PG_BIN in .env is used, as .env.example says (it used to be ignored), and the real environment still wins', () => {
    const { loadDotEnv } = require(path.join(root, 'server', 'lib', 'settings'));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-pgbin-'));
    const saved = { PG_BIN: process.env.PG_BIN, SCX_NO_DOTENV: process.env.SCX_NO_DOTENV };
    try {
      fs.mkdirSync(path.join(tmp, 'web'));
      fs.writeFileSync(path.join(tmp, '.env'), 'PG_BIN=/opt/postgresql/16/bin\n');
      delete process.env.SCX_NO_DOTENV;
      delete process.env.PG_BIN;
      loadDotEnv(path.join(tmp, 'web'));
      assert.equal(process.env.PG_BIN, '/opt/postgresql/16/bin');
      process.env.PG_BIN = '/usr/lib/postgresql/17/bin';
      loadDotEnv(path.join(tmp, 'web'));
      assert.equal(process.env.PG_BIN, '/usr/lib/postgresql/17/bin');
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await check('s13c oss: THIRD_PARTY_LICENSES.md lists every package that ships (web production, the app without its build tools) at its locked version, and every font with its license file', () => {
    const text = fs.readFileSync(path.join(top, 'THIRD_PARTY_LICENSES.md'), 'utf8');
    const rows = new Map([...text.matchAll(/^\| (@?[a-z0-9][\w./-]*) \| (\d+\.\d+\.\d+) \| ([\w.-]+) \| `Copyright[^`]+` \|/gm)].map((m) => [m[1], m[2]]));
    const shipped = new Map();
    for (const lock of [path.join(root, 'package-lock.json'), path.join(top, 'app', 'package-lock.json')]) {
      for (const [where, p] of Object.entries(JSON.parse(fs.readFileSync(lock, 'utf8')).packages)) {
        if (where && !p.dev) shipped.set(where.split('node_modules/').pop(), p.version);
      }
    }
    assert.deepEqual([...shipped].filter(([n, v]) => rows.get(n) !== v).map(([n, v]) => `${n}@${v}`), [], 'every shipped package is listed at its locked version');
    assert.deepEqual([...rows.keys()].filter((n) => !shipped.has(n)), [], 'no package that does not ship');
    for (const dir of [path.join(root, 'public', 'assets', 'fonts'), path.join(root, 'server', 'assets', 'fonts')]) {
      for (const f of fs.readdirSync(dir).filter((x) => /^OFL.*\.txt$/.test(x))) assert.ok(text.includes(f), `${f} is named`);
    }
    const families = new Set(fs.readdirSync(path.join(root, 'public', 'assets', 'fonts')).filter((x) => x.endsWith('.woff2')).map((x) => x.replace(/-(?:latin-ext|latin|thai)-\d+-normal\.woff2$/, '')));
    for (const fam of families) assert.ok(text.includes(`web/public/assets/fonts/${fam}-*.woff2`), `${fam} is listed`);
  });

  await check('s13c oss: CHANGELOG.md follows Keep a Changelog with an Unreleased section, and git keeps the new top-level files', () => {
    const text = fs.readFileSync(path.join(top, 'CHANGELOG.md'), 'utf8');
    assert.match(text, /^# Changelog\n/);
    assert.match(text, /keepachangelog\.com\/en\/1\.1\.0/);
    assert.match(text, /^## \[Unreleased\]$/m);
    assert.match(text, /^### Added$/m);
    const latest = /^## \[(\d+\.\d+\.\d+)\] - \d{4}-\d{2}-\d{2}$/m.exec(text);
    assert.ok(latest, 'the newest version has its release date');
    for (const dir of ['web', 'app']) assert.equal(JSON.parse(fs.readFileSync(path.join(top, dir, 'package.json'), 'utf8')).version, latest[1], `${dir}/package.json has the newest version of the changelog`);
    const git = spawnSync('git', ['-C', top, 'rev-parse', '--is-inside-work-tree'], { encoding: 'utf8' });
    if (git.status !== 0) return;
    const out = spawnSync('git', ['-C', top, 'check-ignore', '--no-index', '--stdin'], { input: 'CHANGELOG.md\nTHIRD_PARTY_LICENSES.md\n.github/dependabot.yml\n.github/workflows/ci.yml\n', encoding: 'utf8' });
    assert.equal(out.stdout.trim(), '', 'none of them is ignored');
  });
}

async function s13cOssChecks({ check, root }) {
  const top = path.join(root, '..');
  await ciChecks({ check, top });
  await secretScanChecks({ check, top });
  await docChecks({ check, root, top });
  await localChecks({ check, root });
}

module.exports = { s13cOssChecks, parseYaml, ciProblems };
