'use strict';

/**
 * Cloudflare Turnstile, a check that a person (not a robot) sends a public form. Optional: on only when both
 * keys are set in .env, and every part of it (script, box on the page, check on the server) is off otherwise.
 *   SCX_TURNSTILE_SITE_KEY     shown to browsers
 *   SCX_TURNSTILE_SECRET_KEY   stays on the server
 * Checked on: the contact forms (/contact, /qa, /feedback) and "forgot password".
 * The browser sends the answer as "cf-turnstile-response" (the forms) or "turnstile" (the JSON API).
 * A missing, used or wrong answer, or no reply from Cloudflare, is refused (400 bot_check).
 * The answer must also have been given on this site: when the site's address is known (Admin → site address /
 * SCX_PUBLIC_URL, and the allowed origins), the hostname Cloudflare reports must be one of those, so an answer
 * solved on another site with the same key does not count. Without a known address it is not compared.
 * Cloudflare's test keys (secret 1x…, 2x…, 3x…) report "example.com" and pass or fail every answer as they are
 * made to, so with them it is not compared either.
 */

const ORIGIN = 'https://challenges.cloudflare.com';
const VERIFY_URL = `${ORIGIN}/turnstile/v0/siteverify`;
const TIMEOUT_MS = 10000;
const KEY = /^[\w-]{10,100}$/;
const TEST_SECRET = /^[123]x0+AA$/; // https://developers.cloudflare.com/turnstile/troubleshooting/testing/

/** Host names of the given addresses, lower case; anything that is not an address is left out. */
function hostsOf(urls) {
  const out = new Set();
  for (const u of Array.isArray(urls) ? urls : [urls]) {
    try {
      if (u) out.add(new URL(String(u)).hostname.toLowerCase());
    } catch {
      // not an address
    }
  }
  return out;
}

/** siteUrls: () => this site's addresses, read on each check so a change in the back office applies at once. */
function createTurnstile(env = process.env, { fetchImpl = globalThis.fetch, siteUrls = () => [] } = {}) {
  const siteKey = String(env.SCX_TURNSTILE_SITE_KEY || '').trim();
  const secret = String(env.SCX_TURNSTILE_SECRET_KEY || '').trim();
  const enabled = KEY.test(siteKey) && KEY.test(secret);
  if ((siteKey || secret) && !enabled) console.warn('[turnstile] set both SCX_TURNSTILE_SITE_KEY and SCX_TURNSTILE_SECRET_KEY; the bot check is off');

  /** True when Turnstile is off, or Cloudflare says this answer is good and was given on this site. */
  async function verify(answer, ip) {
    if (!enabled) return true;
    const token = typeof answer === 'string' ? answer.trim() : '';
    if (!token || token.length > 2048) return false;
    const form = new URLSearchParams({ secret, response: token });
    if (ip) form.set('remoteip', ip);
    try {
      const res = await fetchImpl(VERIFY_URL, { method: 'POST', redirect: 'error', body: form, signal: AbortSignal.timeout(TIMEOUT_MS) });
      const data = await res.json();
      if (!data || data.success !== true) return false;
      const hosts = TEST_SECRET.test(secret) ? new Set() : hostsOf(siteUrls());
      if (hosts.size && !hosts.has(String(data.hostname || '').toLowerCase())) {
        console.warn('[turnstile] refused an answer given on another site');
        return false;
      }
      return true;
    } catch (err) {
      console.warn(`[turnstile] no answer from Cloudflare: ${err.message}`);
      return false;
    }
  }

  return { enabled, siteKey: enabled ? siteKey : '', origin: ORIGIN, verify };
}

/** The answer a request carries: the forms' field, or the API's. */
const answerOf = (body) => (body && typeof body === 'object' ? body['cf-turnstile-response'] || body.turnstile : '');

module.exports = { createTurnstile, answerOf, ORIGIN };
