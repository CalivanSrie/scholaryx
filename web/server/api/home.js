'use strict';

const { publicUser } = require('../lib/auth');
const { publicBranding } = require('../lib/branding');
const { isPasskeyReady } = require('./passkey');
const { isSsoUsable } = require('./sso');
const languages = require('../lib/languages');
const { listFor: announcementsFor } = require('../lib/announcements');
const { settingsOf } = require('../lib/academics/rules');

function register(route, { db, config, settings, access, mail, features, turnstile = null, siteMode = 'real', demoGuard = null }) {
  // Read on every request so back-office changes show up straight away.
  route('GET', '/api/branding', async () => {
    const sso = await isSsoUsable(settings);
    const langs = languages.publicState(settings);
    const branding = publicBranding(config.branding, {
      passkey: isPasskeyReady(db, settings),
      sso,
      passwordReset: Boolean(mail && mail.passwordResetReady()) && typeof db.updateUser === 'function',
      turnstile: turnstile ? turnstile.siteKey : '',
      features: features.list().filter((key) => key !== 'sso' || sso),
    });
    return { ...branding, locale: langs.default, languages: langs, timezone: settingsOf(settings).timezone, ...(siteMode === 'demo' ? { siteMode, demoTry: demoGuard ? demoGuard.quickTryRoles() : [] } : {}) };
  }, { feature: 'signin', public: true });

  route('GET', '/api/home', async ({ user }) => {
    const [counts, announcements] = await Promise.all([
      features.on('requests') ? db.countRequests(user.id) : null,
      features.on('announcements') ? announcementsFor({ db, settings }, user, 5) : [],
    ]);
    // Teachers: how many requests wait for their signature.
    let toSign;
    if (access.can(user, 'sign.requests') && typeof db.listRequestsForSigner === 'function') {
      const tagged = await db.listRequestsForSigner(user.id);
      toSign = tagged.filter((r) => {
        const mine = (r.signers || []).filter((s) => s.userId === user.id).pop();
        return mine && mine.status === 'waiting' && r.status !== 'approved' && r.status !== 'cancelled' && r.status !== 'rejected';
      }).length;
    }
    return { user: publicUser(user, access.tree()), counts, announcements, ...(toSign !== undefined ? { toSign } : {}) };
  }, { feature: 'accounts' });
}

module.exports = { register };
