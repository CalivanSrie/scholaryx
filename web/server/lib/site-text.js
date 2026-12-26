'use strict';

const LANGS = require('./languages').codes();

const THAI = /[฀-๿]/;
const FALLBACK = LANGS.includes('en') ? 'en' : LANGS[0];
const MAX_DEPTH = 6;

const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isLangValue = (v) => isPlain(v) && Object.keys(v).every((k) => LANGS.includes(k));

function looseStrings(value, out = [], depth = 0) {
  if (depth > MAX_DEPTH || out.length > 500) return out;
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.slice(0, 200).forEach((v) => looseStrings(v, out, depth + 1));
  else if (isPlain(value) && !isLangValue(value)) Object.values(value).slice(0, 50).forEach((v) => looseStrings(v, out, depth + 1));
  return out;
}

function detectLang(values) {
  const strings = looseStrings(values);
  return LANGS.includes('th') && strings.some((s) => THAI.test(s)) ? 'th' : FALLBACK;
}

const isLegacy = (value) => typeof value === 'string' || Array.isArray(value);

function perLang(value, legacy, fn) {
  return Object.fromEntries(LANGS.map((l) => [l, fn(isPlain(value) ? value[l] : l === legacy ? value : undefined, l)]));
}

const filled = (v) => (Array.isArray(v) ? v.length > 0 : typeof v === 'string' && v.trim() !== '');
const at = (value, code) => (isPlain(value) ? value[code] : undefined);

function order(lang, def) {
  return [...new Set([lang, def, ...LANGS].filter((l) => LANGS.includes(l)))];
}

function localText(value, lang, def) {
  const use = order(lang, def).find((l) => filled(at(value, l)));
  return { text: use ? at(value, use) : '', lang: use || lang };
}

function everyText(value) {
  return LANGS.map((l) => at(value, l)).filter((v) => typeof v === 'string').join(' ');
}

const MAIN_KEYS = ['body', 'groups', 'caption', 'place', 'address', 'quote', 'name', 'role', 'head', 'rows'];
const TEXT_KEYS = ['title', ...MAIN_KEYS];
const BLOCK_TEXT_KEYS = [...TEXT_KEYS, 'text'];
const EMPTY = { title: '', body: [], groups: [], caption: '', place: '', address: [], quote: '', name: '', role: '', head: [], rows: [] };
const ITEM_TEXTS = {
  stats: ['label'],
  cards: ['title', 'text', 'tag'],
  people: ['name', 'role', 'note'],
  items: ['question', 'answer'],
  pictures: ['caption'],
};
const ITEM_LISTS = Object.keys(ITEM_TEXTS);

function localBlock(block, lang, def) {
  const keys = TEXT_KEYS.filter((k) => block[k] !== undefined);
  const main = keys.filter((k) => k !== 'title');
  const lists = ITEM_LISTS.filter((k) => Array.isArray(block[k]));
  const has = (l, list) => list.some((k) => filled(at(block[k], l)));
  const inItems = (l) => lists.some((k) => block[k].some((item) => ITEM_TEXTS[k].some((f) => filled(at(item[f], l)))));
  const codes = order(lang, def);
  const use = codes.find((l) => has(l, main) || inItems(l)) || codes.find((l) => has(l, keys)) || lang;
  const own = (value, empty) => (filled(at(value, use)) ? at(value, use) : localText(value, use, def).text || empty);
  const out = { ...block, lang: use };
  const alt = (x) => (x.alt !== undefined ? { alt: own(x.alt, '') } : {});
  for (const k of keys) out[k] = own(block[k], EMPTY[k]);
  for (const k of lists) out[k] = block[k].map((item) => ({ ...item, ...Object.fromEntries(ITEM_TEXTS[k].map((f) => [f, own(item[f], '')])), ...alt(item) }));
  Object.assign(out, alt(block));
  return out;
}

const localBlocks = (blocks, lang, def) => (Array.isArray(blocks) ? blocks : []).map((b) => localBlock(b, lang, def));

function localPage(page, lang, def) {
  if (!page) return page;
  const title = localText(page.title, lang, def);
  const summary = at(page.summary, title.lang);
  return { ...page, title: title.text, titleLang: title.lang, summary: typeof summary === 'string' ? summary : '', blocks: localBlocks(page.blocks, lang, def) };
}

function localFaculty(site, lang, def) {
  if (!site) return site;
  const intro = localText(site.intro, lang, def);
  return {
    ...site,
    intro: intro.text,
    introLang: intro.lang,
    blocks: localBlocks(site.blocks, lang, def),
    pages: (site.pages || []).map((p) => {
      const title = localText(p.title, lang, def);
      return { ...p, title: title.text, titleLang: title.lang, blocks: localBlocks(p.blocks, lang, def) };
    }),
  };
}

module.exports = { LANGS, THAI, TEXT_KEYS, BLOCK_TEXT_KEYS, ITEM_TEXTS, ITEM_LISTS, isPlain, isLangValue, isLegacy, detectLang, perLang, filled, localText, everyText, localBlocks, localPage, localFaculty };
