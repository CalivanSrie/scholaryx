'use strict';

const gate = require('./index');
const S = require('./settings');
const R = require('../../db/admissions/rows');
const AR = require('../academics/rules');
const F = require('../records/fields');
const { customLists } = require('../records/lists');
const { createBase, sha, isPlain } = require('../exams/common');

const IDEM = /^[A-Za-z0-9_-]{16,64}$/;
const CODE = /^[A-Z0-9][A-Z0-9._-]{0,19}$/;
const ITEM_KEY = /^[a-z][a-z0-9_]{0,29}$/;
const USER_ID = /^[A-Za-z0-9_.:@-]{1,80}$/;
const CURRICULUM_ID = /^[A-Za-z0-9_-]{1,80}$/;
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const LIMITS = { name: 160, programmes: 50, documents: 20, scoreItems: 20, committee: 30, seats: 10000, major: 60, maxScore: 1000, weight: 100, passScore: 100000 };
const ROUND_KEYS = ['code', 'unitId', 'name', 'kind', 'academicYear', 'opensAt', 'closesAt', 'announceAt', 'confirmBy', 'committeeIds', 'scoreItems', 'passScore', 'privacyNotice', 'programmes', 'documents'];
const DATES = ['opensAt', 'closesAt', 'announceAt', 'confirmBy'];
const LOCKED_KEYS = ['code', 'kind', 'scoreItems', 'privacyNotice'];
const PROGRAMME_KEYS = ['id', 'curriculumId', 'majorId', 'level', 'programType', 'seats', 'waitlist', 'minQualification'];
const DOCUMENT_KEYS = ['key', 'name', 'required'];
const ITEM_KEYS = ['key', 'name', 'max', 'weight'];
const PAGE = 200;
const YEARS = [1950, 2100];
const RIGHTS = ['admissions.manage', 'admissions.view', 'admissions.review', 'admissions.decide', 'admissions.enrol'];

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const stampOf = (v) => (v ? Date.parse(v) : null);

function lockProblem(cur, next, now) {
  if (cur.status === 'done') return Object.keys(next).length ? 'done' : '';
  for (const k of LOCKED_KEYS) if (next[k] !== undefined && !same(next[k], cur[k])) return k;
  if (next.programmes !== undefined && !same(next.programmes, cur.programmes)) return 'programmes';
  if (next.documents !== undefined && !same(next.documents, cur.documents)) return 'documents';
  for (const k of DATES) {
    if (next[k] === undefined || next[k] === cur[k]) continue;
    const before = stampOf(cur[k]);
    const after = stampOf(next[k]);
    if (k === 'closesAt') {
      if (before !== null && (after === null || after < before)) return k;
      continue;
    }
    if (before !== null && before <= now) return k;
    if (after === null || after <= now) return k;
  }
  return '';
}

function shapeProgramme(p) {
  return {
    id: p.id, curriculumId: p.curriculumId || null, majorId: p.majorId || null, level: p.level || null, programType: p.programType || null,
    seats: p.seats, waitlist: p.waitlist, minQualification: p.minQualification || null,
  };
}
const shapeDocument = (d) => ({ key: d.key, name: R.multi(d.name), required: d.required === true });

async function closeDue(adb, now = Date.now()) {
  const at = new Date(now).toISOString();
  const out = { closed: 0, done: 0 };
  const sweep = async (status, field, next, key, waits = null) => {
    for (let pass = 0; pass < 50; pass += 1) {
      const list = (await adb.listRounds({ status, limit: PAGE, offset: 0 })).filter((r) => r[field] && r[field] <= at);
      let moved = 0;
      for (const r of list) {
        if (waits && await waits(r)) continue;
        try {
          await adb.saveRound({ ...r, status: next }, { expectedVersion: r.version });
          await adb.addAdmissionsAudit({ action: `round.${next}`, roundId: r.id, by: 'system', detail: { code: r.code } });
          out[key] += 1;
          moved += 1;
        } catch (err) {
          if (!err || err.code !== 'SCX_CONFLICT') throw err;
        }
      }
      if (!moved) break;
    }
  };
  await sweep('open', 'closesAt', 'closed', 'closed');
  await sweep('announced', 'confirmBy', 'done', 'done', async (r) => (await adb.countApplications({ roundId: r.id, status: 'passed' })) > 0);
  return out;
}

const cache = new WeakMap();

function createRounds(ctx) {
  const { settings, access } = ctx;
  const db = ctx.db;
  const svc = createBase({ db, settings, access, features: ctx.features, feature: 'admissions', tag: 'admissions' });
  const adm = () => gate.forCtx(ctx);
  svc.on = () => adm().on();
  svc.adb = () => adm().db();
  svc.clock = () => Date.now();
  svc.config = () => S.getSettings(settings);
  svc.readSettings = (given) => {
    try {
      return S.readSettings(given);
    } catch (err) {
      if (err.fields) throw svc.invalid(err.fields);
      throw err;
    }
  };

  const tree = () => access.tree();
  const active = (user) => Boolean(user) && user.active !== false && !svc.held(user);
  const rights = {
    active,
    any: (user) => active(user) && RIGHTS.some((r) => access.can(user, r)),
    has: (user, right) => active(user) && access.can(user, right),
    managesAny: (user) => active(user) && access.can(user, 'admissions.manage'),
    managesUnit: (user, unitId) => active(user) && Boolean(unitId) && access.can(user, 'admissions.manage', { unitId }),
    managesRoot: (user) => active(user) && access.can(user, 'admissions.manage', { unitId: tree().rootId }),
    reviews: (user, unitId) => active(user) && Boolean(unitId) && access.can(user, 'admissions.review', { unitId }),
    chainOf: (unitId) => (unitId && tree().byId.has(unitId) ? tree().ancestors(unitId) : []),
  };
  svc.rights = rights;

  const unitName = (unitId) => {
    const u = tree().byId.get(unitId);
    return u ? u.name : null;
  };
  const lists = () => {
    const custom = customLists(settings);
    return {
      level: F.listOf('level', custom).map((x) => ({ key: x.key, name: { ...x.name } })),
      programType: F.listOf('programType', custom).map((x) => ({ key: x.key, name: { ...x.name } })),
      qualification: F.listOf('qualification', custom).map((x) => ({ key: x.key, name: { ...x.name } })),
    };
  };

  svc.bodyOf = (body, allowed) => {
    const given = isPlain(body) ? body : {};
    const fields = {};
    for (const k of Object.keys(given)) if (!allowed.includes(k)) fields[k] = 'unknown_field';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return given;
  };

  function readRound(given, { current = null } = {}) {
    const fields = {};
    const out = {};
    const has = (k) => given[k] !== undefined;
    if (has('code') || !current) {
      const code = typeof given.code === 'string' ? given.code.normalize('NFC').trim().toUpperCase() : '';
      if (!CODE.test(code)) fields.code = code ? 'invalid' : 'required';
      out.code = code;
    }
    if (has('unitId') || !current) {
      const unitId = typeof given.unitId === 'string' ? given.unitId : '';
      const u = tree().byId.get(unitId);
      if (!u || u.active === false) fields.unitId = unitId ? 'unknown' : 'required';
      out.unitId = unitId;
    }
    if (has('name') || !current) {
      const name = AR.pair(given.name, LIMITS.name);
      if (has('name') && !isPlain(given.name)) fields.name = 'invalid';
      else if (AR.nameCheck(name, { settings, required: true })) fields.name = 'required';
      out.name = name;
    }
    if (has('kind') || !current) {
      const kind = given.kind === undefined ? 'direct' : given.kind;
      if (!R.ROUND_KINDS.includes(kind)) fields.kind = 'invalid';
      out.kind = kind;
    }
    if (has('academicYear')) {
      const year = given.academicYear === '' ? null : given.academicYear;
      if (year !== null && !(Number.isInteger(year) && year >= YEARS[0] && year <= YEARS[1])) fields.academicYear = 'invalid';
      out.academicYear = year;
    }
    for (const k of DATES) {
      if (!has(k)) continue;
      if (given[k] === null || given[k] === '') out[k] = null;
      else if (typeof given[k] !== 'string' || !STAMP.test(given[k]) || !Number.isFinite(Date.parse(given[k]))) fields[k] = 'invalid';
      else out[k] = new Date(Date.parse(given[k])).toISOString();
    }
    if (has('committeeIds')) {
      const ids = Array.isArray(given.committeeIds) ? given.committeeIds : null;
      if (!ids || ids.length > LIMITS.committee || ids.some((id) => typeof id !== 'string' || !USER_ID.test(id)) || new Set(ids).size !== ids.length) fields.committeeIds = 'invalid';
      else out.committeeIds = [...ids];
    }
    if (has('scoreItems')) {
      const items = Array.isArray(given.scoreItems) ? given.scoreItems : null;
      if (!items || items.length > LIMITS.scoreItems) fields.scoreItems = 'invalid';
      else {
        out.scoreItems = items.map((x, i) => {
          const at = `scoreItems.${i}`;
          if (!isPlain(x) || Object.keys(x).some((k) => !ITEM_KEYS.includes(k))) {
            fields[at] = 'invalid';
            return null;
          }
          const name = AR.pair(x.name, LIMITS.name);
          if (typeof x.key !== 'string' || !ITEM_KEY.test(x.key)) fields[`${at}.key`] = 'invalid';
          if (AR.nameCheck(name, { settings, required: true })) fields[`${at}.name`] = 'required';
          if (typeof x.max !== 'number' || !Number.isFinite(x.max) || x.max <= 0 || x.max > LIMITS.maxScore) fields[`${at}.max`] = 'invalid';
          const weight = x.weight === undefined ? 1 : x.weight;
          if (typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0 || weight > LIMITS.weight) fields[`${at}.weight`] = 'invalid';
          return { key: x.key, name, max: x.max, weight };
        });
        const keys = out.scoreItems.filter(Boolean).map((x) => x.key);
        if (new Set(keys).size !== keys.length) fields.scoreItems = 'duplicate';
      }
    }
    if (has('passScore')) {
      const v = given.passScore;
      if (v === null) out.passScore = null;
      else if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > LIMITS.passScore) fields.passScore = 'invalid';
      else out.passScore = v;
    }
    if (has('privacyNotice')) {
      if (!isPlain(given.privacyNotice) || Object.keys(given.privacyNotice).some((k) => !['en', 'th'].includes(k))) fields.privacyNotice = 'invalid';
      else out.privacyNotice = AR.pair(given.privacyNotice, R.NOTICE_MAX, true);
    }
    if (has('programmes')) {
      const list = Array.isArray(given.programmes) ? given.programmes : null;
      const known = lists();
      const inList = (name, v) => known[name].some((x) => x.key === v);
      if (!list || list.length > LIMITS.programmes) fields.programmes = 'invalid';
      else {
        out.programmes = list.map((p, i) => {
          const at = `programmes.${i}`;
          if (!isPlain(p) || Object.keys(p).some((k) => !PROGRAMME_KEYS.includes(k))) {
            fields[at] = 'invalid';
            return null;
          }
          const row = { id: null, curriculumId: null, majorId: null, level: null, programType: null, seats: 0, waitlist: 0, minQualification: null };
          if (p.id !== undefined && p.id !== null) {
            if (typeof p.id !== 'string' || !R.IDS.programme.test(p.id)) fields[`${at}.id`] = 'unknown';
            else row.id = p.id;
          }
          if (typeof p.curriculumId !== 'string' || !CURRICULUM_ID.test(p.curriculumId)) fields[`${at}.curriculumId`] = p.curriculumId ? 'unknown' : 'required';
          else row.curriculumId = p.curriculumId;
          if (p.majorId !== undefined && p.majorId !== null && p.majorId !== '') {
            const major = svc.text(p.majorId, LIMITS.major);
            if (typeof p.majorId !== 'string' || !major) fields[`${at}.majorId`] = 'invalid';
            else row.majorId = major;
          }
          for (const [k, name] of [['level', 'level'], ['programType', 'programType'], ['minQualification', 'qualification']]) {
            if (p[k] === undefined || p[k] === null || p[k] === '') continue;
            if (typeof p[k] !== 'string' || !inList(name, p[k])) fields[`${at}.${k}`] = 'invalid';
            else row[k] = p[k];
          }
          for (const k of ['seats', 'waitlist']) {
            if (p[k] === undefined) continue;
            if (!Number.isInteger(p[k]) || p[k] < 0 || p[k] > LIMITS.seats) fields[`${at}.${k}`] = 'invalid';
            else row[k] = p[k];
          }
          return row;
        });
        const ids = out.programmes.filter((p) => p && p.id).map((p) => p.id);
        if (new Set(ids).size !== ids.length) fields.programmes = 'duplicate';
      }
    }
    if (has('documents')) {
      const list = Array.isArray(given.documents) ? given.documents : null;
      if (!list || list.length > LIMITS.documents) fields.documents = 'invalid';
      else {
        out.documents = list.map((d, i) => {
          const at = `documents.${i}`;
          if (!isPlain(d) || Object.keys(d).some((k) => !DOCUMENT_KEYS.includes(k))) {
            fields[at] = 'invalid';
            return null;
          }
          const name = AR.pair(d.name, LIMITS.name);
          if (typeof d.key !== 'string' || !ITEM_KEY.test(d.key)) fields[`${at}.key`] = 'invalid';
          if (AR.nameCheck(name, { settings, required: true })) fields[`${at}.name`] = 'required';
          if (d.required !== undefined && typeof d.required !== 'boolean') fields[`${at}.required`] = 'invalid';
          return { key: d.key, name, required: d.required === true };
        });
        const keys = out.documents.filter(Boolean).map((d) => d.key);
        if (new Set(keys).size !== keys.length) fields.documents = 'duplicate';
      }
    }
    const merged = { ...(current || {}), ...out };
    const order = [['opensAt', 'closesAt', false], ['closesAt', 'announceAt', true], ['announceAt', 'confirmBy', true]];
    for (const [a, b, equalOk] of order) {
      if (fields[a] || fields[b] || !merged[a] || !merged[b]) continue;
      const x = Date.parse(merged[a]);
      const y = Date.parse(merged[b]);
      if (y < x || (!equalOk && y === x)) fields[b] = 'order';
    }
    return { fields, value: out };
  }

  async function checkReferences(value, unitId, fields) {
    if (value.programmes) {
      const allowed = new Set(tree().descendants(unitId));
      const seen = new Map();
      for (const [i, p] of value.programmes.entries()) {
        if (!p || !p.curriculumId) continue;
        if (!seen.has(p.curriculumId)) seen.set(p.curriculumId, await db.getCurriculum(p.curriculumId));
        const c = seen.get(p.curriculumId);
        if (!c) fields[`programmes.${i}.curriculumId`] = unitId === tree().rootId ? 'unknown' : 'out_of_scope';
        else if (!allowed.has(c.unitId || tree().rootId)) fields[`programmes.${i}.curriculumId`] = 'out_of_scope';
      }
    }
    if (value.committeeIds && value.committeeIds.length) {
      const people = await svc.namesOf(value.committeeIds);
      for (const id of value.committeeIds) {
        const u = people.get(id);
        if (!u || !rights.reviews(u, unitId)) {
          fields.committeeIds = 'not_allowed';
          break;
        }
      }
    }
  }

  svc.readRound = readRound;
  svc.checkReferences = checkReferences;
  svc.writeParts = (round, value) => writeParts(round, value);

  const roundOf = async (id) => (typeof id === 'string' && R.IDS.round.test(id) ? svc.adb().getRound(id) : null);
  const mustManage = (user, round) => {
    if (!round || !rights.managesUnit(user, round.unitId)) throw svc.fail(404, 'not_found');
    return round;
  };
  const needAny = (user) => {
    if (!rights.managesAny(user)) throw svc.fail(403, 'forbidden');
  };
  const sentCount = (roundId) => svc.adb().countApplications({ roundId, numbered: true });
  const audit = (action, round, user, detail = {}) => svc.adb().addAdmissionsAudit({ action, roundId: round.id, by: user ? user.id : 'system', detail: { code: round.code, ...detail } });
  svc.roundAudit = audit;

  const summary = (r) => ({
    id: r.id, code: r.code, name: r.name, kind: r.kind, unitId: r.unitId, unit: unitName(r.unitId), status: r.status,
    opensAt: r.opensAt, closesAt: r.closesAt, announceAt: r.announceAt, confirmBy: r.confirmBy, version: r.version,
  });

  async function full(round, extra = {}) {
    const adb = svc.adb();
    const [programmes, documents, sent] = await Promise.all([adb.listProgrammes(round.id), adb.listRoundDocuments(round.id), sentCount(round.id)]);
    const people = await svc.namesOf(round.committeeIds);
    const curricula = await Promise.all([...new Set(programmes.map((p) => p.curriculumId).filter(Boolean))].map((id) => db.getCurriculum(id)));
    const curById = new Map(curricula.filter(Boolean).map((c) => [c.id, c]));
    return {
      round: {
        ...summary(round), academicYear: round.academicYear || null, committeeIds: round.committeeIds, scoreItems: round.scoreItems, passScore: round.passScore, privacyNotice: round.privacyNotice || { en: '', th: '' },
        createdAt: round.createdAt, updatedAt: round.updatedAt,
      },
      programmes: programmes.map((p) => {
        const c = curById.get(p.curriculumId);
        return { ...shapeProgramme(p), curriculum: c ? { id: c.id, code: c.code, name: c.name, active: c.active !== false } : null };
      }),
      documents: documents.map(shapeDocument),
      committee: round.committeeIds.map((id) => {
        const u = people.get(id);
        return { id, name: u ? u.name || '' : '', live: Boolean(u) && rights.reviews(u, round.unitId) };
      }),
      sent,
      locked: sent > 0 || round.status === 'done',
      ...(round.status === 'open' ? { closing: await openCounts(round.id) } : {}),
      ...extra,
    };
  }

  const COMMITTEE_STATUSES = ['open', 'closed', 'reviewing', 'announced', 'done'];
  const committeeRounds = async (user, filter, { limit, offset }) => {
    const review = require('./review').forCtx(ctx);
    const status = filter.status ? [filter.status].filter((x) => COMMITTEE_STATUSES.includes(x)) : COMMITTEE_STATUSES;
    const list = status.length ? (await svc.adb().listRounds({ ...filter, status, limit: R.LIMIT })).filter((r) => review.member(user, r)) : [];
    return { items: list.slice(offset, offset + limit).map((r) => ({ id: r.id, code: r.code, name: r.name, status: r.status })), total: list.length, limit, offset, committee: true };
  };

  svc.list = async (user, query) => {
    const committee = !rights.managesAny(user) && rights.has(user, 'admissions.review');
    if (!committee) needAny(user);
    const unitId = svc.get(query, 'unitId');
    if (unitId && !svc.idOf(unitId)) throw svc.fail(404, 'not_found');
    const unitIds = committee ? null : svc.unitScope(user, ['admissions.manage'], unitId);
    const status = svc.get(query, 'status');
    if (status && !R.ROUND_STATUSES.includes(status)) throw svc.invalid({ status: 'invalid' });
    const kind = svc.get(query, 'kind');
    if (kind && !R.ROUND_KINDS.includes(kind)) throw svc.invalid({ kind: 'invalid' });
    const code = svc.get(query, 'code').trim().toUpperCase();
    if (code && !CODE.test(code)) throw svc.invalid({ code: 'invalid' });
    const { limit, offset } = svc.pageOf(query);
    const filter = { ...(unitIds ? { unitIds } : {}), ...(status ? { status } : {}), ...(kind ? { kind } : {}), ...(code ? { code } : {}) };
    if (committee) return committeeRounds(user, filter, { limit, offset });
    const adb = svc.adb();
    const [items, total] = await Promise.all([adb.listRounds({ ...filter, limit, offset }), adb.countRounds(filter)]);
    const scope = svc.scopeOf(user, ['admissions.manage']);
    const units = tree().list.filter((u) => u.active !== false && (scope === null || scope.includes(u.id))).slice(0, 500).map((u) => ({ id: u.id, name: u.name, kind: u.kind, code: u.code || '' }));
    return { items: items.map(summary), total, limit, offset, units, kinds: R.ROUND_KINDS, statuses: R.ROUND_STATUSES, root: rights.managesRoot(user), yearEra: AR.settingsOf(settings).yearEra };
  };

  svc.options = async (user, unitId) => {
    if (!unitId || !tree().byId.has(unitId) || !rights.managesUnit(user, unitId)) throw svc.fail(404, 'not_found');
    const under = [...tree().descendants(unitId)];
    const all = await db.listCurricula(unitId === tree().rootId ? {} : { unitIds: under });
    return {
      curricula: all.slice(0, 1000).map((c) => ({ id: c.id, code: c.code, name: c.name, unitId: c.unitId || null, active: c.active !== false })),
      lists: lists(),
      kinds: R.ROUND_KINDS,
      maxChoices: svc.config().maxChoices,
    };
  };

  svc.round = async (user, id) => {
    needAny(user);
    const round = mustManage(user, await roundOf(id));
    return full(round, { options: await svc.options(user, round.unitId) });
  };

  svc.idemOf = (body) => {
    const key = body && typeof body.idemKey === 'string' ? body.idemKey : '';
    if (!IDEM.test(key)) throw svc.invalid({ idemKey: 'invalid' });
    const rest = { ...body };
    delete rest.idemKey;
    return { key, hash: sha(rest) };
  };

  async function writeParts(round, value) {
    const adb = svc.adb();
    try {
      if (value.programmes) await adb.replaceProgrammes(round.id, value.programmes);
      if (value.documents) await adb.saveRoundDocuments(round.id, value.documents.map((d) => ({ ...d, purpose: 'student' })));
    } catch (err) {
      if (svc.conflict(err) && err.field === 'programme_used') throw svc.fail(409, 'programme_used');
      if (svc.conflict(err) && err.field === 'programme') throw svc.invalid({ programmes: 'unknown' });
      if (svc.conflict(err)) throw svc.fail(409, 'round_changed');
      throw err;
    }
  }

  svc.create = async (user, body) => {
    needAny(user);
    const given = svc.bodyOf(body, [...ROUND_KEYS, 'idemKey']);
    const idem = svc.idemOf(given);
    const idemHash = `${user.id}|${idem.hash}`;
    const adb = svc.adb();
    const replayed = (row) => {
      if (row.idemKey !== idem.key || row.idemHash !== idemHash) throw svc.fail(409, 'idempotency_mismatch');
      return full(mustManage(user, row));
    };
    const { fields, value } = readRound(given);
    if (value.programmes && value.programmes.some((p) => p && p.id)) fields.programmes = 'unknown';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    if (!rights.managesUnit(user, value.unitId)) throw svc.fail(404, 'not_found');
    const seen = await adb.getRoundByCode(value.code);
    if (seen && seen.idemKey === idem.key) return replayed(seen);
    if (seen) throw svc.fail(409, 'code_taken');
    await checkReferences(value, value.unitId, fields);
    if (fields.committeeIds) throw svc.fail(400, 'committee_not_allowed');
    if (Object.keys(fields).length) throw svc.invalid(fields);
    const id = R.newId('ar');
    let saved;
    try {
      saved = await adb.saveRound({
        id, code: value.code, unitId: value.unitId, name: value.name, kind: value.kind, academicYear: value.academicYear || null, opensAt: value.opensAt || null, closesAt: value.closesAt || null,
        announceAt: value.announceAt || null, confirmBy: value.confirmBy || null, status: 'draft', committeeIds: value.committeeIds || [], scoreItems: value.scoreItems || [],
        passScore: value.passScore === undefined ? null : value.passScore, privacyNotice: value.privacyNotice || { en: '', th: '' },
        idemKey: idem.key, idemHash, createdBy: user.id,
      }, { expectedVersion: 0 });
    } catch (err) {
      if (svc.conflict(err) && (err.field === 'idempotency_mismatch' || err.field === 'idem')) throw svc.fail(409, 'idempotency_mismatch');
      if (svc.conflict(err) && err.field === 'code') {
        const again = await adb.getRoundByCode(value.code);
        if (again && again.idemKey === idem.key) return replayed(again);
        throw svc.fail(409, 'code_taken');
      }
      throw err;
    }
    if (saved.id !== id) return replayed(saved);
    await writeParts(saved, value);
    await audit('round.created', saved, user);
    return full(saved);
  };

  svc.update = async (user, id, body) => {
    needAny(user);
    const given = svc.bodyOf(body, [...ROUND_KEYS.filter((k) => k !== 'unitId'), 'version']);
    const cur = mustManage(user, await roundOf(id));
    if (!Number.isInteger(given.version) || given.version < 1) throw svc.invalid({ version: 'invalid' });
    if (given.version !== cur.version) throw svc.fail(409, 'round_changed');
    const { version, ...rest } = given;
    const adb = svc.adb();
    const { fields, value } = readRound(rest, { current: cur });
    if (Object.keys(fields).length) throw svc.invalid(fields);
    const sent = await sentCount(cur.id);
    if (sent > 0 || cur.status === 'done') {
      const [programmes, documents] = await Promise.all([adb.listProgrammes(cur.id), adb.listRoundDocuments(cur.id)]);
      const now = { ...cur, programmes: programmes.map(shapeProgramme).map((p) => ({ ...p })), documents: documents.map(shapeDocument) };
      const next = { ...value };
      if (next.programmes) next.programmes = next.programmes.map((p) => ({ ...p }));
      if (next.programmes && next.programmes.some((p) => !p.id)) next.programmes = next.programmes.map((p) => ({ ...p, id: p.id || 'new' }));
      const changed = Object.fromEntries(Object.entries(next).filter(([k, v]) => !same(v, now[k])));
      const problem = lockProblem(now, changed, svc.clock());
      if (problem) throw svc.fail(409, 'round_locked', { field: problem });
    }
    if (cur.status !== 'draft' && value.code !== undefined && value.code !== cur.code) throw svc.fail(409, 'round_locked', { field: 'code' });
    await checkReferences(value, cur.unitId, fields);
    if (fields.committeeIds) throw svc.fail(400, 'committee_not_allowed');
    if (Object.keys(fields).length) throw svc.invalid(fields);
    if (cur.status !== 'draft' && value.committeeIds && !value.committeeIds.length) throw svc.fail(409, 'committee_missing');
    const { programmes, documents, ...roundPart } = value;
    let saved;
    try {
      saved = await adb.saveRound({ ...cur, ...roundPart }, { expectedVersion: cur.version });
    } catch (err) {
      if (svc.conflict(err) && err.field === 'code') throw svc.fail(409, 'code_taken');
      if (svc.conflict(err)) throw svc.fail(409, 'round_changed');
      throw err;
    }
    await writeParts(saved, { programmes, documents });
    await audit('round.saved', saved, user);
    return full(saved);
  };

  async function publishProblems(round) {
    const out = [];
    const adb = svc.adb();
    const [programmes, documents] = await Promise.all([adb.listProgrammes(round.id), adb.listRoundDocuments(round.id)]);
    if (!programmes.length) out.push('programmes_missing');
    const allowed = new Set(tree().descendants(round.unitId));
    for (const p of programmes) {
      const c = p.curriculumId ? await db.getCurriculum(p.curriculumId) : null;
      if (!c || c.active === false || !allowed.has(c.unitId || tree().rootId)) {
        out.push('curriculum_inactive');
        break;
      }
    }
    if (programmes.some((p) => !(p.seats >= 1))) out.push('no_seats');
    const people = await svc.namesOf(round.committeeIds);
    if (!round.committeeIds.some((id) => people.get(id) && rights.reviews(people.get(id), round.unitId))) out.push('committee_missing');
    if (!round.scoreItems.length) out.push('score_items_missing');
    const notice = round.privacyNotice || {};
    if (AR.nameCheck({ en: notice.en || '', th: notice.th || '' }, { settings, required: true })) out.push('privacy_notice_missing');
    const now = svc.clock();
    if (!DATES.every((k) => round[k]) || Date.parse(round.closesAt) <= now) out.push('dates_missing');
    if (!tree().byId.has(round.unitId) || tree().byId.get(round.unitId).active === false) out.push('unit_inactive');
    return { problems: out, documents };
  }

  svc.publish = async (user, id, body) => {
    needAny(user);
    const given = svc.bodyOf(body, ['version']);
    const cur = mustManage(user, await roundOf(id));
    if (!Number.isInteger(given.version) || given.version < 1) throw svc.invalid({ version: 'invalid' });
    if (given.version !== cur.version) throw svc.fail(409, 'round_changed');
    if (cur.status !== 'draft') throw svc.fail(409, 'not_draft');
    const { problems } = await publishProblems(cur);
    if (problems.length) throw svc.fail(409, problems[0], { problems });
    let saved;
    try {
      saved = await svc.adb().saveRound({ ...cur, status: 'open' }, { expectedVersion: cur.version });
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'round_changed');
      throw err;
    }
    await audit('round.opened', saved, user);
    return full(saved);
  };

  const openCounts = async (roundId) => {
    const [sent, drafts] = await Promise.all([['sent', 'reviewing'], ['draft']].map((status) => svc.adb().countApplications({ roundId, status })));
    return { sent, drafts };
  };

  const current = async (user, id, given, status, refusal) => {
    const cur = mustManage(user, await roundOf(id));
    if (!Number.isInteger(given.version) || given.version < 1) throw svc.invalid({ version: 'invalid' });
    if (given.version !== cur.version) throw svc.fail(409, 'round_changed');
    if (cur.status !== status) throw svc.fail(409, refusal);
    return cur;
  };

  svc.closeNow = async (user, id, body) => {
    needAny(user);
    const given = svc.bodyOf(body, ['version', 'sent', 'drafts']);
    const cur = await current(user, id, given, 'open', 'not_open');
    const counts = await openCounts(cur.id);
    if (given.sent !== counts.sent || given.drafts !== counts.drafts) throw svc.fail(409, 'counts_changed', counts);
    let saved;
    try {
      saved = await svc.adb().saveRound({ ...cur, status: 'closed', closesAt: new Date(svc.clock()).toISOString() }, { expectedVersion: cur.version });
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'round_changed');
      throw err;
    }
    await audit('round.closed', saved, user, counts);
    return full(saved);
  };

  svc.remove = async (user, id, body) => {
    needAny(user);
    const given = svc.bodyOf(body, ['version']);
    const cur = await current(user, id, given, 'draft', 'not_draft');
    try {
      await svc.adb().deleteRound(cur.id, { expectedVersion: cur.version });
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, err.field === 'applications' ? 'has_applications' : 'round_changed');
      throw err;
    }
    await audit('round.deleted', cur, user);
    return { deleted: true };
  };

  svc.reviewers = async (user, query) => {
    needAny(user);
    const unitId = svc.get(query, 'unitId');
    if (!unitId || !tree().byId.has(unitId) || !rights.managesUnit(user, unitId)) throw svc.fail(404, 'not_found');
    const q = svc.text(svc.get(query, 'q'), 60);
    const roleIds = access.roles().filter((r) => (r.permissions || []).includes('admissions.review')).map((r) => r.id);
    const out = new Map();
    for (const roleId of roleIds) {
      for (const u of await db.listUsers({ roleId, roleScopeUnitIds: rights.chainOf(unitId), q, active: true, limit: 200 })) {
        if (!out.has(u.id) && rights.reviews(u, unitId)) out.set(u.id, { id: u.id, name: u.name || '' });
        if (out.size >= 20) break;
      }
      if (out.size >= 20) break;
    }
    return { items: [...out.values()].sort((x, y) => x.name.localeCompare(y.name)).slice(0, 20) };
  };

  svc.closeDue = () => closeDue(svc.adb(), svc.clock());

  svc.session = (user) => {
    const manage = rights.managesAny(user);
    return {
      office: rights.any(user),
      manage,
      root: rights.managesRoot(user),
      rights: Object.fromEntries(RIGHTS.map((r) => [r.split('.')[1], rights.has(user, r)])),
    };
  };

  return svc;
}

function forCtx(ctx) {
  if (!cache.has(ctx)) cache.set(ctx, createRounds(ctx));
  return cache.get(ctx);
}

module.exports = { forCtx, createRounds, closeDue, lockProblem, RIGHTS, LIMITS, CODE };
