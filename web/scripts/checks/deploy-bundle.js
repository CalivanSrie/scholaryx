'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const DEPLOY = path.join(__dirname, '..', '..', 'deploy', 'demo');
const ALLOWED_SETTINGS = ['SCX_SITE_MODE_LOCK', 'SCX_TRUST_PROXY', 'SCX_DEMO_RESET_ON_START', 'HOST', 'PORT', 'SCX_DB_ADAPTER', 'SCX_JSON_FILE', 'SCX_PRIVATE_DIR', 'SCX_UPLOAD_DIR', 'SCX_SITE_DIR', 'SCX_FORMS_DIR', 'SCX_BACKUP_DIR'];

const git = (cwd, args) => spawnSync('git', ['-c', 'core.autocrlf=false', '-c', 'user.name=check', '-c', 'user.email=check@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', windowsHide: true });
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const quiet = () => {};

const gitBash = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe');
const bashExe = () => (process.platform === 'win32' && fs.existsSync(gitBash) ? gitBash : 'bash');
const posix = (p) => (process.platform === 'win32' ? p.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replace(/\\/g, '/') : p);
const lf = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const printConfig = (env) => spawnSync(bashExe(), [path.join(DEPLOY, 'install.sh'), '--print-config'], { encoding: 'utf8', windowsHide: true, env: { PATH: process.env.PATH, ...env } });
const printed = (out) => {
  const [, unit = '', settings = ''] = out.replace(/\r\n/g, '\n').split(/^== .*\n/m);
  return { unit: unit.split('\n').filter(Boolean), settings: settings.split('\n').filter(Boolean) };
};

const STUBS = {
  systemctl: '#!/usr/bin/env bash\nprintf \'%s\\n\' "$*" >> "$SANDBOX_STATE/systemctl.log"\n',
  chown: '#!/usr/bin/env bash\nprintf \'%s\\n\' "$*" >> "$SANDBOX_STATE/chown.log"\n',
  useradd: '#!/usr/bin/env bash\nmkdir -p "$SANDBOX_STATE/users"\nprintf \'1001\\n\' > "$SANDBOX_STATE/users/${!#}"\n',
  id: '#!/usr/bin/env bash\nif [[ $# -eq 1 && $1 == -u ]]; then\n  printf \'1000\\n\'\n  exit 0\nfi\nname=${!#}\n[[ -f $SANDBOX_STATE/users/$name ]] || exit 1\ncat -- "$SANDBOX_STATE/users/$name"\n',
  npm: '#!/usr/bin/env bash\nmkdir -p node_modules\n',
  curl: '#!/usr/bin/env bash\nif grep -q \'^X-Sandbox-Broken=\' "$SCX_UNIT_DIR/$SCX_SERVICE.service" 2>/dev/null; then\n  exit 7\nfi\nexit 0\n',
};

const LIMIT_SYSTEMCTL = `#!/usr/bin/env bash
case $1 in
  reset-failed) rm -f -- "$SANDBOX_STATE/failed" ;;
  restart)
    rm -f -- "$SANDBOX_STATE/running"
    if [[ -f $SANDBOX_STATE/failed ]]; then
      touch -- "$SANDBOX_STATE/refused"
      exit 1
    fi
    if grep -q '^X-Sandbox-Broken=' "$SCX_UNIT_DIR/$SCX_SERVICE.service"; then
      touch -- "$SANDBOX_STATE/failed"
    else
      touch -- "$SANDBOX_STATE/running"
    fi
    ;;
esac
`;

function fakeBundle(tmp, name, commit, unitExtra = '') {
  const dir = path.join(tmp, name);
  const src = path.join(tmp, `${name}-src`);
  fs.mkdirSync(path.join(src, 'web', 'server'), { recursive: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(src, 'web', 'server', 'index.js'), '\n');
  fs.writeFileSync(path.join(src, 'web', 'package-lock.json'), '{}\n');
  const tarball = `scholaryx-${commit}.tar.gz`;
  const made = spawnSync(bashExe(), ['-c', 'tar -czf "$1" -C "$2" web', '_', posix(path.join(dir, tarball)), posix(src)], { encoding: 'utf8', windowsHide: true });
  assert.equal(made.status, 0, made.stderr);
  const files = {
    COMMIT: `${commit}\n`,
    'install.sh': lf(path.join(DEPLOY, 'install.sh')),
    'scholaryx.service': lf(path.join(DEPLOY, 'scholaryx.service')) + unitExtra,
    'secrets.env.example': lf(path.join(DEPLOY, 'secrets.env.example')),
  };
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);
  const sums = [tarball, ...Object.keys(files)].map((f) => `${sha256(fs.readFileSync(path.join(dir, f)))}  ${f}\n`).join('');
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), sums);
  return dir;
}

function installSandbox(tmp, name) {
  const dir = path.join(tmp, name);
  const bin = path.join(dir, 'bin');
  const state = path.join(dir, 'state');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  for (const [cmd, text] of Object.entries(STUBS)) fs.writeFileSync(path.join(bin, cmd), text, { mode: 0o755 });
  const sb = {
    dir,
    srv: path.join(dir, 'srv'),
    etc: path.join(dir, 'etc'),
    unitDir: path.join(dir, 'systemd'),
    state,
    env: {},
  };
  sb.env = {
    SCX_SRV: posix(sb.srv), SCX_ETC: posix(sb.etc), SCX_UNIT_DIR: posix(sb.unitDir), SCX_USER: 'site-test', SCX_SERVICE: 'site-test', SCX_PORT: '3341',
    SCX_KEEP: '3', SCX_HEALTH_SECONDS: '1', SCX_ALLOW_NON_ROOT: '1', SANDBOX_STATE: posix(state), SCX_TEST_BIN: posix(bin), MSYS: 'winsymlinks:sys',
  };
  sb.bash = (script, ...args) => spawnSync(bashExe(), ['-c', script, '_', ...args], { encoding: 'utf8', windowsHide: true, env: { ...process.env, MSYS: 'winsymlinks:sys' } });
  sb.link = (target, at) => {
    const r = sb.bash('ln -s -- "$1" "$2"', posix(target), posix(at));
    assert.equal(r.status, 0, r.stderr);
  };
  sb.readlink = (at) => sb.bash('readlink -- "$1"', posix(at)).stdout.trim();
  sb.run = (bundle, extra = {}, args = []) => {
    const base = {};
    for (const [k, v] of Object.entries(process.env)) if (!/^(SCX_|SANDBOX_|PORT$|HOST$|MSYS$)/i.test(k)) base[k] = v;
    return spawnSync(bashExe(), ['-c', 'export PATH="$SCX_TEST_BIN:$PATH"; exec bash "$0" "$@"', posix(path.join(bundle, 'install.sh')), ...args], {
      encoding: 'utf8', windowsHide: true, timeout: 180000, env: { ...base, ...sb.env, ...extra },
    });
  };
  sb.log = (f) => (fs.existsSync(path.join(state, f)) ? lf(path.join(state, f)) : '');
  return sb;
}

async function deployBundleChecks({ check, root }) {
  const { makeBundle, forbiddenPaths, tarEntries } = require('../../deploy/demo/make-bundle');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-bundle-'));
  try {
    await check('demo bundle: the private folder, scratch, reports, real data in web/data, .env and key files are refused, while the code, the sample seed and the map data pass', async () => {
      const fine = ['web', 'web/server/index.js', 'web/data/seed.json', 'web/data/geo/th-divisions.json', 'web/data/files/.gitkeep', 'web/.env.example', 'web/deploy/demo/secrets.env.example', 'web/scripts/fixtures/files/general-request.pdf'];
      const bad = ['scholaryx-private/secrets.env', 'web/scholaryx-private/keys.json', '_scratch/a.js', 'web/_scratch/x', 'web/reports/r.md', 'reports/INDEX.md', 'web/data/db.json', 'web/data/db.json.server', 'web/data/uploads/a.pdf', 'web/data/site/pages/1.json', 'web/data/demo/db.json', 'web/data/sample/private/settings.json', 'web/.env', 'web/.env.local', 'web/config/secrets.env', 'web/certs/site.pem', 'web/k/server.key', 'web/../x', 'README.md', 'web/node_modules/pg/index.js'];
      assert.deepEqual(forbiddenPaths(fine), []);
      assert.deepEqual(forbiddenPaths(bad), bad);
    });

    await check('demo bundle: the settings example holds only the demo switches, host, port and data folders, no password, mail or key; the install files have no CR and no comments', async () => {
      const text = fs.readFileSync(path.join(DEPLOY, 'secrets.env.example'), 'utf8').replace(/\r\n/g, '\n');
      const lines = text.split('\n').filter(Boolean);
      const keys = lines.map((l) => l.split('=')[0]);
      assert.deepEqual([...keys].sort(), [...ALLOWED_SETTINGS].sort());
      const value = (k) => lines.find((l) => l.startsWith(`${k}=`)).slice(k.length + 1);
      assert.equal(value('SCX_SITE_MODE_LOCK'), 'demo');
      assert.equal(value('SCX_TRUST_PROXY'), 'cloudflare');
      assert.equal(value('SCX_DEMO_RESET_ON_START'), '1');
      assert.equal(value('HOST'), '127.0.0.1');
      assert.ok(!/SMTP|PASSWORD|SECRET|_KEY|TOKEN/i.test(text));
      for (const k of ['SCX_JSON_FILE', 'SCX_PRIVATE_DIR', 'SCX_UPLOAD_DIR', 'SCX_SITE_DIR', 'SCX_FORMS_DIR', 'SCX_BACKUP_DIR']) assert.ok(value(k).startsWith('/srv/scholaryx/data/'), k);
      const unit = fs.readFileSync(path.join(DEPLOY, 'scholaryx.service'), 'utf8').replace(/\r\n/g, '\n');
      for (const line of ['User=scholaryx', 'Restart=always', 'ProtectSystem=strict', 'ReadWritePaths=/srv/scholaryx/data', 'NoNewPrivileges=yes', 'PrivateTmp=yes', 'EnvironmentFile=/etc/scholaryx/secrets.env', 'WantedBy=multi-user.target', 'WorkingDirectory=/srv/scholaryx/current/web']) {
        assert.ok(unit.split('\n').includes(line), line);
      }
      assert.ok(unit.split('\n').some((l) => /^MemoryMax=\d+[KMG]$/.test(l)));
      const sh = fs.readFileSync(path.join(DEPLOY, 'install.sh'), 'utf8').replace(/\r\n/g, '\n');
      assert.ok(sh.startsWith('#!/usr/bin/env bash\nset -euo pipefail\n'));
      for (const [name, body] of [['install.sh', sh.split('\n').slice(1).join('\n')], ['scholaryx.service', unit], ['secrets.env.example', text]]) {
        assert.ok(!body.split('\n').some((l) => /^\s*[#;]/.test(l)), `${name} has no comment lines`);
      }
      assert.ok(!/<<-?\s*['"]?\w/.test(sh), 'install.sh writes no file from a here-document');
    });

    await check('demo bundle: install.sh writes the service and settings for the folders, user, service name and port it is given, so one server can hold a site per domain', async () => {
      const bash = process.platform === 'win32' && fs.existsSync(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe'))
        ? path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe')
        : 'bash';
      const run = (env, args = ['--print-config']) => spawnSync(bash, [path.join(DEPLOY, 'install.sh'), ...args], { encoding: 'utf8', windowsHide: true, env: { PATH: process.env.PATH, ...env } });
      const parts = (out) => {
        const [, unit, settings] = out.replace(/\r\n/g, '\n').split(/^== .*\n/m);
        return { unit: unit.split('\n').filter(Boolean), settings: settings.split('\n').filter(Boolean) };
      };
      const plain = run({});
      assert.equal(plain.status, 0, plain.stderr);
      const asShipped = parts(plain.stdout);
      const lines = (f) => fs.readFileSync(path.join(DEPLOY, f), 'utf8').replace(/\r\n/g, '\n').split('\n').filter(Boolean);
      assert.deepEqual(asShipped.unit, lines('scholaryx.service'));
      assert.deepEqual(asShipped.settings, lines('secrets.env.example'));
      const site = { SCX_SRV: '/srv/sites/edu.example.org', SCX_ETC: '/etc/sites/edu.example.org', SCX_USER: 'site-edu', SCX_SERVICE: 'site-edu', SCX_PORT: '3201' };
      const made = run(site);
      assert.equal(made.status, 0, made.stderr);
      assert.ok(made.stdout.startsWith('== site-edu.service\n'), made.stdout.slice(0, 80));
      const got = parts(made.stdout);
      for (const line of ['User=site-edu', 'Group=site-edu', 'WorkingDirectory=/srv/sites/edu.example.org/current/web', 'EnvironmentFile=/etc/sites/edu.example.org/secrets.env', 'ReadWritePaths=/srv/sites/edu.example.org/data']) {
        assert.ok(got.unit.includes(line), line);
      }
      assert.ok(!got.unit.some((l) => /scholaryx/.test(l) && !/^Description=/.test(l)), 'no line points at the default folders or user');
      assert.ok(got.settings.includes('PORT=3201'));
      assert.ok(got.settings.includes('SCX_JSON_FILE=/srv/sites/edu.example.org/data/db/db.json'));
      assert.ok(!got.settings.some((l) => l.includes('/srv/scholaryx')), 'every data folder is under the site folder');
      const etc = path.join(tmp, 'etc-site');
      fs.mkdirSync(etc, { recursive: true });
      fs.writeFileSync(path.join(etc, 'site.conf'), 'DOMAIN=edu.example.org\nPORT=3207\n');
      const posixEtc = process.platform === 'win32' ? etc.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replace(/\\/g, '/') : etc;
      const fromConf = run({ ...site, SCX_PORT: '', SCX_ETC: posixEtc });
      assert.equal(fromConf.status, 0, fromConf.stderr);
      assert.ok(parts(fromConf.stdout).settings.includes('PORT=3207'), 'the port the site was given in site.conf');
      const given = run({ ...site, SCX_ETC: posixEtc });
      assert.ok(parts(given.stdout).settings.includes('PORT=3201'), 'SCX_PORT wins over site.conf');
      fs.writeFileSync(path.join(etc, 'site.conf'), 'PORT=22\n');
      assert.notEqual(run({ ...site, SCX_PORT: '', SCX_ETC: posixEtc }).status, 0, 'a bad port in site.conf is refused');
      for (const [key, value] of [['SCX_SRV', '/srv/sites/../x'], ['SCX_SRV', 'srv/x'], ['SCX_SRV', '/srv/a b'], ['SCX_SRV', '/srv/a&b'], ['SCX_ETC', '/etc/x/'], ['SCX_USER', 'Root;x'], ['SCX_SERVICE', 'a/b'], ['SCX_PORT', '80'], ['SCX_PORT', 'x']]) {
        const bad = run({ ...site, [key]: value });
        assert.notEqual(bad.status, 0, `${key}=${value} is refused`);
        assert.equal(bad.stdout, '', `${key}=${value} prints nothing`);
      }
    });

    const site = { SCX_SRV: '/srv/sites/edu.example.org', SCX_ETC: '/etc/sites/edu.example.org', SCX_USER: 'site-edu', SCX_SERVICE: 'site-edu', SCX_PORT: '3201' };

    await check('demo bundle: install.sh refuses the root user, . and .. parts, //, system folders, an unchecked unit folder, a service name that starts with a dash, and numbers with a leading 0', async () => {
      const refused = [
        ['SCX_USER', 'root'],
        ['SCX_SRV', '/.'], ['SCX_SRV', '/srv/x/.'], ['SCX_SRV', '/srv/./x'], ['SCX_SRV', '/srv//x'], ['SCX_SRV', '/'], ['SCX_SRV', '/srv'], ['SCX_SRV', '/etc'], ['SCX_SRV', '/var'], ['SCX_SRV', '/usr/local/x'],
        ['SCX_ETC', '/.'], ['SCX_ETC', '/etc'], ['SCX_ETC', '/etc/systemd/system'], ['SCX_ETC', '/etc//x'],
        ['SCX_UNIT_DIR', 'etc/systemd/system'], ['SCX_UNIT_DIR', '/etc/systemd/./system'], ['SCX_UNIT_DIR', '/etc/../tmp'], ['SCX_UNIT_DIR', '/etc/systemd/system/'], ['SCX_UNIT_DIR', '/etc/a b'],
        ['SCX_SERVICE', '-now'], ['SCX_SERVICE', '--now'], ['SCX_SERVICE', '.x'], ['SCX_SERVICE', '_x'],
        ['SCX_PORT', '08000'], ['SCX_PORT', '0177777'], ['SCX_PORT', '03100'], ['SCX_PORT', '65536'],
        ['SCX_KEEP', '03'], ['SCX_KEEP', '1'], ['SCX_KEEP', '0'], ['SCX_KEEP', 'x'],
        ['SCX_HEALTH_SECONDS', '0'], ['SCX_HEALTH_SECONDS', '010'], ['SCX_HEALTH_SECONDS', 'x'],
      ];
      for (const [key, value] of refused) {
        const bad = printConfig({ ...site, [key]: value });
        assert.notEqual(bad.status, 0, `${key}=${value} is refused`);
        assert.equal(bad.stdout, '', `${key}=${value} prints nothing`);
      }
      const ok = printConfig({ ...site, SCX_KEEP: '5', SCX_HEALTH_SECONDS: '600', SCX_UNIT_DIR: '/etc/systemd/system' });
      assert.equal(ok.status, 0, ok.stderr);
    });

    await check('demo bundle: install.sh sets each unit line by its own key, so a site folder that holds /etc/scholaryx keeps its own path', async () => {
      const made = printConfig({ ...site, SCX_SRV: '/srv/etc/scholaryx/demo', SCX_ETC: '/etc/sites/demo' });
      assert.equal(made.status, 0, made.stderr);
      const got = printed(made.stdout);
      for (const line of ['User=site-edu', 'Group=site-edu', 'WorkingDirectory=/srv/etc/scholaryx/demo/current/web', 'ReadWritePaths=/srv/etc/scholaryx/demo/data', 'EnvironmentFile=/etc/sites/demo/secrets.env']) {
        assert.ok(got.unit.includes(line), line);
      }
      assert.ok(got.settings.includes('SCX_JSON_FILE=/srv/etc/scholaryx/demo/data/db/db.json'));
    });

    await check('demo bundle: the settings reader of install.sh reads a line the way systemd does, and refuses a backslash at a line end, an open quote and a setting given twice with two values', async () => {
      const etc = path.join(tmp, 'etc-parse');
      fs.mkdirSync(etc, { recursive: true });
      const withConf = (text) => {
        fs.writeFileSync(path.join(etc, 'site.conf'), text);
        return printConfig({ ...site, SCX_PORT: '', SCX_ETC: posix(etc) });
      };
      for (const text of ['  PORT=3207\n', '\tPORT="3207"\n', 'PORT = 3207\n', 'PORT=3207\nPORT=\'3207\'\n', '# PORT=22\n; PORT=22\nPORT=3207\n']) {
        const r = withConf(text);
        assert.equal(r.status, 0, `${JSON.stringify(text)}: ${r.stderr}`);
        assert.ok(printed(r.stdout).settings.includes('PORT=3207'), `${JSON.stringify(text)} gives port 3207`);
      }
      for (const text of ['PORT=3207\nPORT=3208\n', 'PORT=3207\n PORT=3208\n', 'PORT="3207\'\n', 'PORT=\'3207"\n', '# old port \\\nPORT=3207\n', 'DOMAIN=x \\\nPORT=3207\n', 'NOTE="a\nPORT=3207\n"\n', 'PORT=03207\n']) {
        const r = withConf(text);
        assert.notEqual(r.status, 0, `${JSON.stringify(text)} is refused`);
        assert.equal(r.stdout, '', `${JSON.stringify(text)} prints nothing`);
      }
    });

    await check('demo bundle: the service may reach only this computer (the tunnel), since the demo sends no mail and uses no outside service', async () => {
      const unit = lf(path.join(DEPLOY, 'scholaryx.service')).split('\n');
      assert.ok(unit.includes('IPAddressDeny=any'));
      assert.ok(unit.includes('IPAddressAllow=localhost'));
    });

    await check('demo bundle: install.sh installs, updates, and on a failed start puts back both the release and the service file that ran before, leaving no temporary file', async () => {
      const A = 'a'.repeat(40);
      const bundleA = fakeBundle(tmp, 'bundle-a', A);
      const bundleB = fakeBundle(tmp, 'bundle-b', 'b'.repeat(40), 'X-Sandbox-Broken=yes\n');
      const sb = installSandbox(tmp, 'sbx-main');
      const victim = path.join(sb.dir, 'victim.txt');
      fs.writeFileSync(victim, 'keep\n');
      fs.mkdirSync(sb.srv, { recursive: true });
      fs.mkdirSync(sb.etc, { recursive: true });
      sb.link(victim, path.join(sb.srv, '.unit.new'));
      sb.link(victim, path.join(sb.etc, '.secrets.env.new'));
      const unitFile = path.join(sb.unitDir, 'site-test.service');

      const first = sb.run(bundleA);
      assert.equal(first.status, 0, first.stdout + first.stderr);
      assert.equal(fs.readFileSync(victim, 'utf8'), 'keep\n', 'no file is written through a link in the site or settings folder');
      const unitA = lf(unitFile);
      assert.ok(unitA.split('\n').includes('User=site-test'));
      assert.ok(unitA.split('\n').includes(`WorkingDirectory=${posix(sb.srv)}/current/web`));
      assert.ok(lf(path.join(sb.etc, 'secrets.env')).split('\n').includes('PORT=3341'));
      assert.equal(sb.readlink(path.join(sb.srv, 'current')), `releases/${A}`);
      const calls = sb.log('systemctl.log').split('\n');
      assert.ok(calls.includes('enable --quiet -- site-test'), calls.join(' | '));
      assert.ok(calls.includes('restart -- site-test'), calls.join(' | '));
      assert.ok(sb.log('chown.log').split('\n').includes(`-h -- site-test:site-test ${posix(sb.srv)}/data`), sb.log('chown.log'));
      assert.deepEqual(fs.readdirSync(sb.unitDir), ['site-test.service']);
      assert.deepEqual(fs.readdirSync(sb.etc).filter((f) => f !== '.secrets.env.new').sort(), ['secrets.env']);

      const again = sb.run(bundleA);
      assert.equal(again.status, 0, again.stdout + again.stderr);
      assert.match(again.stdout, /already unpacked/);
      assert.match(again.stdout, /site-test\.service unchanged/);

      const broken = sb.run(bundleB);
      assert.equal(broken.status, 1, broken.stdout + broken.stderr);
      assert.equal(lf(unitFile), unitA, 'the service file that ran before is back');
      assert.equal(sb.readlink(path.join(sb.srv, 'current')), `releases/${A}`);
      assert.match(broken.stdout, /answers again/);
      assert.deepEqual(fs.readdirSync(sb.unitDir), ['site-test.service'], 'no temporary or backup file is left');
      assert.equal(fs.readFileSync(victim, 'utf8'), 'keep\n');
      assert.ok(!sb.log('systemctl.log').includes('disable'), 'a site that ran before is never switched off');
    });

    await check('demo bundle: when the very first install does not start, install.sh stops the service and keeps it from starting at boot, and a good bundle then installs', async () => {
      const bad = fakeBundle(tmp, 'bundle-first-bad', 'd'.repeat(40), 'X-Sandbox-Broken=yes\n');
      const good = fakeBundle(tmp, 'bundle-first-good', 'e'.repeat(40));
      const sb = installSandbox(tmp, 'sbx-first');
      const r = sb.run(bad);
      assert.equal(r.status, 1, r.stdout + r.stderr);
      const calls = sb.log('systemctl.log').trim().split('\n');
      assert.equal(calls.at(-1), 'disable --now --quiet -- site-test', calls.join(' | '));
      const next = sb.run(good);
      assert.equal(next.status, 0, next.stdout + next.stderr);
      assert.equal(sb.readlink(path.join(sb.srv, 'current')), `releases/${'e'.repeat(40)}`);
      assert.ok(sb.log('systemctl.log').split('\n').slice(calls.length).includes('enable --quiet -- site-test'));
    });

    await check('demo bundle: when the new release fails so often that systemd refuses another start, install.sh clears the count of failed starts, so the release that ran before starts again', async () => {
      const good = fakeBundle(tmp, 'bundle-limit-good', '1'.repeat(40));
      const bad = fakeBundle(tmp, 'bundle-limit-bad', '2'.repeat(40), 'X-Sandbox-Broken=yes\n');
      const sb = installSandbox(tmp, 'sbx-limit');
      fs.writeFileSync(path.join(sb.dir, 'bin', 'systemctl'), LIMIT_SYSTEMCTL, { mode: 0o755 });
      fs.writeFileSync(path.join(sb.dir, 'bin', 'curl'), '#!/usr/bin/env bash\n[[ -f $SANDBOX_STATE/running ]] || exit 7\n', { mode: 0o755 });
      const first = sb.run(good);
      assert.equal(first.status, 0, first.stdout + first.stderr);
      const r = sb.run(bad);
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.equal(sb.readlink(path.join(sb.srv, 'current')), `releases/${'1'.repeat(40)}`);
      assert.match(r.stdout, /answers again with what ran before/);
      assert.ok(fs.existsSync(path.join(sb.state, 'running')), 'the service runs again');
      assert.ok(!fs.existsSync(path.join(sb.state, 'refused')), 'no start was refused');
    });

    await check('demo bundle: a first install that does not start leaves no current link and a stopped service, also when an old service file was there and when it is tried again', async () => {
      const bad = fakeBundle(tmp, 'bundle-none-bad', '3'.repeat(40), 'X-Sandbox-Broken=yes\n');
      const worse = fakeBundle(tmp, 'bundle-none-worse', '4'.repeat(40), 'X-Sandbox-Broken=yes\nX-Sandbox-Other=yes\n');
      const sb = installSandbox(tmp, 'sbx-none');
      const old = '[Service]\nX-Sandbox-Broken=yes\n';
      fs.mkdirSync(sb.unitDir, { recursive: true });
      fs.writeFileSync(path.join(sb.unitDir, 'site-test.service'), old);
      for (const [name, bundle] of [['first', bad], ['the same again', bad], ['another', worse]]) {
        const r = sb.run(bundle);
        assert.equal(r.status, 1, `${name}: ${r.stdout}${r.stderr}`);
        assert.ok(!fs.readdirSync(sb.srv).includes('current'), `${name}: no current link is left`);
        assert.equal(sb.log('systemctl.log').trim().split('\n').at(-1), 'disable --now --quiet -- site-test', `${name}: the service is stopped last`);
        assert.doesNotMatch(r.stdout, /going back to release/, name);
        assert.equal(lf(path.join(sb.unitDir, 'site-test.service')), old, `${name}: the old service file is back`);
        assert.deepEqual(fs.readdirSync(sb.unitDir), ['site-test.service'], name);
      }
    });

    await check('demo bundle: when the first install does not start, install.sh stops the service while its release is still in place, and removes the current link after that', async () => {
      const bad = fakeBundle(tmp, 'bundle-order-bad', '6'.repeat(40), 'X-Sandbox-Broken=yes\n');
      const sb = installSandbox(tmp, 'sbx-order');
      fs.writeFileSync(path.join(sb.dir, 'bin', 'systemctl'), '#!/usr/bin/env bash\nif [[ $1 == disable ]]; then\n  if [[ -L $SCX_SRV/current ]]; then\n    touch -- "$SANDBOX_STATE/release-in-place"\n  fi\n  touch -- "$SANDBOX_STATE/stopped"\nfi\n', { mode: 0o755 });
      const r = sb.run(bad);
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.ok(fs.existsSync(path.join(sb.state, 'stopped')), 'the service is stopped');
      assert.ok(fs.existsSync(path.join(sb.state, 'release-in-place')), 'its folder was still there when it was stopped');
      assert.ok(!fs.readdirSync(sb.srv).includes('current'), 'no current link is left');
    });

    await check('demo bundle: --print-config takes nothing after it, and prints nothing when something follows', async () => {
      const bundle = fakeBundle(tmp, 'bundle-print-extra', '7'.repeat(40));
      for (const extra of ['--dry-run', '/tmp/out', '']) {
        const sb = installSandbox(tmp, `sbx-print-${extra.replace(/\W/g, '') || 'empty'}`);
        const r = sb.run(bundle, {}, ['--print-config', extra]);
        assert.notEqual(r.status, 0, `${JSON.stringify(extra)} is refused`);
        assert.match(r.stderr, /unknown option/, JSON.stringify(extra));
        assert.equal(r.stdout, '', JSON.stringify(extra));
      }
    });

    await check('demo bundle: install.sh refuses an option it does not know before it does anything, and --print-config still only prints', async () => {
      const bundle = fakeBundle(tmp, 'bundle-option', '5'.repeat(40));
      for (const args of [['--dry-run'], ['--help'], ['x'], [''], ['--Print-config']]) {
        const sb = installSandbox(tmp, `sbx-option-${args[0].replace(/\W/g, '') || 'empty'}`);
        const r = sb.run(bundle, {}, args);
        assert.notEqual(r.status, 0, `${JSON.stringify(args)} is refused`);
        assert.match(r.stderr, /unknown option/, JSON.stringify(args));
        assert.equal(r.stdout, '', JSON.stringify(args));
        assert.deepEqual([sb.srv, sb.etc, sb.unitDir].filter((d) => fs.existsSync(d)), [], `${JSON.stringify(args)}: nothing is made`);
        assert.equal(sb.log('systemctl.log'), '', JSON.stringify(args));
      }
      const sb = installSandbox(tmp, 'sbx-option-print');
      const shown = sb.run(bundle, {}, ['--print-config']);
      assert.equal(shown.status, 0, shown.stderr);
      assert.match(shown.stdout, /^== site-test\.service\n/);
      assert.equal(fs.existsSync(sb.srv), false);
    });

    await check('demo bundle: install.sh asks the site itself whether it answers, never through a proxy named in the environment', async () => {
      const sb = installSandbox(tmp, 'sbx-proxy');
      fs.writeFileSync(path.join(sb.dir, 'bin', 'curl'), '#!/usr/bin/env bash\nfor a in "$@"; do\n  if [[ $a == --noproxy ]]; then\n    exit 0\n  fi\ndone\nexit 7\n', { mode: 0o755 });
      const r = sb.run(fakeBundle(tmp, 'bundle-proxy', 'f'.repeat(40)), { http_proxy: 'http://127.0.0.1:9' });
      assert.equal(r.status, 0, r.stdout + r.stderr);
    });

    await check('demo bundle: install.sh reads no site.conf through a symbolic link', async () => {
      const sb = installSandbox(tmp, 'sbx-conf-link');
      fs.mkdirSync(sb.etc, { recursive: true });
      fs.writeFileSync(path.join(sb.dir, 'other.conf'), 'PORT=3207\n');
      sb.link(path.join(sb.dir, 'other.conf'), path.join(sb.etc, 'site.conf'));
      const r = printConfig({ ...site, SCX_PORT: '', SCX_ETC: posix(sb.etc) });
      assert.notEqual(r.status, 0, r.stdout);
      assert.equal(r.stdout, '');
    });

    await check('demo bundle: install.sh refuses links in place of its folders and files, a current link that points elsewhere, a user with uid 0, and settings that systemd would read otherwise, before it writes the service', async () => {
      const bundle = fakeBundle(tmp, 'bundle-refuse', 'c'.repeat(40));
      const example = lf(path.join(DEPLOY, 'secrets.env.example'));
      const cases = {
        'data-link': (sb) => {
          fs.mkdirSync(sb.srv, { recursive: true });
          fs.mkdirSync(path.join(sb.dir, 'elsewhere'));
          sb.link(path.join(sb.dir, 'elsewhere'), path.join(sb.srv, 'data'));
        },
        'releases-link': (sb) => {
          fs.mkdirSync(sb.srv, { recursive: true });
          fs.mkdirSync(path.join(sb.dir, 'elsewhere'));
          sb.link(path.join(sb.dir, 'elsewhere'), path.join(sb.srv, 'releases'));
        },
        'srv-link': (sb) => {
          fs.mkdirSync(path.join(sb.dir, 'real-srv'));
          sb.link(path.join(sb.dir, 'real-srv'), sb.srv);
        },
        'etc-link': (sb) => {
          fs.mkdirSync(path.join(sb.dir, 'real-etc'));
          sb.link(path.join(sb.dir, 'real-etc'), sb.etc);
        },
        'settings-link': (sb) => {
          fs.mkdirSync(sb.etc, { recursive: true });
          fs.writeFileSync(path.join(sb.dir, 'other.env'), example);
          sb.link(path.join(sb.dir, 'other.env'), path.join(sb.etc, 'secrets.env'));
        },
        'current-elsewhere': (sb) => {
          fs.mkdirSync(path.join(sb.srv, 'releases'), { recursive: true });
          fs.mkdirSync(path.join(sb.dir, 'other', 'c'.repeat(40), 'web'), { recursive: true });
          sb.link(path.join(sb.dir, 'other', 'c'.repeat(40)), path.join(sb.srv, 'current'));
        },
        'uid-0': (sb) => {
          fs.mkdirSync(path.join(sb.state, 'users'), { recursive: true });
          fs.writeFileSync(path.join(sb.state, 'users', 'site-test'), '0\n');
        },
        'host-twice': (sb) => {
          fs.mkdirSync(sb.etc, { recursive: true });
          fs.writeFileSync(path.join(sb.etc, 'secrets.env'), `${example} HOST=0.0.0.0\n`);
        },
        'lock-quoted': (sb) => {
          fs.mkdirSync(sb.etc, { recursive: true });
          fs.writeFileSync(path.join(sb.etc, 'secrets.env'), example.replace('SCX_SITE_MODE_LOCK=demo', 'SCX_SITE_MODE_LOCK="\'demo\'"'));
        },
      };
      for (const [name, prep] of Object.entries(cases)) {
        const sb = installSandbox(tmp, `sbx-${name}`);
        prep(sb);
        const r = sb.run(bundle);
        assert.notEqual(r.status, 0, `${name} is refused: ${r.stdout}`);
        assert.equal(fs.existsSync(path.join(sb.unitDir, 'site-test.service')), false, `${name}: no service file is written`);
        assert.equal(sb.log('systemctl.log'), '', `${name}: systemctl is not called`);
      }
    });

    const top = git(root, ['rev-parse', '--show-toplevel']);
    if (top.status !== 0) return;

    await check('demo bundle: a bundle of HEAD holds the web folder of that commit, its commit id, the install files, and sums that match every file', async () => {
      const head = git(root, ['rev-parse', 'HEAD']).stdout.trim();
      const out = path.join(tmp, 'out');
      const made = makeBundle({ commit: 'HEAD', out, repo: root, log: quiet });
      assert.equal(made.sha, head);
      assert.equal(made.dir, path.join(out, `scholaryx-${head.slice(0, 12)}`));
      assert.deepEqual(fs.readdirSync(made.dir).sort(), ['COMMIT', 'SHA256SUMS', 'install.sh', `scholaryx-${head}.tar.gz`, 'scholaryx.service', 'secrets.env.example'].sort());
      assert.equal(fs.readFileSync(path.join(made.dir, 'COMMIT'), 'utf8'), `${head}\n`);
      const sums = fs.readFileSync(path.join(made.dir, 'SHA256SUMS'), 'utf8').trim().split('\n');
      assert.equal(sums.length, 5);
      for (const line of sums) {
        const [, hash, name] = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line) || [];
        assert.ok(name, line);
        assert.equal(sha256(fs.readFileSync(path.join(made.dir, name))), hash, name);
      }
      const raw = tarEntries(zlib.gunzipSync(fs.readFileSync(path.join(made.dir, `scholaryx-${head}.tar.gz`))));
      const entries = raw.map((e) => e.name);
      const crlf = raw.filter((e) => /\.(js|json|sh|css|html|md|service)$/.test(e.name) && e.body.includes(0x0d)).map((e) => e.name);
      assert.deepEqual(crlf, [], 'the archive holds the files as git stores them, with LF line endings, whatever this computer checks out');
      assert.deepEqual(forbiddenPaths(entries), []);
      for (const n of ['web/package.json', 'web/package-lock.json', 'web/server/index.js', 'web/server/lib/site-host.js']) assert.ok(entries.includes(n), n);
      const listed = git(top.stdout.trim(), ['-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', 'HEAD', '--', 'web']).stdout.trim().split('\n');
      assert.deepEqual(entries.filter((n) => !n.endsWith('/')).sort(), listed.sort(), 'exactly the files git holds for web/');
      for (const f of ['install.sh', 'scholaryx.service', 'secrets.env.example']) assert.ok(!fs.readFileSync(path.join(made.dir, f)).includes(0x0d), `${f} has no CR`);
    });

    await check('demo bundle: a commit whose web folder holds a real database file is refused and no bundle is written', async () => {
      const repo = path.join(tmp, 'repo');
      fs.mkdirSync(path.join(repo, 'web', 'server'), { recursive: true });
      fs.mkdirSync(path.join(repo, 'web', 'data'), { recursive: true });
      fs.writeFileSync(path.join(repo, 'web', 'package.json'), '{}\n');
      fs.writeFileSync(path.join(repo, 'web', 'package-lock.json'), '{}\n');
      fs.writeFileSync(path.join(repo, 'web', 'server', 'index.js'), '\n');
      fs.writeFileSync(path.join(repo, 'web', 'data', 'db.json'), '{"users":[{"email":"real@uni.example"}]}\n');
      for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'x']]) assert.equal(git(repo, args).status, 0, args.join(' '));
      const out = path.join(tmp, 'refused');
      assert.throws(() => makeBundle({ commit: 'HEAD', out, repo, log: quiet }), /web\/data\/db\.json/);
      assert.equal(fs.existsSync(out), false, 'nothing was written');
      assert.throws(() => makeBundle({ commit: '--output=x', out, repo, log: quiet }), /not a commit/);
      assert.throws(() => makeBundle({ commit: 'HEAD', repo, log: quiet }), /--out/);
    });

    await check('demo bundle: data under web/data/db and web/data/files, sqlite and .db files, secrets.env with any ending but .example, and site.conf are refused; the .gitkeep that holds an empty data folder passes', async () => {
      const fine = ['web/data/files/.gitkeep', 'web/data/db/.gitkeep', 'web/data/files/', 'web/data/db', 'web/deploy/demo/secrets.env.example', 'web/data/seed.json', 'web/server/lib/db.js'];
      const bad = ['web/data/db/db.json', 'web/data/db/x', 'web/data/files/a.pdf', 'web/data/files/f/b.png', 'web/data/FILES/c.pdf', 'web/x/app.sqlite', 'web/x/app.sqlite3', 'web/x/app.sqlite-wal', 'web/x/a.db', 'web/deploy/demo/secrets.env.prod', 'web/secrets.env.local', 'web/site.conf', 'web/deploy/site.conf'];
      assert.deepEqual(forbiddenPaths(fine), []);
      assert.deepEqual(forbiddenPaths(bad), bad);
      const repo = path.join(tmp, 'repo-data');
      const files = ['web/package.json', 'web/package-lock.json', 'web/server/index.js', 'web/data/db/db.json', 'web/data/files/form.pdf', 'web/deploy/demo/secrets.env.prod', 'web/site.conf', 'web/app.sqlite'];
      for (const f of files) {
        fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
        fs.writeFileSync(path.join(repo, f), '{}\n');
      }
      for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'x']]) assert.equal(git(repo, args).status, 0, args.join(' '));
      const out = path.join(tmp, 'refused-data');
      let message = '';
      try {
        makeBundle({ commit: 'HEAD', out, repo, log: quiet });
      } catch (err) {
        message = err.message;
      }
      for (const f of files.slice(3)) assert.ok(message.includes(f), `${f} is named: ${message}`);
      assert.equal(fs.existsSync(out), false, 'nothing was written');
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const results = [];
  const check = async (name, fn) => {
    try {
      await fn();
      results.push(['ok', name]);
    } catch (err) {
      results.push(['FAIL', `${name} — ${err.stack || err.message}`]);
    }
  };
  deployBundleChecks({ check, root: path.join(__dirname, '..', '..') }).then(() => {
    for (const [m, n] of results) console.log(`${m === 'ok' ? 'ok  ' : 'FAIL'} ${n}`);
    process.exitCode = results.some(([m]) => m !== 'ok') ? 1 : 0;
  });
}

module.exports = { deployBundleChecks };
