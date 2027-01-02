// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const SETTING = 'SCX_ANDROID_APP';
const LINKS_PATH = '/.well-known/assetlinks.json';
const PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
const FINGERPRINT = /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/;
const MOST = 5;

function readAndroidApp(value, log = console) {
  const text = String(value || '').trim();
  if (!text) return null;
  const [packageName, ...rest] = text.split(/[\s,]+/).filter(Boolean);
  const fingerprints = [...new Set(rest.map((f) => f.toUpperCase()))];
  if (!PACKAGE.test(packageName) || !fingerprints.length || fingerprints.length > MOST || !fingerprints.every((f) => FINGERPRINT.test(f))) {
    log.warn(`[config] ${SETTING} must be the app's id, a space and the SHA-256 fingerprint of its signing key. Ignored.`);
    return null;
  }
  return { packageName, fingerprints };
}

function linksOf(app) {
  return [{
    relation: ['delegate_permission/common.handle_all_urls', 'delegate_permission/common.get_login_creds'],
    target: { namespace: 'android_app', package_name: app.packageName, sha256_cert_fingerprints: app.fingerprints },
  }];
}

const originsOf = (app) => (app ? app.fingerprints.map((f) => `android:apk-key-hash:${Buffer.from(f.replaceAll(':', ''), 'hex').toString('base64url')}`) : []);

module.exports = { readAndroidApp, linksOf, originsOf, LINKS_PATH, SETTING };
