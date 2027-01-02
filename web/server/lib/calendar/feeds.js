'use strict';

const crypto = require('node:crypto');
const languages = require('../languages');
const { renderCalendar } = require('./ics');
const { isStrict } = require('../strict-mode');

const FEED_ID = /^cf_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FEED_PATH = /^([A-Za-z0-9_-]{43})\.ics$/;
const NAME_MAX = 60;
const DAY = 864e5;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

const hashOf = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const sameHash = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

module.exports = function feeds(svc) {
  const { db } = svc;
  const queues = new Map();

  svc.FEED_ID = FEED_ID;
  svc.FEED_PATH = FEED_PATH;
  svc.hashOf = hashOf;

  svc.serial = (key, fn) => {
    const before = queues.get(key) || Promise.resolve();
    const run = before.then(fn, fn);
    const tail = run.then(() => {}, () => {});
    queues.set(key, tail);
    tail.then(() => {
      if (queues.get(key) === tail) queues.delete(key);
    });
    return run;
  };

  const itemOf = (f) => ({
    id: f.id, name: f.name, sources: f.sources, lang: f.lang, tokenHint: f.tokenHint, createdAt: f.createdAt, lastFetchedAt: f.lastFetchedAt || null, version: f.version,
  });
  svc.itemOf = itemOf;

  const requireActive = (user) => {
    if (!svc.rights.active(user)) throw svc.fail(404, 'not_found');
  };
  const plain = (body, allowed) => {
    const given = isPlain(body) ? body : {};
    const fields = {};
    for (const k of Object.keys(given)) if (!allowed.includes(k)) fields[k] = 'unknown_field';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return given;
  };
  const langs = () => languages.enabled(svc.settings);

  svc.list = async (user) => {
    requireActive(user);
    const items = await db.listCalendarFeeds({ userId: user.id, status: 'active', limit: 10, offset: 0 });
    return { items: items.map(itemOf), links: !isStrict(), sources: svc.sourcesOn(), max: svc.config().maxFeeds, languages: langs() };
  };

  function readFeed(body) {
    const given = plain(body, ['name', 'sources', 'lang']);
    const fields = {};
    const name = svc.text(typeof given.name === 'string' ? given.name.replace(CONTROL, ' ') : '', NAME_MAX + 1);
    if (!name || Array.from(name).length > NAME_MAX) fields.name = 'invalid';
    const on = svc.sourcesOn();
    const list = Array.isArray(given.sources) ? given.sources : null;
    const sources = list && list.every((k) => typeof k === 'string') ? svc.SOURCE_KEYS.filter((k) => list.includes(k)) : [];
    if (!list || !list.length || list.length > svc.SOURCE_KEYS.length || new Set(list).size !== list.length || sources.length !== list.length || !sources.every((k) => on.includes(k))) fields.sources = 'invalid';
    const enabled = langs();
    const lang = given.lang === undefined || given.lang === '' ? languages.defaultLang(svc.settings) : given.lang;
    if (typeof lang !== 'string' || !enabled.includes(lang)) fields.lang = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return { name, sources, lang };
  }

  const newToken = () => {
    const token = crypto.randomBytes(32).toString('base64url');
    return { token, tokenHash: hashOf(token), tokenHint: token.slice(-4) };
  };
  const linkOf = (origin, token) => `${origin || ''}/api/calendar/feed/${token}.ics`;

  async function insert(user, spec) {
    for (let tries = 0; tries < 3; tries += 1) {
      const t = newToken();
      const feed = {
        id: `cf_${crypto.randomUUID()}`, userId: user.id, name: spec.name, sources: spec.sources, lang: spec.lang, tokenHash: t.tokenHash, tokenHint: t.tokenHint,
        status: 'active', revokedReason: null, createdAt: svc.nowIso(), lastFetchedAt: null, fetches: 0, revokedAt: null,
      };
      try {
        return { saved: await db.saveCalendarFeed(feed, { expectedVersion: 0 }), token: t.token };
      } catch (err) {
        if (!(svc.conflict(err) && err.field === 'token')) throw err;
      }
    }
    throw svc.fail(503, 'calendar_unavailable');
  }

  async function ownActive(user, id) {
    if (typeof id !== 'string' || !FEED_ID.test(id)) throw svc.fail(404, 'not_found');
    const f = await db.getCalendarFeed(id);
    if (!f || f.userId !== user.id || f.status !== 'active') throw svc.fail(404, 'not_found');
    return f;
  }
  const versionOf = (body) => {
    const given = plain(body, ['version']);
    if (!Number.isInteger(given.version) || given.version < 1) throw svc.invalid({ version: 'invalid' });
    return given.version;
  };
  const revoked = (f, reason) => ({ ...f, status: 'revoked', revokedReason: reason, revokedAt: svc.nowIso() });

  const requireLinks = () => {
    if (isStrict()) throw svc.fail(404, 'not_found');
  };

  svc.create = async (user, body, { origin = '' } = {}) => {
    requireActive(user);
    requireLinks();
    const spec = readFeed(body);
    return svc.serial(`u|${user.id}`, async () => {
      const count = await db.countCalendarFeeds({ userId: user.id, status: 'active' });
      if (count >= svc.config().maxFeeds) throw svc.fail(409, 'too_many_feeds');
      const { saved, token } = await insert(user, spec);
      svc.audit({ action: 'calendar_feed_created', name: saved.id }, user);
      return { feed: itemOf(saved), url: linkOf(origin, token) };
    });
  };

  svc.rotate = async (user, id, body, { origin = '' } = {}) => {
    requireActive(user);
    requireLinks();
    const version = versionOf(body);
    return svc.serial(`u|${user.id}`, async () => {
      const cur = await ownActive(user, id);
      if (cur.version !== version) throw svc.fail(409, 'feed_changed');
      const sources = cur.sources.filter((k) => svc.sourcesOn().includes(k));
      if (!sources.length) throw svc.invalid({ sources: 'invalid' });
      try {
        await db.saveCalendarFeed(revoked(cur, 'rotated'), { expectedVersion: version });
      } catch (err) {
        if (svc.conflict(err)) throw svc.fail(409, 'feed_changed');
        throw err;
      }
      const { saved, token } = await insert(user, { name: cur.name, sources, lang: langs().includes(cur.lang) ? cur.lang : languages.defaultLang(svc.settings) });
      svc.audit({ action: 'calendar_feed_rotated', name: `${cur.id} → ${saved.id}` }, user);
      return { feed: itemOf(saved), url: linkOf(origin, token) };
    });
  };

  svc.revoke = async (user, id, body) => {
    requireActive(user);
    const version = versionOf(body);
    return svc.serial(`u|${user.id}`, async () => {
      const cur = await ownActive(user, id);
      if (cur.version !== version) throw svc.fail(409, 'feed_changed');
      let saved;
      try {
        saved = await db.saveCalendarFeed(revoked(cur, 'owner'), { expectedVersion: version });
      } catch (err) {
        if (svc.conflict(err)) throw svc.fail(409, 'feed_changed');
        throw err;
      }
      svc.audit({ action: 'calendar_feed_revoked', name: saved.id }, user);
      return { feed: { ...itemOf(saved), status: saved.status } };
    });
  };

  svc.revokeAll = async (user) => {
    if (!svc.rights.admin(user)) throw svc.fail(403, 'forbidden');
    const count = await db.revokeCalendarFeeds({ all: true, reason: 'admin', at: svc.nowIso() });
    svc.audit({ action: 'calendar_feeds_revoked_all', name: String(count), count }, user);
    return { revoked: count };
  };

  svc.accountEnded = async (userId) => {
    if (!svc.supported() || typeof userId !== 'string' || !userId) return 0;
    return db.revokeCalendarFeeds({ userId, reason: 'account', at: svc.nowIso() });
  };

  svc.file = async (user, { sources = '', lang = '' } = {}, { origin = '', host = '' } = {}) => {
    requireActive(user);
    const asked = String(sources).split(',').filter(Boolean);
    if (asked.some((k) => !svc.SOURCE_KEYS.includes(k))) throw svc.invalid({ sources: 'invalid' });
    if (lang && !langs().includes(lang)) throw svc.invalid({ lang: 'invalid' });
    const keys = svc.sourcesOn().filter((k) => !asked.length || asked.includes(k));
    const events = keys.length ? (await svc.sources.eventsFor(user, keys, lang || languages.defaultLang(svc.settings))).filter((e) => !e.cancelled) : [];
    if (!events.length) throw svc.fail(409, 'calendar_empty');
    return { body: renderCalendar({ name: 'Scholaryx', events, now: svc.clock(), host, origin }), events: events.length };
  };

  svc.fetch = async (path, { origin = '', host = '' } = {}) => {
    requireLinks();
    const m = typeof path === 'string' ? FEED_PATH.exec(path) : null;
    if (!m) throw svc.fail(404, 'not_found');
    const hash = hashOf(m[1]);
    const feed = await db.findCalendarFeedByHash(hash);
    if (!feed || !sameHash(feed.tokenHash, hash) || feed.status !== 'active') throw svc.fail(404, 'not_found');
    const owner = await db.findUserById(feed.userId);
    if (!owner || !svc.rights.active(owner)) throw svc.fail(404, 'not_found');
    const now = svc.clock();
    const last = Date.parse(feed.lastFetchedAt || feed.createdAt);
    if (Number.isFinite(last) && now - last > svc.config().idleDays * DAY) {
      try {
        await db.saveCalendarFeed(revoked(feed, 'idle'), { expectedVersion: feed.version });
      } catch (err) {
        if (!svc.conflict(err)) throw err;
      }
      throw svc.fail(404, 'not_found');
    }
    await db.touchCalendarFeed({ id: feed.id, at: new Date(now).toISOString() });
    const on = svc.sourcesOn();
    const keys = feed.sources.filter((k) => on.includes(k));
    const events = keys.length ? await svc.sources.eventsFor(owner, keys, feed.lang) : [];
    return { body: renderCalendar({ name: feed.name, events, now, host, origin }), events: events.length };
  };
};
