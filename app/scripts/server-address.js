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
    + `window.SCX_SERVER_URL = ${JSON.stringify(address)};\n`;
}

function readConfig() {
  return JSON.parse(fs.readFileSync(path.join(APP, 'capacitor.config.json'), 'utf8'));
}

if (require.main === module) {
  const file = path.join(APP, 'www', 'server-address.js');
  const text = addressFile(readConfig());
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) fs.writeFileSync(file, text);
  console.log(`www/server-address.js: ${text.split('\n')[1]}`);
}

module.exports = { addressFile, readConfig, APP };
