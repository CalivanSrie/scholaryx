'use strict';

/**
 * Inputs for the API fuzz check (scripts/checks/api-fuzz.js): odd values for body fields, path parts and
 * query strings, picked by a seeded random generator so a run can be repeated exactly (SCX_FUZZ_SEED).
 */

/** mulberry32: small, fast, good enough to pick test cases; the same seed gives the same run. */
function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (n) => Math.floor(next() * n),
    pick: (list) => list[Math.floor(next() * list.length)],
    sample(list, n) {
      const copy = [...list];
      const out = [];
      while (copy.length && out.length < n) out.push(copy.splice(Math.floor(next() * copy.length), 1)[0]);
      return out;
    },
  };
}

// A marker that would run if a page put it into HTML without escaping.
const HTML_MARK = '<svg/onload=scxFuzz()>';
// A string cut by .slice(0, n) right inside this emoji leaves half a character (a lone surrogate), which
// encodeURIComponent and some databases refuse. Typical limits in the code: 40, 60, 120, 150, 200.
const EMOJI = '\u{1F600}';
const atLimit = (n) => `${'a'.repeat(n - 1)}${EMOJI}`;

/** Strings that have broken servers before: odd Unicode, control characters, look-alike markup, long text. */
const STRINGS = {
  empty: '',
  space: '   ',
  thaiMarks: 'กั้้้้็็ข',
  zeroWidth: 'a​‌‍﻿b',
  rtl: 'abc‮dcba.pdf',
  emoji: '\u{1F468}‍\u{1F469}‍\u{1F467}‍\u{1F466}\u{1F1F9}\u{1F1ED}',
  nul: 'a\u0000b',
  control: '\u0001\u0007\u001b[31m\r\n\t',
  loneHigh: 'x\ud800y',
  loneLow: '\udfff',
  html: HTML_MARK,
  sqlish: "' OR 1=1 --",
  pathish: '../../../etc/passwd',
  urlish: 'javascript:alert(1)',
  number: '12345',
  long10k: 'ก'.repeat(10000),
  emojiAt40: atLimit(40),
  emojiAt60: atLimit(60),
  emojiAt120: atLimit(120),
  emojiAt150: atLimit(150),
  emojiAt200: atLimit(200),
};

/**
 * Values that break code expecting a string, number or list. `poison` is an object whose toString is not
 * a function: String(x), `${x}` and x + '' all throw on it, so code that turns input into text without
 * checking its type answers 500 instead of 400.
 */
const VALUES = {
  null: null,
  true: true,
  false: false,
  zero: 0,
  negative: -1,
  float: 1.5,
  huge: 1e308,
  array: [],
  arrayOfStrings: ['a', 'b'],
  object: {},
  poison: { toString: 1, valueOf: 1 },
  poisonArray: [{ toString: 1 }],
  nested: { a: { b: { c: [1, { d: null }] } } },
  protoKey: JSON.parse('{"__proto__":{"isAdmin":true},"constructor":{"prototype":{"x":1}}}'),
};

/** The values every field gets (most likely to find a crash), then a seeded sample of the rest. */
const CORE = [
  ['missing', undefined], ['null', null], ['number', 0], ['true', true], ['array', []], ['object', {}],
  ['poison', VALUES.poison], ['poisonArray', VALUES.poisonArray], ['empty', ''],
  ['loneHigh', STRINGS.loneHigh], ['long10k', STRINGS.long10k], ['emojiAt150', STRINGS.emojiAt150],
];
const EXTRA = [
  ...Object.entries(STRINGS).filter(([k]) => !CORE.some(([c]) => c === k)),
  ...Object.entries(VALUES).filter(([k]) => !CORE.some(([c]) => c === k)),
];

/** Every path to a value inside a sample body, two levels deep (lists: their first item). */
function leafPaths(body, prefix = [], depth = 0) {
  if (!body || typeof body !== 'object' || depth > 2) return [];
  const out = [];
  const keys = Array.isArray(body) ? (body.length ? [0] : []) : Object.keys(body);
  for (const k of keys) {
    const p = [...prefix, k];
    out.push(p);
    out.push(...leafPaths(body[k], p, depth + 1));
  }
  return out;
}

/** A copy of `body` with the value at `path` replaced (undefined = removed). */
function setPath(body, path, value) {
  const copy = JSON.parse(JSON.stringify(body));
  let o = copy;
  for (const k of path.slice(0, -1)) o = o[k];
  const last = path[path.length - 1];
  if (value === undefined) {
    if (Array.isArray(o)) o.splice(last, 1);
    else delete o[last];
  } else {
    o[last] = value;
  }
  return copy;
}

/** Field mutations of a sample body: [label, body]. `extra` random extra values per field. */
function fieldMutations(body, random, extra = 3) {
  const out = [];
  for (const p of leafPaths(body)) {
    for (const [label, value] of [...CORE, ...random.sample(EXTRA, extra)]) {
      out.push([`${p.join('.')}=${label}`, setPath(body, p, value)]);
    }
  }
  return out;
}

/** Whole bodies that are not what any handler expects, sent as raw text: [label, text]. */
function rawBodies() {
  let deep = '';
  for (let i = 0; i < 5000; i++) deep += '[';
  deep += ']'.repeat(5000);
  return [
    ['no body', undefined],
    ['empty text', ''],
    ['broken json', '{"a":'],
    ['json null', 'null'],
    ['json string', '"text"'],
    ['json number', '123'],
    ['json true', 'true'],
    ['json array', '[1,2,3]'],
    ['__proto__ body', '{"__proto__":{"isAdmin":true},"constructor":{"prototype":{"isAdmin":true}}}'],
    ['deep nesting', deep],
    ['byte-order mark', '﻿{}'],
    ['invalid utf-8', Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0xfe, 0x22, 0x7d])],
    ['70 KB body', JSON.stringify({ text: 'x'.repeat(70 * 1024) })],
  ];
}

/** Path parts: [label, raw text as it goes in the address]. */
function pathParams() {
  return [
    ['unknown', 'no-such-thing'],
    ['dot-dot', '..'],
    ['encoded dot-dot', '%2e%2e'],
    ['encoded traversal', '..%2F..%2Fconfig%2Fapp.json'],
    ['encoded slash', 'a%2Fb'],
    ['NUL', 'a%00b'],
    ['bad percent', '%E0%A4%A'],
    ['encoded lone surrogate', '%ED%A0%80'],
    ['thai', encodeURIComponent('ทดสอบ')],
    ['emoji', encodeURIComponent(STRINGS.emoji)],
    ['__proto__', '__proto__'],
    ['constructor', 'constructor'],
    ['hasOwnProperty', 'hasOwnProperty'],
    ['html', encodeURIComponent(HTML_MARK)],
    ['long 10k', 'a'.repeat(10000)],
  ];
}

/** Query strings to add to a GET address: [label, query without "?"]. */
function queries(keys) {
  const k = keys.length ? keys : ['q'];
  const out = [
    ['duplicated', k.map((x) => `${x}=a&${x}=b`).join('&')],
    ['array-shaped', k.map((x) => `${x}[]=a&${x}[0]=b`).join('&')],
    ['empty values', k.map((x) => `${x}=`).join('&')],
    ['long values', k.map((x) => `${x}=${'a'.repeat(5000)}`).join('&')],
    ['odd numbers', k.map((x) => `${x}=-1e309`).join('&') + '&limit=NaN&offset=-5&page=99999999999'],
    ['odd unicode', k.map((x) => `${x}=${encodeURIComponent(STRINGS.zeroWidth + STRINGS.thaiMarks)}`).join('&')],
    ['bad percent', k.map((x) => `${x}=%E0%A4%A`).join('&')],
    ['html', k.map((x) => `${x}=${encodeURIComponent(HTML_MARK)}`).join('&')],
  ];
  return out;
}

/** File names sent in X-File-Name (percent-encoded like the pages do): [label, header value]. */
function fileNames() {
  return [
    ['plain', encodeURIComponent('scan.pdf')],
    ['emoji cut at 120', encodeURIComponent(`${'a'.repeat(119)}${EMOJI}.pdf`)],
    ['lone surrogate (raw %)', '%ED%A0%80.pdf'],
    ['traversal', encodeURIComponent('../../../server/index.js.pdf')],
    ['rtl', encodeURIComponent(STRINGS.rtl)],
    ['long', encodeURIComponent('ก'.repeat(500) + '.pdf')],
    ['html', encodeURIComponent(`${HTML_MARK}.pdf`)],
    ['empty', ''],
  ];
}

module.exports = { rng, STRINGS, VALUES, HTML_MARK, EMOJI, leafPaths, setPath, fieldMutations, rawBodies, pathParams, queries, fileNames };
