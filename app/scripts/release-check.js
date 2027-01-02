// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { readConfig } = require('./server-address');

const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

function releaseProblems(config) {
  const problems = [];
  const server = (config && config.server) || {};
  const url = URL.parse(String(server.url || ''));
  if (!url || url.protocol !== 'https:') problems.push(`server.url must be your site's https address (now "${server.url || ''}").`);
  else if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) problems.push('server.url must be only the address, such as https://docs.your-university.ac.th, with no path.');
  if (server.cleartext !== false) problems.push('server.cleartext must be false: an app for release never sends anything unencrypted.');
  if (((config && config.android) || {}).allowMixedContent === true) problems.push('android.allowMixedContent must be false.');
  if (server.appStartPath !== '/login') problems.push('server.appStartPath must be "/login": the app opens on the sign-in page.');
  if (!/^ScholaryxApp\/\d+$/.test(String((config && config.appendUserAgent) || ''))) problems.push('appendUserAgent must be "ScholaryxApp/1": the server knows the app by it.');
  const hosts = server.allowNavigation || [];
  if (!Array.isArray(hosts) || hosts.some((h) => typeof h !== 'string' || !HOST.test(h))) problems.push('server.allowNavigation may list only exact host names, never "*" or a wildcard.');
  return problems;
}

if (require.main === module) {
  const problems = releaseProblems(readConfig());
  if (problems.length) {
    console.error('Not ready for release (capacitor.config.json):');
    for (const p of problems) console.error(`  - ${p}`);
    console.error('See "Going live" in app/README.md. For the Android emulator keep using npm run sync.');
    process.exit(1);
  }
  console.log('capacitor.config.json is ready for release.');
}

module.exports = { releaseProblems };
