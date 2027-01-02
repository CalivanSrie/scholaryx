// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const NAMES = [
  { th: 'ข่าวประชาสัมพันธ์', en: 'Press releases' },
  { th: 'ประกาศ', en: 'Announcements' },
  { th: 'กิจกรรม', en: 'Events' },
  { th: 'รับสมัครนักศึกษา', en: 'Admissions' },
  { th: 'งานทะเบียน', en: 'Registration' },
  { th: 'ทุนการศึกษา', en: 'Scholarships' },
  { th: 'ข่าวรับสมัครงาน', en: 'Jobs' },
  { th: 'ประกาศผลสอบ', en: 'Results' },
  { th: 'วิเทศสัมพันธ์', en: 'International' },
  { th: 'ผลงานนักศึกษา', en: 'Student work' },
  { th: 'อบรม', en: 'Training' },
  { th: 'บุคลากร', en: 'Staff' },
  { th: 'งานวิจัย', en: 'Research' },
  { th: 'จัดซื้อจัดจ้าง', en: 'Procurement' },
  { th: 'งานประชาสัมพันธ์', en: 'Public Relations Office' },
  { th: 'งานสื่อสารองค์กร', en: 'Corporate Communication' },
  { th: 'สรุปประจำสัปดาห์', en: 'Weekly summary' },
];

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.trim().toLowerCase() === b.trim().toLowerCase();

function categoryOf(url) {
  const asked = /^\/news\?(?:.*&)?cat=([^&]+)/.exec(String(url || ''));
  if (!asked) return '';
  try {
    return decodeURIComponent(asked[1].replace(/\+/g, ' '));
  } catch {
    return '';
  }
}

function newsName(name, lang, site) {
  const items = ((site && site.menu) || []).flatMap((m) => [m, ...(m.children || [])]);
  const own = items.find((m) => same(categoryOf(m.url), name));
  if (own && own.name && own.name[lang]) return own.name[lang];
  const known = NAMES.find((n) => same(n.th, name) || same(n.en, name));
  return (known && known[lang]) || name;
}

module.exports = { newsName };
