'use strict';

/**
 * Each faculty's own small website at /<folder>/<code>/ (e.g. /edu/education/): a band with the
 * faculty's names and a link to its full website, then the blocks the faculty adds (server/lib/blocks.js:
 * text, list, picture, clip, map, contact). No HTML is ever taken from the editor.
 * Each site also has its own contact details (`contact`: phone, email, Facebook page, outside website),
 * shown in its footer and on the university's /contact page, which lists every faculty and unit.
 *
 * Every faculty has its own folder, and only people allowed to edit that faculty write to it:
 *   <site folder>/faculties/<code>/site.json              the content
 *   <site folder>/faculties/<code>/media/<hash>.webp|webm  its pictures and clips, at /media/<code>/<file>
 * Who may edit (server/lib/access.js → canEditFaculty): admins and all-faculty staff edit every faculty
 * and are the only ones who add or remove a faculty site; staff of one faculty edit that faculty only.
 * The code (the address and the folder name) is checked against a strict pattern before any file use.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isLinkAllowed } = require('./landing');
const { normalizeBlocks, blockErrors, MAP, legacyOf } = require('./blocks');
const { detectLang, perLang } = require('./site-text');
const { nameMissing } = require('./languages');
const { asText, cut, encode } = require('./text');

const CODE = /^[a-z][a-z0-9-]{1,29}$/;
// Codes that would hide a page of the university folder (posts are numbers, so they never clash).
const CODE_RESERVED = new Set(['index', 'search', 'posts', 'media', 'faculty', 'faculties', 'units', 'news', 'programs', 'admin', 'api']);
// What kind of part of the university a site belongs to: a faculty, an office or institute, a division or unit, a school.
const KINDS = ['faculty', 'institute', 'division', 'school'];
const MEDIA_FILE = /^[0-9a-f]{20}\.(webp|webm)$/;
const LANGS = require('./languages').codes();
const UNSAFE_TEXT = /[\u0000-\u001f\u007f]/g;
const text = (v, max) => cut(asText(v).replace(UNSAFE_TEXT, '').trim(), max);
const bilingual = (v, max) => Object.fromEntries(LANGS.map((l) => [l, text((v || {})[l], max)]));
const link = (v) => {
  const u = asText(v).trim().replace(/[^\x00-\x7F]+/g, (x) => encode(x));
  return u && isLinkAllowed(u) ? u : '';
};
/** A page's number as sent (a number or digits), or '' for anything else. */
const pageId = (v) => (typeof v === 'number' || typeof v === 'string' ? String(v) : '');

// ---------- Contact details: { phone, email, facebook, link }, every key always a string ('' when unset) ----------

const CONTACT_KEYS = ['phone', 'email', 'facebook', 'link'];
const PHONE_MAX = 60;
const EMAIL = /^[a-z0-9._%+-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)+$/i;
// Facebook pages live on facebook.com or fb.com (www., m. and other sub-addresses included).
const isFacebook = (host) => /(^|\.)(facebook|fb)\.com$/i.test(host);
/** An https:// address (whose host passes `hostOk`), %-encoded like every saved link, or ''. */
const httpsLink = (v, hostOk = () => true) => {
  const u = link(v);
  if (!u) return '';
  try {
    const parsed = new URL(u);
    return parsed.protocol === 'https:' && hostOk(parsed.hostname) ? u : '';
  } catch {
    return ''; // a path on this site: fine for a button, not for an outside website
  }
};
const asciiDigits = (s) => s.replace(/[๐-๙]/g, (d) => String('๐๑๒๓๔๕๖๗๘๙'.indexOf(d)));
// A phone number is free text ("032-708621 ต่อ 1102"), but it must hold a number and no markup.
const phoneOk = (s) => s.length <= PHONE_MAX && !/[\u0000-\u001f\u007f<>]/.test(s) && /\d/.test(asciiDigits(s));

function normalizeContact(v) {
  const src = v && typeof v === 'object' ? v : {};
  const email = text(src.email, 254);
  return {
    phone: text(src.phone, PHONE_MAX),
    email: EMAIL.test(email) ? email : '',
    facebook: httpsLink(src.facebook, isFacebook),
    link: httpsLink(src.link),
  };
}

/** Problems with the contact details the form sent, by field ("contact.phone", …), like the other fields. */
function contactErrors(v) {
  const errors = {};
  if (!v || typeof v !== 'object') return errors;
  const sent = (k) => (typeof v[k] === 'string' ? v[k].trim() : '');
  if (sent('phone') && !phoneOk(sent('phone'))) errors['contact.phone'] = 'bad_phone';
  if (sent('email') && (sent('email').length > 254 || !EMAIL.test(sent('email')))) errors['contact.email'] = 'bad_email';
  if (sent('facebook') && !httpsLink(sent('facebook'), isFacebook)) errors['contact.facebook'] = 'bad_facebook';
  if (sent('link') && !httpsLink(sent('link'))) errors['contact.link'] = 'bad_https';
  return errors;
}

/**
 * The number to dial for a phone text, as a tel: address of digits only (a leading + kept for numbers
 * from abroad), or '' when there is no number. Only the first number counts: an extension ("ต่อ 1102",
 * "ext. 12") or a second number is left out, since phones would dial it as part of the number.
 */
function telHref(phone) {
  const first = asciiDigits(String(phone || '')).split(/ต่อ|ext\.?|\bx\b|[#,;/]|หรือ|\bor\b/i)[0].trim();
  const digits = first.replace(/\D/g, '');
  if (digits.length < 3 || digits.length > 15) return '';
  return `tel:${first.startsWith('+') ? '+' : ''}${digits}`;
}

const THEMES = ['maroon', 'indigo', 'gold', 'blue', 'purple', 'rose', 'orange', 'green', 'teal'];
const PATTERNS = ['gears', 'circuit', 'molecules', 'chart', 'brush', 'speech', 'books', 'leaves', 'pulse'];
function normalizeLook(v) {
  const src = v && typeof v === 'object' ? v : {};
  return THEMES.includes(src.theme) ? { theme: src.theme, pattern: PATTERNS.includes(src.pattern) ? src.pattern : '' } : null;
}

const PAGE_ID = /^[1-9]\d{0,3}$/;
const MAX_PAGES = 12;

const homeLang = (src) => detectLang([src.intro, ...legacyOf(src.blocks)]);
const facultyPageLang = (page) => detectLang([page.title, ...legacyOf(page.blocks)]);

function normalizeFacultyPage(raw, has) {
  const p = raw && typeof raw === 'object' ? raw : {};
  const legacy = facultyPageLang(p);
  return {
    id: PAGE_ID.test(pageId(p.id)) ? pageId(p.id) : '',
    title: perLang(p.title, legacy, (v) => text(v, 120)),
    published: p.published !== false,
    blocks: normalizeBlocks(p.blocks, has, legacy),
  };
}

/**
 * A faculty site, complete and safe to show: its home page (`blocks`, at /<folder>/<code>/) and its other
 * pages (at /<folder>/<code>/<id>, numbered in order and never reused), which also make up its menu.
 * `has(file)` says whether a file is in this faculty's folder.
 */
function normalizeFacultySite(raw, has = () => true) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const isPicture = (v) => typeof v === 'string' && MEDIA_FILE.test(v) && v.endsWith('.webp') && has(v);
  const seen = new Set();
  const pages = (Array.isArray(src.pages) ? src.pages : []).slice(0, MAX_PAGES)
    .map((p) => normalizeFacultyPage(p, has))
    .filter((p) => p.id && LANGS.some((l) => p.title[l]) && !seen.has(p.id) && seen.add(p.id));
  const homeLegacy = homeLang(src);
  const highest = pages.reduce((max, p) => Math.max(max, Number(p.id)), 0);
  const look = normalizeLook(src.look);
  return {
    code: typeof src.code === 'string' && CODE.test(src.code) ? src.code : '',
    kind: KINDS.includes(src.kind) ? src.kind : 'faculty',
    faculty: bilingual(src.faculty, 120),
    published: src.published === true,
    intro: perLang(src.intro, homeLegacy, (v) => text(v, 300)),
    website: link(src.website),
    contact: normalizeContact(src.contact),
    ...(look ? { look } : {}),
    ...(src.aiPictures === true ? { aiPictures: true } : {}),
    cover: isPicture(src.cover) ? src.cover : '',
    blocks: normalizeBlocks(src.blocks, has, homeLegacy),
    pages,
    lastPage: Math.max(Number.isInteger(src.lastPage) ? src.lastPage : 0, highest),
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : '',
    updatedBy: text(src.updatedBy, 80),
  };
}

/**
 * Checks the edit form. Returns { value, errors }. Pages keep the number they already have; a page the form
 * sends without one (or with a number this site never gave) gets the next number.
 * `has(file)` says whether a file is in this faculty's folder.
 */
function validateFacultySite(input, current, has = () => false, settings = null) {
  const src = input && typeof input === 'object' ? input : {};
  const errors = { ...blockErrors(src.blocks), ...contactErrors(src.contact) };
  if (typeof src.website === 'string' && src.website.trim() && !link(src.website)) errors.website = 'bad_link';
  const sent = Array.isArray(src.pages) ? src.pages : current.pages;
  if (sent.length > MAX_PAGES) errors.pages = 'too_many';
  const known = new Set(current.pages.map((p) => p.id));
  let last = current.lastPage;
  const pages = sent.slice(0, MAX_PAGES).map((p, i) => {
    const page = p && typeof p === 'object' ? p : {};
    if (nameMissing(normalizeFacultyPage(page).title, settings)) errors[`pages.${i}.title`] = 'required';
    for (const [k, v] of Object.entries(blockErrors(page.blocks))) errors[`pages.${i}.${k}`] = v;
    const id = known.has(pageId(page.id)) ? pageId(page.id) : String(++last);
    known.delete(id);
    return { ...page, id };
  });
  const value = normalizeFacultySite({
    ...src,
    code: current.code,
    faculty: src.faculty && typeof src.faculty === 'object' ? src.faculty : current.faculty,
    kind: KINDS.includes(src.kind) ? src.kind : current.kind,
    // A form that does not send the contact details (an older editor) keeps the ones already saved.
    contact: src.contact && typeof src.contact === 'object' ? src.contact : current.contact,
    look: src.look !== undefined ? src.look : current.look,
    aiPictures: src.aiPictures !== undefined ? src.aiPictures : current.aiPictures,
    pages,
    lastPage: last,
  }, has);
  return { value, errors };
}

function createFacultySites(siteDir) {
  const root = path.join(siteDir, 'faculties');
  const folder = (code) => {
    if (!CODE.test(code)) throw new Error('bad faculty code');
    return path.join(root, code);
  };
  const write = (file, data) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  };
  const mediaPath = (code, file) => (CODE.test(code) && MEDIA_FILE.test(file) ? path.join(folder(code), 'media', file) : null);
  const mediaHas = (code, file) => {
    const full = mediaPath(code, file);
    return Boolean(full && fs.existsSync(full));
  };

  function get(code) {
    if (!CODE.test(code)) return null;
    try {
      return normalizeFacultySite({ ...JSON.parse(fs.readFileSync(path.join(folder(code), 'site.json'), 'utf8')), code }, (f) => mediaHas(code, f));
    } catch {
      return null;
    }
  }

  function list() {
    let codes = [];
    try {
      codes = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && CODE.test(d.name)).map((d) => d.name);
    } catch {
      codes = [];
    }
    return codes.map(get).filter(Boolean).sort((a, b) => (a.faculty.th || a.code).localeCompare(b.faculty.th || b.code, 'th'));
  }

  return {
    CODE,
    list,
    get,
    exists: (code) => CODE.test(code) && fs.existsSync(path.join(folder(code), 'site.json')),
    save(site) {
      const clean = normalizeFacultySite(site, (f) => mediaHas(site.code, f));
      write(path.join(folder(clean.code), 'site.json'), `${JSON.stringify(clean, null, 2)}\n`);
      return clean;
    },
    remove(code) {
      if (!CODE.test(code)) return false;
      try {
        fs.rmSync(folder(code), { recursive: true });
        return true;
      } catch {
        return false;
      }
    },
    /** A checked picture (webp) or clip (webm) saved in this faculty's folder only, named by its content. */
    saveMedia(code, buf, ext) {
      const file = `${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 20)}.${ext}`;
      const full = mediaPath(code, file);
      if (!fs.existsSync(full)) write(full, buf);
      else fs.utimesSync(full, new Date(), new Date());
      return { file, url: `/media/${code}/${file}` };
    },
    mediaFiles(code) {
      if (!CODE.test(code)) return [];
      const dir = path.join(folder(code), 'media');
      try {
        return fs.readdirSync(dir).filter((f) => MEDIA_FILE.test(f)).map((file) => ({ file, mtimeMs: fs.statSync(path.join(dir, file)).mtimeMs }));
      } catch {
        return [];
      }
    },
    removeMedia(code, file) {
      const full = mediaPath(code, file);
      if (!full) return false;
      try {
        fs.rmSync(full);
        return true;
      } catch {
        return false;
      }
    },
    mediaPath,
    mediaHas,
  };
}

module.exports = { CODE, CODE_RESERVED, KINDS, THEMES, PATTERNS, MAP, CONTACT_KEYS, normalizeContact, telHref, normalizeFacultySite, validateFacultySite, homeLang, facultyPageLang, createFacultySites };
