// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readConfig, APP } = require('./server-address');

const APP_ID = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/;
const VERSION = /^(\d+)\.(\d{1,2})\.(\d{1,2})$/;

const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const androidText = (s) => xml(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '\\"').replace(/^([@?])/, '\\$1');

function identityOf(config, version) {
  const id = String((config && config.appId) || '');
  const name = String((config && config.appName) || '').trim();
  const parts = VERSION.exec(String(version || ''));
  if (!APP_ID.test(id)) throw new Error(`appId "${id}" must look like th.ac.youruniversity.scholaryx: small letters and digits, parted by dots.`);
  if (!name) throw new Error('appName is empty.');
  if (!parts) throw new Error(`version "${version}" in package.json must look like 1.2.3.`);
  const url = String(((config && config.server) || {}).url || '');
  const site = /^https:\/\/[^\s/?#"'\\<>&]+$/.test(url) ? url : '';
  return { id, name, site, version: parts[0], code:Number(parts[1]) * 10000 + Number(parts[2]) * 100 + Number(parts[3]) };
}

function swap(text, pattern, put, what) {
  if (!text.match(pattern)) throw new Error(`${what} was not found.`);
  return text.replace(pattern, (all, before, after) => `${before}${put}${after}`);
}

const FILES = {
  'android/app/build.gradle': (text, me) => {
    const withId = swap(text, /(\bapplicationId ")[^"]*(")/, me.id, 'applicationId');
    const withCode = swap(withId, /(\bversionCode )\d+()/, me.code, 'versionCode');
    return swap(withCode, /(\bversionName ")[^"]*(")/, me.version, 'versionName');
  },
  'android/app/src/main/res/values/strings.xml': (text, me) => {
    const statements = me.site ? JSON.stringify([{ include: `${me.site}/.well-known/assetlinks.json` }]) : '[]';
    const put = { app_name: me.name, title_activity_main: me.name, package_name: me.id, custom_url_scheme: me.id, asset_statements: statements };
    return Object.entries(put).reduce((t, [key, value]) => swap(t, new RegExp(`(<string name="${key}"[^>]*>)[^<]*(</string>)`), androidText(value), key), text);
  },
  'ios/App/App/Info.plist': (text, me) => swap(text, /(<key>CFBundleDisplayName<\/key>\s*<string>)[^<]*(<\/string>)/, xml(me.name), 'CFBundleDisplayName'),
  'ios/App/App.xcodeproj/project.pbxproj': (text, me) => {
    const withId = swap(text, /(\bPRODUCT_BUNDLE_IDENTIFIER = )[^;]*(;)/g, me.id, 'PRODUCT_BUNDLE_IDENTIFIER');
    const withVersion = swap(withId, /(\bMARKETING_VERSION = )[^;]*(;)/g, me.version, 'MARKETING_VERSION');
    return swap(withVersion, /(\bCURRENT_PROJECT_VERSION = )[^;]*(;)/g, me.code, 'CURRENT_PROJECT_VERSION');
  },
};

function writeIdentity(appDir, me) {
  const changed = [];
  for (const [name, edit] of Object.entries(FILES)) {
    const file = path.join(appDir, name);
    if (!fs.existsSync(file)) continue;
    const before = fs.readFileSync(file, 'utf8');
    const after = edit(before, me);
    if (after === before) continue;
    fs.writeFileSync(file, after);
    changed.push(name);
  }
  return changed;
}

if (require.main === module) {
  try {
    const { version } = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8'));
    const me = identityOf(readConfig(), version);
    const changed = writeIdentity(APP, me);
    console.log(`${me.name} · ${me.id} · ${me.version} (${me.code})${changed.length ? `: wrote ${changed.join(', ')}` : ''}`);
  } catch (err) {
    console.error(`App name and version: ${err.message}`);
    process.exit(1);
  }
}

module.exports = { identityOf, writeIdentity, FILES };
