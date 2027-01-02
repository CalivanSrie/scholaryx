import { h, icon } from './dom.js';
import { t } from './i18n.js';
import { wordmark, institutionName } from './brand.js';
import { api } from './api.js';
import { createBell } from '../components/notifications.js';
import { inApp, opensInApp, stopPhoneNotices } from './app-shell.js';
import { featureOn } from './features.js';
import { menuFor as menuOf } from './menus.js';
import { creditYears } from './credit.js';

const BAR_SLOTS = 4;
const TOP_MAX = 10;
const BAR_ORDER = {
  student: ['home', 'class-timetable', 'documents', 'status', 'grades', 'enrolled', 'inbox'],
  teacher: ['teacher-home', 'teaching', 'attendance', 'sign', 'inbox', 'grade-entry', 'documents'],
  staff: ['staff-requests', 'inbox', 'staff-news', 'staff-forms', 'status', 'documents'],
  admin: ['admin-home', 'admin-users', 'inbox', 'staff-requests', 'dashboard', 'documents'],
};
const LEGAL = [['privacy', '/privacy-notice', 'privacy.public.link'], ['terms', '/terms', 'legal.terms.link'], ['cookies', '/cookies', 'legal.cookies.link']];

const menuFor = (me, extra) => menuOf(me, { featureOn, inApp, opensInApp, extra });

function barPick(items, kind) {
  const links = items.filter((x) => x.href && !x.action);
  const byId = new Map(links.map((x) => [x.id, x]));
  const picked = (BAR_ORDER[kind] || BAR_ORDER.student).map((id) => byId.get(id)).filter(Boolean);
  for (const x of links) if (picked.length < 3 && !picked.includes(x)) picked.push(x);
  return picked.slice(0, BAR_SLOTS);
}

const credit = (cls) => h('p', { class: cls }, `© ${creditYears()} Scholaryx · Powered by `, h('strong', {}, 'ArkadianHaus'));

const countBadge = (item) => (item.count
  ? h('span', { class: 'badge app-nav__count', 'aria-label': t('inbox.navCount', { count: item.count }) }, item.count > 99 ? '99+' : String(item.count))
  : null);

async function signOut(button) {
  button.setAttribute('aria-busy', 'true');
  await stopPhoneNotices();
  await api('/auth/logout', { method: 'POST', body: {}, redirectOn401: false }).catch(() => {});
  import('./session-end.js').then((m) => m.signedOut()).catch(() => location.replace('/login'));
}

const hereNow = () => `${location.pathname}${location.hash === '#' ? '' : location.hash}`;

function areaSections() {
  const list = document.querySelector('.topbar [data-sections]');
  if (!list) return null;
  const title = document.querySelector('.topbar__title');
  const icons = new Map(String(list.dataset.sections || '').split(/\s+/).filter(Boolean).map((pair) => pair.split(':')));
  const items = [...list.querySelectorAll(':scope > a[href]')].filter((a) => !a.hidden).map((a) => {
    const url = new URL(a.getAttribute('href'), location.href);
    return { area: true, href: `${url.pathname}${url.hash}`, icon: icons.get(a.dataset.view) || 'grid', text: a.textContent.trim() };
  });
  return { id: 'area', heading: (title && title.textContent.trim()) || list.getAttribute('aria-label') || '', items };
}

function sheetSection(id, heading, ...body) {
  return h('section', { class: 'menu-sheet__group', 'aria-labelledby': `menu-sheet-${id}` },
    h('h3', { class: 'menu-sheet__heading', id: `menu-sheet-${id}` }, heading), ...body);
}

export function navLevels(groups) {
  const own = groups.filter((g) => g.items.length);
  const pinned = own.filter((g) => g.id === 'home').flatMap((g) => g.items.map((item) => ({ item, group: g })));
  const rest = own.filter((g) => g.id !== 'home');
  const entry = (g) => (g.items.length > 1 ? { group: g } : { item: g.items[0], group: g });
  const top = pinned.length + rest.length <= TOP_MAX ? [...pinned, ...rest.map(entry)] : own.map(entry);
  return { top, panels: top.filter((e) => !e.item).map((e) => e.group) };
}

function drillDown(levels, { prefix, cls, heading, link, holds, open = null, escape = true, onLevel = () => {} }) {
  const cats = new Map();
  const boxes = new Map();
  const category = (g) => {
    const count = g.items.reduce((n, x) => n + (Number(x.count) || 0), 0);
    const button = h('button', { type: 'button', class: `${cls}__link ${cls}__cat`, 'aria-expanded': 'false', 'aria-controls': `${prefix}-${g.id}`, 'data-holds-current': holds(g) ? 'true' : null },
      icon(g.icon || 'grid'), h('span', { class: `${cls}__name` }, t(g.label)), countBadge({ count }), icon('chevron-right', `${cls}__chev`));
    button.addEventListener('click', () => show(g.id, true));
    cats.set(g.id, button);
    return button;
  };
  const top = h('ul', { class: `${cls}__list ${cls}__cats` }, levels.top.map((e) => h('li', {}, e.item ? link(e.item) : category(e.group))));
  for (const g of levels.panels) {
    const back = h('button', { type: 'button', class: `${cls}__link ${cls}__back` }, icon('chevron-left'), h('span', {}, t('common.back')));
    back.addEventListener('click', () => show(null, true));
    const box = h('section', { class: `${cls}__group ${cls}__panel`, id: `${prefix}-${g.id}`, 'aria-labelledby': `${prefix}-${g.id}-title` },
      back,
      h(heading, { class: `${cls}__heading`, id: `${prefix}-${g.id}-title` }, t(g.label)),
      h('ul', { class: `${cls}__list` }, g.items.map((item) => h('li', {}, link(item)))));
    if (escape) {
      box.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        show(null, true);
      });
    }
    boxes.set(g.id, { box, back });
  }
  let now = null;
  function show(id, byUser) {
    const from = now;
    now = boxes.has(id) ? id : null;
    top.hidden = Boolean(now);
    for (const [key, { box }] of boxes) box.hidden = key !== now;
    for (const [key, button] of cats) button.setAttribute('aria-expanded', key === now ? 'true' : 'false');
    if (byUser) (now ? boxes.get(now).box : top).setAttribute('data-enter', now ? 'forward' : 'back');
    onLevel(now, byUser);
    if (!byUser) return;
    if (now) boxes.get(now).back.focus();
    else if (cats.has(from)) cats.get(from).focus();
  }
  show(open, false);
  return { top, panels: [...boxes.values()].map((b) => b.box), show, level: () => now };
}

function openSheet(area, groups, isCurrent, opener, me) {
  if (document.querySelector('dialog.sheet--menu[open]')) return;
  const close = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('common.close'));
  const exits = groups.flatMap((g) => g.items.filter((item) => item.action === 'signout'));
  const pages = groups.map((g) => ({ ...g, items: g.items.filter((item) => item.action !== 'signout') })).filter((g) => g.items.length);
  const langBox = h('div', { class: 'menu-sheet__langs' });
  const langSection = sheetSection('lang', t('lang.label'), langBox);
  const live = new Set(Array.isArray(me && me.legal) ? me.legal : []);
  const legal = LEGAL.filter(([kind]) => live.has(kind));
  let dialog = null;
  let main = null;
  const link = (item) => {
    const a = h('a', { class: 'menu-sheet__link', href: item.href, 'aria-current': isCurrent(item) ? 'page' : null }, icon(item.icon), h('span', {}, item.text || t(item.label)), countBadge(item));
    a.addEventListener('click', () => dialog.close());
    return a;
  };
  const menu = drillDown(navLevels(pages), {
    prefix: 'menu-sheet-cat', cls: 'menu-sheet', heading: 'h3', link, escape: false,
    holds: (g) => g.items.some(isCurrent),
    onLevel: (now) => { if (main) main.hidden = Boolean(now); },
  });
  main = h('div', { class: 'menu-sheet__main' },
    area && area.items.length ? sheetSection(area.id, area.heading, h('ul', { class: 'menu-sheet__list' }, area.items.map((item) => h('li', {}, link(item))))) : null,
    menu.top,
    langSection,
    legal.length ? sheetSection('legal', t('menu.group.legal'), h('ul', { class: 'menu-sheet__list' }, legal.map(([, href, key]) => h('li', {}, h('a', { class: 'menu-sheet__link', href }, icon('shield'), h('span', {}, t(key))))))) : null);
  dialog = h('dialog', { class: 'sheet sheet--menu', 'aria-labelledby': 'menu-sheet-title' },
    h('div', { class: 'sheet__body' },
      h('div', { class: 'menu-sheet__head' }, h('h2', { class: 'sheet__title', id: 'menu-sheet-title' }, t('menu.more')), close),
      main,
      menu.panels,
      exits.length ? h('ul', { class: 'menu-sheet__list menu-sheet__exit' }, exits.map((item) => {
        const out = h('button', { type: 'button', class: 'menu-sheet__link' }, icon(item.icon), h('span', {}, t(item.label)));
        out.addEventListener('click', () => signOut(out));
        return h('li', {}, out);
      })) : null,
      credit('menu-sheet__credit')));
  import('../components/lang-switch.js').then(({ renderLangSwitch }) => {
    const shown = renderLangSwitch(langBox, { short: false, onPick: (code) => api('/me/language', { method: 'POST', body: { lang: code } }) });
    if (!shown) langSection.remove();
  }, () => langSection.remove());
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !menu.level()) return;
    e.preventDefault();
    menu.show(null, true);
  });
  dialog.addEventListener('cancel', (e) => {
    if (!menu.level()) return;
    e.preventDefault();
    menu.show(null, true);
  });
  dialog.addEventListener('close', () => {
    opener.setAttribute('aria-expanded', 'false');
    dialog.remove();
    opener.focus();
  });
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  document.body.append(dialog);
  opener.setAttribute('aria-expanded', 'true');
  dialog.showModal();
  close.focus();
}

function showCurrent(list) {
  const item = list.querySelector('[aria-current="page"]');
  if (!item) return;
  const box = list.getBoundingClientRect();
  const at = item.getBoundingClientRect();
  if (at.top >= box.top && at.bottom <= box.bottom) return;
  const room = list.scrollHeight - list.clientHeight - list.scrollTop;
  const centre = at.top - box.top - (box.height - at.height) / 2;
  const fits = (y) => y >= -list.scrollTop && y <= room && at.top - box.top >= y && at.bottom - box.top - y <= box.height;
  const starts = [...list.querySelectorAll('h2, li')].map((row) => row.getBoundingClientRect().top - box.top).filter(fits);
  list.scrollTop += starts.length ? starts.reduce((a, b) => (Math.abs(b - centre) < Math.abs(a - centre) ? b : a)) : at.top - box.top;
}

/**
 * @param {string} currentPage  the page id given to boot()
 * @param {object} branding
 * @param {object|null} me       GET /api/me, or null before sign-in
 */
export function renderNav(currentPage, branding, me = null) {
  const nav = document.getElementById('app-nav');
  if (!nav) return;
  let extra = [];
  let chosen;
  const home = (me && me.home) || '/home';
  const ready = me && !(me.user && me.user.mustChangePassword) && !me.needsTwoFactorSetup;
  const bell = ready && featureOn('notifications') ? createBell() : null;
  const wide = matchMedia('(min-width: 960px)');
  const draw = () => {
    const hash = location.hash;
    const { kind, items, groups } = menuFor(me, extra);
    const current = (item) => Boolean(item.pages) && item.pages.includes(currentPage)
      && (item.hash === undefined || item.hash === hash || (item.hash === '' && !items.some((x) => x.hash && x.hash === hash && x.pages.includes(currentPage))));
    const link = (item) => h('a', { class: 'app-nav__link', href: item.href, 'aria-current': current(item) ? 'page' : null }, icon(item.icon), h('span', {}, t(item.label)), countBadge(item));
    const action = (item) => {
      const button = h('button', { type: 'button', class: 'app-nav__link' }, icon(item.icon), h('span', {}, t(item.label)));
      button.addEventListener('click', () => signOut(button));
      return button;
    };
    let body;
    if (wide.matches) {
      const levels = navLevels(groups);
      const holds = (g) => g.items.some(current);
      const here = levels.panels.find(holds);
      const open = chosen === undefined ? (here ? here.id : null) : chosen;
      const menu = drillDown(levels, {
        prefix: 'nav-panel', cls: 'app-nav', heading: 'h2', holds, open,
        link: (item) => (item.action === 'signout' ? action(item) : link(item)),
        onLevel: (now, byUser) => { if (byUser) chosen = now; },
      });
      body = h('div', { class: 'app-nav__groups' }, menu.top, menu.panels);
    } else {
      const bar = barPick(items, kind);
      const picked = new Set(bar);
      const onBar = (href) => bar.some((x) => x.href === href);
      const area = areaSections();
      const sectionHere = area && area.items.find((s) => s.href === hereNow());
      const sheetHolds = Boolean(sectionHere) && !onBar(sectionHere.href);
      const barCurrent = (item) => !sheetHolds && current(item);
      const holdsCurrent = sheetHolds || (!items.some((x) => picked.has(x) && current(x)) && items.some((x) => !picked.has(x) && current(x)));
      const waiting = items.filter((x) => !picked.has(x)).reduce((n, x) => n + (Number(x.count) || 0), 0);
      const tab = (item, label, attrs = {}) => h(item ? 'a' : 'button', { class: 'app-nav__link', ...attrs },
        h('span', { class: 'app-nav__pill' }, icon(item ? item.icon : 'menu')), h('span', { class: 'app-nav__label' }, label), countBadge(item || { count: waiting }));
      const opener = tab(null, t('menu.more'), { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'data-holds-current': holdsCurrent ? 'true' : null });
      opener.addEventListener('click', () => {
        const now = areaSections();
        const inArea = (href) => Boolean(now) && now.items.some((s) => s.href === href);
        const rest = groups.map((g) => ({ ...g, items: g.items.filter((x) => !picked.has(x) && !inArea(x.href)) }));
        const own = now ? { id: now.id, heading: now.heading, items: now.items.filter((s) => !onBar(s.href)) } : null;
        openSheet(own, rest, (item) => (item.area ? item.href === hereNow() : barCurrent(item)), opener, me);
      });
      body = h('ul', { class: 'app-nav__bar' },
        bar.map((item) => h('li', {}, tab(item, t(item.short || item.label), { href: item.href, 'aria-current': barCurrent(item) ? 'page' : null }))),
        h('li', {}, opener));
    }
    nav.replaceChildren(...[
      h('a', { class: 'app-nav__brand', href: home },
        h('img', { src: branding.logo, alt: '', width: 40, height: 40 }),
        h('span', { class: 'wordmark' }, wordmark(branding)),
      ),
      kind !== 'student' ? h('p', { class: 'app-nav__role' }, t(`nav.role.${kind}`)) : null,
      wide.matches ? bell : null,
      body,
      h('p', { class: 'app-nav__foot' }, institutionName(branding)),
      credit('app-nav__powered'),
    ].filter(Boolean));
    if (wide.matches) showCurrent(nav);
  };
  nav.setAttribute('aria-label', t('nav.main'));
  draw();
  if (ready) {
    api('/workflow/summary', { redirectOn401: false, background: true }).then((s) => {
      if (!s || (!s.waiting && !s.mineTotal && currentPage !== 'inbox')) return;
      extra = [{ id: 'inbox', href: s.waiting || !s.mineTotal ? '/inbox' : '/inbox?view=mine', icon: 'check-square', label: 'inbox.nav', group: 'requests', pages: ['inbox'], count: s.waiting }];
      draw();
    }, () => {});
  }
  window.addEventListener('hashchange', () => {
    chosen = undefined;
    draw();
  });
  const placeBell = () => {
    if (bell && !wide.matches) (document.querySelector('.app') || document.body).append(bell);
  };
  wide.addEventListener('change', () => {
    draw();
    placeBell();
  });
  placeBell();
}
