'use strict';

/**
 * The private settings and keys, checked without a server:
 *   - a saved settings file cannot change how every object in the server behaves (prototype keys)
 *   - .env lines may end with a comment; a "#" inside quotes or inside a value (an address) stays
 *   - encryption at rest: wrong key refused, empty data comes back empty, no key means nothing new is stored
 *   - the keys that lock uploads and two-step secrets cannot be replaced or removed from the back office
 *   - secrets.env only brings in secrets: a server switch planted there is not loaded
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { createSettings, parseEnv, loadSecretsEnv, SettingsError } = require('../../server/lib/settings');
const vault = require('../../server/lib/vault');

function tempSettings(overridesText, appConfig = { a: { b: 1 } }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-secrets-'));
  if (overridesText !== undefined) fs.writeFileSync(path.join(dir, 'settings.json'), overridesText);
  const envState = { dir, file: path.join(dir, 'secrets.env'), external: new Set(), fileValues: {} };
  return { dir, settings: createSettings({ appConfig, envState }) };
}

async function secretsSafetyChecks({ check }) {
  await check('settings: every settings instance of one server writes all the secrets, and none brings back a removed one', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-secrets-'));
    const envState = { dir, file: path.join(dir, 'secrets.env'), external: new Set(), fileValues: { SCX_SMTP_URL: 'smtp://example.invalid' } };
    const names = ['SCX_SMTP_URL', 'SCX_SSO_CLIENT_SECRET', 'SCX_FILES_KEY'];
    const before = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    try {
      const first = createSettings({ appConfig: {}, envState });
      first.setSecret('SCX_FILES_KEY', 'a'.repeat(43));
      const second = createSettings({ appConfig: {}, envState });
      second.setSecret('SCX_SSO_CLIENT_SECRET', 'check-only');
      assert.deepEqual(Object.keys(parseEnv(fs.readFileSync(envState.file, 'utf8'))).sort(), [...names].sort(), 'a later instance keeps what an earlier one wrote');
      assert.throws(() => second.setSecret('SCX_FILES_KEY', 'b'.repeat(43)), SettingsError, 'and knows that key is locked');
      second.deleteSecret('SCX_SMTP_URL');
      first.setSecret('SCX_SSO_CLIENT_SECRET', 'check-only-2');
      assert.ok(!('SCX_SMTP_URL' in parseEnv(fs.readFileSync(envState.file, 'utf8'))), 'an earlier instance does not bring a removed secret back');
    } finally {
      for (const name of names) {
        if (before[name] === undefined) delete process.env[name];
        else process.env[name] = before[name];
      }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('settings: "__proto__" / "constructor" keys in saved settings change nothing outside the settings', async () => {
    const { dir, settings } = tempSettings('{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted2":"yes"}},"a":{"__proto__":{"polluted3":"yes"},"c":2}}');
    try {
      assert.equal({}.polluted, undefined, 'loading the file did not touch every object');
      assert.equal({}.polluted3, undefined, 'nor through a nested key');
      assert.deepEqual(settings.get().a, { b: 1, c: 2 }, 'the normal values still apply');
      assert.equal(Object.prototype.hasOwnProperty.call(settings.get(), 'constructor'), false);
      settings.saveOverrides(JSON.parse('{"__proto__":{"polluted4":"yes"},"x":{"constructor":{"prototype":{"polluted5":"yes"}}}}'));
      assert.equal({}.polluted4, undefined, 'saving did not touch every object');
      assert.equal({}.polluted5, undefined);
      assert.ok(!fs.readFileSync(path.join(dir, 'settings.json'), 'utf8').includes('polluted'), 'such keys are not written back');
    } finally {
      for (const k of ['polluted', 'polluted2', 'polluted3', 'polluted4', 'polluted5']) delete Object.prototype[k];
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('settings: .env comments after a value are dropped; "#" in quotes or inside a value stays', async () => {
    const env = parseEnv([
      'SCX_A=value # a comment',
      'SCX_B="quoted # not a comment"',
      'SCX_C="quoted" # comment',
      "SCX_D='single # kept' # comment",
      'SCX_E=https://sso.example.ac.th/#/login',
      'SCX_F=pass#word',
      'SCX_G= # nothing but a comment',
      'SCX_H=tab\t# comment',
      'SCX_I="with \\"escaped\\" quotes" # comment',
      'SCX_J=#starts-with-hash',
      '  # an indented comment line',
      'SCX_K="unclosed # value',
    ].join('\n'));
    assert.deepEqual(env, {
      SCX_A: 'value',
      SCX_B: 'quoted # not a comment',
      SCX_C: 'quoted',
      SCX_D: 'single # kept',
      SCX_E: 'https://sso.example.ac.th/#/login',
      SCX_F: 'pass#word',
      SCX_G: '',
      SCX_H: 'tab',
      SCX_I: 'with "escaped" quotes',
      SCX_J: '#starts-with-hash',
      SCX_K: '"unclosed',
    });
  });

  await check('vault: empty data comes back empty; a wrong key or a changed byte is refused', async () => {
    const keys = { SCX_FILES_KEY: crypto.randomBytes(32).toString('base64url'), SCX_2FA_KEY: crypto.randomBytes(32).toString('base64url') };
    vault.initVault({ secret: (n) => keys[n] || '', setSecret: () => {} });
    const empty = vault.seal('files', Buffer.alloc(0));
    assert.ok(vault.isSealed(empty), 'an empty file is still marked as encrypted');
    assert.equal(vault.open('files', empty).length, 0, 'and opens to nothing, not to the encrypted bytes');
    const a = vault.seal('files', Buffer.from('hello'));
    const b = vault.seal('files', Buffer.from('hello'));
    assert.ok(!a.subarray(5, 17).equals(b.subarray(5, 17)), 'a fresh nonce every time');
    const changed = Buffer.from(a);
    changed[changed.length - 1] ^= 1;
    assert.throws(() => vault.open('files', changed));
    const secret = vault.sealText('twoFactor', 'JBSWY3DPEHPK3PXP');
    assert.equal(vault.openText('twoFactor', secret), 'JBSWY3DPEHPK3PXP');
    keys.SCX_2FA_KEY = crypto.randomBytes(32).toString('base64url');
    assert.throws(() => vault.openText('twoFactor', secret), 'another key cannot open it');
  });

  await check('vault: when a key cannot be made, nothing is stored unencrypted (unless SCX_ALLOW_PLAIN_STORAGE=1); old plain data still opens', async () => {
    const before = process.env.SCX_ALLOW_PLAIN_STORAGE;
    const log = console.error;
    delete process.env.SCX_ALLOW_PLAIN_STORAGE;
    try {
      console.error = () => {};
      vault.initVault({ secret: () => '', setSecret: () => { throw Object.assign(new Error('read-only'), { code: 'EROFS' }); } });
      console.error = log;
      const refused = (e) => e.status === 503 && e.code === 'storage_key_missing';
      assert.throws(() => vault.seal('files', Buffer.from('scan')), refused, 'an upload is refused');
      assert.throws(() => vault.sealText('twoFactor', 'JBSWY3DPEHPK3PXP'), refused, 'two-step setup is refused');
      const users = new Map([['u1', { id: 'u1', studentId: 'staff-x', name: 'X', role: 'staff' }]]);
      const routes = {};
      require('../../server/api/twofactor').register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
        db: { updateUser: async (id, patch) => users.set(id, { ...users.get(id), ...patch }) },
        config: { app: { server: {} }, branding: {} }, settings: { audit() {} }, access: {}, auth: { listSessions: () => [{ current: true, createdAt: Date.now() }] }, secondStep: {},
      });
      await assert.rejects(routes['POST /api/me/2fa/setup']({ req: { headers: {} }, user: users.get('u1'), body: {} }), refused);
      assert.equal(users.get('u1').twoFactor, undefined, 'no secret was saved');
      assert.equal(vault.open('files', Buffer.from('from before')).toString(), 'from before', 'plain data from before still opens');
      assert.equal(vault.openText('twoFactor', Buffer.from('OLDSECRET').toString('base64')), 'OLDSECRET');
      process.env.SCX_ALLOW_PLAIN_STORAGE = '1';
      assert.equal(vault.seal('files', Buffer.from('scan')).toString(), 'scan', 'the opt-out stores it as it is');
    } finally {
      console.error = log;
      if (before === undefined) delete process.env.SCX_ALLOW_PLAIN_STORAGE;
      else process.env.SCX_ALLOW_PLAIN_STORAGE = before;
    }
  });

  await check('secrets: the keys that lock uploads, two-step secrets and signatures cannot be replaced or removed from the back office', async () => {
    const { dir, settings } = tempSettings();
    const names = ['SCX_FILES_KEY', 'SCX_2FA_KEY', 'SCX_MAIL_FROM'];
    const before = Object.fromEntries(names.map((k) => [k, process.env[k]]));
    try {
      settings.setSecret('SCX_FILES_KEY', 'first-key-made-on-start');
      const refuse = (fn) => assert.throws(fn, (e) => e instanceof SettingsError && e.code === 'secret_locked');
      refuse(() => settings.setSecret('SCX_FILES_KEY', 'another'));
      refuse(() => settings.deleteSecret('SCX_FILES_KEY'));
      settings.setSecret('SCX_2FA_KEY', 'k2');
      refuse(() => settings.setSecret('SCX_2FA_KEY', 'k3'));
      assert.equal(settings.secret('SCX_FILES_KEY'), 'first-key-made-on-start');
      assert.ok(settings.listSecrets().find((s) => s.name === 'SCX_FILES_KEY').locked, 'the list says which ones are locked');
      settings.setSecret('SCX_MAIL_FROM', 'x');
      settings.setSecret('SCX_MAIL_FROM', 'y');
      assert.equal(settings.deleteSecret('SCX_MAIL_FROM'), true, 'other secrets still change as before');
      assert.throws(() => settings.setSecret('SCX_TRUST_PROXY', '1'), (e) => e instanceof SettingsError && e.code === 'bad_secret_name');
    } finally {
      for (const k of names) {
        if (before[k] === undefined) delete process.env[k];
        else process.env[k] = before[k];
      }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('secrets asvs3 13.3.1: a secret can come from a file that a key vault or the system hands over, which is not written into secrets.env and never shown when it is wrong', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-secret-files-'));
    const touched = ['SCX_SMTP_URL', 'SCX_SMTP_URL_FILE', 'SCX_FILES_KEY', 'SCX_FILES_KEY_FILE', 'SCX_JSON_FILE', 'SCX_PRIVATE_DIR', 'SCX_NO_DOTENV'];
    const before = Object.fromEntries(touched.map((k) => [k, process.env[k]]));
    const file = path.join(root, 'smtp');
    const load = (given) => {
      for (const k of touched) delete process.env[k];
      Object.assign(process.env, { SCX_PRIVATE_DIR: path.join(root, 'private'), SCX_NO_DOTENV: '1', ...given });
      return loadSecretsEnv(path.join(root, 'web'));
    };
    try {
      fs.writeFileSync(file, 'smtps://u:top-secret@mail.example.edu\r\n');
      const envState = load({ SCX_SMTP_URL_FILE: file, SCX_JSON_FILE: path.join(root, 'db.json') });
      assert.equal(process.env.SCX_SMTP_URL, 'smtps://u:top-secret@mail.example.edu');
      const settings = createSettings({ appConfig: {}, envState });
      assert.ok(envState.external.has('SCX_SMTP_URL'), 'the back office cannot change it');
      assert.throws(() => settings.setSecret('SCX_SMTP_URL', 'smtps://other.example.edu'));
      assert.ok(!fs.existsSync(envState.file) || !fs.readFileSync(envState.file, 'utf8').includes('top-secret'));
      load({ SCX_SMTP_URL_FILE: file, SCX_SMTP_URL: 'smtps://u:top-secret@mail.example.edu' });
      fs.writeFileSync(path.join(root, 'empty'), '\n');
      const wrong = {
        'both set, to different': { SCX_SMTP_URL_FILE: file, SCX_SMTP_URL: 'smtps://else.example.edu' },
        'cannot be read \\(ENOENT\\)': { SCX_SMTP_URL_FILE: path.join(root, 'none') },
        'no usable text': { SCX_SMTP_URL_FILE: path.join(root, 'empty') },
        'full path': { SCX_SMTP_URL_FILE: 'smtp' },
      };
      for (const [why, given] of Object.entries(wrong)) assert.throws(() => load(given), (err) => new RegExp(why).test(err.message) && !err.message.includes('top-secret') && err.code === 'secret_file', why);
    } finally {
      for (const k of touched) {
        if (before[k] === undefined) delete process.env[k];
        else process.env[k] = before[k];
      }
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  await check('secrets: secrets.env brings in the secrets it holds, and never a server switch planted there', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-secrets-env-'));
    const dir = path.join(root, 'private');
    fs.mkdirSync(dir);
    // What an installation's secrets.env holds today, plus switches the back office must never be able to set.
    const kept = ['SCX_2FA_KEY', 'SCX_DB_TEST_URL', 'SCX_DB_URL', 'SCX_DB_VIEWER_URL', 'SCX_FILES_KEY', 'SCX_FORM_KEY',
      'SCX_MAIL_FROM', 'SCX_SIGNING_KEY', 'SCX_SMTP_URL', 'SCX_SSO_CLIENT_SECRET'];
    const planted = { SCX_TRUST_PROXY: '1', SCX_TWO_FACTOR_ROLES: 'none', SCX_PUBLIC_URL: 'https://evil.example', SCX_UPLOAD_DIR: '/tmp/x' };
    const lines = [...kept.map((k) => `${k}="value-of-${k}"`), 'SCX_CYBERMAIL_API_KEY="unused-value"',
      ...Object.entries(planted).map(([k, v]) => `${k}=${v}`)];
    fs.writeFileSync(path.join(dir, 'secrets.env'), `${lines.join('\n')}\n`);
    const touched = [...kept, ...Object.keys(planted), 'SCX_CYBERMAIL_API_KEY', 'SCX_PRIVATE_DIR', 'SCX_NO_DOTENV'];
    const before = Object.fromEntries(touched.map((k) => [k, process.env[k]]));
    const warn = console.warn;
    const warnings = [];
    try {
      for (const k of [...kept, ...Object.keys(planted), 'SCX_CYBERMAIL_API_KEY']) delete process.env[k];
      process.env.SCX_PRIVATE_DIR = dir;
      process.env.SCX_NO_DOTENV = '1';
      console.warn = (...args) => warnings.push(args.join(' '));
      const envState = loadSecretsEnv(path.join(root, 'web'));
      console.warn = warn;
      for (const k of kept) assert.equal(process.env[k], `value-of-${k}`, `${k} is loaded`);
      for (const k of Object.keys(planted)) assert.equal(process.env[k], undefined, `${k} is not loaded`);
      assert.equal(process.env.SCX_CYBERMAIL_API_KEY, undefined, 'a name nothing reads any more is not loaded');
      for (const k of Object.keys(planted)) assert.ok(warnings.some((w) => w.includes(k)), `a warning names ${k}`);
      assert.ok(!warnings.some((w) => w.includes('SCX_CYBERMAIL_API_KEY')), 'no warning for a retired name');
      assert.ok(!warnings.some((w) => /evil\.example|value-of-|none|\/tmp\/x/.test(w)), 'warnings never show a value');
      // Saving a secret from the back office keeps the lines it does not load, untouched.
      const settings = createSettings({ appConfig: {}, envState });
      settings.setSecret('SCX_MAIL_FROM', 'new-sender@example.edu');
      const after = parseEnv(fs.readFileSync(path.join(dir, 'secrets.env'), 'utf8'));
      assert.equal(after.SCX_MAIL_FROM, 'new-sender@example.edu');
      assert.equal(after.SCX_CYBERMAIL_API_KEY, 'unused-value');
      assert.equal(after.SCX_TRUST_PROXY, '1', 'left as it was, still not loaded');
      assert.ok(!settings.listSecrets().some((s) => s.name in planted), 'not listed as secrets');
    } finally {
      console.warn = warn;
      for (const k of touched) {
        if (before[k] === undefined) delete process.env[k];
        else process.env[k] = before[k];
      }
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

module.exports = { secretsSafetyChecks };
