'use strict';

/**
 * The public front page at "/": banner, two big buttons (news, faculties and programs),
 * the university's social links and the footer. Everything is set in the back office
 * (Admin → Front page) and saved under `landing` in the private settings.json.
 *
 * Banner pictures are files in the site folder (default data/site, move with SCX_SITE_DIR),
 * one per language; settings only keep their file names.
 */

const fs = require('node:fs');
const path = require('node:path');
const { asText, cut } = require('./text');

const languages = require('./languages');
const LANGS = languages.codes();
const BUTTONS = ['news', 'programs'];
const SOCIAL = ['facebook', 'x', 'youtube', 'instagram', 'tiktok', 'line'];
const BANNER_FILE = /^banner-(th|en)-[0-9a-f]{16}\.webp$/;
// Characters that have no place in a short label: control characters.
const UNSAFE_TEXT = /[\u0000-\u001f\u007f]/g;
// A path on this site: "/hub" or "/status?x=1", never "//other.site".
const SITE_PATH = /^\/(?!\/)[\w\-./?=&#%~+]*$/;

const LIMITS = { title: 60, subtitle: 120, heroTitle: 80, heroSubtitle: 200, alt: 200, copyright: 200, program: 120 };
const MAX_PROGRAMS = 60;

function siteDirFor(root) {
  return path.resolve(process.env.SCX_SITE_DIR || path.join(root, 'data', 'site'));
}

/** A link the front page may point to: http(s) anywhere, or a path on this site. */
function isLinkAllowed(value) {
  if (typeof value !== 'string' || !value || value.length > 2000) return false;
  if (SITE_PATH.test(value)) return true;
  try {
    const u = new URL(value);
    return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password && Boolean(u.hostname);
  } catch {
    return false;
  }
}

const cleanText = (v, max) => cut(asText(v).replace(UNSAFE_TEXT, '').trim(), max);
const bilingual = (v, max) => Object.fromEntries(LANGS.map((l) => [l, cleanText((v || {})[l], max)]));
const side = (n) => (Number.isInteger(n) && n > 0 && n <= 10000 ? n : 0);
// Width and height are kept so the page can reserve the picture's space before it arrives (no jumping).
const bannerOf = (v) => (v && typeof v.file === 'string' && BANNER_FILE.test(v.file)
  ? { file: v.file, width: side(v.width), height: side(v.height) } : null);

/** The front page settings, complete and safe to use, from whatever is saved. */
function normalize(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const hero = src.hero || {};
  const buttons = src.buttons || {};
  const social = src.social || {};
  const link = (v) => (isLinkAllowed(typeof v === 'string' ? v.trim() : '') ? v.trim() : '');
  return {
    enabled: src.enabled !== false,
    hero: {
      title: bilingual(hero.title, LIMITS.heroTitle),
      subtitle: bilingual(hero.subtitle, LIMITS.heroSubtitle),
      alt: bilingual(hero.alt, LIMITS.alt),
      link: link(hero.link),
      banner: Object.fromEntries(LANGS.map((l) => [l, bannerOf((hero.banner || {})[l])])),
      cover: hero.cover === true,
      aiPicture: hero.aiPicture === true,
    },
    buttons: Object.fromEntries(BUTTONS.map((key) => {
      const b = buttons[key] || {};
      return [key, {
        enabled: b.enabled !== false,
        title: bilingual(b.title, LIMITS.title),
        subtitle: bilingual(b.subtitle, LIMITS.subtitle),
        url: link(b.url),
      }];
    })),
    social: Object.fromEntries(SOCIAL.map((key) => {
      const s = social[key] || {};
      return [key, { enabled: s.enabled !== false, url: link(s.url) }];
    })),
    footer: { copyright: bilingual((src.footer || {}).copyright, LIMITS.copyright) },
    // /news shows the announcements staff post; the admin can keep them for signed-in people only.
    news: { enabled: (src.news || {}).enabled !== false },
    // /programs: the faculties (and their links) the admin lists.
    programs: {
      list: (Array.isArray((src.programs || {}).list) ? src.programs.list : []).slice(0, MAX_PROGRAMS)
        .map((p) => ({ name: bilingual((p || {}).name, LIMITS.program), url: link((p || {}).url) }))
        .filter((p) => p.name.th || p.name.en),
    },
  };
}

/**
 * Checks what the back office sent. Banner files are not part of the form (they have their own
 * upload), so the current ones are kept. Returns { value, errors } where errors maps field → code.
 */
function validate(input, current, settings = null) {
  const errors = {};
  const src = input && typeof input === 'object' ? input : {};
  const checkLink = (field, v) => {
    const value = typeof v === 'string' ? v.trim() : '';
    if (value && !isLinkAllowed(value)) errors[field] = 'bad_link';
    return value;
  };
  checkLink('hero.link', (src.hero || {}).link);
  for (const key of BUTTONS) {
    const b = (src.buttons || {})[key] || {};
    const url = checkLink(`buttons.${key}.url`, b.url);
    if (b.enabled === true && !url) errors[`buttons.${key}.url`] = 'link_required';
    const title = bilingual(b.title, LIMITS.title);
    if (b.enabled === true && ((settings && languages.textMissing(title, settings)) || !Object.values(title).some(Boolean))) {
      errors[`buttons.${key}.title`] = 'title_required';
    }
  }
  // A social entry that is on but has no link yet is fine: it is simply not shown until it gets one.
  for (const key of SOCIAL) checkLink(`social.${key}.url`, ((src.social || {})[key] || {}).url);
  const programs = Array.isArray((src.programs || {}).list) ? src.programs.list : [];
  if (programs.length > MAX_PROGRAMS) errors['programs.list'] = 'too_many';
  programs.slice(0, MAX_PROGRAMS).forEach((p, i) => {
    const url = typeof (p || {}).url === 'string' ? p.url.trim() : '';
    if (url && !isLinkAllowed(url)) {
      errors['programs.list'] = 'bad_link';
      errors[`programs.list.${i}`] = 'bad_link';
    }
  });
  const value = normalize({
    ...src,
    enabled: src.enabled === true,
    hero: { ...(src.hero || {}), banner: (current.hero || {}).banner },
    buttons: Object.fromEntries(BUTTONS.map((k) => [k, { ...((src.buttons || {})[k] || {}), enabled: ((src.buttons || {})[k] || {}).enabled === true }])),
    social: Object.fromEntries(SOCIAL.map((k) => [k, { ...((src.social || {})[k] || {}), enabled: ((src.social || {})[k] || {}).enabled === true }])),
    news: { enabled: (src.news || {}).enabled === true },
  });
  return { value, errors };
}

const bannerUrl = (lang, banner) => (banner ? `/api/landing/banner/${lang}?v=${banner.file.slice(10, 26)}` : '');

/** What a visitor's browser gets: only what is switched on and has a link. */
function publicView(landing) {
  const l = normalize(landing);
  const banner = Object.fromEntries(LANGS.map((lang) => [lang, bannerUrl(lang, l.hero.banner[lang])]));
  return {
    enabled: l.enabled,
    hero: { title: l.hero.title, subtitle: l.hero.subtitle, alt: l.hero.alt, link: l.hero.link, banner, cover: l.hero.cover, aiPicture: l.hero.aiPicture },
    buttons: BUTTONS.filter((k) => l.buttons[k].enabled && l.buttons[k].url)
      .map((k) => ({ key: k, title: l.buttons[k].title, subtitle: l.buttons[k].subtitle, url: l.buttons[k].url })),
    social: SOCIAL.filter((k) => l.social[k].enabled && l.social[k].url).map((k) => ({ key: k, url: l.social[k].url })),
    footer: l.footer,
    news: l.news,
    programs: l.programs,
  };
}

/** Each language's banner for the server-made page: { url, width, height } or null. */
function bannerInfo(landing) {
  const l = normalize(landing);
  return Object.fromEntries(LANGS.map((lang) => {
    const b = l.hero.banner[lang];
    return [lang, b ? { url: bannerUrl(lang, b), width: b.width || 1600, height: b.height || 600 } : null];
  }));
}

/** The back office view: everything, plus where each banner can be previewed. */
function adminView(landing) {
  const l = normalize(landing);
  return { ...l, hero: { ...l.hero, banner: Object.fromEntries(LANGS.map((lang) => [lang, bannerUrl(lang, l.hero.banner[lang])])) } };
}

/** Banner files on disk. Names are made here (language + content hash), never taken from the upload. */
function createSiteFiles(dir) {
  const full = (file) => {
    if (!BANNER_FILE.test(file)) throw new Error('bad banner file name');
    return path.join(dir, file);
  };
  return {
    dir,
    path: full,
    save(file, buf) {
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${full(file)}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, full(file));
    },
    remove(file) {
      if (!file || !BANNER_FILE.test(file)) return;
      fs.rmSync(full(file), { force: true });
    },
  };
}

module.exports = { LANGS, BUTTONS, SOCIAL, normalize, validate, publicView, adminView, bannerInfo, isLinkAllowed, siteDirFor, createSiteFiles };
