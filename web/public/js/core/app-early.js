// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
const SVG = 'http://www.w3.org/2000/svg';
const PLACE = /^\/(?!\/)[\w./?=&#-]*$/;
const ICON = /^\/assets\/icons\.svg(?:\?v=[\w-]{1,32})?#[a-z0-9-]+$/;

const nav = document.getElementById('app-nav');

function forget() {
  try {
    sessionStorage.removeItem(`app:bar`);
  } catch {
    return;
  }
}

function saved() {
  try {
    const tabs = JSON.parse(sessionStorage.getItem(`app:bar`) || '[]');
    return Array.isArray(tabs) ? tabs.filter((x) => x && ICON.test(x.icon) && (!x.href || PLACE.test(x.href)) && typeof x.label === 'string') : [];
  } catch {
    return [];
  }
}

function tabOf({ href, icon, label }) {
  const tab = document.createElement(href ? 'a' : 'button');
  tab.className = 'app-nav__link';
  if (href) tab.setAttribute('href', href);
  else tab.setAttribute('type', 'button');
  if (href && href === location.pathname) tab.setAttribute('aria-current', 'page');
  const pill = document.createElement('span');
  pill.className = 'app-nav__pill';
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG, 'use');
  use.setAttribute('href', icon);
  svg.append(use);
  pill.append(svg);
  const name = document.createElement('span');
  name.className = 'app-nav__label';
  name.textContent = label;
  tab.append(pill, name);
  const item = document.createElement('li');
  item.append(tab);
  return item;
}

function paint() {
  if (!nav || nav.childElementCount || !matchMedia('(max-width: 959.98px)').matches) return;
  const tabs = saved();
  if (!tabs.length) return;
  const bar = document.createElement('ul');
  bar.className = 'app-nav__bar';
  bar.append(...tabs.map(tabOf));
  nav.append(bar);
}

function keep() {
  const tabs = nav ? [...nav.querySelectorAll('.app-nav__bar .app-nav__link')] : [];
  if (!tabs.length) return;
  try {
    sessionStorage.setItem(`app:bar`,JSON.stringify(tabs.map((tab) => ({
      href: tab.getAttribute('href') || '',
      icon: tab.querySelector('use').getAttribute('href'),
      label: tab.querySelector('.app-nav__label').textContent,
    }))));
  } catch {
    return;
  }
}

function seatBell() {
  const bell = document.querySelector('.app > .app-bell');
  const seat = document.querySelector('.topbar:not(.topbar--home) .topbar__row > :last-child');
  if (bell && seat && !seat.childNodes.length && matchMedia('(max-width: 959.98px)').matches) seat.append(bell);
}

if (nav) {
  paint();
  addEventListener('pagehide', keep);
  document.addEventListener('scx:ready', seatBell, { once: true });
} else forget();

const ROUND_MS = 24000;

function part(className, ...children) {
  const el = document.createElement('span');
  el.className = className;
  el.append(...children);
  return el;
}

function runBanner(banner, line) {
  const words = line.textContent;
  const once = part('demo-banner__once', words);
  const again = part('demo-banner__once', words);
  again.setAttribute('aria-hidden', 'true');
  const track = part('demo-banner__track', once, again);
  const room = part('demo-banner__room', track);
  track.style.animationDuration = `${ROUND_MS}ms`;
  track.style.animationDelay = `-${Date.now() % ROUND_MS}ms`;
  line.replaceChildren(room);
  const fit = () => {
    if (banner.hasAttribute('data-open')) return;
    banner.removeAttribute('data-run');
    banner.toggleAttribute('data-run', once.getBoundingClientRect().width > room.getBoundingClientRect().width + 1);
  };
  fit();
  addEventListener('resize', fit, { passive: true });
  if (document.fonts) document.fonts.ready.then(fit);
  banner.addEventListener('click', () => {
    banner.toggleAttribute('data-open');
    fit();
  });
}

const banner = document.querySelector('.demo-banner');
if (banner) runBanner(banner, banner.querySelector('.demo-banner__text'));
