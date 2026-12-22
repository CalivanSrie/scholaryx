'use strict';

/**
 * Demo accounts from data/seed.json. Their passwords are printed in the README, so everyone knows them.
 * They are fine for trying the system out; on a live site (an https address, or NODE_ENV=production) the
 * server refuses to sign anyone in with one of these passwords, so a forgotten demo account cannot be
 * used to get in. Real accounts are made with `npm run create-admin` and the back office.
 */

const DEMO_LOGINS = [
  ['64000001', 'scholaryx-demo'], ['staff-001', 'scholaryx-staff'], ['staff-002', 'scholaryx-staff2'],
  ['teacher-001', 'scholaryx-teacher'], ['teacher-002', 'scholaryx-teacher2'], ['teacher-003', 'scholaryx-teacher3'],
  ['admin', 'scholaryx-admin'],
];
const PUBLIC_PASSWORDS = new Set(DEMO_LOGINS.map(([, password]) => password));

/** A real installation people use: an https public address is set, or NODE_ENV=production. */
const isLive = (settings) => !(settings && settings.siteMode === 'demo') && (process.env.NODE_ENV === 'production'
  || String(((settings && settings.get().site) || {}).publicUrl || '').startsWith('https://'));

/** True for any password from the README: known to everyone, whichever account it is tried on. */
const isPublicPassword = (password) => PUBLIC_PASSWORDS.has(password);

module.exports = { DEMO_LOGINS, isLive, isPublicPassword };
