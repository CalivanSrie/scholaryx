// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { APP } = require('./server-address');

const PAGE = path.join(APP, 'www', 'licenses.html');
const LIST = path.join(APP, '..', 'THIRD_PARTY_LICENSES.md');
const HEADING = '### Libraries inside the Android app';
const APACHE_SHA256 = 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30';
const APACHE = 'Apache-2.0';
const ANDROID_SDK = 'Android Software Development Kit License';
const CHROMIUM = 'Copyright 2012 The Chromium Authors';

const USAGE = `Writes www/licenses.html and the list of Android libraries in ../THIRD_PARTY_LICENSES.md.

  npm run licenses -- <file>

<file> holds the output of this command, run in android/ after the app was built once:
  gradlew :app:dependencies --configuration releaseRuntimeClasspath --console=plain
The license texts are read from the Gradle cache (GRADLE_USER_HOME, by default .gradle in your home folder), from
node_modules (npm ci) and from the Android SDK (ANDROID_HOME). A normal build does not need this script.`;

const inOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const lines = (text) => text.replace(/\r\n/g, '\n');
const words = (text) => text.replace(/\s+/g, ' ').trim();
const escaped = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function readReport(file) {
  const raw = fs.readFileSync(file);
  return lines(raw[0] === 0xff && raw[1] === 0xfe ? raw.toString('utf16le') : raw.toString('utf8'));
}

function packagesIn(report) {
  const from = report.search(/^releaseRuntimeClasspath\b/m);
  if (from < 0) throw new Error('This is not the list of releaseRuntimeClasspath.');
  const found = new Map();
  for (const line of report.slice(from).split('\n\n')[0].split('\n')) {
    if (/ FAILED$/.test(line)) throw new Error(`Gradle did not find a library: ${line.trim()}`);
    if (/\(c\)\s*$/.test(line)) continue;
    const m = /^[|+\\ ]*[+\\]--- ([\w.-]+):([\w.-]+)(?::([\w.+-]+))?(?: -> ([\w.+-]+))?/.exec(line);
    if (m) found.set(`${m[1]}:${m[2]}`, { group: m[1], name: m[2], version: m[4] || m[3] });
  }
  if (!found.size) throw new Error('The list names no library.');
  return [...found.values()].sort((a, b) => inOrder(a.group, b.group) || inOrder(a.name, b.name));
}

function unzip(buf) {
  const files = new Map();
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error('Not a zip file.');
  let at = buf.readUInt32LE(end + 16);
  for (let left = buf.readUInt16LE(end + 10); left > 0; left -= 1) {
    const [method, size] = [buf.readUInt16LE(at + 10), buf.readUInt32LE(at + 20)];
    const [nameLength, extra, note, start] = [buf.readUInt16LE(at + 28), buf.readUInt16LE(at + 30), buf.readUInt16LE(at + 32), buf.readUInt32LE(at + 42)];
    const name = buf.toString('utf8', at + 46, at + 46 + nameLength);
    files.set(name, () => {
      const data = start + 30 + buf.readUInt16LE(start + 26) + buf.readUInt16LE(start + 28);
      const part = buf.subarray(data, data + size);
      return method === 0 ? part : zlib.inflateRawSync(part);
    });
    at += 46 + nameLength + extra + note;
  }
  return files;
}

function cachedFiles(cache, { group, name, version }) {
  const dir = path.join(cache, group, name, version);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort();
}

const tag = (name, xml) => ((new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml || '') || [])[1] || '').trim();

function aboutPom(cache, item) {
  const pom = cachedFiles(cache, item).find((f) => f.endsWith('.pom'));
  if (!pom) throw new Error(`${item.group}:${item.name}:${item.version} is not in the Gradle cache. Build the app once, then try again.`);
  const xml = fs.readFileSync(pom, 'utf8');
  const about = {
    license: tag('name', tag('license', xml)),
    holder: tag('name', tag('organization', xml.replace(/<developers>[\s\S]*<\/developers>/, ''))) || tag('organization', tag('developer', xml)) || tag('name', tag('developer', xml)),
    isBom: tag('packaging', xml) === 'pom',
  };
  const parent = tag('parent', xml);
  if (parent && !(about.license && about.holder)) {
    const up = { group: tag('groupId', parent), name: tag('artifactId', parent), version: tag('version', parent) };
    if (cachedFiles(cache, up).length) {
      const above = aboutPom(cache, up);
      about.license = about.license || above.license;
      about.holder = about.holder || above.holder;
    }
  }
  return about;
}

function licenseId(item, name) {
  if (/^(?:The )?Apache (?:Software )?License, Version 2\.0$/.test(name)) return APACHE;
  if (name === ANDROID_SDK) return ANDROID_SDK;
  throw new Error(`${item.group}:${item.name}:${item.version} has a license this script does not know: ${name || 'none named'}. Add it to app/scripts/app-licenses.js.`);
}

function readLibrary(cache, item) {
  const about = aboutPom(cache, item);
  const files = cachedFiles(cache, item);
  const packed = files.find((f) => /\.(?:aar|jar)$/.test(f) && !/-(?:sources|javadoc)\.jar$/.test(f));
  const leads = !packed && (about.isBom || files.some((f) => f.endsWith('.module') && fs.readFileSync(f, 'utf8').includes('"available-at"')));
  if (!packed && !leads) throw new Error(`The file of ${item.group}:${item.name}:${item.version} is not in the Gradle cache. Build the app once, then try again.`);
  const own = [];
  const parts = [];
  if (packed) {
    const zip = unzip(fs.readFileSync(packed));
    const inner = zip.has('classes.jar') ? unzip(zip.get('classes.jar')()) : new Map();
    for (const [name, read] of [...zip, ...inner]) {
      if (/(?:^|\/)(?:LICEN[CS]E|NOTICE|COPYING)(?:\.\w+)?$/i.test(name)) own.push({ name, text: lines(read().toString('utf8')) });
    }
    if (zip.has('third_party_licenses.json')) {
      const text = zip.get('third_party_licenses.txt')();
      for (const [name, at] of Object.entries(JSON.parse(zip.get('third_party_licenses.json')().toString('utf8')))) {
        parts.push({ name, text: lines(text.toString('utf8', at.start, at.start + at.length)) });
      }
    }
  }
  return { ...item, license: licenseId(item, about.license), holder: about.holder, leads, own, parts };
}

function readNpm() {
  const { packages } = JSON.parse(fs.readFileSync(path.join(APP, 'package-lock.json'), 'utf8'));
  return Object.entries(packages).filter(([where, p]) => where && !p.dev).map(([where, p]) => {
    const dir = path.join(APP, where);
    const file = fs.readdirSync(dir).find((f) => /^licen[cs]e(?:\.\w+)?$/i.test(f));
    if (!file) throw new Error(`${where} has no license file.`);
    return { name: where.split('node_modules/').pop(), version: p.version, text: lines(fs.readFileSync(path.join(dir, file), 'utf8')) };
  });
}

function readAdopted() {
  const root = path.join(APP, 'node_modules', '@capacitor', 'android', 'capacitor', 'src', 'main', 'java');
  return fs.readdirSync(root, { recursive: true }).filter((f) => f.endsWith('.java')).sort().flatMap((f) => {
    const head = lines(fs.readFileSync(path.join(root, f), 'utf8')).split(/^(?:\/\/)?package /m)[0].trim();
    return /Copyright/.test(head) ? [{ name: path.basename(f), text: head }] : [];
  });
}

function chromiumLicense(sdk) {
  const tools = path.join(sdk || '', 'build-tools');
  const versions = sdk && fs.existsSync(tools) ? fs.readdirSync(tools).sort((a, b) => b.localeCompare(a, 'en', { numeric: true })) : [];
  for (const version of versions) {
    const file = path.join(tools, version, 'NOTICE.txt');
    const found = fs.existsSync(file) && /^\/\/ Copyright \(c\) 2012 The Chromium Authors\. All rights reserved\.\n(?:\/\/.*\n)+/m.exec(lines(fs.readFileSync(file, 'utf8')));
    if (found) return found[0].trimEnd();
  }
  throw new Error('The BSD license of The Chromium Authors was not found in build-tools/*/NOTICE.txt. Set ANDROID_HOME to the Android SDK.');
}

function collect(libraries, npm, adopted, bsd) {
  const texts = new Map();
  const add = (title, text, by) => {
    if (!texts.has(text)) texts.set(text, { text, titles: new Set(), by: new Set() });
    const entry = texts.get(text);
    entry.titles.add(title);
    for (const name of by) entry.by.add(name);
  };
  const sameHash = (text) => crypto.createHash('sha256').update(text).digest('hex') === APACHE_SHA256;
  const parts = libraries.flatMap((l) => l.parts.map((p) => ({ ...p, by: `${l.group}:${l.name}` })));
  const apache = parts.find((p) => sameHash(p.text));
  const sdk = parts.find((p) => p.text.trimStart().startsWith('ANDROID SOFTWARE DEVELOPMENT KIT'));
  if (!apache || !sdk) throw new Error('No library holds the full text of Apache License 2.0 or of the Android SDK license.');
  add('Apache License 2.0', apache.text, []);
  add(ANDROID_SDK, sdk.text, []);
  for (const p of npm) add(`${p.name} ${p.version}`, p.text, []);
  for (const f of adopted) add(`${f.name} in @capacitor/android`, f.text, []);
  if (adopted.some((f) => f.text.includes(CHROMIUM))) add('BSD license of The Chromium Authors', bsd(), []);
  for (const l of libraries) {
    for (const f of l.own) if (!words(apache.text).includes(words(f.text))) add(`${path.posix.basename(f.name)} of ${l.group}:${l.name}`, f.text, []);
  }
  for (const p of parts) add(p.name, p.text, [p.by]);
  return { texts: [...texts.values()], apache: apache.text, sdk: sdk.text };
}

const ownerOf = (l) => l.holder || (l.group.startsWith('com.google.android.') ? 'none named; a library of Google' : 'none named');

function rowsOf(libraries) {
  const rows = new Map();
  for (const l of libraries) {
    const key = [l.group, l.version, l.license, ownerOf(l)].join('\n');
    rows.set(key, [...(rows.get(key) || []), l]);
  }
  return [...rows.values()];
}

function whereText(row) {
  const real = row.filter((l) => !l.leads);
  if (row[0].license === ANDROID_SDK) return 'named in the POM; `third_party_licenses.txt` in each package holds the licenses of the parts inside it';
  const own = real.filter((l) => l.own.length).length;
  if (own && own === real.length) return '`LICENSE.txt` in each package';
  return own ? '`LICENSE.txt` in some of the packages, the POM of the others' : 'named in the POM';
}

function listText(libraries) {
  const rows = rowsOf(libraries).map((row) => `| ${row[0].group} | ${row.map((l) => l.name).join(', ')} | ${row[0].version} | ${row[0].license} | ${ownerOf(row[0])} | ${whereText(row)} |`);
  return `${HEADING}

The Android app (\`.apk\`) also holds these ${libraries.length} packages, which Gradle adds when the app is built. They are not in this
repository. The versions come from \`app/android/variables.gradle\` and from what those libraries need themselves, so
whoever builds the same source gets the same set. Some names only lead to another package of the same row (for example
\`annotation\` to \`annotation-jvm\`). The app carries the list and the full license texts in \`app/www/licenses.html\`.

| Maven group | Packages | Version | License | Owner or developer named in the POM | Where the license is |
|---|---|---|---|---|---|
${rows.join('\n')}

Some source files of \`@capacitor/android\` come from other projects: The Chromium Authors (BSD), The Android Open Source
Project and Google Inc. (Apache-2.0), and Ivan Pusic (MIT). Their notices are in \`app/www/licenses.html\` too.

This list and \`app/www/licenses.html\` are made by \`app/scripts/app-licenses.js\`; make them again after a library changes
(see \`app/README.md\`). The iOS project has not been built yet: check the libraries that Swift Package Manager or CocoaPods
adds in the build you publish.
`;
}

function pageText(libraries, npm, { texts, apache, sdk }) {
  const id = new Map(texts.map((t, i) => [t.text, `text-${i + 1}`]));
  const link = (text, label) => `<a href="#${id.get(text)}">${escaped(label)}</a>`;
  const items = (license) => libraries.filter((l) => l.license === license).map((l) => `      <li>${escaped(`${l.group}:${l.name} ${l.version}`)}</li>`).join('\n');
  const holders = [...new Set(libraries.filter((l) => l.license === APACHE).map((l) => l.holder).filter(Boolean))];
  const blocks = texts.map((t) => `    <details>
      <summary>${escaped([...t.titles].join(', '))}</summary>${t.by.size ? `\n      <p>Part of ${escaped([...t.by].join(', '))}</p>` : ''}
      <pre id="${id.get(t.text)}">
${escaped(t.text)}</pre>
    </details>`);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>Open source licences · Scholaryx</title>
  <link rel="stylesheet" href="offline.css">
  <link rel="stylesheet" href="licenses.css">
</head>
<body>
  <main class="licences">
    <a class="licences__back" href="index.html">← Back · <span lang="th">กลับ</span></a>
    <h1>Open source licences</h1>
    <p>This app holds the libraries below. Each one belongs to its owners and is used under its own licence.</p>
    <p lang="th">แอปนี้มีไลบรารีตามรายการด้านล่าง แต่ละตัวเป็นของเจ้าของเดิมและใช้ตามสัญญาอนุญาตของตัวเอง ข้อความสัญญาเป็นภาษาอังกฤษตามต้นฉบับ</p>
    <h2>Capacitor</h2>
    <ul>
${npm.map((p) => `      <li>${escaped(`${p.name} ${p.version}`)} · ${link(p.text, 'licence')}</li>`).join('\n')}
    </ul>
    <h2>Android libraries under the Apache License 2.0</h2>
    <p>${link(apache, 'Apache License 2.0')} · Named in the packages: ${escaped(holders.join(', '))}</p>
    <ul>
${items(APACHE)}
    </ul>
    <h2>Android libraries of Google</h2>
    <p>${link(sdk, ANDROID_SDK)} · The licences of the parts inside them are below.</p>
    <ul>
${items(ANDROID_SDK)}
    </ul>
    <h2>Licence texts · <span lang="th">ข้อความสัญญา</span></h2>
${blocks.join('\n')}
    <a class="licences__back" href="index.html">← Back · <span lang="th">กลับ</span></a>
  </main>
</body>
</html>
`;
}

function withList(document, section) {
  const start = document.indexOf(HEADING);
  const end = document.indexOf('\n## ', start);
  if (start < 0 || end < 0) throw new Error(`THIRD_PARTY_LICENSES.md has no "${HEADING}".`);
  return `${document.slice(0, start)}${section}${document.slice(end)}`;
}

function main(args = process.argv.slice(2), env = process.env) {
  if (args.length !== 1 || args[0].startsWith('-')) throw new Error(USAGE);
  const cache = path.join(env.GRADLE_USER_HOME || path.join(os.homedir(), '.gradle'), 'caches', 'modules-2', 'files-2.1');
  const libraries = packagesIn(readReport(args[0])).map((item) => readLibrary(cache, item));
  const npm = readNpm();
  const found = collect(libraries, npm, readAdopted(), () => chromiumLicense(env.ANDROID_HOME));
  const list = withList(lines(fs.readFileSync(LIST, 'utf8')), listText(libraries));
  fs.writeFileSync(PAGE, pageText(libraries, npm, found));
  fs.writeFileSync(LIST, list);
  console.log(`${libraries.length} Android packages, ${npm.length} npm packages, ${found.texts.length} license texts`);
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

module.exports = { packagesIn, unzip, withList, APACHE_SHA256, HEADING };
