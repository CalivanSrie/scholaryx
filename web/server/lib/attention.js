'use strict';

const PER_SOURCE = 3;
const MAX_ITEMS = 5;
const CACHE_MS = 60 * 1000;
const LOG_MS = 60 * 1000;
const MAX_CACHED = 20000;
const KIND = /^[a-z][a-z0-9_]{2,39}$/;
const ID = /^[A-Za-z0-9._:-]{1,80}$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\\\s]/;

function text(value) {
  if (typeof value !== 'string') return '';
  return value.normalize('NFC').replace(CONTROL, ' ').trim().slice(0, 200);
}

function sitePath(value) {
  if (typeof value !== 'string' || value.length > 300 || !value.startsWith('/') || value.startsWith('//')) return null;
  return UNSAFE.test(value) ? null : value;
}

function clean(item) {
  if (!item || typeof item !== 'object') return null;
  const kind = typeof item.kind === 'string' && KIND.test(item.kind) ? item.kind : null;
  const id = typeof item.id === 'string' && ID.test(item.id) ? item.id : null;
  const href = sitePath(item.href);
  const at = item.since instanceof Date ? item.since.getTime() : typeof item.since === 'string' ? Date.parse(item.since) : NaN;
  const title = item.title && typeof item.title === 'object' ? { en: text(item.title.en), th: text(item.title.th) } : null;
  if (!kind || !id || !href || !Number.isFinite(at) || !title || (!title.en && !title.th)) return null;
  return { kind, id, title: { en: title.en || title.th, th: title.th || title.en }, href, since: new Date(at).toISOString(), ...(item.required === false ? { required: false } : {}) };
}

const order = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
const newest = (a, b) => Date.parse(b.since) - Date.parse(a.since) || order(a.kind, b.kind) || order(a.id, b.id);

function createAttention({ log = console, now = () => Date.now() } = {}) {
  const cache = new Map();
  let failedAt = 0;

  const rightsOf = (user) => JSON.stringify([user.role || '', user.orgUnitId || '', user.active !== false, Array.isArray(user.roles) ? user.roles : []]);

  function remember(userId, rights, items) {
    if (cache.size >= MAX_CACHED) {
      const t = now();
      for (const [k, v] of cache) if (t - v.at >= CACHE_MS) cache.delete(k);
      if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value);
    }
    cache.set(userId, { at: now(), rights, items });
  }

  async function collect(sources, user) {
    const out = [];
    for (const fn of Array.isArray(sources) ? sources : []) {
      if (typeof fn !== 'function') continue;
      try {
        const got = await fn(user);
        const items = (Array.isArray(got) ? got : []).map(clean).filter(Boolean).sort(newest).slice(0, PER_SOURCE);
        out.push(...items);
      } catch (err) {
        const t = now();
        if (t - failedAt >= LOG_MS) {
          failedAt = t;
          log.error('[attention] a source failed:', err && err.message);
        }
      }
    }
    const seen = new Set();
    return out
      .filter((i) => {
        const key = `${i.kind}|${i.id}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort(newest)
      .slice(0, MAX_ITEMS);
  }

  async function list(sources, user) {
    if (!user || typeof user.id !== 'string') return [];
    const hit = cache.get(user.id);
    const rights = rightsOf(user);
    if (hit && hit.rights === rights && now() - hit.at < CACHE_MS) return hit.items;
    const items = await collect(sources, user);
    remember(user.id, rights, items);
    return items;
  }

  async function session(sources, user) {
    if (!Array.isArray(sources) || !sources.length) return {};
    const items = await list(sources, user);
    return items.length ? { attention: items.map((i) => ({ ...i, title: { ...i.title } })) } : {};
  }

  const forget = (userId) => {
    if (typeof userId === 'string') cache.delete(userId);
  };

  return { list, session, forget, clean };
}

const byCtx = new WeakMap();

function forCtx(ctx) {
  if (!byCtx.has(ctx)) {
    const made = createAttention();
    byCtx.set(ctx, {
      session: (user) => made.session(ctx.attentionSources, user),
      list: (user) => made.list(ctx.attentionSources, user),
      forget: made.forget,
    });
  }
  return byCtx.get(ctx);
}

module.exports = { createAttention, forCtx, clean, PER_SOURCE, MAX_ITEMS, CACHE_MS };
