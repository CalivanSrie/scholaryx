// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const clock = require('./demo-clock');

const DIR = path.join(__dirname, '..', 'fixtures', 'timeline');
const LANGS = ['th', 'en'];
const CATEGORY = 'สรุปประจำสัปดาห์';
const COVERS_A_YEAR = 12;
const FIGURES = [
  ['library', { th: 'ครั้งที่เข้าใช้ห้องสมุด', en: 'library visits' }],
  ['requests', { th: 'คำร้องที่ดำเนินการเสร็จ', en: 'requests completed' }],
  ['activities', { th: 'กิจกรรมที่จัด', en: 'activities held' }],
  ['repairs', { th: 'งานแจ้งซ่อมที่ปิดงาน', en: 'repairs finished' }],
];
const read = (name) => JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'));
const say = (fn) => Object.fromEntries(LANGS.map((lang) => [lang, fn(lang)]));
const LOCALES = { th: 'th-TH', en: 'en-GB' };
const dateText = (day, lang, parts) => new Intl.DateTimeFormat(LOCALES[lang], { ...parts, timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
const FULL = { day: 'numeric', month: 'long', year: 'numeric' };
function weekText(from, to, lang) {
  const end = dateText(to, lang, FULL);
  if (from.slice(0, 7) === to.slice(0, 7)) return `${Number(from.slice(8))}–${end}`;
  return `${dateText(from, lang, from.slice(0, 4) === to.slice(0, 4) ? { day: 'numeric', month: 'long' } : FULL)} – ${end}`;
}
const number = (n) => n.toLocaleString('en-US');

function filled(text, from, lang) {
  const { year } = clock.terms(Date.parse(`${from}T05:00:00Z`)).now;
  const shown = (y) => String(lang === 'en' ? y - 543 : y);
  return text.replace('{ay}', shown(year)).replace('{next}', shown(year + 1));
}

function released(ms = clock.nowMs()) {
  if (!clock.live() || !fs.existsSync(path.join(DIR, 'weeks.json'))) return [];
  const now = clock.weekOf(ms);
  return read('weeks.json').filter((w) => clock.plus(w.from, 7) <= now);
}

const stats = (week, title) => ({ type: 'stats', title, stats: FIGURES.map(([key, label]) => ({ value: number(week[key]), label })) });
const HIGHLIGHTS = { th: 'เรื่องเด่นของสัปดาห์', en: 'Highlights of the week' };
const HIGHLIGHTS_SHOWN = 4;

const highlights = (stories) => ({
  type: 'cards',
  title: HIGHLIGHTS,
  cards: stories.map((s) => ({ title: s.title, text: s.summary, tag: say((lang) => dateText(clock.dayOf(s.at), lang, FULL)), link: s.slug ? `/edu/${s.slug}` : '' })),
});

function withHighlights(summary, stories) {
  const from = Date.parse(`${summary.from}T00:00:00+07:00`);
  const inWeek = stories.filter((s) => s.at >= from && s.at < from + 7 * clock.DAY).sort((a, b) => Number(Boolean(b.weekly)) - Number(Boolean(a.weekly)) || b.at - a.at);
  const shown = inWeek.slice(0, HIGHLIGHTS_SHOWN).sort((a, b) => b.at - a.at);
  return summary.blocks.map((b) => (b.type === 'cards' && shown.length ? highlights(shown) : b));
}

function change(week, before, lang) {
  const share = before ? Math.round(((week.library - before.library) / before.library) * 100) : 0;
  if (lang === 'th') {
    const moved = !share ? 'ใกล้เคียงกับสัปดาห์ก่อน' : `${share > 0 ? 'เพิ่มขึ้น' : 'ลดลง'} ${Math.abs(share)}% จากสัปดาห์ก่อน`;
    return `การเข้าใช้ห้องสมุด ${number(week.library)} ครั้ง ${moved} สำนักทะเบียนและหน่วยงานดำเนินการคำร้องเสร็จ ${number(week.requests)} รายการ มีกิจกรรม ${week.activities} รายการ และปิดงานแจ้งซ่อม ${week.repairs} งาน`;
  }
  const moved = !share ? 'about the same as the week before' : `${Math.abs(share)}% ${share > 0 ? 'more' : 'fewer'} than the week before`;
  return `The library had ${number(week.library)} visits, ${moved}. Offices completed ${number(week.requests)} requests, there were ${week.activities} activities, and ${week.repairs} repairs were finished.`;
}

function topicsOf() {
  const out = {};
  for (const name of fs.readdirSync(DIR).filter((f) => /^topics(-\d+)?\.json$/.test(f)).sort()) {
    for (const [key, topic] of Object.entries(read(name))) {
      if (out[key]) throw new Error(`${name}: the story ${key} is in two files`);
      out[key] = topic;
    }
  }
  return out;
}

function coverOf(week, weeks) {
  const year = week.from.slice(0, 4);
  const at = weeks.filter((w) => w.from.startsWith(year)).findIndex((w) => w.from === week.from);
  return `week-${year}-${String((at % COVERS_A_YEAR) + 1).padStart(2, '0')}`;
}

function summaryOf(week, before, topics, ms) {
  const to = clock.plus(week.from, 6);
  const weeks = read('weeks.json');
  const at = Date.parse(`${to}T18:30:00Z`);
  const story = newsOf(week, topics);
  return {
    key: `demo-week-${week.from}`,
    from: week.from,
    at: Math.min(at, ms),
    title: say((lang) => (lang === 'th' ? `สรุปประจำสัปดาห์ ${weekText(week.from, to, 'th')}` : `Weekly summary, ${weekText(week.from, to, 'en')}`)),
    summary: say((lang) => change(week, before, lang)),
    categories: [CATEGORY],
    cover: coverOf(week, weeks),
    views: 60 + (week.library % 90),
    blocks: [
      stats(week, { th: 'ตัวเลขของสัปดาห์', en: 'The week in numbers' }),
      { type: 'text', title: { th: 'ภาพรวม', en: 'Overview' }, body: say((lang) => [change(week, before, lang)]) },
      highlights([story]),
    ],
  };
}

function newsOf(week, topics) {
  const topic = topics[week.topic];
  const text = say((lang) => filled(topic.text[lang], week.from, lang));
  return {
    key: `demo-news-${week.from}`,
    topic: week.topic,
    weekly: true,
    at: Date.parse(`${clock.plus(week.from, 2)}T03:00:00Z`),
    title: say((lang) => filled(topic.title[lang], week.from, lang)),
    summary: text,
    categories: [topic.category],
    cover: topic.picture,
    views: 90 + (week.library % 210),
    blocks: [{ type: 'text', body: say((lang) => [text[lang]]) }],
  };
}

function posts(ms = clock.nowMs()) {
  const weeks = released(ms);
  if (!weeks.length) return [];
  const topics = topicsOf();
  return weeks.flatMap((week, i) => [newsOf(week, topics), summaryOf(week, weeks[i - 1], topics, ms)]
    .map((p) => ({ ...p, views: clock.viewsAfter(p.views, ms, p.at) })));
}

function lastWeek(ms = clock.nowMs()) {
  const week = released(ms).at(-1);
  if (!week || clock.plus(week.from, 7) !== clock.weekOf(ms)) return null;
  const to = clock.plus(week.from, 6);
  return stats(week, say((lang) => (lang === 'th' ? `สัปดาห์ที่ผ่านมา (${weekText(week.from, to, 'th')})` : `Last week (${weekText(week.from, to, 'en')})`)));
}

module.exports = { CATEGORY, topicsOf, coverOf, released, posts, lastWeek, withHighlights };
