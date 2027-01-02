'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('../http');
const { REGISTRY, defineType } = require('./types');
const { cleanSteps, stagesOf } = require('./flows');
const { createResolver } = require('./resolve');
const appEvents = require('../events');
const languages = require('../languages');
const { settingsOf } = require('../academics/rules');

const ACTIONS = ['approve', 'reject', 'return'];
const CLOSED_BY = { reject: 'rejected', return: 'returned' };
const OPEN = ['pending', 'returned'];
const MAX_PAYLOAD = 32 * 1024;
const MAX_NOTE = 1000;
const MAX_BULK = 100;
const MAX_DELEGATION_DAYS = 180;
const MAX_DELEGATIONS = 10;
const MAX_PAGE = 50;
const RETRIES = 6;
const SCAN = 5000;
const CONTEXT_KEY = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const DELEGATES = ['sign.requests', 'staff.requests', 'workflow.manage'];
const CASE_ID = /^wf_[A-Za-z0-9_-]{8,40}$/;
const DONE = ['approved', 'rejected', 'returned', 'cancelled'];
const EFFECT_TRIES = 8;
const EFFECT_WAITS = new Set(['protected_hold']);
const CANCEL = 'cancel';
const SENT_BACK = 'return';
const HREF = /^\/(?!\/)[A-Za-z0-9\-._~/?=&%]{0,200}$/;
const DB_METHODS = ['createCase', 'getCase', 'updateCase', 'listCases', 'getWorkflowFlow', 'saveWorkflowFlow', 'listDelegations', 'createDelegation', 'deleteDelegation'];

function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])]));
  return v;
}

const versionOf = (payload) => crypto.createHash('sha256').update(JSON.stringify(canonical(payload === undefined ? null : payload))).digest('base64url');
const newReference = () => `WF-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
const REFERENCE_TRIES = 8;

async function createWithReference(db, c) {
  for (let tries = 1; ; tries += 1) {
    try {
      return await db.createCase(c);
    } catch (err) {
      if (err.code !== 'SCX_CONFLICT' || err.field !== 'reference' || tries >= REFERENCE_TRIES) throw err;
      c.reference = newReference();
    }
  }
}

const fail = (status, code) => new HttpError(status, code);
const clone = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
const isConflict = (err) => Boolean(err) && err.code === 'SCX_CONFLICT';
const idOf = (x) => (typeof x === 'string' ? x : x && typeof x.id === 'string' ? x.id : '');
const event = (at, action, extra = {}) => ({ at, action, ...extra });
const cleanText = (v, max) => (typeof v === 'string' ? Array.from(v.normalize('NFC').trim()).slice(0, max).join('') : '');

function invalid(field, code = 'required') {
  const err = new HttpError(400, 'invalid_fields');
  err.fields = { [field]: code };
  return err;
}

function checkPayload(payload) {
  let body;
  try {
    body = JSON.stringify(payload === undefined ? null : payload);
  } catch {
    throw invalid('payload', 'invalid');
  }
  if (Buffer.byteLength(body) > MAX_PAYLOAD) throw invalid('payload', 'too_large');
}

function cleanContext(context) {
  const out = {};
  if (!context || typeof context !== 'object' || Array.isArray(context)) return out;
  for (const [key, list] of Object.entries(context).slice(0, 20)) {
    if (!CONTEXT_KEY.test(key) || !Array.isArray(list)) continue;
    out[key] = [...new Set(list.filter((x) => typeof x === 'string' && x.length <= 80))].slice(0, 100);
  }
  return out;
}

const MAX_FACTS = 30;
const MAX_FACT_VALUES = 64;
const FACT_WORD = /^[a-z][A-Za-z0-9]{0,30}(\.[A-Za-z0-9_-]{1,40}){1,4}$/;
const FACT_DAY = /^\d{4}-\d{2}-\d{2}(T[0-9:.]+Z)?$/;

function factValue(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'object') return { text: cleanText(String(v), 2000) };
  const out = {};
  if (typeof v.word === 'string' && FACT_WORD.test(v.word)) out.word = v.word;
  if (v.text && typeof v.text === 'object') out.text = { en: cleanText(v.text.en, 2000), th: cleanText(v.text.th, 2000) };
  else if (v.text !== undefined && v.text !== null && v.text !== '') out.text = cleanText(String(v.text), 2000);
  if (typeof v.date === 'string' && FACT_DAY.test(v.date)) out.date = v.date;
  if (typeof v.to === 'string' && FACT_DAY.test(v.to)) out.to = v.to;
  if (Number.isSafeInteger(v.satang) && typeof v.currency === 'string') Object.assign(out, { satang: v.satang, currency: v.currency });
  if (typeof v.href === 'string' && HREF.test(v.href)) out.href = v.href;
  return Object.keys(out).length ? out : null;
}

function factRow(r) {
  if (!r || !r.label) return null;
  const values = (Array.isArray(r.values) ? r.values : [r.value]).map(factValue).filter(Boolean);
  if (!values.length) return null;
  return {
    label: { en: cleanText(r.label.en, 200), th: cleanText(r.label.th, 200) },
    values: values.slice(0, MAX_FACT_VALUES),
    ...(r.warn === true ? { warn: true } : {}),
  };
}

function createEngine({ db, access, settings = null, mail = null, now = Date.now, types = REGISTRY, features = () => null, log = console, opens = null }) {
  const resolver = createResolver({ db, access });
  const at = () => new Date(now()).toISOString();
  const ready = () => DB_METHODS.every((m) => typeof db[m] === 'function');
  const featureOn = (key) => {
    const f = typeof features === 'function' ? features() : features;
    return !f || typeof f.on !== 'function' || f.on(key) !== false;
  };
  const audit = (entry, by) => {
    if (settings && typeof settings.audit === 'function') settings.audit({ ...entry, ...(by ? { by: by.id, byName: by.name || '' } : {}) });
  };
  const send = (kind, ...args) => {
    if (!mail || typeof mail[kind] !== 'function') return;
    try {
      mail[kind](...args);
    } catch (err) {
      log.warn(`[workflow] could not send ${kind}: ${err.message}`);
    }
  };

  const registerType = (type, def) => defineType(types, type, def);
  const typeOf = (c) => {
    const def = c && types.get(c.type);
    return def && featureOn(def.feature) ? def : null;
  };
  const owns = (user, c) => user.id === c.subjectUserId || user.id === c.createdBy;
  const pickUnit = (id) => {
    const tree = access.tree();
    return typeof id === 'string' && tree.byId.has(id) ? id : tree.rootId;
  };

  const proofFixed = (def) => Boolean(def && def.forceProof);
  const withProof = (def, steps) => (proofFixed(def) ? steps.map((s) => ({ ...s, requireProof: true })) : steps);
  const needsProof = (def, step) => Boolean(step) && (step.requireProof === true || proofFixed(def));

  const sameSpec = (a, b) => JSON.stringify(canonical(a || null)) === JSON.stringify(canonical(b || null));
  const keepsGuard = (base, s) => !base || (sameSpec(base.approvers, s.approvers) && sameSpec(base.escalateTo, s.escalateTo)
    && ((s.mode || 'any') === (base.mode || 'any') || s.mode === 'all') &&(!base.requireProof || s.requireProof === true));
  const keepsRequired = (def, steps) => (def.requiredSteps || []).every((id) => steps.some((s) => s && s.id === id && !s.onlyIf
    && keepsGuard(def.defaultSteps.find((x) => x.id === id), s)));
  const customOf = (def, flow) => (flow && Array.isArray(flow.steps) && flow.steps.length && keepsRequired(def, withProof(def, flow.steps)) ? flow.steps : null);

  async function stepsFor(type) {
    const flow = await db.getWorkflowFlow(type);
    const def = types.get(type);
    return withProof(def, customOf(def, flow) || def.defaultSteps);
  }

  const freshStep = (s) => ({
    stepId: s.id, name: s.name, approvers: s.approvers, mode: s.mode, parallel: s.parallel, slaHours: s.slaHours, escalateTo: s.escalateTo,
    requireProof: s.requireProof, onlyIf: s.onlyIf || '', status: 'waiting', assignees: [], escalated: [], decisions: [], activatedAt: null, dueAt: null, doneAt: null,
    remindedAt: null, escalatedAt: null, stuck: false, stuckAt: null, stuckReason: null,
  });

  function decidedIds(c) {
    const out = new Set();
    for (const s of c.steps) {
      for (const d of s.decisions) {
        out.add(d.by);
        if (d.onBehalfOf) out.add(d.onBehalfOf);
      }
    }
    return out;
  }
  const excludedFor = (c) => new Set([c.subjectUserId, c.createdBy, ...decidedIds(c)]);
  const addParticipants = (c, ids) => ids.forEach((id) => { if (id && !c.participants.includes(id)) c.participants.push(id); });

  async function clearedFor(def, c, user, step = null) {
    if (!user || user.active === false) return false;
    if (!def || !def.eligible) return true;
    try {
      return (await def.eligible(clone(c), user, { db, step: step ? { stepId: step.stepId } : null })) === true;
    } catch (err) {
      log.warn(`[workflow] ${c.type} eligibility failed (${err.code || err.message})`);
      return false;
    }
  }

  function candidates(c, approvers, exclude, step = null) {
    const def = types.get(c.type);
    const keep = def && def.eligible ? async (id) => clearedFor(def, c, await db.findUserById(id), step) : null;
    return resolver.resolve(c, approvers, exclude, keep);
  }

  function lookup() {
    const seen = new Map();
    return (id) => {
      if (!seen.has(id)) seen.set(id, db.findUserById(id));
      return seen.get(id);
    };
  }

  const usable = (u) => Boolean(u) && u.active !== false && !(typeof access.isHeld === 'function' && access.isHeld(u, { personal: true }));
  const specsOf = (s) => [...(s.approvers || []), ...(s.escalatedAt && s.escalateTo ? [s.escalateTo] : [])];
  const NAMED = new Set(['advisor', 'context']);
  const TYPE_LIST = 'type';
  const UP = 'up';
  const BASE = 'base';
  const ANY = 'any';
  const scopeOf = (s, id) => (s.escalatedAt && s.escalateTo && s.escalated.includes(id) ? UP : s.assignees.includes(id) ? BASE : ANY);
  const inScope = (s, k, scope) => scope === ANY || (scope === UP) === (k === (s.approvers || []).length);
  const memoOf = (find = lookup()) => ({ find, live: new Map(), own: new Map() });

  function ownListOf(c, memo) {
    if (!memo.own.has(c.id)) memo.own.set(c.id, resolver.own(c));
    return memo.own.get(c.id);
  }

  async function matching(c, s, user, scope, find, list) {
    if (list) return list.includes(user.id) ? [TYPE_LIST] : [];
    const out = [];
    const specs = specsOf(s);
    for (let i = 0; i < specs.length; i += 1) if (inScope(s, i, scope) && await resolver.live(c, specs[i], user, find)) out.push(i);
    return out;
  }

  async function liveSpecs(c, s, user, memo, scope = user ? scopeOf(s, user.id) : ANY) {
    if (!usable(user) || owns(user, c)) return [];
    const key = JSON.stringify([c.id, c.round, s.stepId, user.id, scope]);
    if (!memo.live.has(key)) memo.live.set(key, (async () => matching(c, s, user, scope, memo.find, await ownListOf(c, memo)))());
    return memo.live.get(key);
  }

  async function stillAsked(def, c, s, id, find) {
    const user = await find(id);
    if (def.eligible) return clearedFor(def, c, user, s);
    if (!user || user.active === false) return false;
    return (await matching(c, s, user, scopeOf(s, id), find, await resolver.own(c))).length > 0;
  }

  const passable = (s, k) => k === TYPE_LIST || !NAMED.has((specsOf(s)[k] || {}).kind);

  async function standsIn(c, s, from, to, memo) {
    if (!from) return false;
    const scope = scopeOf(s, from.id);
    const theirs = await liveSpecs(c, s, from, memo, scope);
    if (!theirs.some((k) => passable(s, k))) return false;
    const mine = await liveSpecs(c, s, to, memo, scope);
    return theirs.some((k) => passable(s, k) && mine.includes(k));
  }

  async function approvesNow(def, c, user, s, memo) {
    if (def && def.eligible) return clearedFor(def, c, user, s);
    return (await liveSpecs(c, s, user, memo)).length > 0;
  }

  async function seesCase(def, c, user, own, memo) {
    if (own.length) return true;
    if (!user || user.active === false) return false;
    if (def.eligible && await clearedFor(def, c, user)) return true;
    for (const s of c.steps) {
      const mine = s.status === 'active' || s.assignees.includes(user.id) || s.decisions.some((d) => d.by === user.id || d.onBehalfOf === user.id);
      if (mine && await approvesNow(def, c, user, s, memo)) return true;
    }
    return false;
  }

  function personal(def, s) {
    if (!def || !def.personal) return false;
    try {
      return def.personal(clone(s)) === true;
    } catch {
      return true;
    }
  }

  async function actingFor(def, c, user, delegators, memo = memoOf()) {
    const active = c.steps.filter((s) => s.status === 'active');
    const named = (s) => specsOf(s).some((a) => a && NAMED.has(a.kind));
    const passes = def && def.eligible
      ? async (from, s) => (await clearedFor(def, c, user, s)) && (await clearedFor(def, c, from, s)) && (!named(s) || standsIn(c, s, from, user, memo))
      : (from, s) => standsIn(c, s, from, user, memo);
    const own = [];
    for (const s of active) if (s.assignees.includes(user.id) && await approvesNow(def, c, user, s, memo)) own.push(s);
    const via = [];
    for (const id of delegators) {
      for (const s of active.filter((x) => x.assignees.includes(id) && !personal(def, x))) {
        if (await passes(await memo.find(id), s)) {
          via.push([id, s]);
          break;
        }
      }
    }
    const decided = decidedIds(c);
    const open = decided.has(user.id) ? [] : via.filter(([x]) => x !== c.subjectUserId && x !== c.createdBy && !decided.has(x));
    return { cleared: open.length > 0 || await seesCase(def, c, user, own, memo), own, via, open };
  }

  function complete(step) {
    const covered = new Set(step.decisions.filter((d) => d.action === 'approve').map((d) => d.onBehalfOf || d.by));
    if (step.escalated.some((id) => covered.has(id))) return true;
    if (step.mode === 'all') {
      const need = step.assignees.filter((id) => !step.escalated.includes(id));
      return need.length > 0 && need.every((id) => covered.has(id));
    }
    return covered.size > 0;
  }

  const deciders = (step) => new Set(step.decisions.map((d) => d.onBehalfOf || d.by));
  const undecided = (step) => {
    const done = deciders(step);
    return step.assignees.filter((id) => !done.has(id));
  };
  const isStuck = (step) => step.status === 'active' && !undecided(step).length;

  async function stuckReasonFor(c, step) {
    const open = await candidates(c, step.approvers, new Set([c.subjectUserId, c.createdBy, ...deciders(step)]), step);
    return open.length ? 'only_approver_decided_other_step' : 'no_holder';
  }

  async function activate(c, step, when) {
    if (step.onlyIf && !(c.context && Array.isArray(c.context[step.onlyIf]) && c.context[step.onlyIf].length)) {
      step.status = 'skipped';
      step.doneAt = when;
      return;
    }
    step.assignees = await candidates(c, step.approvers, excludedFor(c), step);
    step.status = 'active';
    step.activatedAt = when;
    step.dueAt = step.slaHours ? new Date(Date.parse(when) + step.slaHours * 3600e3).toISOString() : null;
    step.stuck = step.assignees.length === 0;
    step.stuckAt = step.stuck ? when : null;
    step.stuckReason = step.stuck ? await stuckReasonFor(c, step) : null;
    addParticipants(c, step.assignees);
  }

  function release(c, decided, ids, when, events) {
    for (const s of c.steps) {
      if (s === decided || (s.status !== 'active' && s.status !== 'waiting')) continue;
      if (!s.assignees.some((id) => ids.includes(id))) continue;
      s.assignees = s.assignees.filter((id) => !ids.includes(id));
      s.escalated = s.escalated.filter((id) => !ids.includes(id));
      if (s.status !== 'active') continue;
      if (!s.assignees.length) {
        s.stuck = true;
        s.stuckAt = when;
        s.stuckReason = 'only_approver_decided_other_step';
        events.stuck.push(s);
      } else if (complete(s)) {
        s.status = 'done';
        s.doneAt = when;
      }
    }
  }

  async function advance(c, when, events) {
    for (const stage of stagesOf(c.steps)) {
      const steps = stage.map((i) => c.steps[i]);
      if (steps.every((s) => s.status === 'done' || s.status === 'skipped')) continue;
      for (const s of steps) {
        if (s.status !== 'waiting') continue;
        await activate(c, s, when);
        if (s.status === 'active') events.activated.push(s);
      }
      if (steps.every((s) => s.status === 'done' || s.status === 'skipped')) continue;
      return;
    }
    if (!c.steps.some((s) => s.decisions.some((d) => d.action === 'approve'))) throw new Error('workflow: a case is never approved without an approval');
    c.status = 'approved';
    c.history.push(event(when, 'approved'));
    events.finished = true;
  }

  function close(c, when) {
    for (const s of c.steps) {
      if (s.status === 'active') {
        s.status = 'closed';
        s.doneAt = when;
      } else if (s.status === 'waiting') s.status = 'skipped';
    }
  }

  async function people(ids) {
    const out = new Map();
    for (const id of new Set(ids.filter((x) => typeof x === 'string' && x))) {
      const u = await db.findUserById(id);
      if (u) out.set(id, u);
    }
    return out;
  }

  const effectKey = (c) => `${c.round}:${c.status}`;

  function effectOf(c) {
    const def = c && types.get(c.type);
    if (!def || !def.onDecided || !DONE.includes(c.status)) return null;
    const key = effectKey(c);
    const mine = (c.history || []).filter((h) => h && h.action === 'effect' && h.key === key);
    const attempts = mine.filter((h) => h.state === 'failed').length;
    if (mine.some((h) => h.state === 'done')) return { key, state: 'done', attempts };
    if (mine.some((h) => h.state === 'stuck')) return { key, state: 'stuck', attempts };
    const last = [...mine].reverse().find((h) => h.state === 'failed' || h.state === 'waiting');
    if (last && last.state === 'waiting') return { key, state: 'waiting', attempts, until: last.until || null };
    return { key, state: attempts ? 'failed' : 'pending', attempts };
  }

  async function markEffect(caseId, key, entry) {
    for (let attempt = 0; attempt < RETRIES; attempt += 1) {
      const c = await db.getCase(caseId);
      if (!c || effectKey(c) !== key) return c;
      try {
        return await db.updateCase(c.id, { history: [...c.history, entry] }, { expectedUpdatedAt: c.updatedAt });
      } catch (err) {
        if (!isConflict(err)) throw err;
      }
    }
    return null;
  }

  async function runEffect(c, { force = false } = {}) {
    const state = effectOf(c);
    if (!state || state.state === 'done' || (state.state === 'stuck' && !force)) return state;
    const def = types.get(c.type);
    try {
      await def.onDecided(clone(c), { db });
    } catch (err) {
      const code = String((err && (err.code || err.message)) || 'failed').replace(/[^\w.-]/g, '_').slice(0, 60);
      if (err && EFFECT_WAITS.has(err.code)) {
        const until = typeof err.detail === 'string' && Number.isFinite(Date.parse(err.detail)) ? new Date(err.detail).toISOString() : null;
        if (state.state !== 'waiting' || state.until !== until) {
          log.warn(`[workflow] ${c.type} ${c.reference}: what "${c.status}" changes waits (${code}${until ? ` until ${until}` : ''}); it is done by itself afterwards`);
          await markEffect(c.id, state.key, event(at(), 'effect', { key: state.key, state: 'waiting', code, until }));
        }
        return effectOf((await db.getCase(c.id)) || c);
      }
      log.warn(`[workflow] ${c.type} ${c.reference}: what "${c.status}" changes could not be done (${code})`);
      await markEffect(c.id, state.key, event(at(), 'effect', { key: state.key, state: 'failed', code }));
      if (state.state !== 'stuck' && state.attempts + 1 >= EFFECT_TRIES) {
        await markEffect(c.id, state.key, event(at(), 'effect', { key: state.key, state: 'stuck', code }));
        audit({ action: 'workflow_effect_stuck', name: `${c.reference} ${c.type}: ${c.status}` });
        if (!def.noMail) for (const u of (await people(await resolver.managers(c))).values()) send('caseEffectStuck', u, c);
      }
      return effectOf((await db.getCase(c.id)) || c);
    }
    await markEffect(c.id, state.key, event(at(), 'effect', { key: state.key, state: 'done' }));
    return { key: state.key, state: 'done', attempts: state.attempts };
  }

  async function runEffects() {
    const out = { done: 0, failed: 0, stuck: 0 };
    if (!ready()) return out;
    for (const c of await db.listCases({ status: DONE, limit: SCAN })) {
      if (!typeOf(c)) continue;
      const before = effectOf(c);
      if (!before || before.state === 'done' || before.state === 'stuck') continue;
      const after = await runEffect(c);
      if (after) out[after.state === 'done' ? 'done' : after.state === 'stuck' ? 'stuck' : 'failed'] += 1;
    }
    return out;
  }

  const actionsFor = (def, c, step) => {
    const list = typeof def.actions === 'function' ? def.actions(clone(c), step ? clone(step) : null) : def.actions;
    return Array.isArray(list) ? ACTIONS.filter((a) => list.includes(a)) : [...ACTIONS];
  };

  function hrefFor(def, c, user) {
    if (!def.href) return '';
    try {
      const h = def.href(clone(c), user, { db });
      if (typeof h !== 'string' || !HREF.test(h)) return '';
      return typeof opens === 'function' && opens(user, h) !== true ? '' : h;
    } catch {
      return '';
    }
  }

  async function tellManagers(c, step, actor) {
    audit({ action: 'workflow_stuck', name: `${c.reference} ${c.type}: ${step.stepId}` });
    if ((types.get(c.type) || {}).noMail) return;
    for (const u of (await people(await resolver.managers(c))).values()) send('caseStuck', u, c, { step, actor });
  }

  async function announce(c, events, actor) {
    const quiet = Boolean((types.get(c.type) || {}).quiet);
    for (const s of events.activated) {
      if (!s.assignees.length) await tellManagers(c, s, actor);
      else if (!quiet) for (const u of (await people(s.assignees)).values()) send('caseTask', u, c, { step: s, actor });
    }
    for (const s of events.stuck || []) await tellManagers(c, s, actor);
    if (events.finished || events.closed) {
      appEvents.emit('case.decided', { caseId: c.id, type: c.type, status: c.status, unitId: c.unitId });
      if (!quiet) {
        for (const u of (await people([c.subjectUserId, c.createdBy])).values()) {
          if (!actor || u.id !== actor.id) send('caseDecided', u, c, { outcome: c.status, actor });
        }
      }
      await runEffect(c);
    }
  }

  async function asUser(by) {
    const u = await db.findUserById(idOf(by));
    if (!u || u.active === false) throw fail(404, 'not_found');
    return u;
  }

  async function delegatorsOf(userId) {
    if (!ready()) return [];
    return [...new Set((await db.listDelegations({ toUserId: userId, at: at() })).map((d) => d.fromUserId))];
  }

  async function clearedAgain(def, c, before, step) {
    if (!def.eligible) return false;
    const excluded = excludedFor(c);
    for (const id of c.participants) {
      if (before.includes(id) || excluded.has(id)) continue;
      if (await clearedFor(def, c, await db.findUserById(id), step)) return true;
    }
    return false;
  }

  async function routeOnce(c, def) {
    let unitId;
    try {
      const found = await def.currentUnit(clone(c), { db, access });
      unitId = typeof found === 'string' ? pickUnit(found) : c.unitId;
    } catch (err) {
      log.warn(`[workflow] ${c.type} current unit failed (${err.code || err.message})`);
      return null;
    }
    const moved = unitId !== c.unitId;
    const next = { ...c, unitId, steps: clone(c.steps), history: [...c.history], participants: [...c.participants] };
    const when = at();
    const out = { next, moved, added: [], emptied: [] };
    let changed = moved;
    for (const s of next.steps.filter((x) => x.status === 'active')) {
      const decided = new Set(s.decisions.map((d) => d.onBehalfOf || d.by));
      const before = s.assignees;
      const kept = [];
      for (const id of before) if (decided.has(id) || await clearedFor(def, next, await db.findUserById(id), s)) kept.push(id);
      if (!moved && kept.length === before.length && kept.some((id) => !decided.has(id)) && !(await clearedAgain(def, next, before, s))) continue;
      const found = await candidates(next, s.approvers, excludedFor(next), s);
      const staying = moved ? kept.filter((id) => decided.has(id) || s.escalated.includes(id)) : kept;
      const list = [...new Set([...staying, ...found])];
      if (list.length === before.length && list.every((id) => before.includes(id))) continue;
      s.assignees = list;
      s.escalated = s.escalated.filter((id) => list.includes(id));
      s.stuck = isStuck(s);
      s.stuckAt = s.stuck ? when : null;
      s.stuckReason = s.stuck ? await stuckReasonFor(next, s) : null;
      const added = list.filter((id) => !before.includes(id));
      addParticipants(next, added);
      if (added.length) {
        next.history.push(event(when, 'assigned', { stepId: s.stepId }));
        out.added.push([s, added]);
      }
      if (s.stuck) out.emptied.push(s);
      changed = true;
    }
    return changed ? out : null;
  }

  async function reroute(start) {
    let c = start;
    for (let attempt = 0; attempt < RETRIES; attempt += 1) {
      const def = c && typeOf(c);
      if (!def || !def.currentUnit || c.status !== 'pending') return c;
      const routed = await routeOnce(c, def);
      if (!routed) return c;
      const { next, moved, added, emptied } = routed;
      let saved;
      try {
        saved = await db.updateCase(c.id, { unitId: next.unitId, steps: next.steps, history: next.history, participants: next.participants }, { expectedUpdatedAt: c.updatedAt });
      } catch (err) {
        if (!isConflict(err)) throw err;
        c = await db.getCase(c.id);
        continue;
      }
      if (!saved) return c;
      if (moved) audit({ action: 'workflow_rerouted', name: `${saved.reference} ${saved.type}` });
      if (!def.quiet) {
        for (const [s, newcomers] of added) for (const u of (await people(newcomers)).values()) send('caseTask', u, saved, { step: s });
      }
      for (const s of emptied) await tellManagers(saved, s);
      return saved;
    }
    return c;
  }

  async function followSubject(userId) {
    if (!ready()) return;
    for (const c of await allCases({ owner: userId, status: 'pending' })) await reroute(c);
  }

  function visible(user, c, acting) {
    if (!user || user.active === false) return false;
    if (owns(user, c) || (acting.cleared && c.participants.includes(user.id))) return true;
    if (acting.open.length) return true;
    return access.can(user, 'workflow.manage', { unitId: pickUnit(c.unitId) });
  }

  async function load(caseId, user, { authorised = false } = {}) {
    if (!ready()) throw fail(404, 'not_found');
    let c = typeof caseId === 'string' && caseId && caseId.length <= 80 ? await db.getCase(caseId) : null;
    const def = typeOf(c);
    if (!c || !def) throw fail(404, 'not_found');
    c = await reroute(c);
    if (!c) throw fail(404, 'not_found');
    if (authorised) return { c, def };
    const acting = await actingFor(def, c, user, await delegatorsOf(user.id));
    if (!visible(user, c, acting)) throw fail(404, 'not_found');
    return { c, def, acting, cleared: acting.cleared };
  }

  function slotFor(user, c, acting) {
    const decided = decidedIds(c);
    if (acting.own.length) return decided.has(user.id) ? { error: [409, 'already_decided'] } : { step: acting.own[0], onBehalfOf: null };
    if (acting.open.length) return { step: acting.open[0][1], onBehalfOf: acting.open[0][0] };
    const blocked = acting.via.some(([x]) => x !== c.subjectUserId && x !== c.createdBy);
    return { error: blocked ? [409, 'already_decided'] : [403, 'not_your_step'] };
  }

  async function start({ type, subjectUserId, createdBy, unitId, title, payload, context, id = null, returned = false, silent = false, migrated = false, save = null }) {
    if (!ready()) throw new Error('workflow: the database adapter has no case methods (server/db/CONTRACT.md)');
    const def = types.get(type);
    if (!def) throw new Error(`workflow: unknown type "${type}"`);
    const subject = await asUser(subjectUserId);
    const creator = createdBy && createdBy !== subject.id ? await asUser(createdBy) : subject;
    checkPayload(payload);
    const when = at();
    const name = title && typeof title === 'object' ? title : {};
    const c = {
      id: typeof id === 'string' && CASE_ID.test(id) ? id : `wf_${crypto.randomBytes(12).toString('base64url')}`,
      reference: newReference(),
      type,
      subjectUserId: subject.id,
      createdBy: creator.id,
      unitId: null,
      title: { en: cleanText(name.en, 200) || def.name.en, th: cleanText(name.th, 200) || def.name.th },
      payload: clone(payload),
      context: cleanContext(context),
      version: versionOf(payload),
      status: 'pending',
      round: 1,
      steps: (await stepsFor(type)).map(freshStep),
      history: [event(when, migrated ? 'migrated' : 'started', { by: creator.id, byName: creator.name || '' })],
      participants: [],
      createdAt: when,
      updatedAt: when,
    };
    c.unitId = pickUnit(unitId || (def.unitOf ? def.unitOf(clone(c)) : null) || subject.orgUnitId);
    const events = { activated: [] };
    await advance(c, when, events);
    if (returned) {
      close(c, when);
      c.status = 'returned';
      c.history.push(event(when, 'returned'));
      events.activated = [];
    }
    const saved = await createWithReference(save ? { createCase: save } : db, c);
    audit({ action: migrated ? 'workflow_migrated' : 'workflow_started', name: `${saved.reference} ${type}` }, creator);
    if (!silent) await announce(saved, events, creator);
    return saved;
  }

  async function decide(caseId, user, body = {}, { prove = async () => {}, proven = false } = {}) {
    const action = typeof body.action === 'string' ? body.action : '';
    const note = cleanText(body.note, MAX_NOTE);
    const version = typeof body.version === 'string' ? body.version : '';
    let proved = proven;
    for (let attempt = 0; attempt < RETRIES; attempt += 1) {
      const { c, def, acting } = await load(caseId, user).catch((err) => {
        throw attempt && err instanceof HttpError && err.status === 404 ? fail(409, 'case_closed') : err;
      });
      if (c.status !== 'pending') throw fail(409, 'case_closed');
      if (!version || version !== c.version) throw fail(409, 'case_changed');
      if (owns(user, c)) throw fail(403, 'own_case');
      if (!ACTIONS.includes(action)) throw invalid('action', 'invalid');
      if (action !== 'approve' && !note) throw invalid('note');
      const slot = slotFor(user, c, acting);
      if (slot.error) throw fail(...slot.error);
      if (!actionsFor(def, c, slot.step).includes(action)) throw invalid('action', 'not_allowed');
      if (needsProof(def, slot.step) && !proved) {
        await prove();
        proved = true;
      }
      if (def.guard) {
        try {
          await def.guard(clone(c), { action, step: clone(slot.step), user, onBehalfOf: slot.onBehalfOf, note, db });
        } catch (err) {
          const latest = await db.getCase(c.id);
          if (latest && !['pending', 'cancelled'].includes(latest.status)) throw fail(409, 'case_closed');
          if (latest && latest.status === 'pending' && latest.version === c.version && latest.history.length > c.history.length) continue;
          throw err;
        }
      }
      const when = at();
      const step = slot.step;
      step.decisions.push({ by: user.id, byName: user.name || '', onBehalfOf: slot.onBehalfOf, action, note, version: c.version, at: when });
      addParticipants(c, [user.id]);
      c.history.push({ at: when, action, by: user.id, byName: user.name || '', onBehalfOf: slot.onBehalfOf, stepId: step.stepId, note });
      const events = { activated: [], stuck: [], finished: false, closed: false };
      if (action === 'approve') {
        if (complete(step)) {
          step.status = 'done';
          step.doneAt = when;
        }
        release(c, step, [user.id, slot.onBehalfOf].filter(Boolean), when, events);
        await advance(c, when, events);
      } else {
        c.status = CLOSED_BY[action];
        close(c, when);
        c.history.push({ at: when, action: c.status });
        events.closed = true;
      }
      let saved;
      try {
        saved = await db.updateCase(c.id, { status: c.status, steps: c.steps, history: c.history, participants: c.participants }, { expectedUpdatedAt: c.updatedAt });
      } catch (err) {
        if (isConflict(err)) continue;
        throw err;
      }
      if (!saved) throw fail(404, 'not_found');
      audit({ action: 'workflow_decided', name: `${saved.reference} ${saved.type} ${step.stepId}: ${action}${slot.onBehalfOf ? ' (on behalf)' : ''}` }, user);
      await announce(saved, events, user);
      return saved;
    }
    throw fail(409, 'case_changed');
  }

  async function bulk(user, items, { action = 'approve', prove = async () => {} } = {}) {
    if (action !== 'approve') throw invalid('action', 'invalid');
    if (!Array.isArray(items) || !items.length || items.length > MAX_BULK) throw invalid('items', 'invalid');
    const list = items.map((x) => ({ id: x && typeof x.id === 'string' ? x.id.slice(0, 80) : '', version: x && typeof x.version === 'string' ? x.version.slice(0, 100) : '' }));
    let proofFirst = false;
    for (const x of list) {
      try {
        const { c, def, acting } = await load(x.id, user);
        const slot = c.status === 'pending' && !owns(user, c) ? slotFor(user, c, acting) : {};
        if (needsProof(def, slot.step)) proofFirst = true;
      } catch (err) {
        if (!(err instanceof HttpError)) throw err;
      }
    }
    if (list.length > 1) proofFirst = true;
    if (proofFirst) await prove();
    const out = [];
    for (const x of list) {
      try {
        const c = await decide(x.id, user, { action, version: x.version }, { proven: proofFirst, prove: async () => { throw fail(403, 'proof_needed'); } });
        out.push({ id: x.id, ok: true, status: c.status });
      } catch (err) {
        if (!(err instanceof HttpError)) throw err;
        out.push({ id: x.id, ok: false, error: err.code });
      }
    }
    return out;
  }

  async function reopen(caseId, by, change, { authorised = false, inactiveSubject = false } = {}) {
    const gone = authorised && inactiveSubject;
    const user = gone ? await db.findUserById(idOf(by)) : await asUser(by);
    if (!user) throw fail(404, 'not_found');
    for (let attempt = 0; attempt < RETRIES; attempt += 1) {
      const { c } = await load(caseId, user, { authorised });
      if (gone && c.subjectUserId !== user.id) throw fail(404, 'not_found');
      if (!authorised && !owns(user, c)) throw fail(403, 'not_owner');
      if (!OPEN.includes(c.status)) throw fail(409, 'case_closed');
      const when = at();
      const next = await change(c, user, when);
      if (!next) return c;
      let saved;
      try {
        saved = await db.updateCase(c.id, next.patch, { expectedUpdatedAt: c.updatedAt });
      } catch (err) {
        if (isConflict(err)) continue;
        throw err;
      }
      if (!saved) throw fail(404, 'not_found');
      audit(next.audit(saved), user);
      await announce(saved, next.events, user);
      return saved;
    }
    throw fail(409, 'case_changed');
  }

  function changePayload(caseId, payload, by) {
    checkPayload(payload);
    return reopen(caseId, by, async (c, user, when) => {
      const version = versionOf(payload);
      if (c.status === 'pending' && version === c.version) return null;
      const next = {
        ...c, payload: clone(payload), version, status: 'pending', round: (Number(c.round) || 1) + 1, steps: (await stepsFor(c.type)).map(freshStep),
        history: [...c.history, event(when, 'changed', { by: user.id, byName: user.name || '' })],
      };
      const events = { activated: [] };
      await advance(next, when, events);
      return {
        patch: { payload: next.payload, version, status: next.status, round: next.round, steps: next.steps, history: next.history, participants: next.participants },
        events,
        audit: (saved) => ({ action: 'workflow_changed', name: `${saved.reference} ${saved.type}: round ${saved.round}` }),
      };
    });
  }

  function cancel(caseId, by, { authorised = false, inactiveSubject = false } = {}) {
    return reopen(caseId, by, async (c, user, when) => {
      const def = types.get(c.type);
      if (def && def.guard) await def.guard(clone(c), { action: CANCEL, step: null, user, onBehalfOf: null, note: '', db });
      close(c, when);
      c.history.push(event(when, 'cancelled', { by: user.id, byName: user.name || '' }));
      return {
        patch: { status: 'cancelled', steps: c.steps, history: c.history },
        events: { activated: [], closed: true },
        audit: (saved) => ({ action: 'workflow_cancelled', name: `${saved.reference} ${saved.type}` }),
      };
    }, { authorised, inactiveSubject });
  }

  async function revise(caseId, change = {}, by, { save = null } = {}) {
    const user = await asUser(by);
    if (change.payload !== undefined) checkPayload(change.payload);
    for (let attempt = 0; attempt < RETRIES; attempt += 1) {
      const c = typeof caseId === 'string' && caseId && caseId.length <= 80 && ready() ? await db.getCase(caseId) : null;
      if (!c || !typeOf(c)) throw fail(404, 'not_found');
      if (!OPEN.includes(c.status)) throw fail(409, 'case_closed');
      const when = at();
      const payload = change.payload !== undefined ? clone(change.payload) : c.payload;
      const context = change.context !== undefined ? cleanContext(change.context) : c.context;
      const unitId = change.unitId !== undefined ? pickUnit(change.unitId) : c.unitId;
      const version = versionOf(payload);
      if (c.status === 'pending' && version === c.version && JSON.stringify(canonical(context)) === JSON.stringify(canonical(c.context)) && unitId === c.unitId) return c;
      const next = {
        ...c, payload, context, unitId, version, status: 'pending', round: (Number(c.round) || 1) + 1, steps: (await stepsFor(c.type)).map(freshStep),
        history: [...c.history, event(when, 'revised', { by: user.id, byName: user.name || '' })],
      };
      const events = { activated: [] };
      await advance(next, when, events);
      let saved;
      try {
        saved = await (save || ((...args) => db.updateCase(...args)))(c.id, {
          payload, context, unitId, version, status: next.status, round: next.round, steps: next.steps, history: next.history, participants: next.participants,
        }, { expectedUpdatedAt: c.updatedAt });
      } catch (err) {
        if (isConflict(err)) continue;
        throw err;
      }
      if (!saved) throw fail(404, 'not_found');
      audit({ action: 'workflow_revised', name: `${saved.reference} ${saved.type}: round ${saved.round}` }, user);
      await announce(saved, events, user);
      return saved;
    }
    throw fail(409, 'case_changed');
  }

  async function stamp(c, payload) {
    checkPayload(payload);
    if (!c || !typeOf(c) || !ready()) throw fail(404, 'not_found');
    if (c.status !== 'pending') throw fail(409, 'case_closed');
    const version = versionOf(payload);
    if (version === c.version) return c;
    let saved;
    try {
      saved = await db.updateCase(c.id, { payload: clone(payload), version }, { expectedUpdatedAt: c.updatedAt });
    } catch (err) {
      if (isConflict(err)) throw fail(409, 'case_changed');
      throw err;
    }
    if (!saved) throw fail(404, 'not_found');
    return saved;
  }

  async function sendBack(caseId, by, { note = '', version = '' } = {}) {
    const user = await asUser(by);
    const text = cleanText(note, MAX_NOTE);
    if (!text) throw invalid('note');
    for (let attempt = 0; attempt < RETRIES; attempt += 1) {
      const c = typeof caseId === 'string' && caseId && caseId.length <= 80 && ready() ? await db.getCase(caseId) : null;
      if (!c || !typeOf(c)) throw fail(404, 'not_found');
      if (c.status !== 'pending') throw fail(409, 'case_closed');
      if (version && version !== c.version) throw fail(409, 'case_changed');
      if (owns(user, c)) throw fail(403, 'own_case');
      const when = at();
      close(c, when);
      addParticipants(c, [user.id]);
      c.history.push({ at: when, action: SENT_BACK, by: user.id, byName: user.name || '', onBehalfOf: null, stepId: null, note: text });
      c.history.push(event(when, 'returned'));
      let saved;
      try {
        saved = await db.updateCase(c.id, { status: 'returned', steps: c.steps, history: c.history, participants: c.participants }, { expectedUpdatedAt: c.updatedAt });
      } catch (err) {
        if (isConflict(err)) continue;
        throw err;
      }
      if (!saved) throw fail(404, 'not_found');
      audit({ action: 'workflow_sent_back', name: `${saved.reference} ${saved.type}` }, user);
      await announce(saved, { activated: [], closed: true }, user);
      return saved;
    }
    throw fail(409, 'case_changed');
  }

  async function refresh(caseId, { context = null, finish = [] } = {}) {
    for (let attempt = 0; attempt < RETRIES; attempt += 1) {
      let c = typeof caseId === 'string' && caseId && ready() ? await db.getCase(caseId) : null;
      if (!c || !typeOf(c) || c.status !== 'pending') return c;
      c = await reroute(c);
      if (!c || c.status !== 'pending') return c;
      let changed = false;
      const when = at();
      const events = { activated: [], stuck: [], finished: false };
      let settled = false;
      if (context) {
        const next = cleanContext({ ...c.context, ...context });
        if (JSON.stringify(canonical(next)) !== JSON.stringify(canonical(c.context))) {
          c.context = next;
          changed = true;
        }
      }
      for (const s of c.steps.filter((x) => x.status === 'active')) {
        const decided = s.decisions.map((d) => d.onBehalfOf || d.by).filter((id) => s.assignees.includes(id));
        const kept = s.escalated.filter((id) => s.assignees.includes(id));
        const next = [...new Set([...(await candidates(c, s.approvers, excludedFor(c), s)), ...decided, ...kept])];
        if ([...next].sort().join() === [...s.assignees].sort().join()) continue;
        s.assignees = next;
        changed = true;
        addParticipants(c, next);
        if (Array.isArray(finish) && finish.includes(s.stepId) && s.decisions.length && complete(s)) {
          s.status = 'done';
          s.doneAt = when;
          s.stuck = false;
          s.stuckAt = null;
          s.stuckReason = null;
          settled = true;
          continue;
        }
        s.stuck = isStuck(s);
        s.stuckAt = s.stuck ? when : null;
        s.stuckReason = s.stuck ? await stuckReasonFor(c, s) : null;
      }
      if (!changed) return c;
      if (settled) await advance(c, when, events);
      let saved;
      try {
        saved = await db.updateCase(c.id, {
          steps: c.steps, participants: c.participants, ...(context ? { context: c.context } : {}), ...(settled ? { status: c.status, history: c.history } : {}),
        }, { expectedUpdatedAt: c.updatedAt });
      } catch (err) {
        if (!isConflict(err)) throw err;
        continue;
      }
      if (saved && settled) await announce(saved, events, null);
      return saved;
    }
    return db.getCase(caseId);
  }

  async function retryEffect(caseId, user) {
    const { c } = await load(caseId, user);
    if (!access.can(user, 'workflow.manage', { unitId: pickUnit(c.unitId) })) throw fail(403, 'not_allowed');
    const state = effectOf(c);
    if (!state || state.state === 'done') throw fail(409, 'nothing_to_retry');
    audit({ action: 'workflow_effect_retried', name: `${c.reference} ${c.type}` }, user);
    return runEffect(c, { force: true });
  }

  const ref = (names, id) => (id ? { id, name: (names.get(id) || {}).name || '' } : null);

  async function maskFor(def, c, user) {
    if (!def || !def.ownerMask || !owns(user, c)) return null;
    let m;
    try {
      m = await def.ownerMask(clone(c), user, { db });
    } catch {
      m = { status: 'pending' };
    }
    if (!m || typeof m !== 'object') return null;
    return { status: [...OPEN, ...DONE].includes(m.status) ? m.status : 'pending' };
  }

  function masked(out, mask, user) {
    const hidden = mask.status !== out.status;
    const self = (r) => (r && r.id === user.id ? r : null);
    const returned = (x) => x.action === SENT_BACK;
    return {
      ...out,
      status: mask.status,
      effect: hidden ? null : out.effect,
      can: hidden ? { ...out.can, retry: false } : out.can,
      steps: hidden ? [] : out.steps.map((s) => ({
        ...s, assignees: [], escalated: [], decisions: s.decisions.filter(returned).map((d) => ({ ...d, by: null, onBehalfOf: null })),
      })),
      history: out.history.filter((h) => !hidden || returned(h) || h.action === 'returned' || (h.by && h.by.id === user.id))
        .filter((h) => !ACTIONS.includes(h.action) || returned(h))
        .map((h) => ({ ...h, by: self(h.by), onBehalfOf: self(h.onBehalfOf), note: returned(h) ? h.note : '' })),
    };
  }

  function describe(def, c, lang) {
    if (!def.describe) return [];
    let rows;
    try {
      rows = def.describe(clone(c), lang);
    } catch (err) {
      log.warn(`[workflow] ${c.type} describe failed: ${err.message}`);
      return [];
    }
    return (Array.isArray(rows) ? rows : []).slice(0, 30).map((r) => ({
      label: r && r.label && typeof r.label === 'object' ? { en: String(r.label.en || ''), th: String(r.label.th || '') } : { en: String((r && r.label) || ''), th: String((r && r.label) || '') },
      value: String(r && r.value !== undefined && r.value !== null ? r.value : '').slice(0, 2000),
      ...(r && typeof r.key === 'string' && /^[a-z][A-Za-z0-9]{0,39}$/.test(r.key) ? { key: r.key } : {}),
    }));
  }

  async function factsOf(def, c, user) {
    if (!def.facts) return null;
    try {
      const rows = await def.facts(clone(c), { db, user });
      return Array.isArray(rows) ? rows.map(factRow).filter(Boolean).slice(0, MAX_FACTS) : null;
    } catch (err) {
      if (!(err instanceof HttpError)) log.warn(`[workflow] ${c.type} facts failed (${err.code || err.message})`);
      return null;
    }
  }

  async function filedOf(def, c) {
    if (!def.filed) return {};
    try {
      const f = (await def.filed(clone(c), { db })) || {};
      return {
        ...(typeof f.at === 'string' && Number.isFinite(Date.parse(f.at)) ? { filedAt: f.at } : {}),
        ...(typeof f.reference === 'string' && f.reference ? { filedAs: f.reference } : {}),
      };
    } catch (err) {
      log.warn(`[workflow] ${c.type} filing date failed (${err.code || err.message})`);
      return {};
    }
  }

  const overdue = (s) => s.status === 'active' && Boolean(s.dueAt) && now() > Date.parse(s.dueAt);

  async function view(caseId, user, lang = 'en') {
    const { c, def, acting, cleared } = await load(caseId, user);
    const ids = [c.subjectUserId, c.createdBy, ...c.steps.flatMap((s) => [...s.assignees, ...s.decisions.flatMap((d) => [d.by, d.onBehalfOf])]), ...c.history.map((h) => h.by)];
    const names = await people(ids);
    const slot = c.status === 'pending' && !owns(user, c) ? slotFor(user, c, acting) : { error: true };
    const hidden = (!cleared && !owns(user, c)) || Boolean(def.hiddenFrom && def.hiddenFrom(clone(c), user, { db }) === true);
    const noteOf = (note) => (hidden ? '' : note);
    const subject = names.get(c.subjectUserId);
    const unit = access.tree().byId.get(c.unitId);
    const open = OPEN.includes(c.status) && owns(user, c) && (!def.cancellable || def.cancellable(clone(c), user, { db }) === true);
    const effect = effectOf(c);
    const mask = await maskFor(def, c, user);
    const out = {
      id: c.id, reference: c.reference, type: c.type, typeName: def.name, title: c.title, status: c.status, version: c.version, round: c.round,
      createdAt: c.createdAt, updatedAt: c.updatedAt,
      subject: subject ? { id: subject.id, name: subject.name, studentId: subject.studentId } : null,
      createdBy: ref(names, c.createdBy),
      unit: unit ? unit.name : null,
      details: hidden ? [] : describe(def, c, lang),
      facts: hidden || mask ? null : await factsOf(def, c, user),
      ...(await filedOf(def, c)),
      effect,
      href: hidden ? '' : hrefFor(def, c, user),
      steps: c.steps.map((s) => ({
        stepId: s.stepId, name: s.name, status: s.status, mode: s.mode, parallel: s.parallel, requireProof: needsProof(def, s), slaHours: s.slaHours,
        activatedAt: s.activatedAt, dueAt: s.dueAt, doneAt: s.doneAt, overdue: overdue(s), stuck: isStuck(s),
        stuckReason: isStuck(s) ? s.stuckReason || 'no_holder' : null,
        assignees: s.assignees.map((id) => ref(names, id)), escalated: [...s.escalated],
        decisions: s.decisions.map((d) => ({ by: ref(names, d.by), onBehalfOf: ref(names, d.onBehalfOf), action: d.action, note: noteOf(d.note), at: d.at })),
      })),
      history: c.history.filter((h) => h && h.action !== 'effect').map((h) => ({ at: h.at, action: h.action, by: ref(names, h.by), onBehalfOf: ref(names, h.onBehalfOf), stepId: h.stepId || null, note: noteOf(h.note || '') })),
      can: {
        decide: !slot.error, requireProof: Boolean(slot.step && needsProof(def, slot.step)), onBehalfOf: slot.onBehalfOf ? ref(names, slot.onBehalfOf) : null,
        stepId: slot.step ? slot.step.stepId : null, cancel: open, change: open,
        actions: slot.step && !slot.error ? actionsFor(def, c, slot.step) : [],
        retry: Boolean(effect && effect.state !== 'done' && access.can(user, 'workflow.manage', { unitId: pickUnit(c.unitId) })),
      },
    };
    return mask ? masked(out, mask, user) : out;
  }

  const pageOf = ({ limit, offset } = {}) => ({
    limit: Math.min(MAX_PAGE, Math.max(1, Math.floor(Number(limit)) || 20)),
    offset: Math.max(0, Math.floor(Number(offset)) || 0),
  });

  async function row(c, def, extra = {}) {
    const subject = await db.findUserById(c.subjectUserId);
    const current = c.steps.filter((s) => s.status === 'active');
    return {
      id: c.id, reference: c.reference, type: c.type, typeName: def.name, title: c.title, status: c.status, version: c.version,
      createdAt: c.createdAt, updatedAt: c.updatedAt, ...(await filedOf(def, c)),
      subject: subject ? { name: subject.name, studentId: subject.studentId } : null,
      current: current.map((s) => ({ stepId: s.stepId, name: s.name, overdue: overdue(s), stuck: isStuck(s), stuckReason: isStuck(s) ? s.stuckReason || 'no_holder' : null })),
      ...extra,
    };
  }

  async function allCases(filter) {
    const all = new Map();
    for (let offset = 0; ; offset += SCAN) {
      const page = await db.listCases({ ...filter, limit: SCAN, offset });
      for (const c of page) if (!all.has(c.id)) all.set(c.id, c);
      if (page.length < SCAN) break;
    }
    return [...all.values()];
  }

  async function waiting(user, { only = null } = {}) {
    if (!ready()) return [];
    const delegators = await delegatorsOf(user.id);
    const list = await allCases({ status: 'pending', assignee: [user.id, ...delegators] });
    const memo = memoOf();
    const out = [];
    for (const c of list) {
      const def = typeOf(c);
      if (!def || owns(user, c) || (only && !only(c, def))) continue;
      const slot = slotFor(user, c, await actingFor(def, c, user, delegators, memo));
      if (!slot.error) out.push({ c, def, slot });
    }
    return out.sort((a, b) => String(a.slot.step.activatedAt || '').localeCompare(String(b.slot.step.activatedAt || '')) || a.c.id.localeCompare(b.c.id));
  }

  async function inbox(user, { type = '', ...paging } = {}) {
    const { limit, offset } = pageOf(paging);
    const all = await waiting(user);
    const counts = new Map();
    for (const r of all) counts.set(r.c.type, (counts.get(r.c.type) || 0) + 1);
    const shown = all.filter((r) => !type || r.c.type === type);
    const names = await people(shown.slice(offset, offset + limit).map((r) => r.slot.onBehalfOf));
    const items = [];
    for (const r of shown.slice(offset, offset + limit)) {
      const s = r.slot.step;
      items.push(await row(r.c, r.def, {
        step: { stepId: s.stepId, name: s.name, requireProof: needsProof(r.def, s), activatedAt: s.activatedAt, dueAt: s.dueAt, overdue: overdue(s) },
        onBehalfOf: ref(names, r.slot.onBehalfOf),
      }));
    }
    return { items, total: shown.length, limit, offset, types: [...counts].map(([t, count]) => ({ type: t, name: types.get(t).name, count })) };
  }

  async function ownCases(user) {
    if (!ready()) return [];
    return (await allCases({ owner: user.id })).filter((c) => typeOf(c));
  }

  async function mine(user, paging = {}) {
    const { limit, offset } = pageOf(paging);
    const all = await ownCases(user);
    const items = [];
    for (const c of all.slice(offset, offset + limit)) {
      const def = typeOf(c);
      const mask = await maskFor(def, c, user);
      const r = await row(c, def);
      items.push(mask ? { ...r, status: mask.status, current: mask.status === c.status ? r.current : [] } : r);
    }
    return { items, total: all.length, limit, offset };
  }

  async function summary(user) {
    const own = await ownCases(user);
    return { waiting: (await waiting(user)).length, mine: own.filter((c) => OPEN.includes(c.status)).length, mineTotal: own.length };
  }

  function progressAt(c, e) {
    const from = c.history.map((h) => h && ['changed', 'revised'].includes(h.action)).lastIndexOf(true);
    if (c.history.indexOf(e) < from) return null;
    const steps = c.steps.filter((s) => s.status !== 'skipped');
    const i = steps.findIndex((s) => s.stepId === e.stepId);
    if (i < 0) return null;
    const s = steps[i];
    const last = c.status === 'approved' && c.history.some((h) => h && h.action === 'approved' && h.at === e.at);
    const whole = s.status === 'done' && s.doneAt === e.at;
    const [n, total] = [i + 1, steps.length];
    const step = { en: s.name.en || s.name.th, th: s.name.th || s.name.en };
    const about = { en: c.title.en || c.title.th, th: c.title.th || c.title.en };
    const title = whole
      ? { en: `${about.en}: passed “${step.en}” (step ${n} of ${total}), still in progress`, th: `${about.th}: ผ่านขั้น${step.th}แล้ว (${n} จาก ${total}) ยังอยู่ระหว่างพิจารณา` }
      : { en: `${about.en}: ${e.byName || ''} agreed at “${step.en}” (step ${n} of ${total}); the others in this step are still to decide`, th: `${about.th}: ${e.byName || ''} เห็นชอบในขั้น${step.th} (${n} จาก ${total}) ยังรอผู้พิจารณาคนอื่นในขั้นนี้` };
    return { n, total, last, title };
  }

  async function notificationsFor(user, since) {
    const recent = (iso) => Boolean(iso) && Date.parse(iso) >= since;
    const fresh = (s) => s.status === 'active' && recent(overdue(s) ? s.dueAt : s.activatedAt);
    const out = [];
    for (const { c, slot } of await waiting(user, { only: (c, def) => (!def.quiet || def.tells) && c.steps.some(fresh) })) {
      const s = slot.step;
      const late = overdue(s);
      const when = late ? s.dueAt : s.activatedAt;
      if (recent(when)) out.push({ kind: late ? 'case_overdue' : 'case_task', at: when, caseId: c.id, reference: c.reference, title: c.title, href: `/inbox?open=${encodeURIComponent(c.id)}` });
    }
    for (const d of ready() ? await db.listDelegations({ toUserId: user.id }) : []) {
      const when = d.createdAt || d.startsAt;
      if (!recent(when) || Date.parse(d.endsAt) <= now()) continue;
      const from = await db.findUserById(d.fromUserId);
      const { timezone: timeZone } = settingsOf(settings);
      const dates = (lang) => `${languages.formatDate(d.startsAt, { lang, timeZone })} – ${languages.formatDate(d.endsAt, { lang, timeZone })}`;
      out.push({
        kind: 'case_delegated', at: when, href: '/inbox',
        title: { en: `${(from && from.name) || ''} handed their approvals to you, ${dates('en')}`, th: `${(from && from.name) || ''} มอบให้ท่านพิจารณาเรื่องแทน ${dates('th')}` },
      });
    }
    for (const c of await ownCases(user)) {
      const own = typeOf(c) || {};
      if (own.quiet || (own.ownNotice && own.ownNotice(clone(c), user) === true)) continue;
      for (const e of c.history) {
        if (!e || !recent(e.at) || !e.by || e.by === user.id || !ACTIONS.includes(e.action)) continue;
        const hidden = Boolean(typeOf(c).hiddenFrom && typeOf(c).hiddenFrom(clone(c), user, { db }) === true);
        const passed = e.action === 'approve' && !hidden ? progressAt(c, e) : null;
        const about = { at: e.at, caseId: c.id, reference: c.reference, href: `/inbox?view=mine&open=${encodeURIComponent(c.id)}` };
        if (passed && !passed.last) {
          out.push({ kind: 'case_step', ...about, step: passed.n, steps: passed.total, title: passed.title });
          continue;
        }
        const decision = passed && passed.total > 1 ? 'approvedAll' : e.action;
        out.push({ kind: 'case_decided', ...about, decision, who: e.byName || '', note: e.action === 'approve' || hidden ? '' : e.note || '', title: c.title });
      }
    }
    if (ready() && access.can(user, 'workflow.manage')) {
      for (const c of await db.listCases({ status: 'pending', limit: SCAN })) {
        if (!typeOf(c) || !access.can(user, 'workflow.manage', { unitId: pickUnit(c.unitId) })) continue;
        for (const s of c.steps) {
          if (isStuck(s) && recent(s.stuckAt || s.activatedAt)) {
            out.push({ kind: 'case_stuck', at: s.stuckAt || s.activatedAt, caseId: c.id, reference: c.reference, title: c.title, href: `/inbox?open=${encodeURIComponent(c.id)}` });
          }
        }
      }
    }
    if (ready() && access.can(user, 'workflow.manage')) {
      for (const c of await db.listCases({ status: DONE, limit: SCAN })) {
        if (!typeOf(c) || !access.can(user, 'workflow.manage', { unitId: pickUnit(c.unitId) })) continue;
        const e = effectOf(c);
        const mark = e && e.state === 'stuck' ? [...c.history].reverse().find((h) => h && h.action === 'effect' && h.state === 'stuck' && h.key === e.key) : null;
        if (mark && recent(mark.at)) out.push({ kind: 'case_effect_stuck', at: mark.at, caseId: c.id, reference: c.reference, title: c.title, href: `/inbox?open=${encodeURIComponent(c.id)}` });
      }
    }
    return out;
  }

  function approverRights() {
    const permissions = new Set(DELEGATES);
    const roles = new Set();
    for (const def of types.values()) {
      if (!featureOn(def.feature)) continue;
      for (const step of def.defaultSteps || []) {
        for (const a of [...(step.approvers || []), step.escalateTo]) {
          if (a && a.kind === 'permission' && a.permission) permissions.add(a.permission);
          else if (a && a.kind === 'role' && a.roleId) roles.add(a.roleId);
        }
      }
    }
    return { permissions, roles };
  }

  const canDelegate = (user) => {
    if (!user || user.active === false) return false;
    const { permissions, roles } = approverRights();
    return [...permissions].some((p) => access.can(user, p)) || access.assignmentsOf(user).some((a) => a && roles.has(a.roleId));
  };

  function reachOf(user, a) {
    if (a.kind === 'permission') return access.can(user, a.permission) ? access.scopeUnits(user, a.permission) : [];
    if (a.kind !== 'role') return [];
    const tree = access.tree();
    const units = access.assignmentsOf(user).filter((x) => x && x.roleId === a.roleId && tree.byId.has(x.scopeUnitId)).map((x) => x.scopeUnitId);
    return units.includes(tree.rootId) ? null : [...new Set(units.flatMap((id) => [...tree.descendants(id)]))];
  }

  async function handsOn(user, to = null) {
    if (!ready() || !user || user.active === false) return false;
    for (const def of types.values()) {
      if (!featureOn(def.feature)) continue;
      for (const s of (await stepsFor(def.type)).map(freshStep)) {
        if (personal(def, s)) continue;
        for (const a of [...(s.approvers || []), s.escalateTo]) {
          if (!a || NAMED.has(a.kind)) continue;
          const mine = reachOf(user, a);
          if (mine && !mine.length) continue;
          if (!to) return true;
          const theirs = reachOf(to, a);
          if (theirs && !theirs.length) continue;
          if (!mine || !theirs || theirs.some((id) => mine.includes(id))) return true;
        }
      }
    }
    return false;
  }

  async function delegate(user, { toUserId, startsAt, endsAt, note } = {}) {
    if (!ready()) throw fail(404, 'not_found');
    if (!canDelegate(user)) throw fail(403, 'not_allowed');
    const to = typeof toUserId === 'string' && toUserId ? await db.findUserById(toUserId) : null;
    if (!to || to.id === user.id || !canDelegate(to)) throw invalid('to', 'not_allowed');
    const t = now();
    const begin = startsAt ? Date.parse(startsAt) : t;
    const end = typeof endsAt === 'string' ? Date.parse(endsAt) : NaN;
    if (!Number.isFinite(begin) || begin > t + 365 * 864e5) throw invalid('startsAt', 'invalid');
    if (!Number.isFinite(end) || end <= begin || end <= t) throw invalid('endsAt', 'invalid');
    if (end - begin > MAX_DELEGATION_DAYS * 864e5) throw invalid('endsAt', 'too_long');
    const current = (await db.listDelegations({ fromUserId: user.id })).filter((d) => Date.parse(d.endsAt) > t);
    if (current.length >= MAX_DELEGATIONS) throw fail(409, 'too_many_delegations');
    const d = await db.createDelegation({
      id: `dg_${crypto.randomBytes(12).toString('base64url')}`, fromUserId: user.id, toUserId: to.id,
      startsAt: new Date(begin).toISOString(), endsAt: new Date(end).toISOString(), note: cleanText(note, 300), createdAt: at(),
    });
    audit({ action: 'workflow_delegated', name: `${user.name || user.id} → ${to.name || to.id} (${d.startsAt.slice(0, 10)} – ${d.endsAt.slice(0, 10)})` }, user);
    send('caseDelegated', to, user, d);
    return d;
  }

  async function revoke(user, id) {
    if (!ready()) throw fail(404, 'not_found');
    const d = (await db.listDelegations({ fromUserId: user.id })).find((x) => x.id === id);
    if (!d) throw fail(404, 'not_found');
    await db.deleteDelegation(d.id);
    audit({ action: 'workflow_delegation_ended', name: d.id }, user);
    return true;
  }

  async function delegationsOf(user) {
    if (!ready()) return { given: [], received: [], canDelegate: false };
    const t = now();
    const live = (list) => list.filter((d) => Date.parse(d.endsAt) > t);
    const given = live(await db.listDelegations({ fromUserId: user.id }));
    const received = live(await db.listDelegations({ toUserId: user.id }));
    const names = await people([...given.map((d) => d.toUserId), ...received.map((d) => d.fromUserId)]);
    const shape = (d) => ({ id: d.id, startsAt: d.startsAt, endsAt: d.endsAt, note: d.note, active: Date.parse(d.startsAt) <= t, from: ref(names, d.fromUserId), to: ref(names, d.toUserId) });
    return { given: given.map(shape), received: received.map(shape), canDelegate: canDelegate(user) && await handsOn(user) };
  }

  async function cleanDelegations() {
    if (!ready()) return { removed: 0 };
    let removed = 0;
    for (const d of await db.listDelegations({ endedBefore: at() })) if (await db.deleteDelegation(d.id)) removed += 1;
    return { removed };
  }

  async function slaOne(c, out) {
    const t = now();
    const when = at();
    const notices = [];
    const emptied = [];
    let changed = false;
    const def = types.get(c.type);
    const find = lookup();
    const lateFor = (s) => Boolean(s.slaHours && s.activatedAt && s.escalateTo && !s.escalatedAt) && t >= Date.parse(s.activatedAt) + 2 * s.slaHours * 3600e3;
    const escalate = async (s) => {
      const extra = (await candidates(c, [s.escalateTo], excludedFor(c), s)).filter((id) => !s.assignees.includes(id));
      if (!extra.length) return false;
      s.escalatedAt = when;
      s.assignees.push(...extra);
      s.escalated.push(...extra);
      addParticipants(c, extra);
      c.history.push(event(when, 'escalated', { stepId: s.stepId }));
      extra.forEach((id) => notices.push([id, s, { escalated: true }]));
      audit({ action: 'workflow_escalated', name: `${c.reference} ${c.type}: ${s.stepId}` });
      out.escalated += 1;
      changed = true;
      return true;
    };
    for (const s of c.steps.filter((x) => x.status === 'active')) {
      if (def && s.assignees.length) {
        const decided = deciders(s);
        const kept = [];
        for (const id of s.assignees) if (decided.has(id) || await stillAsked(def, c, s, id, find)) kept.push(id);
        if (kept.length !== s.assignees.length) {
          s.assignees = kept;
          s.escalated = s.escalated.filter((id) => kept.includes(id));
          changed = true;
        }
      }
      if (isStuck(s)) {
        const found = await candidates(c, s.approvers, excludedFor(c), s);
        if (!found.length) {
          if (lateFor(s) && await escalate(s)) {
            s.stuck = false;
            s.stuckAt = null;
            s.stuckReason = null;
            continue;
          }
          if (!s.stuck) {
            s.stuck = true;
            s.stuckAt = when;
            s.stuckReason = await stuckReasonFor(c, s);
            emptied.push(s);
            changed = true;
          }
          continue;
        }
        s.assignees = [...new Set([...s.assignees, ...found])];
        s.stuck = false;
        s.stuckAt = null;
        s.stuckReason = null;
        addParticipants(c, found);
        c.history.push(event(when, 'assigned', { stepId: s.stepId }));
        found.forEach((id) => notices.push([id, s, {}]));
        out.found += 1;
        changed = true;
        continue;
      }
      if (!s.slaHours || !s.activatedAt) continue;
      const started = Date.parse(s.activatedAt);
      const limit = s.slaHours * 3600e3;
      if (t >= started + limit && !s.remindedAt) {
        s.remindedAt = when;
        c.history.push(event(when, 'overdue', { stepId: s.stepId }));
        s.assignees.forEach((id) => notices.push([id, s, { overdue: true }]));
        out.reminded += 1;
        changed = true;
      }
      if (lateFor(s)) await escalate(s);
    }
    if (!changed) return;
    const saved = await db.updateCase(c.id, { steps: c.steps, history: c.history, participants: c.participants }, { expectedUpdatedAt: c.updatedAt });
    if (!saved) return;
    for (const s of emptied) await tellManagers(saved, s);
    for (const [id, s, opts] of notices) {
      const u = await db.findUserById(id);
      if (u && !(def && def.quiet)) send('caseTask', u, saved, { step: s, ...opts });
    }
  }

  async function runSla() {
    const out = { reminded: 0, escalated: 0, found: 0 };
    if (!ready()) return out;
    const all = new Map();
    for (let offset = 0; ; offset += SCAN) {
      const page = await db.listCases({ status: 'pending', limit: SCAN, offset });
      for (const c of page) if (!all.has(c.id)) all.set(c.id, c);
      if (page.length < SCAN) break;
    }
    for (const c of all.values()) {
      if (!typeOf(c)) continue;
      try {
        const routed = await reroute(c);
        if (routed && routed.status === 'pending') await slaOne(routed, out);
      } catch (err) {
        if (!isConflict(err)) throw err;
      }
    }
    return out;
  }

  async function typeList() {
    const out = [];
    const saved = ready() && typeof db.listWorkflowFlows === 'function' ? new Map((await db.listWorkflowFlows()).map((f) => [f.type, f])) : null;
    for (const def of types.values()) {
      if (!featureOn(def.feature)) continue;
      const flow = !ready() ? null : saved ? saved.get(def.type) || null : await db.getWorkflowFlow(def.type);
      const custom = Boolean(customOf(def, flow));
      out.push({
        type: def.type, name: def.name, feature: def.feature, steps: withProof(def, custom ? flow.steps : def.defaultSteps), defaultSteps: withProof(def, def.defaultSteps), custom, forceProof: proofFixed(def),
        updatedAt: flow ? flow.updatedAt : null, updatedBy: flow ? flow.updatedBy : '',
      });
    }
    return out;
  }

  async function saveFlow(type, steps, user) {
    const def = types.get(type);
    if (!def || !featureOn(def.feature) || !ready()) throw fail(404, 'not_found');
    const clean = steps === null ? null : withProof(def, cleanSteps(steps, { roleExists: (id) => Boolean(access.role(id)), settings }));
    if (clean && !keepsRequired(def, clean)) throw fail(400, 'required_steps');
    const flow = await db.saveWorkflowFlow({ type, steps: clean, updatedAt: at(), updatedBy: user.name || user.id });
    audit({ action: 'workflow_flow_changed', name: `${type}: ${clean ? clean.map((s) => s.id).join(' → ') : 'default'}` }, user);
    return { type, name: def.name, feature: def.feature, steps: withProof(def, clean || def.defaultSteps), defaultSteps: withProof(def, def.defaultSteps), custom: Boolean(clean), forceProof: proofFixed(def), updatedAt: flow.updatedAt, updatedBy: flow.updatedBy };
  }

  return {
    registerType, types, ready, start, changePayload, cancel, decide, bulk, view, inbox, mine, summary, notificationsFor,
    delegate, revoke, delegationsOf, cleanDelegations, canDelegate, handsOn, runSla, typeList, saveFlow, versionOf,
    revise, stamp, sendBack, refresh, followSubject, runEffect, runEffects, retryEffect, effectOf,
  };
}

module.exports = { createEngine, versionOf, canonical, MAX_BULK };
