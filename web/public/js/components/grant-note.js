import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';

let names = null;

async function rightNames() {
  if (names) return names;
  try {
    const data = await api('/admin/permissions');
    names = new Map(data.permissions.map((p) => [p.key, pick(p.name)]));
  } catch {
    names = new Map();
  }
  return names;
}

const listOf = (map, keys) => keys.map((k) => map.get(k) || k).join(', ');

export function grantNote() {
  const el = h('div', { class: 'grant-note', role: 'status', 'aria-live': 'polite', hidden: true });
  let timer = null;
  let asked = 0;
  async function show(body) {
    const mine = ++asked;
    let res;
    try {
      res = await api('/admin/grants/preview', { method: 'POST', body });
    } catch {
      res = null;
    }
    if (mine !== asked) return;
    const map = await rightNames();
    el.replaceChildren();
    if (res && res.waits.length) {
      el.append(h('p', { class: 'grant-note__title' }, t('grant.willWait')), h('p', {}, t('grant.willWaitRights', { rights: listOf(map, res.waits) })), h('p', { class: 'grant-note__hint' }, t('grant.willWaitHint')));
    }
    if (res && res.first.length) el.append(h('p', {}, t('grant.firstHolder', { rights: listOf(map, res.first) })));
    el.hidden = !el.childElementCount;
  }
  return {
    el,
    update(body) {
      clearTimeout(timer);
      timer = setTimeout(() => show(body), 250);
    },
  };
}

export async function waitingList(list) {
  if (!Array.isArray(list) || !list.length) return null;
  const map = await rightNames();
  return h('div', { class: 'grant-note grant-note--waiting', role: 'note' },
    h('p', { class: 'grant-note__title' }, t('grant.waitingNow')),
    h('ul', { class: 'grant-note__list' }, list.map((w) => h('li', {},
      listOf(map, w.rights || []),
      w.reference ? h('a', { href: `/inbox?view=mine&open=${encodeURIComponent(w.caseId)}` }, ` ${w.reference}`) : null,
      w.status && w.status !== 'pending' ? h('span', { class: 'grant-note__hint' }, ` ${t('grant.notGiven')}`) : null))),
    h('p', { class: 'grant-note__hint' }, t('grant.askAgainHint')));
}

export function grantMessage(res, fallback) {
  const top = res && res.grant;
  const g = top && !top.waiting && top.members ? top.members : top;
  if (g && g.waiting) {
    const refs = g.waiting.cases.map((c) => c.reference).filter(Boolean).join(', ');
    const server = g.waiting.cases.filter((c) => c.server).map((c) => c.reference).filter(Boolean).join(', ');
    if (server) {
      const others = g.waiting.cases.filter((c) => !c.server && c.reference);
      const none = others.some((c) => !c.confirmers && !c.paused);
      const key = none ? 'grant.alsoNoConfirmer' : others.some((c) => !c.confirmers) ? 'grant.alsoPaused' : 'grant.alsoWaiting';
      const first = t('grant.savedFirst', { refs: server });
      const text = others.length ? `${first} ${t(key, { refs: others.map((c) => c.reference).join(', ') })}` : first;
      return { text, tone: none ? 'error' : 'info' };
    }
    if (g.waiting.noConfirmer) return { text: t('grant.savedNoConfirmer', { refs }), tone: 'error' };
    if (g.waiting.paused) return { text: t('grant.savedPaused', { refs }), tone: 'info' };
    return { text: t(g.unit ? 'grant.unitWaits' : g.advisors ? 'grant.advisorsWait' : 'grant.savedWaiting', { refs }), tone: 'info' };
  }
  return { text: fallback, tone: 'info' };
}
