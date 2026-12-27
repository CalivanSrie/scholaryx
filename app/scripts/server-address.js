'use strict';

/**
 * Writes www/server-address.js from capacitor.config.json (server.url).
 * The offline page is a file inside the app, so after a failed first start "back" and "reload" only show it
 * again: its "Try again" needs the server's address to go back to. Runs before every `cap copy` and
 * `cap sync` (package.json "capacitor:copy:before"), so it cannot fall behind the config.
 *   node scripts/server-address.js
 */

const fs = require('node:fs');
const path = require('node:path');

const APP = path.resolve(__dirname, '..');

/** The text of www/server-address.js for a Capacitor config (an empty address when server.url is missing or not http/https). */
function addressFile(config) {
  const url = String((config.server || {}).url || '');
  const address = /^https?:\/\/[^\s/?#]+/i.test(url) ? url : '';
  return '// Made by scripts/server-address.js from capacitor.config.json (server.url). Do not edit: run npm run sync.\n'
    + `window.SCX_SERVER_URL = ${JSON.stringify(address)};\n`
    + `window.SCX_MIN_WEBVIEW = ${Number((config.android || {}).minWebViewVersion) || 0};\n`;
}

function onePage(read) {
  const swaps = [
    [/<link rel="stylesheet" href="([\w.-]+)">/g, (all, name) => `<style>\n${read(name)}</style>`],
    [/<script src="([\w.-]+)"><\/script>/g, (all, name) => `<script>\n${read(name).replace(/<(?=[/!])/g, '\\x3c')}</script>`],
    [/ src="([\w.-]+\.svg)"/g, (all, name) => ` src="data:image/svg+xml;base64,${Buffer.from(read(name)).toString('base64')}"`],
  ];
  const page = swaps.reduce((html, [pattern, put]) => html.replace(pattern, put), read('offline.html'));
  const left = /<(?:link|script|img)[^>]* (?:src|href)="(?!data:)[^"]*"/.exec(page);
  if (left) throw new Error(`offline.html still needs another file: ${left[0]}`);
  return page;
}

function readPart(name) {
  return fs.readFileSync(path.join(APP, 'www', name), 'utf8').replace(/\r\n/g, '\n');
}

function readConfig() {
  return JSON.parse(fs.readFileSync(path.join(APP, 'capacitor.config.json'), 'utf8'));
}

if (require.main === module) {
  const file = path.join(APP, 'www', 'server-address.js');
  const text = addressFile(readConfig());
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) fs.writeFileSync(file, text);
  const page = path.join(APP, 'www', 'offline-page.html');
  const html = onePage(readPart);
  if (!fs.existsSync(page) || fs.readFileSync(page, 'utf8') !== html) fs.writeFileSync(page, html);
  console.log(`www/server-address.js: ${text.split('\n')[1]}`);
}

module.exports = { addressFile, onePage, readPart, readConfig, APP };
