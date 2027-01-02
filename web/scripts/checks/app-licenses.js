// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const APACHE_SHA256 = 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30';
const AGAIN = 'make the list and the page again: see "Licences inside the app" in app/README.md';
const VERSION_OF = {
  androidxActivityVersion: 'androidx.activity:activity',
  androidxAppCompatVersion: 'androidx.appcompat:appcompat',
  androidxCoordinatorLayoutVersion: 'androidx.coordinatorlayout:coordinatorlayout',
  androidxCoreVersion: 'androidx.core:core',
  androidxCredentialsVersion: 'androidx.credentials:credentials',
  androidxFragmentVersion: 'androidx.fragment:fragment',
  coreSplashScreenVersion: 'androidx.core:core-splashscreen',
  androidxWebkitVersion: 'androidx.webkit:webkit',
  androidxWindowVersion: 'androidx.window:window',
  androidxWorkVersion: 'androidx.work:work-runtime',
};
const NOT_IN_THE_APP = new Set(['junitVersion', 'androidxJunitVersion', 'androidxEspressoCoreVersion', 'cordovaAndroidVersion']);

const plain = (html) => html.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

async function appLicensesChecks({ check, root }) {
  const top = path.resolve(root, '..');
  const appDir = path.join(top, 'app');
  if (!fs.existsSync(path.join(appDir, 'android'))) return;
  const read = (...p) => fs.readFileSync(path.join(...p), 'utf8').replace(/\r\n/g, '\n');
  const pageFile = path.join(appDir, 'www', 'licenses.html');
  const page = () => {
    assert.ok(fs.existsSync(pageFile), 'the app has no page with the licences of its libraries');
    return read(pageFile);
  };
  const document = () => read(top, 'THIRD_PARTY_LICENSES.md');
  const listed = () => {
    const part = /\n### Libraries inside the Android app\n([\s\S]*?)\n## /.exec(document());
    assert.ok(part, 'THIRD_PARTY_LICENSES.md lists the libraries inside the Android app');
    const found = new Map();
    for (const [, group, names, version] of part[1].matchAll(/^\| ([a-z][\w.]+) \| ([\w., -]+) \| (\d[\w.-]*) \| /gm)) {
      for (const name of names.split(', ')) found.set(`${group}:${name}`, version);
    }
    assert.ok(found.size > 50, `only ${found.size} libraries were read from the list`);
    return found;
  };

  await check('app licences: the page inside the app names every library that THIRD_PARTY_LICENSES.md lists for the app, at the same version', () => {
    const shown = [...page().matchAll(/<li>([^<·]+?)(?: ·[^\n]*)?<\/li>/g)].map((m) => m[1]).sort();
    const mobile = document().split('\n## Mobile app')[1].split('\n### ')[0];
    const npm = [...mobile.matchAll(/^\| (@?[a-z][\w./-]*) \| (\d+\.\d+\.\d+) \|/gm)].map((m) => `${m[1]} ${m[2]}`);
    assert.ok(npm.length > 0);
    assert.deepEqual(shown, [...npm, ...[...listed()].map(([name, version]) => `${name} ${version}`)].sort(), AGAIN);
  });

  await check('app licences: the page holds the Apache License 2.0 letter by letter, the notices of Capacitor, and every link to a text leads to one', () => {
    const texts = new Map([...page().matchAll(/<pre id="([\w-]+)">\n([\s\S]*?)<\/pre>/g)].map((m) => [m[1], plain(m[2])]));
    const hashes = [...texts.values()].map((t) => crypto.createHash('sha256').update(t).digest('hex'));
    assert.ok(hashes.includes(APACHE_SHA256), 'the full text of the Apache License 2.0 is not there or was changed');
    const all = [...texts.values()].join('\n');
    const mobile = document().split('\n## Mobile app')[1].split('\n### ')[0];
    for (const [, line] of mobile.matchAll(/^\| [^|]+ \| [^|]+ \| [^|]+ \| `(Copyright[^`]+)` \|/gm)) assert.ok(all.includes(line), `${line} is missing`);
    for (const start of ['ANDROID SOFTWARE DEVELOPMENT KIT', 'Copyright 2012 The Chromium Authors', 'Copyright (c) 2017 Ivan Pusic']) assert.ok(all.includes(start), `${start} is missing`);
    const links = [...page().matchAll(/href="#([\w-]+)"/g)].map((m) => m[1]);
    assert.ok(links.length > 0);
    assert.deepEqual(links.filter((id) => !texts.has(id)), []);
    assert.doesNotMatch(page(), /<script|https?:\/\/[^\s"<]+"/, 'the page needs no script and nothing from the network');
  });

  await check('app licences: the versions in the list are those of app/android/variables.gradle', () => {
    const list = listed();
    const wanted = [...read(appDir, 'android', 'variables.gradle').matchAll(/^\s*(\w+Version) = '([^']+)'/gm)];
    assert.ok(wanted.length > 0);
    for (const [, key, version] of wanted) {
      if (NOT_IN_THE_APP.has(key)) continue;
      assert.ok(VERSION_OF[key], `${key} is new in variables.gradle: add it to this check and ${AGAIN}`);
      assert.equal(list.get(VERSION_OF[key]), version, `${VERSION_OF[key]} has another version now: ${AGAIN}`);
    }
  });

  await check('app licences: the first page of the app leads to the licences in both languages, the page for a missing server does not, and there is a way back', () => {
    const html = read(appDir, 'www', 'index.html');
    const welcome = html.slice(html.indexOf('id="welcome"'));
    assert.match(welcome, /<a [^>]*href="licenses\.html" data-text="licences"><\/a>\s*<\/main>/);
    assert.doesNotMatch(html.slice(0, html.indexOf('id="welcome"')), /licenses\.html/);
    const words = [...read(appDir, 'www', 'welcome.js').matchAll(/^\s+licences: '([^']+)'/gm)].map((m) => m[1]);
    assert.deepEqual(words, ['Open source licences', 'สัญญาอนุญาตของไลบรารี']);
    assert.ok((page().match(/<a [^>]*href="index\.html">/g) || []).length >= 1, 'no way back');
    for (const [, file] of page().matchAll(/<link rel="stylesheet" href="([^"]+)">/g)) assert.ok(fs.existsSync(path.join(appDir, 'www', file)), file);
  });

  await check('app licences: while the page is scrolled its text does not run through the clock of the phone, and a link to a licence stops below the clock with the name of the library in view', () => {
    const css = read(appDir, 'www', 'licenses.css');
    const cover = /^\.licences::before \{([^}]*)\}$/m.exec(css);
    assert.ok(cover, 'nothing covers the text behind the clock');
    for (const part of ['position: fixed;', 'inset: 0 0 auto;', 'height: env(safe-area-inset-top);']) assert.ok(cover[1].includes(part), `the cover needs "${part}"`);
    const stop = /^html:has\(\.licences\) \{ scroll-padding-top: calc\(env\(safe-area-inset-top\) \+ ([\d.]+)rem\); \}$/m.exec(css);
    assert.ok(stop && Number(stop[1]) >= 4, 'a link to a text stops behind the clock or hides the name of the library');
  });

  await check('app licences: the script reads the libraries Gradle settled on, and leaves the rest of THIRD_PARTY_LICENSES.md as it is', () => {
    const file = path.join(appDir, 'scripts', 'app-licenses.js');
    assert.ok(fs.existsSync(file), 'app/scripts/app-licenses.js is missing');
    const { packagesIn, withList, HEADING } = require(file);
    const report = [
      'debugRuntimeClasspath - Runtime classpath of \'/debug\'.', '+--- a.b:only-debug:1.0', '',
      'releaseRuntimeClasspath - Runtime classpath of \'/release\'.',
      '+--- z.y:late:1.0 -> 2.1', '|    +--- a.b:first:1.0', '|    +--- a.b:kept:3.0 (*)', '|    \\--- a.b:wish:9.0 (c)',
      '\\--- project \':capacitor-android\'', '     \\--- a.b:bare -> 4.0', '', '(c) - A dependency constraint',
    ].join('\n');
    assert.deepEqual(packagesIn(report).map((p) => `${p.group}:${p.name}:${p.version}`), ['a.b:bare:4.0', 'a.b:first:1.0', 'a.b:kept:3.0', 'z.y:late:2.1']);
    assert.throws(() => packagesIn('nothing'), /releaseRuntimeClasspath/);
    assert.throws(() => packagesIn('releaseRuntimeClasspath\n+--- a.b:gone:1.0 FAILED\n'), /did not find/);
    assert.equal(withList(`before\n${HEADING}\n\nold\n\n## Fonts\n`, `${HEADING}\n\nnew\n`), `before\n${HEADING}\n\nnew\n\n## Fonts\n`);
  });
}

module.exports = { appLicensesChecks };
