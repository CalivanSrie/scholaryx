'use strict';

const crypto = require('node:crypto');
const AR = require('../academics/rules');
const languages = require('../languages');
const vault = require('../vault');
const money = require('../money');
const { createBase, addDays } = require('../exams/common');
const { createLive } = require('../exams/live');
const L = require('./ledger');
const S = require('./settings');
const { createRights } = require('./rights');
const { createSlipArea } = require('./files');

const TYPES = { payment: 'fees.payment', batch: 'fees.batch', reversal: 'fees.reversal', installment: 'fees.installment' };
const DB_METHODS = ['getFeeItem', 'listFeeItems', 'saveFeeItem', 'getFeeRule', 'listFeeRules', 'saveFeeRule', 'termCredits', 'studentsForBilling', 'issueFeeInvoice', 'cancelFeeInvoice',
  'getFeeInvoice', 'listFeeInvoices', 'countFeeInvoices', 'feeBalances', 'feeOverdue', 'listFeeEntries', 'feeChain', 'recordFeePayment', 'confirmFeePayment', 'rejectFeePayment',
  'reverseFeePayment', 'reissueFeeReceipt', 'setFeeReceiptDocument', 'getFeePayment', 'listFeePayments', 'getFeeReceipt', 'listFeeReceipts', 'addFeeBatch', 'decideFeeBatch',
  'applyFeeCredit', 'withdrawFeeCredit', 'getFeeCreditByKey', 'listFeeCredits', 'getFeePlan', 'listFeePlans', 'saveFeePlan', 'getFeeRun', 'listFeeRuns', 'saveFeeRun', 'addFeeRunDiffs',
  'listFeeRunDiffs', 'feeCounts', 'feeStudents', 'countFeeStudents', 'listTerms', 'findUserById'];
const supported = (db) => DB_METHODS.every((m) => typeof db[m] === 'function');
const IDEM = /^[A-Za-z0-9_-]{16,64}$/;
const IDS = {
  invoice: /^inv_[0-9a-f-]{36}$/, payment: /^pay_[0-9a-f-]{36}$/, receipt: /^rcp_[0-9a-f]{32}$/, plan: /^fp_[0-9a-f-]{36}$/, item: /^fi_[0-9a-f-]{36}$/, rule: /^fr_[0-9a-f-]{36}$/,
  run: /^frn_[0-9a-f-]{36}$/, batch: /^fib_[0-9a-f-]{36}$/, user: /^[A-Za-z0-9_-]{1,80}$/,
};
const OWN_CACHE_MS = 5 * 60 * 1000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const validDate = (d) => typeof d === 'string' && DATE.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
const uuidFrom = (hex) => `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;

function createFees({ db, settings, access, features = null, engine = () => null, docgen = () => null, uploads = null, log = console }) {
  const svc = createBase({ db, settings, access, features, engine, log, feature: 'fees', tag: 'fees' });
  const baseOn = svc.on;
  svc.db = db;
  svc.access = access;
  svc.log = log;
  svc.TYPES = TYPES;
  svc.IDS = IDS;
  svc.on = () => supported(db) && baseOn();
  svc.featureOn = (key) => !features || typeof features.on !== 'function' || features.on(key);
  svc.clock = () => Date.now();
  svc.nowIso = () => new Date(svc.clock()).toISOString();
  svc.timezone = () => AR.settingsOf(settings).timezone;
  svc.today = () => require('../bookings/rules').dayOf(svc.clock(), svc.timezone());
  svc.addDays = addDays;
  svc.validDate = validDate;
  svc.rights = createRights({ access });
  svc.live = createLive({ db, access });
  svc.docgen = () => {
    const d = docgen();
    return d && typeof d.issue === 'function' ? d : null;
  };
  svc.uploads = uploads;
  svc.files = uploads && uploads.dir ? createSlipArea(uploads.dir) : null;
  svc.recordsKey = () => vault.hasKey('records');
  const baseText = svc.text;
  svc.text = (v, max) => baseText(typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ') : v, max);
  svc.langs = () => languages.enabled(settings);
  svc.publicOrigin = () => {
    const site = (settings && typeof settings.get === 'function' && (settings.get() || {}).site) || {};
    const url = typeof site.publicUrl === 'string' ? site.publicUrl.trim().replace(/\/+$/, '') : '';
    return /^https?:\/\/[^/\s?#]+$/.test(url) ? url : '';
  };
  svc.config = () => {
    const receiptLang = languages.defaultLang(settings);
    return svc.settingsOf('fees', { ...JSON.parse(JSON.stringify(S.DEFAULTS)), receiptLang }, (saved) => S.readSettings({ receiptLang, ...saved }, { langs: svc.langs() }));
  };
  svc.slipsOn = () => svc.config().slips && Boolean(svc.files) && svc.recordsKey();
  svc.numberOf = (kind) => L.numberSpec(kind === 'invoice' ? svc.config().invoiceNumber : svc.config().receiptNumber, svc.today());
  svc.idOf = (kind, v) => (typeof v === 'string' && IDS[kind].test(v) ? v : null);
  svc.versionOf = (body) => (body && Number.isInteger(body.version) ? body.version : -1);
  svc.plainBody = (body) => (body && typeof body === 'object' && !Array.isArray(body) ? body : {});
  svc.onlyKeys = (body, keys) => {
    const extra = Object.keys(body).filter((k) => !keys.includes(k));
    if (extra.length) throw svc.invalid(Object.fromEntries(extra.map((k) => [k, 'unknown'])));
  };
  svc.idem = (body) => {
    const key = body.idemKey;
    if (typeof key !== 'string' || !IDEM.test(key)) throw svc.invalid({ idemKey: 'invalid' });
    const { password, code, ...rest } = body;
    return { key, hash: L.stableHash(rest) };
  };
  svc.sameIdem = (row, hash) => {
    if (row && row.idemHash && row.idemHash !== hash) throw svc.fail(409, 'idempotency_mismatch');
  };
  svc.derivedId = (prefix, seed) => `${prefix}${uuidFrom(crypto.createHash('sha256').update(seed).digest('hex'))}`;
  svc.caseIdFor = (seed) => `wf_${crypto.createHash('sha256').update(seed).digest('base64url').slice(0, 24)}`;
  svc.newCaseId = () => `wf_${crypto.randomBytes(12).toString('base64url')}`;
  svc.amountOf = (v) => (money.isAmount(v) && v > 0 ? v : null);
  svc.studentOf = async (id) => {
    if (typeof id !== 'string' || !IDS.user.test(id)) return null;
    const u = await db.findUserById(id);
    return u && svc.rights.isStudent(u) ? u : null;
  };
  svc.notOwn = (user, student) => {
    if (user && student && user.id === student.id) throw svc.fail(403, 'own_request');
  };
  svc.mapConflict = (err, map) => {
    if (!svc.conflict(err)) return err;
    const code = map[err.field] || map['*'];
    return code ? svc.fail(409, code) : err;
  };
  svc.tree = () => access.tree();
  svc.subtree = (unitId) => {
    const tree = access.tree();
    return tree.byId.has(unitId) ? [...tree.descendants(unitId)] : [];
  };
  svc.commonUnit = (unitIds) => {
    const tree = access.tree();
    const chains = unitIds.filter((u) => u && tree.byId.has(u)).map((u) => tree.ancestors(u));
    if (!chains.length) return tree.rootId;
    let common = chains[0];
    for (const c of chains.slice(1)) common = common.filter((id) => c.includes(id));
    return common.length ? common[common.length - 1] : tree.rootId;
  };
  svc.termsMap = async () => new Map((await db.listTerms()).map((t) => [t.id, t]));
  svc.deciderOf = (c) => {
    const h = [...(c.history || [])].reverse().find((x) => x && x.by && ['approve', 'reject', 'cancelled'].includes(x.action));
    return h ? h.by : '';
  };
  svc.startCase = async ({ id, type, subjectUserId, createdBy, unitId, title, payload, save = null }) => {
    const e = svc.requireEngine();
    return e.start({ id, type, subjectUserId, createdBy, unitId, title, payload, context: {}, save });
  };
  svc.withdrawCase = async (caseId, byId, changed) => {
    const e = svc.flow();
    const c = e && caseId && typeof db.getCase === 'function' ? await db.getCase(caseId) : null;
    if (!c || c.status === 'cancelled') return;
    try {
      await e.cancel(caseId, byId, { authorised: true });
    } catch (err) {
      if (err && err.status === 409) throw svc.fail(409, changed);
      throw err;
    }
  };
  svc.cancelCase = async (caseId, byId) => {
    const e = svc.flow();
    if (!e || !caseId || typeof db.getCase !== 'function') return;
    try {
      const c = await db.getCase(caseId);
      if (c && c.status === 'pending') await e.cancel(caseId, byId, { authorised: true });
    } catch (err) {
      log.warn(`[fees] could not cancel the approval case ${caseId}: ${err.message}`);
    }
  };

  svc.saveConfig = async (user, given) => {
    const cur = svc.config();
    const asked = svc.plainBody(given);
    if (asked.currency !== undefined && asked.currency !== cur.currency && (await db.countFeeInvoices({})) > 0) throw svc.fail(409, 'currency_locked');
    const merged = { ...cur };
    for (const [k, v] of Object.entries(svc.plainBody(given))) merged[k] = v && typeof v === 'object' && !Array.isArray(v) && cur[k] && typeof cur[k] === 'object' && !Array.isArray(cur[k]) ? { ...cur[k], ...v } : v;
    let next;
    try {
      next = S.readSettings(merged, { langs: svc.langs() });
    } catch (err) {
      if (err.fields) throw svc.invalid(err.fields);
      throw err;
    }
    if (next.currency !== cur.currency && (await db.countFeeInvoices({})) > 0) throw svc.fail(409, 'currency_locked');
    if (next.graduationItemId) {
      const item = await db.getFeeItem(next.graduationItemId);
      if (!item || !item.active || item.kind !== 'graduation') throw svc.invalid({ graduationItemId: 'invalid' });
    }
    svc.saveSettings('fees', next);
    svc.audit({ action: 'fees_settings_changed', name: Object.keys(svc.plainBody(given)).sort().join(' ') }, user);
    return next;
  };

  require('./rules')(svc);
  require('./billing')(svc);
  require('./payments')(svc);
  require('./corrections')(svc);
  require('./views')(svc);
  require('./notices')(svc);

  const ownCache = new Map();
  svc.ownsAny = async (user) => {
    if (!svc.rights.active(user) || !svc.rights.isStudent(user)) return { own: false, graduation: false };
    const hit = ownCache.get(user.id);
    if (hit && hit.until > Date.now()) return hit.value;
    const [n, credits, grad] = await Promise.all([db.countFeeInvoices({ studentId: user.id, status: 'issued' }), db.listFeeCredits({ studentId: user.id, limit: 1 }),
      db.countFeeInvoices({ studentId: user.id, kind: 'graduation', status: 'issued' })]);
    const value = { own: n > 0 || credits.length > 0, graduation: grad > 0 };
    if (ownCache.size > 5000) ownCache.clear();
    ownCache.set(user.id, { value, until: Date.now() + OWN_CACHE_MS });
    return value;
  };
  svc.forgetOwn = (id) => (id ? ownCache.delete(id) : ownCache.clear());

  svc.session = async (user) => {
    const mine = await svc.ownsAny(user);
    const r = svc.rights;
    return {
      own: mine.own, graduation: mine.graduation, office: r.anyRight(user), collect: r.holds(user, 'fees.collect'), confirm: r.holds(user, 'fees.confirm'),
      manage: r.holds(user, 'fees.manage'), root: r.managesRoot(user),
    };
  };

  return svc;
}

function forCtx(ctx) {
  return require('../approvals').attach(ctx).fees;
}

require('./hooks');

module.exports = { createFees, forCtx, supported, TYPES, IDS, DB_METHODS };
