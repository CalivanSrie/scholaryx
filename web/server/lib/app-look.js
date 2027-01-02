// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const path = require('node:path');
const { versionOf } = require('./asset-version');

const EARLY = '/js/core/app-early.js';

function withAppLook(html, publicDir) {
  const v = versionOf(path.join(publicDir, EARLY));
  const early = `<script type="module" blocking="render" src="${EARLY}${v ? `?v=${v}` : ''}"></script>`;
  return html.replace('</head>', () => `  <link rel="stylesheet" href="/css/base/app-look.css">\n  ${early}\n</head>`);
}

const HOME_SCREEN = [
  '<link rel="apple-touch-icon" href="/assets/app-icon-180.png">',
  '<meta name="mobile-web-app-capable" content="yes">',
  '<meta name="apple-mobile-web-app-capable" content="yes">',
  '<meta name="apple-mobile-web-app-title" content="Scholaryx">',
].join('\n  ');

const withHomeScreen = (html) => html.replace('</head>', () => `  ${HOME_SCREEN}\n</head>`);

module.exports = { withAppLook, withHomeScreen };
