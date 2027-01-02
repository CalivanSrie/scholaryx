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
 * Text loses control characters; links must be https:// or a path on this site; pictures
 * and clips must be files already uploaded into the page's own folder (`has(file)`).
 */

const { isLinkAllowed } = require('./landing');
const { textOf } = require('./html-sanitize');
const { asText, cut, encode } = require('./text');
const { LANGS, BLOCK_TEXT_KEYS, ITEM_LISTS, ITEM_TEXTS, isPlain, detectLang, perLang } = require('./site-text');

const RICH_TYPES = ['stats', 'cards', 'people', 'table', 'faq', 'quote', 'gallery'];
const TYPES = ['text', 'list', 'image', 'video', 'map', 'contact', ...RICH_TYPES];
const ITEM_BLOCKS = {
  stats: { list: 'stats', max: 8, texts: { label: 80 }, value: 12 },
  cards: { list: 'cards', max: 12, texts: { title: 120, text: 400, tag: 40 }, lines: ['text'], picture: true, link: true },
  people: { list: 'people', max: 24, texts: { name: 120, role: 120, note: 200 }, picture: true },
  faq: { list: 'items', max: 20, texts: { question: 200, answer: 800 }, lines: ['answer'] },
  gallery: { list: 'pictures', max: 12, texts: { caption: 200 }, picture: true },
};
const TABLE = { columns: 6, rows: 30, cell: 120 };
const MAX_BLOCKS = 20;
const MAX_SITE_JSON = 1024 * 1024;
const MAX_GROUPS = 8;
const MAX_ITEMS = 15;
const FILE = /^[0-9a-f]{20}\.(webp|webm)$/;
const UNSAFE_TEXT = /[\u0000-\u001f\u007f]/g;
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
const keptLines = (v, max) => cut(asText(v).replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(UNSAFE_TEXT, '').trim()).filter(Boolean).join('\n'), max);
const cellOf = (v) => text(typeof v === 'number' && Number.isFinite(v) ? String(v) : asText(v).split('|').map((part) => part.trim()).join(' / '), TABLE.cell);

const usedCells = (cells) => cells.slice(0, cells.findLastIndex(Boolean) + 1);
function finishTable(head, rows) {
  const cells = (list) => (Array.isArray(list) ? usedCells(list.map(cellOf)) : []);
  const names = cells(head).slice(0, TABLE.columns);
  const body = (Array.isArray(rows) ? rows : []).map(cells).filter((r) => r.length).slice(0, TABLE.rows).map((r) => r.slice(0, TABLE.columns));
  const width = Math.max(names.length, ...body.map((r) => r.length));
  const pad = (r) => [...r, ...Array(width - r.length).fill('')];
  return { head: names.length ? pad(names) : [], rows: body.map(pad) };
}
const splitTable = (raw) => {
  const all = asText(raw).replace(/\r\n?/g, '\n').split('\n').filter((l) => l.trim()).map((l) => l.split('|').map((c) => c.trim()));
  return { head: all[0] || [], rows: all.slice(1) };
};
const tableFromText = (raw) => {
  const { head, rows } = splitTable(raw);
  return finishTable(head, rows);
};
const tableToText = ({ head = [], rows = [] }) => (head.length || rows.length ? [head.length ? head.join(' | ') : '|', ...rows.map((r) => r.join(' | '))].join('\n') : '');

function tableParts(src, lang) {
  const typed = src.head === undefined && src.rows === undefined;
  const byLang = (v) => perLang(v, lang, (x) => x);
  const head = byLang(src.head);
  const rows = byLang(src.rows);
  const typedText = byLang(src.text);
  return Object.fromEntries(LANGS.map((l) => [l, typed ? splitTable(typedText[l]) : { head: head[l], rows: rows[l] }]));
}
function tableTooBig(src) {
  const wide = (cells) => Array.isArray(cells) && usedCells(cells.map(cellOf)).length > TABLE.columns;
  return Object.values(tableParts(src, LANGS[0])).some(({ head, rows }) => wide(head)
    || (Array.isArray(rows) && (rows.some(wide) || rows.filter((r) => Array.isArray(r) && r.some((c) => cellOf(c))).length > TABLE.rows)));
}

function altOf(raw, bi) {
  const alt = bi(raw.alt, (v) => text(v, 200));
  return LANGS.some((l) => alt[l]) ? { alt } : {};
}

function itemsOf(spec, list, { bi, file }) {
  const out = [];
  for (const raw of (Array.isArray(list) ? list : []).filter(isPlain).slice(0, spec.max)) {
    const item = {};
    if (spec.value) item.value = text(typeof raw.value === 'number' && Number.isFinite(raw.value) ? String(raw.value) : raw.value, spec.value);
    for (const [key, max] of Object.entries(spec.texts)) item[key] = bi(raw[key], (v) => ((spec.lines || []).includes(key) ? keptLines(v, max) : text(v, max)));
    if (spec.picture) Object.assign(item, { image: file(raw.image, 'webp') }, altOf(raw, bi));
    if (spec.link && link(raw.link)) item.link = link(raw.link);
    if (item.value || item.image || Object.keys(spec.texts).some((k) => LANGS.some((l) => item[k][l]))) out.push(item);
  }
  return out;
}
const legacyValues = (b) => (isPlain(b) ? [...BLOCK_TEXT_KEYS, ...ITEM_LISTS].map((k) => b[k]) : []);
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
  const spec = ITEM_BLOCKS[type];
  if (['text', 'list', 'image', 'quote'].includes(type)) Object.assign(base, altOf(src, bi));
  if (spec) return { ...base, [spec.list]: itemsOf(spec, src[spec.list], { bi, file }) };
  switch (type) {
    case 'table': {
      const parts = tableParts(src, lang);
      const done = perLang({}, lang, (_, l) => finishTable(parts[l].head, parts[l].rows));
      return { ...base, head: perLang(done, lang, (t) => t.head), rows: perLang(done, lang, (t) => t.rows) };
    }
    case 'quote':
      return { ...base, quote: bi(src.quote, (v) => keptLines(v, 400)), name: bi(src.name, (v) => text(v, 120)), role: bi(src.role, (v) => text(v, 120)), image: file(src.image, 'webp') };
    case 'text':
      return { ...base, body: bi(src.body, paragraphs), image: file(src.image, 'webp'), side: src.side === 'left' ? 'left' : 'right' };
    case 'list':
      return { ...base, groups: bi(src.groups !== undefined ? src.groups : src.text, groupList), image: file(src.image, 'webp'), side: src.side === 'right' ? 'right' : 'left' };
    case 'image':
      return { ...base, image: file(src.image, 'webp'), caption: bi(src.caption, (v) => text(v, 200)) };
    case 'video': {
      const poster = file(src.image, 'webp');
      return { ...base, ...(poster ? { image: poster, ...altOf(src, bi) } : {}), ...(src.background === true ? { background: true } : {}), video: file(src.video, 'webm'), caption: bi(src.caption, (v) => text(v, 200)) };
    }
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
    else if (ITEM_BLOCKS[b.type]) {
      const { list: key, max, link: linked } = ITEM_BLOCKS[b.type];
      if (Array.isArray(b[key]) && b[key].length > max) errors[at] = 'too_many';
      else if (linked && Array.isArray(b[key]) && b[key].some((x) => isPlain(x) && filled(x.link) && !link(x.link))) errors[at] = 'bad_link';
    } else if (b.type === 'table') {
      if (tableTooBig(b)) errors[at] = 'too_many';
    }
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
    of(b.caption, l), of(b.place, l), ...list(b.address, l), of(b.quote, l), of(b.name, l), of(b.role, l), ...list(b.head, l), ...list(b.rows, l).flat(),
    ...ITEM_LISTS.flatMap((k) => (Array.isArray(b[k]) ? b[k] : []).flatMap((item) => [item.value, ...ITEM_TEXTS[k].map((f) => of(item[f], l))]))]).filter((x) => typeof x === 'string' && x).join(' ')).join(' ').replace(/\s+/g, ' ').trim();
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

function blocksForEditor(blocks, urlOf) {
  const withUrl = (x) => ({ ...x, ...(x.image !== undefined ? { imageUrl: urlOf(x.image) } : {}), ...(x.video !== undefined ? { videoUrl: urlOf(x.video) } : {}) });
  return blocks.map((b) => {
    const out = withUrl(b);
    const spec = ITEM_BLOCKS[b.type];
    if (spec) out[spec.list] = b[spec.list].map(withUrl);
    if (b.type === 'list') out.text = Object.fromEntries(Object.entries(b.groups).map(([l, g]) => [l, groupsToText(g)]));
    if (b.type === 'table') out.text = Object.fromEntries(LANGS.map((l) => [l, tableToText({ head: b.head[l], rows: b.rows[l] })]));
    return out;
  });
}

module.exports = { MAX_SITE_JSON, TYPES, RICH_TYPES, ITEM_BLOCKS, TABLE, blocksForEditor, tableFromText, tableToText, MAX_BLOCKS, MAP, normalizeBlocks, blockErrors, blocksText, blocksFromHtml, groupsToText, groupsFromText, legacyOf };
