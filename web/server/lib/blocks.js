'use strict';

/**
 * Ready-made sections ("blocks") that every page's content is built from: posts, the university home
 * page and each faculty's page. The editor never sends HTML. Each block has its own plain-text fields,
 * and the server writes all the HTML itself (server/lib/landing-page.js → renderBlocks):
 *   text     heading, paragraphs, a picture beside them
 *   list     heading, groups of items ("Bachelor's degrees" → its majors), a picture beside them
 *   image    a picture with a caption
 *   video    a WebM clip with a heading and caption
 *   map      heading, place name, address and a Google Maps embed address (checked strictly)
 *   contact  heading, address, phone, e-mail and website
 * Text loses "<", ">" and control characters; links must be https:// or a path on this site; pictures
 * and clips must be files already uploaded into the page's own folder (`has(file)`).
 */

const { isLinkAllowed } = require('./landing');
const { textOf } = require('./html-sanitize');
const { asText, cut, encode } = require('./text');
const { LANGS, BLOCK_TEXT_KEYS, isPlain, detectLang, perLang } = require('./site-text');

const TYPES = ['text', 'list', 'image', 'video', 'map', 'contact'];
const MAX_BLOCKS = 20;
const MAX_GROUPS = 8;
const MAX_ITEMS = 15;
const FILE = /^[0-9a-f]{20}\.(webp|webm)$/;
const UNSAFE_TEXT = /[\u0000-\u001f\u007f<>]/g;
const text = (v, max) => cut(asText(v).replace(UNSAFE_TEXT, '').trim(), max);
/** Text that keeps its lines (an address): at most `count` lines. */
const lines = (v, max, count) => (Array.isArray(v) ? v : typeof v === 'string' ? v.replace(/\r\n?/g, '\n').split('\n') : [])
  .map((l) => asText(l).replace(UNSAFE_TEXT, '').trim()).filter(Boolean).slice(0, count).map((l) => cut(l, max));
/** Paragraphs: blank lines separate them, single line breaks stay inside one. */
const paragraphs = (v) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').split(/\n\s*\n/) : Array.isArray(v) ? v : [])
  .map((p) => cut(asText(p).split('\n').map((l) => l.replace(UNSAFE_TEXT, '').trim()).filter(Boolean).join('\n'), 3000))
  .filter(Boolean).slice(0, 30);
const link = (v) => {
  const u = asText(v).trim().replace(/[^\x00-\x7F]+/g, (s) => encode(s));
  return u && isLinkAllowed(u) ? u : '';
};
const EMAIL = /^[a-z0-9._%+-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)+$/i;
/** The addresses sent, as a list or as text split at commas and spaces; null when any of it is not text. */
const emails = (v) => {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,;]+/) : v ? null : [];
  return list && list.every((e) => typeof e === 'string') ? list.map((e) => e.trim()).filter(Boolean) : null;
};
/** A field the form filled in: text that is not blank, or anything that is not text at all. */
const filled = (v) => Boolean(v) && (typeof v !== 'string' || Boolean(v.trim()));

// A Google Maps picture of a place: only Google's own embed addresses, shown in a frame on that page only.
const MAP = /^https:\/\/www\.google\.com\/maps(?:\/embed\?pb=[\w!.%:+-]{10,2000}|\?[\w=&.,%+-]{3,500}&output=embed)$/;
const mapLink = (v) => (typeof v === 'string' && MAP.test(v.trim()) ? v.trim() : '');

/**
 * A list as typed in the form, one line each:
 *   "Bachelor's degrees | Bachelor of Education (2 majors)"   a group: name | note
 *   "- Early Childhood Education"                               an item of the group above
 */
function groupsFromText(raw) {
  const groups = [];
  for (const line of lines(raw, 200, MAX_GROUPS * (MAX_ITEMS + 1))) {
    if (/^[-–•]\s*/.test(line)) {
      if (!groups.length) groups.push({ title: '', note: '', items: [] });
      const g = groups[groups.length - 1];
      if (g.items.length < MAX_ITEMS) g.items.push(cut(line.replace(/^[-–•]\s*/, ''), 150));
    } else if (groups.length < MAX_GROUPS) {
      const [title = '', note = ''] = line.split('|').map((x) => x.trim());
      groups.push({ title: cut(title, 150), note: cut(note, 200), items: [] });
    }
  }
  return groups.filter((g) => g.title || g.items.length);
}
const groupsToText = (groups) => groups.flatMap((g) => [...(g.title ? [`${g.title}${g.note ? ` | ${g.note}` : ''}`] : []), ...g.items.map((i) => `- ${i}`)]).join('\n');

const groupList = (v) => (Array.isArray(v)
  ? groupsFromText(groupsToText(v.filter((g) => g && typeof g === 'object')
    .map((g) => ({ title: asText(g.title), note: asText(g.note), items: Array.isArray(g.items) ? g.items.filter((i) => typeof i === 'string') : [] }))))
  : groupsFromText(v));
const legacyValues = (b) => (isPlain(b) ? BLOCK_TEXT_KEYS.map((k) => b[k]) : []);
const legacyOf = (list) => (Array.isArray(list) ? list.slice(0, MAX_BLOCKS).flatMap(legacyValues) : []);

/** One block, kept only to the fields of its type. */
function normalizeBlock(raw, has, legacy) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const type = TYPES.includes(src.type) ? src.type : '';
  if (!type) return null;
  const lang = LANGS.includes(legacy) ? legacy : detectLang(legacyValues(src));
  const bi = (v, fn) => perLang(v, lang, fn);
  const file = (v, ext) => (typeof v === 'string' && FILE.test(v) && v.endsWith(`.${ext}`) && has(v) ? v : '');
  const base = { type, title: bi(src.title, (v) => text(v, 150)) };
  switch (type) {
    case 'text':
      return { ...base, body: bi(src.body, paragraphs), image: file(src.image, 'webp'), side: src.side === 'left' ? 'left' : 'right' };
    case 'list':
      return { ...base, groups: bi(src.groups !== undefined ? src.groups : src.text, groupList), image: file(src.image, 'webp'), side: src.side === 'right' ? 'right' : 'left' };
    case 'image':
      return { ...base, image: file(src.image, 'webp'), caption: bi(src.caption, (v) => text(v, 200)) };
    case 'video':
      return { ...base, video: file(src.video, 'webm'), caption: bi(src.caption, (v) => text(v, 200)) };
    case 'map':
      return { ...base, place: bi(src.place, (v) => text(v, 150)), address: bi(src.address, (v) => lines(v, 200, 4)), map: mapLink(src.map) };
    default: // contact
      return { ...base, address: bi(src.address, (v) => lines(v, 200, 4)), phone: text(src.phone, 80), email: (emails(src.email) || []).filter((e) => e.length <= 254 && EMAIL.test(e)).slice(0, 3), website: link(src.website) };
  }
}

const normalizeBlocks = (list, has = () => true, legacy) => (Array.isArray(list) ? list : []).slice(0, MAX_BLOCKS).map((b) => normalizeBlock(b, has, legacy)).filter(Boolean);

/** Problems in the blocks a form sent, keyed "blocks.<n>" (or "blocks" when there are too many). */
function blockErrors(list) {
  const errors = {};
  const blocks = Array.isArray(list) ? list : [];
  if (blocks.length > MAX_BLOCKS) errors.blocks = 'too_many';
  blocks.forEach((b, i) => {
    const at = `blocks.${i}`;
    if (!b || !TYPES.includes(b.type)) errors[at] = 'bad_block';
    else if (b.type === 'map' && filled(b.map) && !mapLink(b.map)) errors[at] = 'bad_map';
    else if (b.type === 'contact') {
      const list2 = emails(b.email);
      if (!list2) errors[at] = 'bad_email';
      else if (list2.length > 3) errors[at] = 'too_many';
      else if (list2.some((e) => !EMAIL.test(e))) errors[at] = 'bad_email';
      else if (filled(b.website) && !link(b.website)) errors[at] = 'bad_link';
    }
  });
  return errors;
}

/** All the words of some blocks, for search and summaries. */
function blocksText(blocks, lang) {
  const codes = lang ? [lang] : LANGS;
  const of = (v, l) => (isPlain(v) ? v[l] : undefined);
  const list = (v, l) => (Array.isArray(of(v, l)) ? of(v, l) : []);
  return blocks.map((b) => codes.flatMap((l) => [of(b.title, l), ...list(b.body, l), ...list(b.groups, l).flatMap((g) => [g.title, g.note, ...g.items]),
    of(b.caption, l), of(b.place, l), ...list(b.address, l)]).filter((x) => typeof x === 'string' && x).join(' ')).join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Turns HTML saved before blocks existed (already cleaned by html-sanitize.js) into blocks: each heading
 * starts a text block, paragraphs and quotes become its paragraphs, lists become list blocks, pictures
 * and clips from /media/ become picture and clip blocks. Formatting inside a paragraph is dropped.
 */
function blocksFromHtml(html, has = () => true, legacy) {
  const blocks = [];
  let current = null;
  const flush = () => {
    if (current && (current.title || current.body.length)) blocks.push(current);
    current = null;
  };
  const re = /<(h[1-6]|p|blockquote|ul|ol|img|video|figure)\b([^>]*)>([\s\S]*?)(?:<\/\1>|(?=<(?:h[1-6]|p|blockquote|ul|ol|figure)\b)|$)/gi;
  let m;
  while ((m = re.exec(String(html || '')))) {
    const tag = m[1].toLowerCase();
    const inner = m[3] || '';
    const src = (/src="\/media\/([0-9a-f]{20}\.(?:webp|webm))"/.exec(m[2] + inner) || [])[1];
    if (/^h/.test(tag)) {
      flush();
      current = { type: 'text', title: textOf(inner), body: [], side: 'right' };
    } else if (tag === 'p' || tag === 'blockquote') {
      const words = textOf(inner.replace(/<br\s*\/?>/gi, '\n'));
      if (src && !words) blocks.push(...(flush(), [{ type: 'image', title: '', image: src, caption: '' }]));
      else if (words) (current || (current = { type: 'text', title: '', body: [], side: 'right' })).body.push(words);
    } else if (tag === 'ul' || tag === 'ol') {
      const items = [...inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map((x) => textOf(x[1])).filter(Boolean);
      const title = current && !current.body.length ? current.title : '';
      if (title) current = null;
      flush();
      if (items.length) blocks.push({ type: 'list', title, groups: [{ title: '', note: '', items }], side: 'left' });
    } else if (src) {
      flush();
      blocks.push(src.endsWith('.webm') ? { type: 'video', title: '', video: src, caption: '' } : { type: 'image', title: '', image: src, caption: '' });
    }
  }
  flush();
  return normalizeBlocks(blocks, has, LANGS.includes(legacy) ? legacy : detectLang(textOf(String(html || ''))));
}

module.exports = { TYPES, MAX_BLOCKS, MAP, normalizeBlocks, blockErrors, blocksText, blocksFromHtml, groupsToText, groupsFromText, legacyOf };
