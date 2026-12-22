'use strict';

/**
 * Comparisons both built-in adapters share, so json and PostgreSQL give the same answers.
 *   facultyKey      faculty names compared the way access checks compare them (one rule everywhere)
 *   uniqueFaculties faculty names for the picker, one per faculty key
 *   compareByName   the document list by name: Thai title first, then English, Thai collation
 *   compareByUse    the document list by use, most used first
 */

const { facultyKey } = require('../lib/access');

/** The text a title sorts by: Thai, then English, then any other language, in a fixed order. */
function titleKey(title) {
  if (!title) return '';
  if (typeof title === 'string') return title;
  const rest = Object.keys(title).filter((k) => k !== 'th' && k !== 'en').sort();
  return ['th', 'en', ...rest].map((k) => title[k]).filter(Boolean).join(' ');
}

// The id breaks ties, so equal titles or counts come back in the same order every time (PostgreSQL: COLLATE "C").
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const compareByName = (a, b) => titleKey(a.title).localeCompare(titleKey(b.title), 'th') || byId(a, b);
const compareByUse = (a, b) => (b.uses || 0) - (a.uses || 0) || byId(a, b);
const indexed = (list) => list.map((row, i) => ({ row, i }));
const oldestWrittenFirst = (list, compare) => indexed(list).sort((a, b) => compare(a.row, b.row) || a.i - b.i).map((x) => x.row);
const newestWrittenFirst = (list, compare) => indexed(list).sort((a, b) => compare(a.row, b.row) || b.i - a.i).map((x) => x.row);

/** Faculty names as typed (outer and double spaces removed), one per faculty key, sorted for Thai. */
function uniqueFaculties(names) {
  const seen = new Map();
  for (const raw of names) {
    const name = String(raw || '').normalize('NFC').trim().replace(/\s+/g, ' ');
    if (name && !seen.has(facultyKey(name))) seen.set(facultyKey(name), name);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, 'th'));
}

module.exports = { facultyKey, uniqueFaculties, titleKey, compareByName, compareByUse, oldestWrittenFirst, newestWrittenFirst };
