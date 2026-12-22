'use strict';

/**
 * Rate limits for the API, set in config/app.json → security.rateLimits. The numbers can also be changed
 * in the back office (/console → Network and limits) and apply at once; the time windows need a restart.
 * Listed network addresses (server/lib/network.js) get their own per-address limit.
 *   api.perAccount       every API call by one signed-in account
 *   api.perAddress       API calls from one address while signed out (sign-in page, public data)
 *   uploads              files sent by one account
 *   downloads            files fetched by one account
 *   avatarChanges        profile picture changes by one account
 *   messages             messages sent from the public contact pages by one address (server/lib/messages.js)
 *   passwordResets       "forgot password" requests from one address, for any account (server/api/reset.js);
 *                        each account also gets at most 3 emails an hour
 * Sign-in attempts have their own limits (security.login*).
 * Over a limit the server answers 429 with Retry-After (seconds to wait).
 */

const { HttpError } = require('./http');
const { createRateLimiter, windowMinutesOf } = require('./rate-limit');

const DEFAULTS = {
  api: { perAccount: 300, perAddress: 600, windowMinutes: 1 },
  uploads: { maxPerWindow: 60, windowMinutes: 10 },
  downloads: { maxPerWindow: 300, windowMinutes: 10 },
  avatarChanges: { maxPerWindow: 20, windowMinutes: 60 },
  passwordResets: { perAddress: 10, windowMinutes: 60 },
};

class RateLimited extends HttpError {
  constructor(code, retryAfter) {
    super(429, code);
    this.retryAfter = retryAfter;
  }
}

function createRateLimits(security = {}, network = null) {
  const set = security.rateLimits || {};
  const keepWindow = (name, given) => ({ ...given, windowMinutes: windowMinutesOf(given.windowMinutes, DEFAULTS[name].windowMinutes) });
  const pick = (name) => keepWindow(name, { ...DEFAULTS[name], ...(set[name] || {}) });
  // Older config kept the upload limit at security.uploads.
  const uploads = keepWindow('uploads', { ...pick('uploads'), ...(security.uploads || {}) });
  const api = pick('api');
  const downloads = pick('downloads');
  const avatar = pick('avatarChanges');
  const resets = pick('passwordResets');

  const live = network ? network.limits : null;
  const limiters = {
    account: createRateLimiter({ max: live ? live.apiPerAccount : api.perAccount, windowMinutes: api.windowMinutes }),
    address: createRateLimiter({ max: live ? live.apiPerAddress : api.perAddress, windowMinutes: api.windowMinutes }),
    uploads: createRateLimiter({ max: live ? live.uploads : uploads.maxPerWindow, windowMinutes: uploads.windowMinutes }),
    downloads: createRateLimiter({ max: live ? live.downloads : downloads.maxPerWindow, windowMinutes: downloads.windowMinutes }),
    avatarChanges: createRateLimiter({ max: live ? live.avatarChanges : avatar.maxPerWindow, windowMinutes: avatar.windowMinutes }),
    passwordResets: createRateLimiter({ max: live ? live.passwordResetsPerAddress : resets.perAddress, windowMinutes: resets.windowMinutes }),
  };
  const CODES = {
    account: 'too_many_requests',
    address: 'too_many_requests',
    uploads: 'too_many_uploads',
    downloads: 'too_many_downloads',
    avatarChanges: 'too_many_changes',
    passwordResets: 'too_many_requests',
  };

  /** Counts one use of `name` for `key`; throws 429 when over the limit. */
  function take(name, key) {
    const wait = limiters[name].take(key);
    if (wait) throw new RateLimited(CODES[name], wait);
  }

  return { take };
}

module.exports = { createRateLimits, RateLimited };
