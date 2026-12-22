'use strict';

/**
 * Installer settings: the .env file (see .env.example at the top of the repository) and what one site
 * address turns on. Each check runs in a child process so this process's environment stays clean.
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

function inChild(root, code, env = {}) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(SCX_|PORT$|HOST$|NODE_OPTIONS$)/.test(k)));
  const r = spawnSync(process.execPath, ['-e', code], { cwd: root, env: { ...clean, ...env }, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr || r.stdout);
  return { out: JSON.parse(r.stdout.trim().split('\n').pop()), log: r.stderr };
}

async function setupChecks({ check, root }) {
  await check('setup: .env is read (web/.env first, then the repository root); real environment wins', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-env-'));
    const web = path.join(tmp, 'web');
    fs.mkdirSync(web);
    fs.writeFileSync(path.join(tmp, '.env'), 'SCX_UNI_NAME="Root University"\nSCX_DB_ADAPTER=postgres\nPORT=4100\nNODE_OPTIONS=--inspect\nSCX_EMPTY=\n');
    fs.writeFileSync(path.join(web, '.env'), '# comment\nSCX_UNI_NAME=Web University\n');
    const code = `const { loadDotEnv } = require(${JSON.stringify(path.join(root, 'server/lib/settings'))});
      const files = loadDotEnv(${JSON.stringify(web)});
      console.log(JSON.stringify({ files: files.length, uni: process.env.SCX_UNI_NAME, db: process.env.SCX_DB_ADAPTER, port: process.env.PORT,
        node: process.env.NODE_OPTIONS || null, empty: process.env.SCX_EMPTY ?? null }));`;
    const { out } = inChild(root, code, { SCX_DB_ADAPTER: 'json' });
    assert.deepEqual(out, { files: 2, uni: 'Web University', db: 'json', port: '4100', node: null, empty: null });
    const skipped = inChild(root, code, { SCX_NO_DOTENV: '1' }).out;
    assert.equal(skipped.files, 0, 'automated checks can turn .env off');
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  await check('setup: this install\'s own config in the private folder is laid over the blank kit, and .env still wins', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-localcfg-'));
    const code = `const { loadConfig } = require(${JSON.stringify(path.join(root, 'server/lib/config'))});
      const c = loadConfig();
      console.log(JSON.stringify({ uni: c.branding.institution.name, local: c.branding.institution.nameLocal || '', app: c.branding.appName,
        port: c.app.server.port, roles: c.app.security.twoFactor.requiredRoles, polluted: ({}).polluted === true }));`;
    const kit = inChild(root, code, { SCX_PRIVATE_DIR: tmp }).out;
    assert.deepEqual([kit.uni, kit.local], ['', ''], 'the kit in git names no university');
    fs.mkdirSync(path.join(tmp, 'config'));
    fs.writeFileSync(path.join(tmp, 'config', 'branding.json'), JSON.stringify({ institution: { name: 'Mine University' } }));
    fs.writeFileSync(path.join(tmp, 'config', 'app.json'), '{"server":{"port":4321},"security":{"twoFactor":{"requiredRoles":["admin"]}},"__proto__":{"polluted":true}}');
    const mine = inChild(root, code, { SCX_PRIVATE_DIR: tmp }).out;
    assert.deepEqual(mine, { ...kit, uni: 'Mine University', port: 4321, roles: ['admin'], polluted: false }, 'only the keys given change; lists are replaced');
    assert.equal(inChild(root, code, { SCX_PRIVATE_DIR: tmp, SCX_UNI_NAME: 'Env University', PORT: '4500' }).out.uni, 'Env University');
    fs.writeFileSync(path.join(tmp, 'config', 'app.json'), '[1, 2]');
    assert.throws(() => inChild(root, code, { SCX_PRIVATE_DIR: tmp }), /config[\\/]app\.json: it must hold one JSON object/);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  await check('setup: the kit in git starts empty: document categories only, no university, accounts or sample data', async () => {
    const kit = JSON.parse(fs.readFileSync(path.join(root, 'data', 'seed.json'), 'utf8'));
    assert.ok(kit.categories.length > 0, 'there is no screen to add categories, so the kit brings them');
    for (const key of ['users', 'items', 'announcements', 'requests']) assert.deepEqual(kit[key], [], key);
    assert.deepEqual(kit.timetable, { terms: {} });
    for (const file of ['data/seed.json', 'config/app.json', 'config/branding.json', 'config/database.json']) {
      assert.doesNotMatch(fs.readFileSync(path.join(root, file), 'utf8'), /arkadian|อาร์คคาเดียน|@edu./i, `${file} holds no installation's own data`);
    }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-kit-'));
    const createJson = require(path.join(root, 'server/db/adapters/json'));
    const db = await createJson({ file: path.join(tmp, 'db.json'), seed: path.join(root, 'data', 'seed.json') }, { root });
    assert.equal((await db.listCategories()).length, kit.categories.length);
    assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'db.json'), 'utf8')).users.length, 0, 'the first admin comes from npm run create-admin');
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  await check('setup: one https site address turns on https-only cookies and sets the allowed address', async () => {
    const code = `const { loadConfig } = require(${JSON.stringify(path.join(root, 'server/lib/config'))});
      const c = loadConfig();
      console.log(JSON.stringify({ url: c.app.site.publicUrl || '', secure: Boolean(c.app.server.secureCookies), uni: c.branding.institution.name,
        primary: c.branding.colors.primary, logo: c.branding.logo, app: c.branding.appName }));`;
    const live = inChild(root, code, {
      SCX_PUBLIC_URL: 'https://docs.example.ac.th/login', SCX_UNI_NAME: 'Example University', SCX_PRIMARY_COLOR: '#0A7A3D',
      SCX_LOGO: '/assets/my-logo.svg', SCX_APP_NAME: 'DocDesk',
    }).out;
    assert.deepEqual(live, { url: 'https://docs.example.ac.th', secure: true, uni: 'Example University', primary: '#0A7A3D', logo: '/assets/my-logo.svg', app: 'DocDesk' });
    const local = inChild(root, code, { SCX_PUBLIC_URL: 'http://localhost:3000' }).out;
    assert.equal(local.secure, false, 'plain http on this computer keeps normal cookies');
    const bad = inChild(root, code, { SCX_PUBLIC_URL: 'http://docs.example.ac.th', SCX_PRIMARY_COLOR: 'red', SCX_LOGO: 'https://evil.example/x.svg' });
    assert.equal(bad.out.url, '', 'http on a real address is refused');
    assert.notEqual(bad.out.primary, 'red');
    assert.notEqual(bad.out.logo, 'https://evil.example/x.svg', 'logos come from this site only');
    assert.match(bad.log, /SCX_PUBLIC_URL must be an https address/);
  });
}

module.exports = { setupChecks };
