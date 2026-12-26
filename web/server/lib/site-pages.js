'use strict';

/**
 * The public university pages (/<folder>/, /edu/ by default): a home page, posts and their pictures/clips.
 * Kept as files in the site folder (default data/site, move with SCX_SITE_DIR), next to the banners:
 *
 *   data/site/pages/index.json        the folder's home page
 *   data/site/pages/<slug>.json       one post
 *   data/site/media/<hash>.webp|webm  pictures (WebP) and clips (WebM), named by their content
 *
 * Settings that shape the pages (folder name, menu, highlighted button, slides, footer, and the contact pages'
 * intro, map and Q&A topics: server/lib/messages.js) live in the private settings.json under `sitePages`,
 * like the front page's.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { sanitizeHtml, MEDIA_SRC } = require('./html-sanitize');
const { normalizeBlocks, blocksFromHtml, blocksText, legacyOf } = require('./blocks');
const { detectLang, isLangValue, perLang } = require('./site-text');
const { isLinkAllowed } = require('./landing');
const { normalizeContactSettings, validateContactSettings } = require('./messages');
const { asText, cut, encode } = require('./text');

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;
const MEDIA_FILE = /^[0-9a-f]{20}\.(webp|webm|pdf)$/;
const MEDIA_NAMES = /[0-9a-f]{20}\.(?:webp|webm|pdf)/g;
const mediaNamesIn = (value) => new Set(JSON.stringify(value === undefined ? null : value).match(MEDIA_NAMES) || []);
const USED_CACHE_MS = 60 * 1000;
const FOLDER = /^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?$/;
// Addresses the folder must not take over (the folder's pages are matched before the app's own pages,
// so a folder named "verify" would hide the page that checks a document's QR code).
const RESERVED = new Set(['api', 'admin', 'login', 'signup', 'home', 'hub', 'request', 'status', 'profile', 'staff', 'sign', 'site',
  'news', 'programs', 'units', 'contact', 'qa', 'feedback', 'teacher', 'media', 'assets', 'css', 'js', 'i18n', 'templates', 'brand', 'robots', 'sitemap', 'manifest', 'favicon',
  'verify', 'forgot', 'reset', 'invite', 'errors']);
// Addresses inside the folder that belong to the system, not to a post.
const PAGE_RESERVED = new Set(['index', 'search', 'posts']);
const POST_NUMBER = /^[1-9]\d{0,8}$/;
const LANGS = require('./languages').codes();
const UNSAFE_TEXT = /[\u0000-\u001f\u007f]/g;
// cut(): never leaves half an emoji (a half character breaks links and pages: server/lib/text.js).
const text = (v, max) => cut(asText(v).replace(UNSAFE_TEXT, '').trim(), max);
const bilingual = (v, max) => Object.fromEntries(LANGS.map((l) => [l, text((v || {})[l], max)]));
// A jump to a part of the same page, such as the footer's contact details (#st-foot-contact).
const ANCHOR = /^#[A-Za-z][\w-]{0,40}$/;
// Thai typed into a link (/news?cat=ประกาศ) is written in its %-encoded form, the way browsers send it.
const encodeLink = (v) => asText(v).trim().replace(/[^\x00-\x7F]+/g, (s) => encode(s));
const linkOk = (u) => isLinkAllowed(u) || ANCHOR.test(u);
const link = (v) => {
  const u = encodeLink(v);
  return u && linkOk(u) ? u : '';
};
const mediaUrl = (file) => (file && MEDIA_FILE.test(file) ? `/media/${file}` : '');

const MAX_MENU = 8; // main menu items, besides "Home"
const MAX_SUBMENU = 10; // items under one main item
const MAX_SLIDES = 10;
const SLIDE_TITLE = 120;
const SLIDE_TEXT = 240;
const MAX_FOOTER_LINKS = 8;
const MAX_EMAILS = 3;
// Plain addresses only: no "?" or "&", which would let a mailto: link carry extra headers (cc, body).
const EMAIL = /^[a-z0-9._%+-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)+$/i;

/** Text that may keep line breaks (an address): up to four lines. */
const lines = (v, max) => cut(asText(v).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').split('\n')
  .map((l) => l.trim()).filter(Boolean).slice(0, 4).join('\n'), max);
/** One or more e-mail addresses, from a list or from text separated by commas or spaces. */
const emailList = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,;]+/) : [])
  .map((e) => (typeof e === 'string' ? e.trim() : '')).filter(Boolean);
const linkList = (v, max) => (Array.isArray(v) ? v : []).slice(0, max)
  .map((m) => ({ name: bilingual((m || {}).name, 60), url: link((m || {}).url) }))
  .filter((m) => (m.name.th || m.name.en) && m.url);

/** The footer of the university pages: address, phone, e-mail and a few links (social links come from the front page). */
function normalizeFooter(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    address: Object.fromEntries(LANGS.map((l) => [l, lines((src.address || {})[l], 300)])),
    phone: text(src.phone, 80),
    email: emailList(src.email).filter((e) => e.length <= 254 && EMAIL.test(e)).slice(0, MAX_EMAILS),
    links: linkList(src.links, MAX_FOOTER_LINKS),
  };
}

function slideWords(slide) {
  const words = { title: bilingual(slide.title, SLIDE_TITLE), text: bilingual(slide.text, SLIDE_TEXT) };
  return Object.fromEntries(Object.entries(words).filter(([, v]) => LANGS.some((l) => v[l])));
}

/** The site settings, complete and safe to use. */
function normalizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const folder = typeof src.folder === 'string' && FOLDER.test(src.folder) && !RESERVED.has(src.folder) ? src.folder : 'edu';
  return {
    enabled: src.enabled !== false,
    folder,
    // A main item may open a short list under it; one with such a list may have no page of its own.
    menu: (Array.isArray(src.menu) ? src.menu : []).slice(0, MAX_MENU)
      .map((m) => ({ name: bilingual((m || {}).name, 40), url: link((m || {}).url), children: linkList((m || {}).children, MAX_SUBMENU) }))
      .filter((m) => (m.name.th || m.name.en) && (m.url || m.children.length)),
    footer: normalizeFooter(src.footer),
    contact: normalizeContactSettings(src.contact),
    cta: { label: bilingual((src.cta || {}).label, 30), url: link((src.cta || {}).url) },
    slides: (Array.isArray(src.slides) ? src.slides : []).slice(0, MAX_SLIDES)
      .filter((s) => s && typeof s.file === 'string' && MEDIA_FILE.test(s.file) && s.file.endsWith('.webp'))
      .map((s) => ({
        file: s.file,
        url: mediaUrl(s.file),
        width: Number.isInteger(s.width) && s.width > 0 ? s.width : 1600,
        height: Number.isInteger(s.height) && s.height > 0 ? s.height : 600,
        alt: text(s.alt, 200),
        link: link(s.link),
        ...slideWords(s),
      })),
  };
}

/** Checks the settings form. Returns { value, errors }. */
function validateSettings(input, current) {
  const errors = {};
  const src = input && typeof input === 'object' ? input : {};
  const folder = typeof src.folder === 'string' ? src.folder.trim().toLowerCase().replace(/^\/+|\/+$/g, '') : current.folder;
  if (!FOLDER.test(folder)) errors.folder = 'bad_folder';
  else if (RESERVED.has(folder)) errors.folder = 'folder_taken';
  const menu = Array.isArray(src.menu) ? src.menu : [];
  menu.forEach((m) => {
    const children = Array.isArray((m || {}).children) ? m.children : [];
    const url = encodeLink((m || {}).url);
    if (url ? !linkOk(url) : !children.length) errors.menu = 'bad_link';
    children.forEach((ch) => {
      const u = encodeLink((ch || {}).url);
      if (!u || !linkOk(u)) errors.menu = 'bad_link';
    });
    if (children.length > MAX_SUBMENU) errors.menu = 'too_many_sub';
  });
  if (menu.length > MAX_MENU) errors.menu = 'too_many_menu';
  const ctaUrl = encodeLink((src.cta || {}).url);
  if (ctaUrl && !linkOk(ctaUrl)) errors['cta.url'] = 'bad_link';
  const slides = Array.isArray(src.slides) ? src.slides : current.slides;
  if (slides.length > MAX_SLIDES) errors.slides = 'too_many';
  slides.forEach((s) => {
    const l = encodeLink((s || {}).link);
    if (l && !linkOk(l)) errors.slides = 'bad_link';
  });
  const footer = src.footer && typeof src.footer === 'object' ? src.footer : current.footer;
  const footerLinks = Array.isArray(footer.links) ? footer.links : [];
  if (footerLinks.length > MAX_FOOTER_LINKS) errors['footer.links'] = 'too_many';
  footerLinks.forEach((m) => {
    const url = encodeLink((m || {}).url);
    if (!url || !linkOk(url)) errors['footer.links'] = 'bad_link';
  });
  // The contact pages' settings have their own form (/site → inbox); a form without them keeps what is there.
  const sentContact = src.contact && typeof src.contact === 'object';
  if (sentContact) Object.assign(errors, validateContactSettings(src.contact).errors);
  const emails = emailList(footer.email);
  if (emails.length > MAX_EMAILS) errors['footer.email'] = 'too_many';
  else if (emails.some((e) => e.length > 254 || !EMAIL.test(e))) errors['footer.email'] = 'bad_email';
  // Slides keep the size measured at upload, not whatever the form says.
  const known = new Map(current.slides.map((s) => [s.file, s]));
  const value = normalizeSettings({
    enabled: src.enabled === undefined ? current.enabled : src.enabled === true,
    folder: errors.folder ? current.folder : folder,
    menu,
    cta: src.cta,
    footer,
    contact: sentContact ? src.contact : current.contact,
    slides: slides.filter((s) => known.has((s || {}).file)).map((s) => {
      const kept = known.get(s.file);
      return { ...kept, alt: s.alt, link: s.link, title: s.title === undefined ? kept.title : s.title, text: s.text === undefined ? kept.text : s.text };
    }),
  });
  return { value, errors };
}

const pageLang = (src) => detectLang([src.title, src.summary, Array.isArray(src.blocks) ? '' : src.body, ...legacyOf(src.blocks)]);

const MAX_CATEGORIES = 5;
const MAX_ATTACHMENTS = 5;

/** Categories from a list or from text separated by commas; the same one only once. */
function categoryList(v) {
  const items = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,،、]/) : [];
  const seen = new Set();
  return items.map((c) => text(c, 40)).filter((c) => c && !seen.has(c.toLowerCase()) && seen.add(c.toLowerCase())).slice(0, MAX_CATEGORIES);
}

/** Files to download under a post (PDF only): the stored file and the name people see. */
function attachmentList(v) {
  return (Array.isArray(v) ? v : []).filter((a) => a && typeof a.file === 'string' && MEDIA_FILE.test(a.file) && a.file.endsWith('.pdf'))
    .slice(0, MAX_ATTACHMENTS)
    .map((a) => {
      const base = text(a.name, 120).replace(/[\\/:*?"|]/g, '').replace(/\.pdf$/i, '').replace(/^[.\s]+/, '').trim();
      return { file: a.file, name: `${base || 'file'}.pdf`, size: Number.isInteger(a.size) && a.size > 0 ? a.size : 0 };
    });
}

/**
 * A post or the home page, complete and safe. Its content is blocks (server/lib/blocks.js), never HTML
 * from the editor; a page saved before blocks existed has its cleaned HTML turned into blocks.
 * `has(file)` says whether a picture or clip is in the site's media folder.
 */
function normalizePage(raw, has = () => true) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const isFile = (v) => typeof v === 'string' && MEDIA_FILE.test(v);
  const legacy = pageLang(src);
  const bodyLang = isLangValue(src.body) ? LANGS.find((l) => typeof src.body[l] === 'string') : '';
  const blocks = Array.isArray(src.blocks) ? normalizeBlocks(src.blocks, has, legacy) : blocksFromHtml(sanitizeHtml(bodyLang ? src.body[bodyLang] : src.body), has, bodyLang || legacy);
  return {
    slug: typeof src.slug === 'string' && SLUG.test(src.slug) ? src.slug : '',
    title: perLang(src.title, legacy, (v) => text(v, 150)),
    summary: perLang(src.summary, legacy, (v, l) => text(v, 300) || cut(blocksText(blocks, l), 200)),
    categories: categoryList(src.categories !== undefined ? src.categories : src.category),
    attachments: attachmentList(src.attachments),
    blocks,
    cover: isFile(src.cover) && src.cover.endsWith('.webp') ? src.cover : '',
    published: src.published !== false,
    pinned: src.pinned === true,
    ...(src.aiPictures === true ? { aiPictures: true } : {}),
    createdAt: typeof src.createdAt === 'string' ? src.createdAt : new Date().toISOString(),
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : new Date().toISOString(),
    author: text(src.author, 80),
  };
}

function createSitePages(dir, { renumber = true } = {}) {
  const pagesDir = path.join(dir, 'pages');
  const mediaDir = path.join(dir, 'media');
  const inMedia = (file) => MEDIA_FILE.test(file) && fs.existsSync(path.join(mediaDir, file));
  const pageFile = (slug) => {
    if (!SLUG.test(slug)) throw new Error('bad page name');
    return path.join(pagesDir, `${slug}.json`);
  };
  const write = (file, data) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  };

  const raw = (slug) => {
    try {
      return JSON.parse(fs.readFileSync(pageFile(slug), 'utf8'));
    } catch {
      return null;
    }
  };
  let used = null;
  const usedByPages = () => {
    if (!used || Date.now() - used.at > USED_CACHE_MS) {
      const found = new Set();
      const live = new Set();
      for (const slug of names()) {
        const page = raw(slug);
        for (const n of mediaNamesIn(page)) found.add(n);
        if (page && page.published !== false) for (const n of mediaNamesIn(page)) live.add(n);
      }
      used = { at: Date.now(), found, live };
    }
    return used;
  };

  function get(slug) {
    if (!SLUG.test(slug)) return null;
    try {
      return normalizePage({ ...JSON.parse(fs.readFileSync(pageFile(slug), 'utf8')), slug }, inMedia);
    } catch {
      return null;
    }
  }

  const names = () => {
    try {
      return fs.readdirSync(pagesDir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).filter((s) => SLUG.test(s));
    } catch {
      return [];
    }
  };

  /** Every page except the home page: pinned first, then newest. */
  function list({ publishedOnly = false } = {}) {
    return names().filter((s) => s !== 'index').map(get).filter(Boolean)
      .filter((p) => !publishedOnly || p.published)
      .sort((a, b) => (b.pinned - a.pinned) || b.createdAt.localeCompare(a.createdAt));
  }

  function save(page) {
    const clean = normalizePage(page, inMedia);
    write(pageFile(clean.slug), `${JSON.stringify(clean, null, 2)}\n`);
    used = null;
    return clean;
  }

  function remove(slug) {
    if (!SLUG.test(slug)) return false;
    try {
      fs.rmSync(pageFile(slug));
      used = null;
      return true;
    } catch {
      return false;
    }
  }

  // Post numbers (/edu/1, /edu/2, …): handed out in order and never twice, even after a post is deleted,
  // so an old link can never open a different post. ids.json keeps the last number given and the names
  // that posts had before numbering, so links shared back then still lead to them.
  const idsFile = path.join(dir, 'ids.json');
  const ids = (() => {
    try {
      const raw = JSON.parse(fs.readFileSync(idsFile, 'utf8'));
      const moved = {};
      for (const [from, to] of Object.entries(raw.moved || {})) if (SLUG.test(from) && POST_NUMBER.test(String(to))) moved[from] = String(to);
      return { last: Number.isInteger(raw.last) && raw.last > 0 ? raw.last : 0, moved };
    } catch {
      return { last: 0, moved: {} };
    }
  })();
  const saveIds = () => write(idsFile, `${JSON.stringify(ids, null, 2)}\n`);

  function nextNumber() {
    const highest = names().filter((s) => POST_NUMBER.test(s)).reduce((max, s) => Math.max(max, Number(s)), 0);
    ids.last = Math.max(ids.last, highest) + 1;
    saveIds();
    return String(ids.last);
  }

  /**
   * Gives posts made before numbering a number, oldest first. Returns [[old name, number], …].
   * Safe to stop at any point (a restart in the middle): the new number is written down before the post
   * is copied, so the next start finishes that same move instead of numbering the post a second time.
   * When the copy is already there (same post: same creation time), the copy wins: it may have been edited
   * since, and the old file can come back after the move (the database copy, lib/site-sync.js, puts back
   * what it still has), which must never undo those edits.
   */
  function numberOldPosts() {
    return list().filter((p) => !POST_NUMBER.test(p.slug))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((p) => {
        let number = ids.moved[p.slug];
        const copy = number && fs.existsSync(pageFile(number)) ? get(number) : null;
        if (!copy || copy.createdAt !== p.createdAt) {
          if (!number || fs.existsSync(pageFile(number))) {
            number = nextNumber();
            ids.moved[p.slug] = number;
            saveIds();
          }
          write(pageFile(number), `${JSON.stringify({ ...raw(p.slug), slug: number, createdAt: p.createdAt }, null, 2)}\n`);
          used = null;
        }
        remove(p.slug);
        return [p.slug, number];
      });
  }

  const views = createViewCounter(dir);
  const moves = renumber ? numberOldPosts() : [];
  if (moves.length) {
    moves.forEach(([from, to]) => views.move(from, to));
    views.flush();
  }

  return {
    dir,
    get,
    list,
    save,
    remove,
    nextNumber,
    /** The number an old post name now lives at, if that post still exists. */
    movedTo: (slug) => (Object.prototype.hasOwnProperty.call(ids.moved, slug) && fs.existsSync(pageFile(ids.moved[slug])) ? ids.moved[slug] : ''),
    exists: (slug) => SLUG.test(slug) && fs.existsSync(pageFile(slug)),
    /** Saves a checked picture or clip under a name made from its content; the same file is kept once. */
    saveMedia(buf, ext) {
      const file = `${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 20)}.${ext}`;
      const full = path.join(mediaDir, file);
      if (!fs.existsSync(full)) write(full, buf);
      else fs.utimesSync(full, new Date(), new Date());
      return { file, url: mediaUrl(file) };
    },
    mediaNames: (slug) => (SLUG.test(slug) ? mediaNamesIn(raw(slug)) : new Set()),
    mediaInUse: (file) => usedByPages().found.has(file),
    mediaPublic: (file) => usedByPages().live.has(file),
    mediaFiles() {
      try {
        return fs.readdirSync(mediaDir).filter((f) => MEDIA_FILE.test(f)).map((file) => ({ file, mtimeMs: fs.statSync(path.join(mediaDir, file)).mtimeMs }));
      } catch {
        return [];
      }
    },
    removeMedia(file) {
      if (!MEDIA_FILE.test(file)) return false;
      try {
        fs.rmSync(path.join(mediaDir, file));
        return true;
      } catch {
        return false;
      }
    },
    mediaPath(file) {
      if (!MEDIA_FILE.test(file)) return null;
      return path.join(mediaDir, file);
    },
    hasMedia: (file) => MEDIA_FILE.test(file) && fs.existsSync(path.join(mediaDir, file)),
    views,
  };
}

const VIEW_WINDOW_MS = 30 * 60 * 1000; // the same address reading the same post again within this counts once
const MAX_RECENT = 50000;
const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|embedly|headless|curl|wget|python|httpclient/i;

/**
 * How many times each post was read, kept in <site folder>/views.json. Counts are held in memory and
 * written at most every few seconds; a visitor refreshing the page, and robots, are not counted.
 */
function createViewCounter(dir, { flushMs = 10000 } = {}) {
  const file = path.join(dir, 'views.json');
  let counts = {};
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw && typeof raw === 'object') {
      for (const [slug, n] of Object.entries(raw)) if (SLUG.test(slug) && Number.isInteger(n) && n > 0) counts[slug] = n;
    }
  } catch {
    counts = {};
  }
  const recent = new Map();
  let timer = null;
  const flush = () => {
    timer = null;
    try {
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(counts)}\n`);
      fs.renameSync(tmp, file);
    } catch {
      // A count that is not written is not worth failing a page for.
    }
  };
  const later = () => {
    if (!timer) {
      timer = setTimeout(flush, flushMs);
      if (timer.unref) timer.unref();
    }
  };
  return {
    get: (slug) => counts[slug] || 0,
    /** Counts one reading unless this address read the post a moment ago, or the reader is a robot. */
    hit(slug, ip, userAgent = '', now = Date.now()) {
      if (!SLUG.test(slug) || BOT.test(String(userAgent))) return counts[slug] || 0;
      const key = `${ip}|${slug}`;
      const last = recent.get(key);
      if (last && now - last < VIEW_WINDOW_MS) return counts[slug] || 0;
      if (recent.size >= MAX_RECENT) {
        for (const [k, at] of recent) if (now - at >= VIEW_WINDOW_MS) recent.delete(k);
        if (recent.size >= MAX_RECENT) recent.clear();
      }
      recent.set(key, now);
      counts[slug] = (counts[slug] || 0) + 1;
      later();
      return counts[slug];
    },
    move(from, to) {
      if (from === to || !counts[from]) return;
      counts[to] = (counts[to] || 0) + counts[from];
      delete counts[from];
      later();
    },
    drop(slug) {
      if (counts[slug]) {
        delete counts[slug];
        later();
      }
    },
    flush,
  };
}

module.exports = { SLUG, FOLDER, RESERVED, PAGE_RESERVED, MEDIA_FILE, MEDIA_SRC, mediaUrl, mediaNamesIn, normalizeSettings, validateSettings, normalizePage, pageLang, categoryList, createSitePages, createViewCounter };
