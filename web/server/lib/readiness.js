// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DEMO_LOGINS } = require('./demo-accounts');
const { liveProblems } = require('./live-guard');
const { AREAS, areasOf } = require('./own-hosts');
const { dbTransport } = require('./db-transport');
const { ownerOnlyProblems } = require('./owner-only');
const { verifyPassword } = require('./password');
const { keyFrom } = require('./backups/crypt');
const keyAges = require('./key-ages');
const { typedKeys } = require('./vault');
const { targetOf: scannerOf } = require('./file-checks/virus-scan');

const LOOPBACK = /^(?:localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|::1)$/i;

const DAY = 24 * 60 * 60 * 1000;
const BACKUP_DAYS = 7;
const MANY_ADMINS = 5;
const ALL_USERS = 1000000;
const HTTPS_SITE = { get: () => ({ site: { publicUrl: 'https://site.example' } }) };
const PEOPLE_SQL = {
  demo: 'SELECT lower(student_id) AS login, password_hash FROM scx_users WHERE active AND lower(student_id) = ANY($1::text[])',
  admins: `SELECT u.id, coalesce((u.two_factor->>'enabled')::boolean, false) OR EXISTS (SELECT 1 FROM scx_passkeys p WHERE p.user_id = u.id) AS second_step
    FROM scx_users u WHERE u.active AND (u.role = 'admin' OR EXISTS (SELECT 1 FROM scx_user_roles r WHERE r.user_id = u.id AND r.role_id = 'admin'))`,
};

const inside = (outer, inner) => {
  const rel = path.relative(path.resolve(outer), path.resolve(inner));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

async function withPublicPassword(rows) {
  const passwords = new Map(DEMO_LOGINS.map(([login, password]) => [login.toLowerCase(), password]));
  const open = [];
  for (const { login, hash } of rows) if (passwords.has(login) && hash && await verifyPassword(passwords.get(login), hash)) open.push(login);
  return open;
}

async function peopleFromJson(file) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return { demo: [], admins: [] };
    throw err;
  }
  const users = (Array.isArray(data.users) ? data.users : []).filter((u) => u.active !== false);
  const keys = new Set((Array.isArray(data.passkeys) ? data.passkeys : []).map((p) => p.userId));
  return {
    demo: await withPublicPassword(users.map((u) => ({ login: String(u.studentId || '').toLowerCase(), hash: u.passwordHash }))),
    admins: users.filter((u) => u.role === 'admin' || (Array.isArray(u.roles) && u.roles.some((r) => r.roleId === 'admin')))
      .map((u) => ({ id: u.id, secondStep: Boolean(u.twoFactor && u.twoFactor.enabled) || keys.has(u.id) })),
  };
}

async function peopleFromPostgres(client) {
  await client.query('BEGIN READ ONLY');
  try {
    const demo = await client.query(PEOPLE_SQL.demo, [DEMO_LOGINS.map(([login]) => login.toLowerCase())]);
    const admins = await client.query(PEOPLE_SQL.admins);
    return {
      demo: await withPublicPassword(demo.rows.map((r) => ({ login: r.login, hash: r.password_hash }))),
      admins: admins.rows.map((r) => ({ id: r.id, secondStep: r.second_step === true })),
    };
  } finally {
    await client.query('ROLLBACK');
  }
}

async function peopleFromDb(db) {
  const found = [];
  for (const [login] of DEMO_LOGINS) {
    const u = await db.findUserByLogin(login);
    if (u && u.active !== false) found.push({ login: String(u.studentId || '').toLowerCase(), hash: u.passwordHash });
  }
  const admins = new Map();
  for (const by of [{ role: 'admin' }, { roleId: 'admin' }]) {
    for (const u of await db.listUsers({ ...by, active: true, limit: ALL_USERS })) admins.set(u.id, u);
  }
  const out = [];
  for (const u of admins.values()) {
    out.push({ id: u.id, secondStep: Boolean(u.twoFactor && u.twoFactor.enabled) || (await db.listPasskeys(u.id)).length > 0 });
  }
  return { demo: await withPublicPassword(found), admins: out };
}

function openTo(target, look) {
  try {
    return look(target, { deep: false });
  } catch (err) {
    return [`${target}: its rights could not be read (${String(err.message).split('\n')[0]})`];
  }
}

function checkReadiness({ config, settings, env = process.env, paths, envFiles = [], people = null, peopleError = '', backups = [], lockedMode = '', now = Date.now(), look = ownerOnlyProblems }) {
  const items = [];
  const add = (state, id, code, data, text, how = '') => items.push({ state, id, code, data, text, how });
  const app = config.app || {};
  const database = config.database || {};
  const mine = settings.get();
  const project = path.resolve(config.root, '..');
  const https = String((mine.site || {}).publicUrl || '').startsWith('https://');

  if (https) add('ok', 'https', 'https_ok', { url: mine.site.publicUrl }, `The site address is ${mine.site.publicUrl}.`);
  else add('fix', 'https', 'https_missing', {}, 'There is no https address.', 'Put the site behind https and set SCX_PUBLIC_URL=https://… in .env (SECURITY.md, section 4).');

  const hosts = areasOf(app.ownHosts, (mine.site || {}).publicUrl);
  const shared = AREAS.filter((area) => !hosts.on.has(area.name)).map((area) => area.env).join(', ');
  for (const problem of hosts.problems) add('fix', 'hosts', 'hosts_wrong', { name: problem.env }, problem.text, 'Correct it in .env (SECURITY.md, section 4).');
  if (!shared) add('ok', 'hosts', 'hosts_own', {}, 'The public website, the admissions website and the system people sign in to each have a host name of their own.');
  else if (!hosts.problems.length) add('confirm', 'hosts', 'hosts_shared', { names: shared }, `Public pages share the host name of the system people sign in to (${shared} empty).`, 'Fine for most universities. A host name of their own keeps a fault in a public page away from people who are signed in (SECURITY.md, section 4).');

  const unsafe = liveProblems({ env, app: { ...app, ownHosts: {} }, settings: HTTPS_SITE });
  const named = (line) => ({ name: (/^SCX_[A-Z0-9_]+/.exec(line) || ['SCX_…'])[0] });
  for (const line of unsafe.refuse) add('fix', 'settings', 'settings_unsafe', named(line), line);
  for (const line of unsafe.warn) add('warn', 'settings', 'settings_odd', named(line), line);
  if (!unsafe.refuse.length && !unsafe.warn.length) add('ok', 'settings', 'settings_ok', {}, 'No setting is on that is only for automated checks, and the proxy setting fits the address the server listens on.');
  if (!(app.server || {}).trustProxy) add('confirm', 'proxy', 'proxy_empty', {}, 'SCX_TRUST_PROXY is empty: right only when visitors reach Scholaryx with no proxy or tunnel in front.', 'Behind Cloudflare Tunnel set cloudflare, behind your own proxy true.');

  if (database.adapter === 'json') add('fix', 'database', 'database_json', {}, 'The json database is for trying Scholaryx out only.', 'Use PostgreSQL: docs/SETUP.md, step 3.');
  else if (database.adapter === 'postgres') {
    const pg = database.postgres || {};
    const t = dbTransport(env.SCX_DB_URL || pg.connectionString, pg);
    if (!t.local && t.plain) add('fix', 'database', 'database_plain', {}, 'The database is on another computer and the connection is not encrypted.', 'Set SCX_DB_SSL=on.');
    else if (!t.local && t.unverified) add('warn', 'database', 'database_unverified', {}, 'The certificate of the database is not checked (SCX_DB_SSL=on-noverify).', 'Set SCX_DB_SSL=on once the certificate is in place.');
    else add('ok', 'database', 'database_ok', {}, 'PostgreSQL is used, on this computer or over an encrypted connection.');
  } else add('confirm', 'database', 'database_own', {}, 'Your own database adapter is used.', 'Check yourself that its connection is encrypted and that the automated checks pass with it.');

  if (!people) add('confirm', 'accounts', 'accounts_unread', {}, `The accounts could not be looked at${peopleError ? ` (${peopleError})` : ''}.`, 'Check yourself that no demo account is left and that every admin uses two-step sign-in.');
  else {
    if (people.demo.length) add('fix', 'demo-accounts', 'demo_on', { n: people.demo.length }, `Demo accounts with public passwords are on: ${people.demo.join(', ')}.`, 'Delete them in Admin → Users.');
    else add('ok', 'demo-accounts', 'demo_none', {}, 'No demo account with a public password is on.');
    const without = people.admins.filter((a) => !a.secondStep).length;
    const total = people.admins.length;
    if (!total) add('fix', 'admins', 'admins_none', {}, 'There is no admin account.', 'Run npm run create-admin.');
    else if (without) add('warn', 'admins', 'admins_no_second', { n: without, total }, `${without} of ${total} admin account(s) have not set up two-step sign-in or a passkey yet.`, 'Whoever knows the password could set it up first: have them sign in now, or turn the account off.');
    else if (total > MANY_ADMINS) add('warn', 'admins', 'admins_many', { n: total }, `There are ${total} admin accounts.`, 'Give admin rights to as few people as possible.');
    else add('ok', 'admins', 'admins_ok', { n: total }, `${total} admin account(s), each with a second step.`);
  }

  for (const file of envFiles) {
    const data = { file: path.relative(project, file).split(path.sep).join('/') };
    if (openTo(file, look).length) add('fix', 'env-file', 'env_open', data, `${file} can be read by other accounts of this computer; it may hold passwords.`, process.platform === 'win32' ? 'Close it with icacls (SECURITY.md, section 5).' : `Run: chmod 600 ${file}`);
    else add('ok', 'env-file', 'env_ok', data, `${file} is readable by this account only.`);
  }
  if (inside(project, paths.privateDir)) add('fix', 'private-folder', 'private_inside', {}, `The private folder is inside the project folder (${paths.privateDir}): deleting or replacing the project would take the keys with it.`, 'Stop the server, move it out and set SCX_PRIVATE_DIR.');
  else add('ok', 'private-folder', 'private_outside', {}, 'The private folder is outside the project folder.');
  for (const [id, name, dir] of [['private-rights', 'private', paths.privateDir], ['upload-rights', 'uploads', paths.uploads]]) {
    if (!fs.existsSync(dir)) add('confirm', id, `${name}_missing`, {}, `${dir} does not exist yet.`, 'Start the server once with the live settings, then run this again.');
    else if (openTo(dir, look).length) add('fix', id, `${name}_open`, {}, `${dir} is open to other accounts of this computer.`, 'Start the server under its own account: it closes the folder, or says why it cannot ([private] in the log).');
    else add('ok', id, `${name}_closed`, {}, `${dir} is readable by this account only.`);
  }

  const key = keyFrom(env.SCX_BACKUP_KEY).state;
  if (key === 'ok') add('ok', 'backup-key', 'backup_key_ok', {}, 'Backups are encrypted.');
  else add('fix', 'backup-key', key === 'invalid' ? 'backup_key_invalid' : 'backup_key_missing', {}, key === 'invalid' ? 'SCX_BACKUP_KEY is not a 32-byte key, so no backup is made.' : 'Backups are not encrypted.', 'Set SCX_BACKUP_KEY (.env.example shows how to make one) and keep a copy apart from the backups.');
  const dates = mine[keyAges.KEPT];
  const old = keyAges.oldKeys(dates, { now }).filter((k) => env[k.name]);
  const names = old.map((k) => k.name).join(', ');
  if (!dates) add('confirm', 'key-age', 'keys_undated', {}, 'No key is older than 2 years. The server notes the date of each key from its next start.');
  else if (old.length) add('warn', 'key-age', 'keys_old', { n: old.length, names }, `${old.length} key(s) are older than 2 years: ${names}.`, keyAges.howToReplace(old.map((k) => k.name)));
  else add('ok', 'key-age', 'keys_ok', {}, 'No key has been in use for more than 2 years since its date was noted.');
  const typed = typedKeys({ secret: (name) => env[name] || '' });
  if (typed.length) add('warn', 'typed-keys', 'keys_typed', { n: typed.length, names: typed.join(', ') }, `Not made of 32 random bytes, so they look typed by hand and could be guessed: ${typed.join(', ')}.`, `Replace them with random keys. ${keyAges.howToReplace(typed)}`);

  const good = backups.filter((r) => r.ok && !r.removedAt);
  const newest = good.map((r) => Date.parse(r.finishedAt || r.startedAt)).filter(Number.isFinite).sort((a, b) => b - a)[0];
  const days = Math.floor((now - newest) / DAY);
  if (!newest) add('fix', 'backup', 'backup_none', {}, 'There is no finished backup.', 'Turn on the schedule on the Backups page, or run npm run db:backup.');
  else if (now - newest > BACKUP_DAYS * DAY) add('warn', 'backup', 'backup_old', { n: days }, `The newest backup is ${days} days old.`, 'Check the schedule on the Backups page.');
  else add('ok', 'backup', 'backup_ok', {}, 'There is a recent backup of the database.');
  if (good.some((r) => r.test && r.test.ok)) add('ok', 'backup-test', 'backup_test_ok', {}, 'A backup has passed a test restore.');
  else add('warn', 'backup-test', 'backup_test_none', {}, 'No backup has passed a test restore.', 'Press Test restore on the Backups page.');

  const network = mine.network || {};
  if (network.adminOnlyFromAllowlist === true) add('ok', 'network', 'network_ok', {}, 'The back office opens only from the listed networks.');
  else add('warn', 'network', 'network_open', {}, 'The back office opens from any network.', 'Admin → Security → Networks and limits.');
  if (env.SCX_SMTP_URL && env.SCX_MAIL_FROM) add('ok', 'email', 'email_ok', {}, 'Email is set up.');
  else add('warn', 'email', 'email_off', {}, 'Email is not set up, so invitations, "forgot password" and security notices reach nobody.', 'Set SCX_SMTP_URL and SCX_MAIL_FROM.');
  if (lockedMode === 'real') add('ok', 'site-mode', 'mode_ok', {}, 'The site mode is fixed to the real data.');
  else add('fix', 'site-mode', lockedMode === 'demo' ? 'mode_demo' : 'mode_open', {}, lockedMode === 'demo' ? 'The site is fixed to the demo data.' : 'An admin could switch the live site to the demo data.', 'Set SCX_SITE_MODE_LOCK=real.');
  const sso = (mine.auth || {}).sso || {};
  if (sso.enabled && !(Array.isArray(sso.allowedDomains) && sso.allowedDomains.length)) add('warn', 'sso', 'sso_any_domain', {}, 'University-account sign-in accepts any email domain.', 'Fill in "Only accept emails from" in Admin → Security.');

  add('confirm', 'folders', 'folders', {}, 'The uploads, forms, site pages and private folder are copied with every database backup, to another computer.', 'docs/UPDATING.md');
  add('confirm', 'key-copy', 'key_copy', {}, 'A copy of the private secrets.env, SCX_BACKUP_KEY and SCX_ADMISSIONS_KEY is kept apart from the backups.');
  add('confirm', 'disk', 'disk', {}, 'The disk that holds the data is encrypted. Files stored by version 1.0.0 without encryption are encrypted by the server after its next start; its log names those it could not.', 'docs/UPDATING.md');
  if (env.SCX_LOG_TO) add('ok', 'history', 'history_sent', {}, 'The server log and the change history are also sent to a log service (SCX_LOG_TO).');
  else add('confirm', 'history', 'history', {}, 'The change history is also sent to another computer.', 'Set SCX_LOG_TO in .env, or see SECURITY.md, section 11');
  const scanner = scannerOf(env.SCX_CLAMAV);
  const scannerAway = scanner && scanner.host && !scanner.secure && !LOOPBACK.test(scanner.host);
  if (!scanner) add('confirm', 'virus-scan', 'virus_off', {}, 'Uploaded files are not scanned for viruses.', 'Set SCX_CLAMAV (SECURITY.md, section 3).');
  else if (scannerAway) add('warn', 'virus-scan', 'virus_plain', {}, 'The virus scanner is on another computer and uploads travel to it unencrypted.', 'Put TLS in front of it and use tls://host:port, or run it on this computer.');
  else add('ok', 'virus-scan', 'virus_on', {}, 'Uploaded files are scanned for viruses, on this computer or over an encrypted connection.');
  add('confirm', 'outbound', 'outbound', {}, 'A firewall lets this server open connections only to the services it uses: the database, email, the university sign-in and those you set up.', 'SECURITY.md, section 5');
  const visits = Number(env.SCX_TRAFFIC_LOG_DAYS) || 0;
  if (visits) add('ok', 'traffic', 'traffic_ok', { n: visits }, `Visits are recorded for ${visits} days.`);
  else add('confirm', 'traffic', 'traffic_off', {}, 'A record of visits (who connected, when and from which address) is kept somewhere for at least 90 days, as Thai law asks of service providers.', 'Set SCX_TRAFFIC_LOG_DAYS=90 in .env, or keep it in the log of your web server or network (SECURITY.md, section 11).');
  add('confirm', 'updates', 'updates', {}, 'Someone is responsible for installing updates soon after they come out.');
  add('confirm', 'outside-test', 'outside_test', {}, 'Someone outside the team has tested the installation.');
  return items;
}

module.exports = { checkReadiness, peopleFromJson, peopleFromPostgres, peopleFromDb, BACKUP_DAYS, MANY_ADMINS };
