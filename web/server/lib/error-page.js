'use strict';

/**
 * Error pages for people (not for the API, which keeps answering JSON). Made on the server in the
 * visitor's language, never indexed by search engines. Each kind of error says what happened in plain
 * words and what to do next (home, sign in, wait, retry).
 *
 * With the university pages on, the error is shown inside their header and footer, like a post
 * (landing-page.js renderSiteError). Otherwise it is a simple page of its own.
 * For when this server is not running at all, the reverse proxy can show public/errors/50x.html.
 */

const { renderSiteError } = require('./landing-page');
const languages = require('./languages');
const { creditHtml } = require('./credit');

const KNOWN = new Set([400, 401, 403, 404, 405, 408, 413, 414, 415, 429, 500, 502, 503, 504]);
const LANG_LABEL = Object.fromEntries(languages.LANGUAGES.map((l) => [l.code, l.native]));
const LANG_SHORT = Object.fromEntries(languages.LANGUAGES.map((l) => [l.code, l.short]));

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Did a person's browser ask for a page (rather than a script asking the API or for a file)? */
function wantsHtml(req, pathname) {
  if (pathname.startsWith('/api/')) return false;
  return /text\/html/i.test(String(req.headers.accept || ''));
}

function waitText(t, seconds) {
  if (!seconds) return '';
  return seconds < 90 ? t('common.seconds', { n: seconds }) : t('common.minutes', { n: Math.ceil(seconds / 60) });
}

/** What the page says and offers, the same in both looks. */
function describe({ status, code, dict, retryAfter, ref, signedIn, home, here }) {
  const t = (key, vars) => String(dict[key] ?? key).replace(/\{(\w+)\}/g, (_, k) => (vars && vars[k] != null ? vars[k] : ''));
  const kind = KNOWN.has(status) ? status : status >= 500 ? 500 : 400;
  // A few refusals have their own words (for example the back office closed to this network).
  const special = code && dict[`error.code.${code}`] ? t(`error.code.${code}`) : '';
  let text = special || t(`error.${kind}.text`);
  if (kind === 429 && retryAfter) text = `${text} ${t('error.waitFor', { wait: waitText(t, retryAfter) })}`;
  // "Home" is the university's home page (/edu/ by default); "/" itself stays the front page.
  const homeHref = /^\/[a-z0-9-]*\/?$/.test(home) ? home : '/';
  const actions = [{ href: homeHref, label: t('error.home'), primary: true }];
  if ((kind === 401 || kind === 403) && !signedIn) actions.push({ href: '/login', label: t('error.signIn') });
  if ([408, 429, 500, 502, 503, 504].includes(kind)) actions.push({ href: here, label: t('error.retry') });
  const note = `${t('error.codeLabel')} ${status}${code && code !== 'not_found' ? ` · ${code}` : ''}${ref ? ` · ${t('error.ref')} ${ref}` : ''}`;
  return { status, title: t(`error.${kind}.title`), text, actions, note, homeHref, t };
}

/**
 * @param {{ status: number, code?: string, lang: 'th'|'en', dict: object, branding: object, path: string,
 *           retryAfter?: number, ref?: string, signedIn?: boolean, home?: string,
 *           site?: object|null, pageOptions?: object }} o
 *   site + pageOptions (view, origin, defaultLang, year): show it inside the university pages' frame.
 */
function renderErrorPage({ status, code = '', lang, langs = languages.codes(), dict, branding, path: pagePath, retryAfter = 0, ref = '', signedIn = false, home = '/', site = null, pageOptions = null, posts = [] }) {
  // A path starting "//" (which "/.//host" becomes once the address is tidied) would make the language and
  // "try again" links point at another site.
  const here = typeof pagePath === 'string' && /^\/(?![/\\])[^\s"'<>]*$/.test(pagePath) ? pagePath : '/';
  const error = describe({ status, code, dict, retryAfter, ref, signedIn, home, here });
  if (site && pageOptions) return renderSiteError({ langs, ...pageOptions, branding, lang, dict, site, error, posts, path: here });

  const { t, homeHref } = error;
  const inst = branding.institution || {};
  const instName = lang === 'en' ? inst.name || inst.nameLocal || '' : inst.nameLocal || inst.name || '';
  const appName = branding.appName || 'Scholaryx';
  return `<!doctype html>
<html lang="${lang}" class="lp-root">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#0B1640">
  <meta name="robots" content="noindex">
  <title>${esc(`${status} · ${error.title} · ${instName || appName}`)}</title>
  <link rel="icon" href="/assets/logo.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/css/base/fonts.css">
  <link rel="stylesheet" href="/css/base/reset.css">
  <link rel="stylesheet" href="/css/base/tokens.css">
  <link rel="stylesheet" href="/brand.css">
  <link rel="stylesheet" href="/css/components/button.css">
  <link rel="stylesheet" href="/css/pages/landing.css">
  <link rel="stylesheet" href="/css/pages/error.css">
</head>
<body class="err-page">
  <main class="err" aria-labelledby="err-title">
    <a class="err__brand" href="${esc(homeHref)}"><img src="${esc(branding.logo || '/assets/logo.svg')}" alt="" width="48" height="48"><span>${esc(instName || appName)}</span></a>
    <p class="err__code" aria-hidden="true">${status}</p>
    <h1 class="err__title" id="err-title">${esc(error.title)}</h1>
    <p class="err__text">${esc(error.text)}</p>
    <div class="err__actions">${error.actions.map((a) => `<a class="btn ${a.primary ? 'btn--primary' : 'btn--ghost-light'} btn--lg" href="${esc(a.href)}">${esc(a.label)}</a>`).join('')}</div>
    <p class="err__ref">${esc(error.note)}</p>
  </main>
  <footer class="err-foot">
    ${langs.length > 1 ? `<nav class="err-foot__lang" aria-label="${esc(t('lang.label'))}">
      ${langs.map((c) => `<a href="${esc(`${here.split('?')[0]}?lang=${c}`)}" hreflang="${c}" lang="${c}" aria-label="${LANG_SHORT[c]} ${LANG_LABEL[c]}"${c === lang ? ' aria-current="page"' : ''}>${LANG_SHORT[c]}</a>`).join('')}
    </nav>` : ''}
    <p>${creditHtml()}</p>
  </footer>
</body>
</html>
`;
}

module.exports = { renderErrorPage, wantsHtml, KNOWN };
