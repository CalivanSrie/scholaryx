'use strict';

const APP_AGENT = /\bScholaryxApp\/\d/;
const APP_HEADER = 'x-scholaryx-app';
const PUBLIC_PAGES = new Set(['/', '/news', '/programs', '/units', '/contact', '/qa', '/feedback', '/site', '/signup', '/site-mode', '/privacy-notice', '/terms', '/cookies', '/apply', '/sitemap']);

function isAppClient(req) {
  const headers = (req && req.headers) || {};
  if (String(headers[APP_HEADER] || '').trim() === '1') return true;
  return APP_AGENT.test(String(headers['user-agent'] || ''));
}

function isPublicPage(pathname, folder) {
  const path = typeof pathname === 'string' && pathname.length > 1 ? pathname.replace(/(?<!\/)\/+$/, '') || '/' : pathname;
  if (PUBLIC_PAGES.has(path)) return true;
  if (typeof path === 'string' && path.startsWith('/apply/')) return true;
  return typeof folder === 'string' && folder !== '' && (path === `/${folder}` || path.startsWith(`/${folder}/`));
}

const SIGN_PATH = '/.well-known/scholaryx.json';
const SIGN = { product: 'Scholaryx', app: 1 };

const ssoOpensInApp = (settings) => {
  const { auth = {} } = settings.get();
  return !auth.sso || auth.sso.provider !== 'google';
};

module.exports = { isAppClient, isPublicPage, ssoOpensInApp, PUBLIC_PAGES, APP_AGENT, SIGN, SIGN_PATH };
