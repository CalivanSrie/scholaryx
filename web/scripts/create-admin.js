'use strict';

/**
 * Creates the first admin account for the back office (/console).
 *   node scripts/create-admin.js
 * Asks for an ID, email, name and password (the password is not shown while typing).
 * The password follows the same rules as the server, and may not be one of the demo passwords from the README
 * (a live site refuses those at sign-in).
 */

const readline = require('node:readline');
const { ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');

if (require.main === module) loadSecretsEnv(ROOT); // the database password may live in the private secrets.env

const { loadConfig } = require('../server/lib/config');
const { createDb } = require('../server/db');
const { hashPassword, passwordProblem } = require('../server/lib/password');
const { isPublicPassword } = require('../server/lib/demo-accounts');
const { refuseWhileRunning } = require('../server/lib/running-server');

const PROBLEMS = {
  too_short: 'Use at least 12 characters for an admin password.',
  too_long: 'Use at most 256 characters.',
  too_common: 'That password is too common. Choose another.',
  looks_like_account: 'The password must not contain the ID or the email name.',
};

/**
 * Asks one question at a time. Answers that arrive early (pasted, or piped in) wait for their question.
 * On a terminal a hidden answer is never drawn, also not when the line is redrawn after a backspace.
 */
function createAsker({ input = process.stdin, output = process.stdout } = {}) {
  const terminal = Boolean(input.isTTY && output.isTTY);
  const rl = readline.createInterface({ input, output, terminal });
  const lines = [];
  const waiting = [];
  let ended = false;
  rl.on('line', (line) => (waiting.length ? waiting.shift()(line) : lines.push(line)));
  rl.on('close', () => {
    ended = true;
    while (waiting.length) waiting.shift()(null);
  });
  let hiding = false;
  const write = rl._writeToOutput;
  rl._writeToOutput = (s) => {
    if (!hiding) write.call(rl, s);
  };

  async function ask(question, { hidden = false } = {}) {
    rl.setPrompt(question);
    rl.prompt();
    hiding = hidden && terminal;
    const answer = lines.length ? lines.shift() : ended ? null : await new Promise((resolve) => waiting.push(resolve));
    if (hiding) {
      hiding = false;
      output.write('\n');
    }
    if (answer === null) throw new Error('The answers ended before every question was asked.');
    return answer;
  }
  return { ask, close: () => rl.close() };
}

async function main() {
  const config = loadConfig();
  // Before any question: with the json database a running server would overwrite the new account.
  refuseWhileRunning(config.database, config.root, 'the new admin account');
  const { ask, close } = createAsker();
  try {
    const studentId = (await ask('Admin ID (letters, numbers, dashes): ')).trim();
    const email = (await ask('Email: ')).trim().toLowerCase();
    const name = (await ask('Full name: ')).trim();
    const password = await ask('Password (at least 12 characters): ', { hidden: true });
    const again = await ask('Password again: ', { hidden: true });

    if (!/^[A-Za-z0-9-]{3,32}$/.test(studentId)) throw new Error('The ID must be 3–32 letters, numbers or dashes.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('That email does not look right.');
    if (!name) throw new Error('Please enter a name.');
    if (password.length < 12) throw new Error(PROBLEMS.too_short);
    // Checked before the general rules (which also count it as too common), so the reason given is the real one.
    if (isPublicPassword(password)) throw new Error('That is a demo password printed in the README. Choose another.');
    const problem = passwordProblem(password, { studentId, email }, { branding: config.branding, publicUrl: ((config.app || {}).site || {}).publicUrl });
    if (problem) throw new Error(PROBLEMS[problem] || 'Choose another password.');
    if (password !== again) throw new Error('The two passwords are different.');

    const db = await createDb(config.database, { root: config.root });
    const user = await db.createUser({ studentId, email, name, faculty: '', passwordHash: await hashPassword(password), role: 'admin' });
    console.log(`Admin account created for ${user.email}. Sign in, then open /console.`);
  } finally {
    close();
  }
}

if (require.main === module) {
  main().then(() => process.exit(0)).catch((err) => {
    console.error(err.code === 'SCX_CONFLICT' ? 'That ID or email already has an account.' : `Could not create the admin: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { createAsker };
