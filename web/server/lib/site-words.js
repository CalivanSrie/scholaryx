// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const ALWAYS = ['scholaryx', 'password', 'passcode', 'university', 'college', 'faculty', 'campus', 'student', 'teacher', 'lecturer', 'staff', 'admin', 'administrator', 'login', 'welcome', 'รหัสผ่าน', 'มหาวิทยาลัย', 'วิทยาลัย', 'คณะ', 'นักศึกษา', 'อาจารย์', 'เจ้าหน้าที่', 'ผู้ดูแล'];
const FILLERS = new Set(['of', 'the', 'and', 'for', 'www', 'com', 'org', 'net', 'edu', 'ac']);
const SHORTEST = 3;

const lettersOf = (text) => String(text || '').normalize('NFC').toLowerCase().match(/[\p{L}\p{M}]+/gu) || [];

function wordsOfName(name) {
  const parts = lettersOf(name);
  const initials = parts.filter((p) => !FILLERS.has(p)).map((p) => p[0]).join('');
  return [...parts, parts.join(''), initials];
}

function hostWords(address) {
  const url = URL.parse(String(address || ''));
  return url ? url.hostname.split('.').flatMap(lettersOf) : [];
}

function siteWords({ branding = {}, publicUrl = '' } = {}) {
  const { appName = '', institution = {} } = branding || {};
  const found = [appName, institution.name, institution.nameLocal, institution.shortName].flatMap(wordsOfName);
  return [...new Set([...ALWAYS, ...found, ...hostWords(publicUrl)])]
    .filter((w) => w.length >= SHORTEST && !FILLERS.has(w))
    .sort((a, b) => b.length - a.length);
}

function onlySiteWords(password, words) {
  const text = lettersOf(password).join('');
  if (!text) return false;
  const reached = new Array(text.length + 1).fill(false);
  reached[0] = true;
  for (let at = 0; at < text.length; at += 1) {
    if (!reached[at]) continue;
    for (const word of words) if (text.startsWith(word, at)) reached[at + word.length] = true;
  }
  return reached[text.length];
}

function namesOf({ config, settings }) {
  return () => {
    const saved = settings && typeof settings.get === 'function' ? settings.get() : null;
    return { branding: config && config.branding, publicUrl: ((saved && saved.site) || {}).publicUrl };
  };
}

module.exports = { siteWords, onlySiteWords, namesOf, ALWAYS };
