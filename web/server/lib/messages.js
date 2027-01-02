'use strict';

/**
 * Messages that visitors send from the public university pages, and the settings of those pages:
 *   /contact    "Contact us": a message to the university                    kind "contact"
 *   /qa         Questions and answers: staff may publish the answer there    kind "qa"
 *   /feedback   Suggestions, praise and complaints (may be anonymous)        kind "feedback"
 * Every message is saved in the database (server/db/CONTRACT.md → messages) and read and answered in the
 * back office (/site → inbox).
 *
 * What is accepted: plain text only, every field with a length limit, no HTML (a message that looks like it
 * carries tags is refused, and every value is escaped again when shown). Each form carries:
 *   - a hidden field people never see or fill (a "honeypot"): a robot that fills it is told "thank you" and
 *     nothing is saved;
 *   - a signed time stamp (_t): the form must come from this site, be sent at least a few seconds after it
 *     was shown (people need longer than that to type) and not be older than a day.
 * Each address may send only a few messages in a window (security.rateLimits.messages). The visitor's address
 * itself is never stored: only a keyed hash of it, enough to spot one address sending a flood.
 */

const crypto = require('node:crypto');
const { HttpError } = require('./http');
const { RateLimited } = require('./rate-limits');
const { createRateLimiter, windowMinutesOf } = require('./rate-limit');
const { asText, cut } = require('./text');
const { answerOf } = require('./turnstile');
const { isTyped, slowKey, saltOf } = require('./crypto-suites');

const KINDS = ['contact', 'qa', 'feedback'];
const STATUSES = ['new', 'read', 'answered', 'closed'];
const FEEDBACK_TYPES = ['suggestion', 'praise', 'complaint'];
const LANGS = require('./languages').codes();
const LIMITS = { name: 100, email: 254, phone: 30, subject: 150, body: 3000, answer: 3000, category: 60 };
const DEFAULT_LIMIT = { maxPerWindow: 5, windowMinutes: 10 };
// Messages that fail the checks are not saved, but a flood of them still costs work: this many tries per window.
const ATTEMPTS_PER_WINDOW = 30;
const TOKEN_MIN_AGE_MS = 3000;
const TOKEN_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_CATEGORIES = 12;
const KEY_NAME = 'SCX_FORM_KEY';

const EMAIL = /^[a-z0-9._%+-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)+$/i;
// Digits with the usual separators, and an extension at the end ("02 000 0000 ต่อ 100").
const PHONE = /^\+?[0-9][0-9 ().-]{4,22}(?:\s*(?:ต่อ|ext\.?|x)\s*[0-9]{1,6})?$/i;
// Anything that looks like a tag (<b>, </p>, <!--, <script ...): visitors write plain text only. "a < b" is
// fine: a browser never reads "<" followed by a space as a tag.
const TAG_START = /<[/!?]?[a-z]/i;
const LOOKS_LIKE_HTML = {
  test: (v) => {
    const s = String(v);
    const at = s.search(TAG_START);
    return (at >= 0 && s.indexOf('>', at) >= 0) || s.includes('<!--');
  },
};
// Control characters, except the line breaks and tabs a long message may have.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g;
// A Google Maps "embed a map" link, the only kind of frame these pages may show.
const MAP_EMBED = /^https:\/\/www\.google\.com\/maps\/embed\?[\w!.%:+=&,~-]{10,4000}$/;
const MAP_CODE_MAX = 10000;
// "Open in Google Maps": a normal Google Maps link or a short maps.app.goo.gl one.
const MAP_LINK = /^https:\/\/(?:(?:www\.)?google\.(?:com|co\.th)\/maps|maps\.google\.(?:com|co\.th)|maps\.app\.goo\.gl|goo\.gl\/maps)(?:[/?#][^\s"'<>]*)?$/;

const DEFAULT_CATEGORIES = [
  { th: 'ติดต่อสอบถาม', en: 'General enquiries' },
  { th: 'การรับสมัคร', en: 'Admissions' },
  { th: 'การเรียนการสอน', en: 'Teaching and learning' },
  { th: 'ทุนการศึกษา', en: 'Scholarships' },
  { th: 'อื่นๆ', en: 'Other' },
];

/** One line of plain text: control characters out, spaces folded, cut to `max`. */
const line = (v, max) => cut(asText(v).replace(CONTROL, '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim(), max);
/** Text that keeps its paragraphs: line breaks stay (at most two in a row), control characters go. */
const paragraphs = (v, max) => cut(asText(v).replace(/\r\n?/g, '\n').replace(CONTROL, '').replace(/(?<![ \t])[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(), max);
const tooLong = (v, max) => typeof v === 'string' && v.trim().length > max;

/** A pasted "embed a map" code (<iframe src="…">) or its link, as the link; '' when it is not a Google Maps embed. */
function mapEmbed(v) {
  if (typeof v !== 'string') return '';
  let s = v.trim();
  if (s.length > MAP_CODE_MAX) return '';
  const fromFrame = /<iframe\b[^>]*\ssrc\s*=\s*["']([^"']+)["']/i.exec(s);
  if (fromFrame) s = fromFrame[1].replace(/&amp;/g, '&').trim();
  return MAP_EMBED.test(s) ? s : '';
}
const mapLink = (v) => (typeof v === 'string' && v.trim().length <= 2000 && MAP_LINK.test(v.trim()) ? v.trim() : '');

/** Q&A categories from a list of { th, en } (or "Thai | English" lines); the same one only once. */
function categoryList(v) {
  const items = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\r?\n/) : [];
  const seen = new Set();
  return items.map((c) => {
    if (typeof c === 'string') {
      const [th = '', en = ''] = c.split('|').map((x) => x.trim());
      return { th: line(th, LIMITS.category), en: line(en, LIMITS.category) };
    }
    return { th: line((c || {}).th, LIMITS.category), en: line((c || {}).en, LIMITS.category) };
  }).filter((c) => {
    const key = (c.th || c.en).toLowerCase();
    return key && !LOOKS_LIKE_HTML.test(`${c.th} ${c.en}`) && !seen.has(key) && seen.add(key);
  }).slice(0, MAX_CATEGORIES);
}

/**
 * The contact pages' settings (kept in sitePages.contact, next to the footer they share the address with):
 *   intro       a few words under the "Contact the university" heading
 *   map         a Google Maps embed link; no link = no map on /contact
 *   mapLink     where "Open in Google Maps" leads (the embed link itself when empty)
 *   categories  the choices of "Topic" on /qa
 */
function normalizeContactSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const categories = categoryList(src.categories);
  return {
    intro: Object.fromEntries(LANGS.map((l) => [l, paragraphs((src.intro || {})[l], 600).replace(/[<>]/g, '')])),
    map: mapEmbed(src.map),
    mapLink: mapLink(src.mapLink),
    categories: categories.length ? categories : DEFAULT_CATEGORIES.map((c) => ({ ...c })),
  };
}

/** Checks the settings form. Returns { value, errors }. */
function validateContactSettings(input) {
  const src = input && typeof input === 'object' ? input : {};
  const errors = {};
  if (typeof src.map === 'string' && src.map.trim() && !mapEmbed(src.map)) errors['contact.map'] = 'bad_map';
  if (typeof src.mapLink === 'string' && src.mapLink.trim() && !mapLink(src.mapLink)) errors['contact.mapLink'] = 'bad_map_link';
  const sent = Array.isArray(src.categories) ? src.categories : typeof src.categories === 'string' ? src.categories.split(/\r?\n/).filter((x) => x.trim()) : [];
  if (sent.length > MAX_CATEGORIES) errors['contact.categories'] = 'too_many';
  for (const l of LANGS) {
    const intro = (src.intro || {})[l];
    if (typeof intro === 'string' && LOOKS_LIKE_HTML.test(intro)) errors['contact.intro'] = 'no_html';
  }
  return { value: normalizeContactSettings(src), errors };
}

/**
 * Checks one message from a visitor. `categories` are the Q&A topics offered now.
 * Returns { value, errors } where value has the fields the database keeps.
 */
function validateSubmission(kind, input, { categories = DEFAULT_CATEGORIES } = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const errors = {};
  const raw = (key) => (typeof src[key] === 'string' ? src[key] : '');
  const required = (key, value) => {
    if (!value) errors[key] = 'required';
  };
  const limit = (key, max) => {
    if (tooLong(raw(key), max)) errors[key] = 'too_long';
  };
  for (const key of ['name', 'firstName', 'lastName', 'email', 'phone', 'subject', 'body', 'category']) {
    if (LOOKS_LIKE_HTML.test(raw(key))) errors[key] = 'no_html';
  }

  let name = '';
  let category = '';
  if (kind === 'qa') {
    const first = line(raw('firstName'), 60);
    const last = line(raw('lastName'), 60);
    limit('firstName', 60);
    limit('lastName', 60);
    required('firstName', first);
    required('lastName', last);
    name = `${first} ${last}`.trim();
    const asked = line(raw('category'), LIMITS.category);
    const found = categories.find((c) => [c.th, c.en].includes(asked));
    if (!asked) errors.category = 'required';
    else if (!found) errors.category = 'bad_choice';
    else category = found.th || found.en;
  } else {
    name = line(raw('name'), LIMITS.name);
    limit('name', LIMITS.name);
    if (kind === 'contact') required('name', name);
    if (kind === 'feedback') {
      const type = raw('category').trim();
      if (!type) errors.category = 'required';
      else if (!FEEDBACK_TYPES.includes(type)) errors.category = 'bad_choice';
      else category = type;
    }
  }

  const email = line(raw('email'), LIMITS.email + 1).toLowerCase();
  if (tooLong(raw('email'), LIMITS.email)) errors.email = 'too_long';
  else if (email && !EMAIL.test(email)) errors.email = 'bad_email';
  if (kind !== 'feedback') required('email', email);

  const phone = line(raw('phone'), LIMITS.phone + 1);
  if (tooLong(raw('phone'), LIMITS.phone)) errors.phone = 'too_long';
  else if (phone && !PHONE.test(phone)) errors.phone = 'bad_phone';
  if (kind === 'qa') required('phone', phone);

  const subject = kind === 'qa' ? '' : line(raw('subject'), LIMITS.subject);
  if (kind !== 'qa') {
    limit('subject', LIMITS.subject);
    required('subject', subject);
  }
  const body = paragraphs(raw('body'), LIMITS.body);
  limit('body', LIMITS.body);
  if (kind !== 'qa') required('body', body);

  // A field may hold only one problem; "no_html" says the most.
  for (const key of Object.keys(errors)) if (LOOKS_LIKE_HTML.test(raw(key))) errors[key] = 'no_html';
  return { value: { kind, category, name, email, phone, subject, body }, errors };
}

/** Checks what staff change on a message. Returns { patch, errors }. */
function validateUpdate(input, message) {
  const src = input && typeof input === 'object' ? input : {};
  const errors = {};
  const patch = {};
  if (src.status !== undefined) {
    if (!STATUSES.includes(src.status)) errors.status = 'bad_choice';
    else patch.status = src.status;
  }
  if (src.answer !== undefined) {
    if (typeof src.answer !== 'string') errors.answer = 'bad_choice';
    else if (LOOKS_LIKE_HTML.test(src.answer)) errors.answer = 'no_html';
    else if (tooLong(src.answer, LIMITS.answer)) errors.answer = 'too_long';
    else patch.answer = paragraphs(src.answer, LIMITS.answer);
  }
  if (src.published !== undefined) {
    if (message.kind !== 'qa') errors.published = 'qa_only';
    else patch.published = src.published === true;
  }
  const answer = patch.answer !== undefined ? patch.answer : message.answer;
  if (patch.published && !answer) errors.published = 'answer_first';
  return { patch, errors };
}

/** What the back office sees of a message (everything except the address hash). */
const forStaff = (m) => {
  const { ipHash, ...rest } = m; // eslint-disable-line no-unused-vars
  return rest;
};
/** What /qa shows of a published question: never the name, e-mail or phone of the person who asked. */
const forPublic = (m) => ({ id: m.id, category: m.category, body: m.body, answer: m.answer, createdAt: m.createdAt, answeredAt: m.answeredAt });

/**
 * The working part: tokens, address hashes, limits, saving and the e-mail notices.
 * siteSettings(): the normalized university pages settings (footer e-mails, contact settings).
 */
function createMessages({ db, settings, mail, network = null, siteSettings, security = {}, turnstile = null }) {
  const given = ((security.rateLimits || {}).messages) || {};
  const positive = (v, fallback) => (Number.isInteger(v) && v > 0 ? v : fallback);
  const max = positive(given.maxPerWindow, DEFAULT_LIMIT.maxPerWindow);
  const windowMinutes = windowMinutesOf(positive(given.windowMinutes, DEFAULT_LIMIT.windowMinutes), DEFAULT_LIMIT.windowMinutes);
  // A campus behind one listed address (Admin → Network and limits) shares the limit, so it gets a bigger one.
  const perAddress = (ip) => (network && network.isListed(ip) ? max * 20 : max);
  const sent = createRateLimiter({ max: perAddress, windowMinutes });
  const attempts = createRateLimiter({ max: (ip) => Math.max(ATTEMPTS_PER_WINDOW, perAddress(ip) * 6), windowMinutes });

  // The key that signs form time stamps and hashes addresses: kept in the private secrets, made on first use.
  let fallbackKey = null;
  function key() {
    let raw = settings.secret(KEY_NAME);
    if (!raw) {
      try {
        settings.setSecret(KEY_NAME, crypto.randomBytes(32).toString('base64url'));
        raw = settings.secret(KEY_NAME);
      } catch (err) {
        // Without the private folder, a key for this run only: forms open before a restart must be sent again.
        if (!fallbackKey) {
          console.warn(`[messages] could not save ${KEY_NAME} (${err.code || err.message}); using a key for this run only`);
          fallbackKey = crypto.randomBytes(32).toString('base64url');
        }
        raw = fallbackKey;
      }
    }
    return isTyped(raw) ? slowKey(raw, saltOf(raw)) : raw;
  }
  const sign = (text) => crypto.createHmac('sha256', key()).update(text).digest('base64url');

  /** A fresh time stamp for one form, signed so it cannot be made up or moved to another form. */
  function formToken(kind, now = Date.now()) {
    const ts = String(now);
    return `${ts}.${sign(`form|${kind}|${ts}`).slice(0, 32)}`;
  }

  /** '' when fine, else 'form_expired' (unknown, changed or too old) or 'too_fast'. */
  function tokenProblem(kind, token, now = Date.now()) {
    const m = /^(\d{13})\.([\w-]{32})$/.exec(typeof token === 'string' ? token : '');
    if (!m) return 'form_expired';
    const expected = Buffer.from(sign(`form|${kind}|${m[1]}`).slice(0, 32));
    if (!crypto.timingSafeEqual(expected, Buffer.from(m[2]))) return 'form_expired';
    const age = now - Number(m[1]);
    if (age > TOKEN_MAX_AGE_MS || age < -60000) return 'form_expired';
    if (age < TOKEN_MIN_AGE_MS) return 'too_fast';
    return '';
  }

  const ipHash = (ip) => sign(`ip|${ip}`).slice(0, 32);
  const contactSettings = () => siteSettings().contact;

  function limitOrThrow(limiter, ip) {
    const wait = limiter.take(ip);
    if (wait) throw new RateLimited('too_many_messages', wait);
  }

  /**
   * Checks and saves one message. Throws HttpError 400 (fields), 429 (too many) or 404 (unknown kind).
   * Returns { saved: boolean } (false for a robot caught by the hidden field: it is told "thank you").
   */
  async function submit(kind, input, { ip, typed = null }) {
    if (!KINDS.includes(kind)) throw new HttpError(404, 'not_found');
    const src = input && typeof input === 'object' ? input : {};
    limitOrThrow(attempts, ip);
    const offered = { categories: contactSettings().categories };
    const { value, errors } = validateSubmission(kind, src, offered);
    if (typed) Object.assign(errors, validateSubmission(kind, typed, offered).errors);
    const stamp = tokenProblem(kind, src._t);
    if (stamp) errors.form = stamp;
    const robot = typeof src.website === 'string' && src.website.trim() !== '';
    // The bot check (when set up) costs a call to Cloudflare: only for a message that is otherwise fine.
    if (!robot && !Object.keys(errors).length && turnstile && !(await turnstile.verify(answerOf(src), ip))) errors.form = 'bot_check';
    if (!robot && Object.keys(errors).length) {
      const err = new HttpError(400, 'invalid_message');
      err.fields = errors;
      throw err;
    }
    limitOrThrow(sent, ip);
    if (robot) return { saved: false };
    const message = await db.createMessage({
      id: crypto.randomUUID(),
      ...value,
      status: 'new',
      answer: '',
      answeredBy: '',
      answeredAt: null,
      published: false,
      ipHash: ipHash(ip),
      createdAt: new Date().toISOString(),
    });
    const to = siteSettings().footer.email[0];
    if (mail && to) mail.newMessage(to, message);
    return { saved: true, message };
  }

  return { submit, formToken, tokenProblem, ipHash, contactSettings };
}

module.exports = {
  KINDS, STATUSES, FEEDBACK_TYPES, LIMITS, DEFAULT_CATEGORIES, MAP_EMBED,
  mapEmbed, mapLink, normalizeContactSettings, validateContactSettings, validateSubmission, validateUpdate, forStaff, forPublic, createMessages,
};
