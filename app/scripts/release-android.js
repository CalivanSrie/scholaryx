// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { APP } = require('./server-address');
const { releaseProblems } = require('./release-check');
const { identityOf } = require('./identity');

const ROOT = path.resolve(APP, '..');
const WORK = path.join(APP, '.release');
const KEY = 'signing.p12';
const PROPERTIES = 'signing.properties';
const ALIAS = 'scholaryx';
const PARTS = ['android', 'scripts', 'www', 'package.json', 'capacitor.config.json'];
const SKIP = new Set(['build', '.gradle', 'local.properties', '.idea']);

const USAGE = `Builds the signed Android app of your institution.

  npm run release:android -- [--settings <folder>]

The folder (default: mobile-app in the private folder) holds app.json:
  { "url": "https://docs.your-university.ac.th", "appId": "th.ac.youruniversity.docs", "appName": "Docs" }
Add "choose": true for an app that any university can use: people type the address of their own system, and "url" is the
demo site. Add "version": "1.1.4" to give your app a number of its own (an update needs a higher one than the app on the
phone); without it the app has the number of Scholaryx. You get an .apk to install yourself and an .aab for Google Play.
The first run makes the signing key there. Keep a copy of the folder somewhere else: without the key and its password
the app can never be updated again. Needs Java 21 or later (JAVA_HOME) and the Android SDK (ANDROID_HOME).`;

function settingsFolder(args = process.argv.slice(2), env = process.env) {
  if (args.length === 2 && args[0] === '--settings') return path.resolve(args[1]);
  if (args.length) throw new Error(USAGE);
  return path.join(path.resolve(env.SCX_PRIVATE_DIR || path.join(ROOT, 'scholaryx-private')), 'mobile-app');
}

function configFor(base, own) {
  const config = {
    ...base,
    ...(own.appId ? { appId: own.appId } : {}),
    ...(own.appName ? { appName: own.appName } : {}),
    server: { ...base.server, url: String(own.url || '').replace(/\/$/, ''), cleartext: false, ...(own.allowNavigation ? { allowNavigation: own.allowNavigation } : {}) },
    plugins: { ...base.plugins, ScxServer: { choose: own.choose === true } },
  };
  const problems = releaseProblems(config);
  if (problems.length) throw new Error(problems.join('\n'));
  return config;
}

function run(command, args, options = {}) {
  const r = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 26, windowsHide: true, ...options });
  if (r.error) throw new Error(`${path.basename(command)}: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${path.basename(command)} stopped:\n${`${r.stdout}${r.stderr}`.trim().slice(-3000)}`);
  return r.stdout;
}

function javaTool(name, env = process.env) {
  if (!env.JAVA_HOME) throw new Error('Set JAVA_HOME to a Java 21 or later folder.');
  return path.join(env.JAVA_HOME, 'bin', process.platform === 'win32' ? `${name}.exe` : name);
}

function signingKey(folder, name) {
  const file = path.join(folder, PROPERTIES);
  const store = path.join(folder, KEY);
  if (fs.existsSync(file) !== fs.existsSync(store)) throw new Error(`${folder} holds only one of ${KEY} and ${PROPERTIES}. Put the other one back from your copy.`);
  let made = false;
  if (!fs.existsSync(file)) {
    const password = crypto.randomBytes(24).toString('base64url');
    const owner = name.replace(/[^\p{L}\p{N} .-]/gu, ' ').trim() || 'App';
    fs.writeFileSync(file, `file=${KEY}\nalias=${ALIAS}\npassword=${password}\n`, { mode: 0o600, flag: 'wx' });
    try {
      run(javaTool('keytool'), ['-genkeypair', '-keystore', store, '-storetype', 'PKCS12', '-alias', ALIAS, '-keyalg', 'RSA', '-keysize', '4096', '-validity', '18250', '-dname', `CN=${owner}`, '-storepass:env', 'SCX_KEY_PASSWORD'], { env: { ...process.env, SCX_KEY_PASSWORD: password } });
    } catch (err) {
      fs.rmSync(file);
      throw err;
    }
    fs.chmodSync(store, 0o600);
    made = true;
  }
  const password = /^password=(.+)$/m.exec(fs.readFileSync(file, 'utf8'))[1].trim();
  const pem = run(javaTool('keytool'), ['-exportcert', '-rfc', '-keystore', store, '-alias', ALIAS, '-storepass:env', 'SCX_KEY_PASSWORD'], { env: { ...process.env, SCX_KEY_PASSWORD: password } });
  return { file, made, fingerprint: new crypto.X509Certificate(pem).fingerprint256 };
}

const versionFor = (base, own) => (own.version === undefined ? base : String(own.version));

function copyProject(config, version) {
  const link = path.join(WORK, 'node_modules');
  const linked = fs.lstatSync(link, { throwIfNoEntry: false });
  if (linked && !linked.isSymbolicLink()) throw new Error(`${link} is not the link this script made. Look at it and remove it yourself.`);
  if (linked) fs.unlinkSync(link);
  fs.rmSync(WORK, { recursive: true, force: true });
  fs.mkdirSync(WORK);
  for (const part of PARTS) fs.cpSync(path.join(APP, part), path.join(WORK, part), { recursive: true, filter: (from) => !SKIP.has(path.basename(from)) });
  fs.symlinkSync(path.join(APP, 'node_modules'), link, 'junction');
  fs.writeFileSync(path.join(WORK, 'capacitor.config.json'), `${JSON.stringify(config, null, 2)}\n`);
  const about = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(WORK, 'package.json'), `${JSON.stringify({ ...about, version }, null, 2)}\n`);
}

function main() {
  const folder = settingsFolder();
  const settings = path.join(folder, 'app.json');
  if (!fs.existsSync(settings)) throw new Error(`${settings} is missing.\n\n${USAGE}`);
  const own = JSON.parse(fs.readFileSync(settings, 'utf8'));
  const config = configFor(JSON.parse(fs.readFileSync(path.join(APP, 'capacitor.config.json'), 'utf8')), own);
  const version = versionFor(JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')).version, own);
  const me = identityOf(config, version);
  const key = signingKey(folder, me.name);
  copyProject(config, me.version);
  run(process.execPath, [path.join(APP, 'node_modules', '@capacitor', 'cli', 'bin', 'capacitor'), 'sync', 'android'], { cwd: WORK });
  const android = path.join(WORK, 'android');
  const wrapper = path.join(android, 'gradle', 'wrapper', 'gradle-wrapper.jar');
  run(javaTool('java'), ['-classpath', wrapper, 'org.gradle.wrapper.GradleWrapperMain', 'assembleRelease', 'bundleRelease', '-Pandroid.overridePathCheck=true', '--console=plain', '-q'], { cwd: android, env: { ...process.env, SCX_APP_SIGNING: key.file } });
  const out = path.join(folder, `${me.id}-${me.version}.apk`);
  fs.copyFileSync(path.join(android, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk'), out);
  const store = out.replace(/\.apk$/, '.aab');
  fs.copyFileSync(path.join(android, 'app', 'build', 'outputs', 'bundle', 'release', 'app-release.aab'), store);
  console.log(`${me.name} ${me.version} for ${config.server.url}\n${out}\n${store}\n`);
  if (key.made) console.log(`A new signing key was made: copy ${KEY} and ${PROPERTIES} from ${folder} to a safe place now.\n`);
  console.log(`For fingerprint and Google sign-in in the app, set this in the .env of the server and restart it:\nSCX_ANDROID_APP=${me.id} ${key.fingerprint}`);
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

module.exports = { configFor, settingsFolder, versionFor };
