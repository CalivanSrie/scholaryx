// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const LONG_CHARS = 320;
const LONG_PARAGRAPHS = 2;
const MIN_SECTIONS = 4;

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function isLong(text) {
  const value = String(text || '').trim();
  return value.length > LONG_CHARS || value.split(/\n{2,}/).filter((p) => p.trim()).length > LONG_PARAGRAPHS;
}

function moreToggle(t) {
  return `<details class="rv-more"><summary><span class="rv-more__open">${esc(t('reveal.more'))}</span><span class="rv-more__close">${esc(t('reveal.less'))}</span></summary></details>`;
}

function clampHtml(inner, { t, long = true, lines = 4, tag = 'div', className = '' }) {
  if (!long) return `<${tag} class="${esc(className)}">${inner}</${tag}>`;
  return `<div class="rv-clamp rv-clamp--css${lines === 2 ? ' rv-clamp--2' : ''}"><${tag} class="rv-clamp__text${className ? ` ${esc(className)}` : ''}">${inner}</${tag}>${moreToggle(t)}</div>`;
}

function sectionsHtml(parts, { t, idPrefix = 'sec', open = 1, tocId = 'rv-toc', controls = '' }) {
  const heads = parts.filter((p) => p.heading);
  if (heads.length < MIN_SECTIONS) return { toc: '', tools: '', body: parts.map((p) => p.html).join('\n      ') };
  const out = [];
  let section = null;
  let n = 0;
  const close = () => {
    if (section) out.push(`${section.head}<div class="rv-sec__body">\n        ${section.body.join('\n        ')}\n      </div></details>`);
    section = null;
  };
  for (const p of parts) {
    if (p.heading) {
      close();
      n += 1;
      section = { head: `<details class="rv-sec" id="${idPrefix}-${n}"${n <= open ? ' open' : ''}><summary>${p.html}</summary>`, body: [] };
    } else if (section) section.body.push(p.html);
    else out.push(p.html);
  }
  close();
  const links = heads.map((p, i) => `<li><a href="#${idPrefix}-${i + 1}">${esc(p.heading)}</a></li>`).join('');
  return {
    toc: `<details class="rv-toc" id="${esc(tocId)}"><summary>${esc(t('reveal.toc'))}</summary><ol class="rv-toc__list">${links}</ol></details>`,
    tools: `<div class="rv-tools"><button type="button" class="rv-toggle rv-all"${controls ? ` aria-controls="${esc(controls)}"` : ''} aria-expanded="false" hidden>${esc(t('reveal.openAll'))}</button></div>`,
    body: out.join('\n      '),
  };
}

module.exports = { isLong, clampHtml, sectionsHtml, moreToggle, LONG_CHARS, MIN_SECTIONS };
