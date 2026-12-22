'use strict';

/**
 * Text from people, made safe to keep, cut and put in links.
 *
 * JavaScript strings are UTF-16: an emoji (and some rare Thai/CJK signs) is two code units. `.slice(0, n)` can
 * cut between them and leave half a character (a "lone surrogate"), which `encodeURIComponent` refuses with a
 * URIError and PostgreSQL refuses to store. Values from JSON bodies can also be objects or arrays where text is
 * expected; `String(value)` on `{ toString: 1 }` throws. These helpers never throw.
 */

/** The value when it is a string, with any half characters replaced (U+FFFD); otherwise ''. */
function asText(value) {
  return typeof value === 'string' ? value.toWellFormed() : '';
}

/** At most `max` characters, never cutting a character in two. */
function cut(value, max) {
  const s = asText(value);
  if (s.length <= max) return s;
  let end = max;
  const code = s.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1; // the first half of a pair would be left alone: drop it
  return s.slice(0, end);
}

/** encodeURIComponent that never throws (half characters become U+FFFD first). */
function encode(value) {
  return encodeURIComponent(String(typeof value === 'string' ? value : '').toWellFormed());
}

/** A whole number from a JSON value, or null: only real numbers and plain digit strings count (not true, [], {}). */
function asInt(value) {
  if (typeof value === 'number') return Number.isInteger(value) ? value : null;
  if (typeof value === 'string' && /^\s*-?\d{1,15}\s*$/.test(value)) return Number(value);
  return null;
}

module.exports = { asText, cut, encode, asInt };
