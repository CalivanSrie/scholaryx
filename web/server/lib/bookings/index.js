'use strict';

const AR = require('../academics/rules');
const { createBase } = require('../exams/common');
const { DEFAULTS, readSettings } = require('./settings');
const R = require('./rules');
const { createRights } = require('./rights');

const DB_METHODS = ['getBookingResource', 'listBookingResources', 'countBookingResources', 'saveBookingResource', 'createBooking', 'setBookingStatus', 'getBooking', 'listBookings',
  'countBookings', 'busySlots', 'dueBookings', 'roomMeetings', 'listTerms', 'listUsers', 'findUserById'];
const supported = (db) => DB_METHODS.every((m) => typeof db[m] === 'function');
const BOOK_CACHE_MS = 5 * 60 * 1000;

function createBookings({ db, settings, access, features = null, engine = () => null, log = console }) {
  const svc = createBase({ db, settings, access, features, engine, log, feature: 'bookings', tag: 'bookings' });
  const baseOn = svc.on;
  svc.db = db;
  svc.access = access;
  svc.log = log;
  svc.featureOn = (key) => !features || typeof features.on !== 'function' || features.on(key);
  svc.on = () => supported(db) && baseOn();
  svc.clock = () => Date.now();
  svc.nowIso = () => new Date(svc.clock()).toISOString();
  svc.timezone = () => AR.settingsOf(settings).timezone;
  svc.today = () => R.dayOf(svc.clock(), svc.timezone());
  svc.rights = createRights({ access });
  const baseText = svc.text;
  const baseLong = svc.longText;
  svc.text = (v, max) => baseText(typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ') : v, max);
  svc.longText = (v, max) => baseLong(typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '') : v, max);
  svc.config = () => svc.settingsOf('bookings', DEFAULTS, readSettings);
  svc.readSettings = (given) => {
    try {
      return readSettings(given);
    } catch (err) {
      if (err.fields) throw svc.invalid(err.fields);
      throw err;
    }
  };

  require('./clash')(svc);
  require('./resources')(svc);
  require('./bookings')(svc);
  require('./notices')(svc);

  const bookCache = new Map();
  svc.canBook = async (user) => {
    if (!svc.rights.active(user)) return false;
    const hit = bookCache.get(user.id);
    if (hit && hit.until > Date.now()) return hit.value;
    const value = (await db.countBookingResources({ bookable: svc.rights.bookable(user) })) > 0;
    if (bookCache.size > 5000) bookCache.clear();
    bookCache.set(user.id, { value, until: Date.now() + BOOK_CACHE_MS });
    return value;
  };
  svc.forgetBookable = () => bookCache.clear();

  svc.session = async (user) => ({ book: await svc.canBook(user), managing: svc.rights.managesAny(user), root: svc.rights.managesRoot(user) });

  return svc;
}

function forCtx(ctx) {
  return require('../approvals').attach(ctx).bookings;
}

module.exports = { createBookings, forCtx, supported, DB_METHODS, TYPE: require('./bookings').TYPE };
