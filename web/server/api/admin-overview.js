'use strict';

/**
 * Admin back office, first screen and records:
 *   GET /api/admin/overview      people by role, requests by status, safety checks, the latest changes
 *   GET /api/admin/audit/search  the change history, searchable (who, what, which action), up to 2000 lines
 *   GET /api/admin/audit.csv     the same as a spreadsheet
 *   GET /api/admin/users.csv     the accounts as a spreadsheet (never passwords or secrets)
 */

const { str } = require('../lib/http');
const { ROLES } = require('../lib/access');
const { eachAccount, allAccounts, byName } = require('../lib/account-facts');
const { sendCsv } = require('../lib/csv');
const { shownEntry } = require('../lib/audit-entry');
const { isPasskeyReady } = require('./passkey');
const { isSsoReady } = require('./sso');
const { secureCookiesFrom } = require('../lib/security');
const { SWITCHABLE } = require('../lib/features');
const { NODE_MAJOR } = require('../lib/health/builtin');

const AUDIT_MAX = 2000;
const startedAt = Date.now();

function academicsZone(settings) {
  return require('../lib/academics/rules').settingsOf(settings).timezone;
}

function register(route, { db, settings, access, mail, config, features, signIns: signInsCtx, demoGuard = null }) {
  const today = () => new Date().toISOString().slice(0, 10);

  route('GET', '/api/admin/overview', async ({ user }) => {
    access.require(user, 'admin.settings');
    const roles = Object.fromEntries(ROLES.map((r) => [r, 0]));
    let total = 0;
    let off = 0;
    let mustTwoFactorButOff = 0;
    for await (const u of typeof db.listUsers === 'function' ? eachAccount(db) : []) {
      total += 1;
      if (u.active === false) {
        off += 1;
        continue;
      }
      roles[u.role] = (roles[u.role] || 0) + 1;
      if (access.twoFactorRequired(u) && !u.twoFactor.enabled) mustTwoFactorButOff += 1;
    }
    const signIns = features.on('signInStats') && typeof db.countSignIns === 'function' ? await db.countSignIns({ since: signInsCtx.dayStart(academicsZone(settings)) }) : null;
    const s = settings.get();
    const integrity = settings.verifyAudit();
    return {
      users: { total, off, roles, mustTwoFactorButOff },
      signIns: signIns && { today: signIns.total, failedToday: signIns.failed },
      requests: features.on('requests') ? await db.countRequestsByStatus({}) : null,
      on: Object.fromEntries(SWITCHABLE.map((key) => [key, features.on(key)])),
      checks: {
        database: db.name || 'custom',
        email: Boolean(mail && mail.enabled()),
        passwordReset: Boolean(mail && mail.passwordResetReady()),
        universitySignIn: isSsoReady(settings),
        passkeys: isPasskeyReady(db, settings),
        siteAddress: String((s.site || {}).publicUrl || '').startsWith('https://') && secureCookiesFrom(settings, (config && config.app.server) || {}),
        networkLock: Boolean((s.network || {}).adminOnlyFromAllowlist),
        historyIntact: integrity.ok,
      },
      auditKeyInPrivateFolder: !demoGuard && settings.auditKeyInPrivateFolder(),
      ...(access.can(user, 'admin.audit') ? { latest: settings.readAudit(8).map(shownEntry) } : {}),
      server: { ...(demoGuard ? {} : { node: NODE_MAJOR }), upSince: new Date(startedAt).toISOString() },
    };
  }, { feature: 'admin' });

  /** The history lines that match: free text over everything, or one action. */
  function searchAudit(query) {
    const q = str(query.get('q'), 100).toLowerCase();
    const action = str(query.get('action'), 60);
    const limit = Math.min(AUDIT_MAX, Math.max(1, Number(query.get('limit')) || 200));
    return settings.readAudit(AUDIT_MAX).map(shownEntry)
      .filter((e) => (!action || e.action === action) && (!q || JSON.stringify(e).toLowerCase().includes(q)))
      .slice(0, limit);
  }

  route('GET', '/api/admin/audit/search', async ({ user, query }) => {
    access.require(user, 'admin.audit');
    const all = settings.readAudit(AUDIT_MAX);
    return {
      entries: searchAudit(query),
      actions: [...new Set(all.map((e) => e.action).filter(Boolean))].sort(),
      integrity: settings.verifyAudit(),
    };
  }, { feature: 'admin' });

  route('GET', '/api/admin/audit.csv', async ({ user, query, res }) => {
    access.require(user, 'admin.audit');
    const rows = searchAudit(new URLSearchParams({ ...Object.fromEntries(query), limit: String(AUDIT_MAX) }))
      .map((e) => [e.at, e.action, e.name || '', e.byName || '', e.by || '', e.ip || '']);
    settings.audit({ action: 'audit_exported', name: String(rows.length), by: user.id, byName: user.name });
    sendCsv(res, `history-${today()}.csv`, ['at', 'action', 'detail', 'by_name', 'by_id', 'ip'], rows);
  }, { feature: 'admin' });

  route('GET', '/api/admin/users.csv', async ({ user, query, res }) => {
    access.require(user, 'admin.users');
    const role = str(query.get('role'), 10);
    const list = (await allAccounts(db, { role: ROLES.includes(role) ? role : '' })).sort(byName);
    const rows = list.map((u) => [
      u.studentId, u.name, u.email, u.faculty || '', u.role, u.active === false ? 'off' : 'active',
      u.twoFactor.enabled ? 'on' : 'off', u.hasPassword ? 'yes' : 'no', u.createdAt || '',
    ]);
    settings.audit({ action: 'users_exported', name: String(rows.length), by: user.id, byName: user.name });
    sendCsv(res, `accounts-${today()}.csv`, ['account_id', 'name', 'email', 'faculty', 'role', 'state', 'two_step', 'has_password', 'created_at'], rows);
  }, { feature: 'admin' });
}

module.exports = { register };
