'use strict';

const AR = require('../academics/rules');
const BR = require('../bookings/rules');
const { createBase } = require('../exams/common');
const { SOURCES, SOURCE_KEYS, DEFAULTS, readSettings } = require('./settings');
const { createRights } = require('./rights');
const { createSources } = require('./sources');

const DB_METHODS = ['getCalendarFeed', 'findCalendarFeedByHash', 'listCalendarFeeds', 'countCalendarFeeds', 'saveCalendarFeed', 'touchCalendarFeed', 'revokeCalendarFeeds', 'findUserById'];
const supported = (db) => Boolean(db) && DB_METHODS.every((m) => typeof db[m] === 'function');
const byDb = new WeakMap();

function createCalendar({ db, settings, access, features = null, log = console }) {
  const svc = createBase({ db, settings, access, features, log, feature: 'calendarFeeds', tag: 'calendar' });
  const baseOn = svc.on;
  svc.db = db;
  svc.settings = settings;
  svc.access = access;
  svc.log = log;
  svc.supported = () => supported(db);
  svc.on = () => supported(db) && baseOn();
  svc.featureOn = (key) => !features || typeof features.on !== 'function' || features.on(key);
  svc.clock = () => Date.now();
  svc.nowIso = () => new Date(svc.clock()).toISOString();
  svc.timezone = () => AR.settingsOf(settings).timezone || 'Asia/Bangkok';
  svc.today = () => BR.dayOf(svc.clock(), svc.timezone());
  svc.rights = createRights({ access });
  svc.config = () => svc.settingsOf('calendarFeeds', DEFAULTS, readSettings);
  svc.readSettings = (given) => {
    try {
      return readSettings(given);
    } catch (err) {
      if (err.fields) throw svc.invalid(err.fields);
      throw err;
    }
  };
  svc.sourcesOn = () => {
    const cfg = svc.config();
    return SOURCES.filter((s) => cfg.sources[s.key] === true && svc.featureOn(s.feature)).map((s) => s.key);
  };
  svc.SOURCE_KEYS = SOURCE_KEYS;
  svc.sources = createSources(svc);

  require('./feeds')(svc);
  require('./notices')(svc);

  svc.session = async (user) => {
    const use = svc.rights.active(user) && svc.sourcesOn().length > 0;
    return { use, feeds: use ? await db.countCalendarFeeds({ userId: user.id, status: 'active' }) : 0 };
  };

  return svc;
}

function forCtx(ctx) {
  if (!byDb.has(ctx)) byDb.set(ctx, new WeakMap());
  const made = byDb.get(ctx);
  if (!made.has(ctx.db)) made.set(ctx.db, createCalendar({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features }));
  return made.get(ctx.db);
}

module.exports = { createCalendar, forCtx, supported, DB_METHODS };
