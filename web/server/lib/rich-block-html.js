// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { RICH_TYPES } = require('./blocks');

const HERO_OF = {
  maroon: 'split', blue: 'split', orange: 'split',
  indigo: 'panel', purple: 'panel', green: 'panel',
  gold: 'strip', rose: 'strip', teal: 'strip',
};
const STRIP_PICTURES = 3;
const TITLES = /^(?:(?:[\p{L}\p{M}]{1,8}\.\s*)+|นางสาว|นาย|นาง|ผู้ช่วยศาสตราจารย์|รองศาสตราจารย์|ศาสตราจารย์|อาจารย์|(?:dr|prof|professor|assistant|associate|assoc|asst|mr|mrs|ms|miss)\b)\s*/iu;

function initialsOf(name) {
  let rest = String(name || '').trim();
  for (let next = rest.replace(TITLES, ''); next && next !== rest; next = rest.replace(TITLES, '')) rest = next;
  const words = rest.split(/\s+/).filter(Boolean);
  const first = (word) => (/[ก-ฮ]/.exec(word) || /[\p{L}\p{N}]/u.exec(word) || [''])[0].toUpperCase();
  return (words.length > 1 ? [words[0], words.at(-1)] : words).map(first).join('');
}

function columnsFor(count) {
  if (count <= 1) return 1;
  if (count === 2) return 2;
  if (count % 3 === 0) return 3;
  return count % 4 === 0 || (count % 3 === 1 && count % 4 !== 1) ? 4 : 3;
}

const isRich = (blocks) => (Array.isArray(blocks) ? blocks : []).some((b) => RICH_TYPES.includes(b.type));

function richBody(s, { esc, attr, multiline, media, head, headingId, label, linkOf }) {
  const img = (file, w, h, alt = '') => `<img src="${media(file)}" alt="${attr(alt)}" width="${w}" height="${h}" loading="lazy" decoding="async">`;
  const face = (x) => (x.image
    ? `<span class="bk-face">${img(x.image, 320, 320, x.alt)}</span>`
    : `<span class="bk-face bk-face--drawn" aria-hidden="true">${esc(initialsOf(x.name))}</span>`);
  const line = (tag, cls, value, show = esc) => (value ? `<${tag} class="${cls}">${show(value)}</${tag}>` : '');
  const box = (cls, count) => `class="${cls} bk-cols bk-cols--${columnsFor(count)}"`;

  switch (s.type) {
    case 'stats': {
      const shown = s.stats.filter((x) => x.value || x.label);
      return `${head}${shown.length ? `<dl class="bk-stats bk-stats--${shown.length}">${shown.map((x) => `<div class="bk-stat"><dt>${esc(x.label)}</dt><dd>${esc(x.value)}</dd></div>`).join('')}</dl>` : ''}`;
    }
    case 'cards': {
      const pictures = s.cards.filter((x) => x.image).length;
      const drawn = pictures && pictures * 2 >= s.cards.length ? '<span class="bk-card__media bk-card__media--drawn" aria-hidden="true"></span>' : '';
      const few = pictures && !drawn ? ' bk-cards--few' : '';
      const target = (x) => (x.title && x.link ? linkOf(x.link) : '');
      const title = (x) => (target(x) ? `<h3 class="bk-card__title"><a class="bk-card__link" ${target(x)}>${esc(x.title)}</a></h3>` : line('h3', 'bk-card__title', x.title));
      return `${head}${s.cards.length ? `<ul ${box(`bk-cards${few}`, s.cards.length)}>${s.cards.map((x) => `<li class="bk-card${x.image || drawn ? '' : ' bk-card--plain'}${target(x) ? ' bk-card--linked' : ''}">${x.image ? `<span class="bk-card__media">${img(x.image, 800, 600, x.alt)}</span>` : drawn}<div class="bk-card__body">${line('p', 'bk-card__tag', x.tag)}${title(x)}${line('p', 'bk-card__text', x.text, multiline)}</div></li>`).join('')}</ul>` : ''}`;
    }
    case 'people':
      return `${head}${s.people.length ? `<ul class="bk-people">${s.people.map((x) => `<li class="bk-person">${face(x)}<div class="bk-person__text">${line('h3', 'bk-person__name', x.name)}${line('p', 'bk-person__role', x.role)}${line('p', 'bk-person__note', x.note)}</div></li>`).join('')}</ul>` : ''}`;
    case 'table': {
      if (!s.head.length && !s.rows.length) return head;
      const names = s.head.length ? `<thead><tr>${s.head.map((x) => (x ? `<th scope="col">${esc(x)}</th>` : '<td></td>')).join('')}</tr></thead>` : '';
      const columns = Math.max(s.head.length, ...s.rows.map((r) => r.length));
      const under = (i) => (columns > 2 && s.head.length ? ` data-label="${attr(s.head[i] || '')}"` : '');
      const rows = s.rows.map((r) => `<tr>${r.map((x, i) => (i === 0 && x ? `<th scope="row">${esc(x)}</th>` : `<td${under(i)}>${esc(x)}</td>`)).join('')}</tr>`).join('');
      return `${head}<div class="bk-table bk-table--${columns}" role="group" tabindex="0" ${s.title ? `aria-labelledby="${headingId}"` : label}><table>${names}<tbody>${rows}</tbody></table></div>`;
    }
    case 'faq':
      return `${head}${s.items.length ? `<div class="bk-faq">${s.items.map((x) => `<details class="bk-faq__item"><summary>${esc(x.question)}</summary>${line('p', 'bk-faq__answer', x.answer, multiline)}</details>`).join('')}</div>` : ''}`;
    case 'quote':
      return `${head}${s.quote ? `<figure class="bk-quote">${s.image || s.name ? face(s) : ''}<div class="bk-quote__text"><blockquote><p>${multiline(s.quote)}</p></blockquote>${s.name || s.role ? `<figcaption>${line('strong', 'bk-quote__name', s.name)}${line('span', 'bk-quote__role', s.role)}</figcaption>` : ''}</div></figure>` : ''}`;
    default: {
      const shown = s.pictures.filter((x) => x.image);
      return `${head}${shown.length ? `<ul ${box(`bk-gallery bk-gallery--${shown.length}`, shown.length)}>${shown.map((x) => `<li><figure>${img(x.image, 800, 600, x.alt || x.caption)}${line('figcaption', 'bk-gallery__caption', x.caption)}</figure></li>`).join('')}</ul>` : ''}`;
    }
  }
}

function wideImages(blocks) {
  return blocks.flatMap((b) => {
    if (b.type === 'gallery') return b.pictures.map((x) => x.image);
    if (b.type === 'cards') return b.cards.map((x) => x.image);
    return b.type === 'text' || b.type === 'image' ? [b.image] : [];
  }).filter(Boolean);
}

function heroPictures(site) {
  if (!site.cover || HERO_OF[site.look.theme] !== 'strip') return site.cover ? [site.cover] : [];
  const onHome = new Set(wideImages(site.blocks));
  const others = [...new Set(wideImages(site.pages.filter((p) => p.published).flatMap((p) => p.blocks)))].filter((f) => f !== site.cover);
  const fresh = [...others.filter((f) => !onHome.has(f)), ...others.filter((f) => onHome.has(f))];
  return [site.cover, ...fresh].slice(0, STRIP_PICTURES);
}

function lookHero(site, { media, text }) {
  const pictures = heroPictures(site);
  const img = (file, first) => `<img src="${media(file)}" alt="" width="1600" height="900"${first ? ' fetchpriority="high"' : ''} decoding="async">`;
  return `<div class="fl-hero fl-hero--${pictures.length ? HERO_OF[site.look.theme] : 'plain'}">
      <div class="st-wrap fl-hero__inner">
        <div class="fl-hero__text">
          ${text}
        </div>
        ${pictures.length ? `<div class="fl-hero__media fl-hero__media--${pictures.length}">${pictures.map((f, i) => img(f, i === 0)).join('')}</div>` : ''}
      </div>
    </div>`;
}

const lookClass = (look) => (look ? ` fl fl--${look.theme}${look.pattern ? ` fl-p--${look.pattern}` : ''}` : '');

module.exports = { HERO_OF, initialsOf, isRich, richBody, lookHero, lookClass };
