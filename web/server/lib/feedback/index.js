'use strict';

const crypto = require('node:crypto');
const AR = require('../academics/rules');
const { createBase } = require('../exams/common');
const { DEFAULTS, SETUP_KEY, readSettings } = require('./settings');
const R = require('./rules');
const { createRights } = require('./rights');

const DB_METHODS = ['addFeedback', 'getFeedback', 'findFeedbackByFollow', 'listFeedback', 'countFeedback', 'saveFeedback', 'feedbackCounts'];
const supported = (db) => DB_METHODS.every((m) => typeof db[m] === 'function');
const SEND_FIELDS = ['topic', 'unitId', 'subject', 'text', 'anonymous'];
const FOLLOW_TRIES = 3;

function createFeedback({ db, settings, access, features = null, log = console }) {
  const svc = createBase({ db, settings, access, features, log, feature: 'feedback', tag: 'feedback' });
  const baseOn = svc.on;
  svc.db = db;
  svc.access = access;
  svc.log = log;
  svc.on = () => supported(db) && baseOn();
  svc.clock = () => Date.now();
  svc.nowIso = () => new Date(svc.clock()).toISOString();
  svc.timezone = () => AR.settingsOf(settings).timezone;
  svc.today = () => R.dayOf(svc.clock(), svc.timezone());
  svc.rights = createRights({ access });
  svc.config = () => svc.settingsOf('feedback', DEFAULTS, readSettings);
  svc.readSettings = (given) => {
    try {
      return readSettings(given, svc.config());
    } catch (err) {
      if (err.fields) throw svc.invalid(err.fields);
      throw err;
    }
  };
  svc.seed = () => {
    if (!settings || typeof settings.getOverrides !== 'function' || settings.getOverrides()[SETUP_KEY] === true) return false;
    const overrides = settings.getOverrides();
    settings.saveOverrides({ ...overrides, ...(overrides.feedback === undefined ? { feedback: readSettings({}) } : {}), [SETUP_KEY]: true });
    return true;
  };
  svc.itemOf = async (id) => (typeof id === 'string' && R.ITEM_ID.test(id) ? db.getFeedback(id) : null);
  svc.unitName = (unitId) => {
    const u = access.tree().byId.get(unitId);
    return u ? u.name : { en: unitId, th: unitId };
  };
  svc.topicName = (key) => {
    const t = svc.config().topics.find((x) => x.key === key);
    return t ? t.name : { en: key, th: key };
  };

  svc.allTopics = () => svc.config().topics.map((t) => ({ key: t.key, name: t.name, active: t.active !== false }));

  svc.options = async (user) => {
    if (!svc.rights.active(user)) throw svc.fail(404, 'not_found');
    const cfg = svc.config();
    const tree = access.tree();
    const units = tree.list.filter((u) => u.active !== false && (u.id === tree.rootId || u.kind === 'campus' || u.kind === 'faculty'))
      .sort((a, b) => (a.id === tree.rootId ? -1 : b.id === tree.rootId ? 1 : 0) || String((a.name && a.name.en) || '').localeCompare(String((b.name && b.name.en) || '')) || a.id.localeCompare(b.id))
      .map((u) => ({ id: u.id, name: u.name, kind: u.kind }));
    return { topics: cfg.topics.filter((t) => t.active).map((t) => ({ key: t.key, name: t.name })), units, allowAnonymous: cfg.allowAnonymous, rootId: tree.rootId };
  };

  svc.readSend = (body) => {
    const given = body && typeof body === 'object' && !Array.isArray(body) ? body : null;
    if (!given) throw svc.invalid({ body: 'invalid' });
    const fields = {};
    for (const k of Object.keys(given)) if (!SEND_FIELDS.includes(k)) fields[k] = 'unknown_field';
    const cfg = svc.config();
    const tree = access.tree();
    const topic = typeof given.topic === 'string' ? given.topic : '';
    if (!cfg.topics.some((t) => t.active && t.key === topic)) fields.topic = 'invalid';
    const unitId = given.unitId === undefined || given.unitId === '' ? tree.rootId : given.unitId;
    if (typeof unitId !== 'string' || !tree.byId.has(unitId) || tree.byId.get(unitId).active === false) fields.unitId = 'invalid';
    const subject = R.clean(given.subject);
    if (!subject) fields.subject = 'required';
    else if (R.length(subject) > R.SUBJECT_MAX) fields.subject = 'too_long';
    const text = R.clean(given.text, { multiline: true });
    if (!text) fields.text = 'required';
    else if (R.length(text) > R.TEXT_MAX) fields.text = 'too_long';
    if (given.anonymous !== undefined && typeof given.anonymous !== 'boolean') fields.anonymous = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    const anonymous = given.anonymous === true;
    if (anonymous && !cfg.allowAnonymous) throw svc.fail(400, 'anonymous_off');
    return { topic, unitId, subject, text, anonymous };
  };

  svc.send = async (user, body) => {
    if (!svc.rights.active(user)) throw svc.fail(404, 'not_found');
    const input = svc.readSend(body);
    const base = {
      unitId: input.unitId, topic: input.topic, subject: input.subject, text: input.text, anonymous: input.anonymous, senderId: input.anonymous ? null : user.id, followHash: null,
      createdOn: svc.today(), status: 'new', closedReason: null, replies: [], updatedAt: null, closedOn: null,
    };
    if (!input.anonymous) {
      const item = await db.addFeedback({ id: `fb_${crypto.randomUUID()}`, ...base });
      return { id: item.id };
    }
    for (let i = 0; i < FOLLOW_TRIES; i += 1) {
      const { code, hash } = svc.newFollow();
      try {
        await db.addFeedback({ id: `fb_${crypto.randomUUID()}`, ...base, followHash: hash });
        return { followCode: code };
      } catch (err) {
        if (!(svc.conflict(err) && err.field === 'follow')) throw err;
      }
    }
    throw svc.fail(409, 'try_again');
  };

  svc.me = async (user, query) => {
    if (!svc.rights.active(user)) throw svc.fail(404, 'not_found');
    const { limit, offset } = svc.pageOf(query);
    const filter = { senderId: user.id };
    const list = await db.listFeedback({ ...filter, limit, offset });
    const items = list.map((f) => ({ id: f.id, topic: f.topic, subject: f.subject, createdOn: f.createdOn, status: f.status, replies: f.replies.map((r) => ({ text: r.text, on: r.on })) }));
    return { items, total: await db.countFeedback(filter), topics: svc.allTopics() };
  };

  require('./follow')(svc);
  require('./office')(svc);
  require('./notices')(svc);

  svc.session = async (user) => ({ send: svc.rights.active(user), office: svc.rights.managesAny(user), root: svc.rights.managesRoot(user) });

  return svc;
}

const made = new WeakMap();
function forCtx(ctx) {
  if (!made.has(ctx.db)) made.set(ctx.db, createFeedback({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features }));
  return made.get(ctx.db);
}

module.exports = { createFeedback, forCtx, supported, DB_METHODS };
