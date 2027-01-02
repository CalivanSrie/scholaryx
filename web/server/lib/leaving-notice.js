// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const WORDS = { 'data-leave': 'leaving.text', 'data-leave-university': 'leaving.university', 'data-leave-title': 'leaving.title', 'data-leave-go': 'leaving.go', 'data-leave-stay': 'common.cancel' };
const SHEETS = ['/css/components/button.css', '/css/components/dialog.css'];

const esc = (text) => String(text || '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

function withLeavingNotice(html, dict) {
  if (typeof html !== 'string' || !html.includes('</head>')) return html;
  const sheets = SHEETS.filter((href) => !html.includes(`href="${href}"`)).map((href) => `<link rel="stylesheet" href="${href}">\n`).join('');
  const words = Object.entries(WORDS).map(([name, key]) => ` ${name}="${esc(dict[key])}"`).join('');
  return html
    .replace('</head>', () => `${sheets}<script type="module" src="/js/core/leaving.js"></script>\n</head>`)
    .replace(/<html(\s|>)/, (whole, next) => `<html${words}${next}`);
}

module.exports = { withLeavingNotice };
