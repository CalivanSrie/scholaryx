'use strict';

const crypto = require('node:crypto');
const { sha, addDays } = require('../exams/common');

const KINDS = ['access', 'correction', 'erasure', 'restriction', 'objection', 'portability', 'other'];
const STATUSES = ['open', 'in_progress', 'answered', 'refused', 'withdrawn'];
const REASONS = ['legal_duty', 'contract', 'unfounded', 'other'];
const ID = /^pr_[0-9a-f-]{36}$/;
const IDEM_KEY = /^[A-Za-z0-9_-]{16,64}$/;
const BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const TEXT_MAX = 3000;
const OWN_MAX = 50;
const ACCESS_DAYS = 30;
const OPEN = new Set(['open', 'in_progress']);
const RETRIES = 4;

const newRef = () => {
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i += 1) out += BASE32[bytes[i] & 31];
  return `PR-${out}`;
};

module.exports = function requests(svc) {
  const { db } = svc;

  svc.requestId = (id) => (typeof id === 'string' && ID.test(id) ? id : null);
  svc.newRequestRef = newRef;
  svc.daysToAnswer = (kind) => {
    const days = svc.config().requestDays;
    return kind === 'access' ? Math.min(ACCESS_DAYS, days) : days;
  };

  const textOf = (v, path, required) => {
    if (v === undefined || v === null || v === '') {
      if (required) throw svc.invalid({ [path]: 'required' });
      return '';
    }
    if (typeof v !== 'string') throw svc.invalid({ [path]: 'invalid' });
    const text = svc.long(v, TEXT_MAX + 1);
    if (Array.from(text).length > TEXT_MAX) throw svc.invalid({ [path]: 'too_long' });
    if (required && !text) throw svc.invalid({ [path]: 'required' });
    return text;
  };

  const ownItem = (r) => ({
    id: r.id, ref: r.ref, kind: r.kind, status: r.status, dueOn: r.dueOn, createdAt: r.createdAt, closedAt: r.closedAt, version: r.version,
    text: svc.unseal(r.sealed), answer: svc.unseal(r.answerSealed), refusedReason: r.refusedReason,
  });

  svc.myRequests = async (user) => {
    if (!svc.requestsOn()) return [];
    return (await db.listPrivacyRequests({ userId: user.id, limit: OWN_MAX })).map(ownItem);
  };

  svc.fileRequest = async (user, body) => {
    const given = svc.body(body, ['kind', 'text', 'idemKey']);
    if (!KINDS.includes(given.kind)) throw svc.invalid({ kind: 'invalid' });
    const text = textOf(given.text, 'text', false);
    let idem = null;
    if (given.idemKey !== undefined) {
      if (typeof given.idemKey !== 'string' || !IDEM_KEY.test(given.idemKey)) throw svc.invalid({ idemKey: 'invalid' });
      idem = { key: given.idemKey, hash: sha({ kind: given.kind, text }) };
      const before = await db.findPrivacyRequestByIdem({ userId: user.id, idemKey: idem.key });
      if (before) {
        if (before.idemHash !== idem.hash) throw svc.fail(409, 'idempotency_mismatch');
        return { request: ownItem(before), existing: true };
      }
    }
    if (await db.countPrivacyRequests({ userId: user.id, kind: given.kind, open: true })) throw svc.fail(409, 'request_open');
    const now = svc.nowIso();
    const dueOn = addDays(svc.today(), svc.daysToAnswer(given.kind));
    const sealed = text ? svc.seal(text) : '';
    for (let attempt = 0; attempt < RETRIES; attempt += 1) {
      try {
        const r = await db.savePrivacyRequest({
          id: svc.newId('pr'), ref: newRef(), userId: user.id, kind: given.kind, sealed, status: 'open', dueOn, answerSealed: '', refusedReason: null, handledBy: null,
          idemKey: idem ? idem.key : null, idemHash: idem ? idem.hash : null, createdAt: now, updatedAt: now, closedAt: null,
        }, { expectedVersion: 0 });
        return { request: ownItem(r) };
      } catch (err) {
        if (!svc.conflict(err)) throw err;
        if (err.field === 'open') throw svc.fail(409, 'request_open');
        if (err.field === 'idem' && idem) {
          const won = await db.findPrivacyRequestByIdem({ userId: user.id, idemKey: idem.key });
          if (won && won.idemHash === idem.hash) return { request: ownItem(won), existing: true };
          throw svc.fail(409, 'idempotency_mismatch');
        }
      }
    }
    throw svc.fail(409, 'request_changed');
  };

  const save = async (cur, patch) => {
    try {
      return await db.savePrivacyRequest({ ...cur, ...patch, updatedAt: svc.nowIso() }, { expectedVersion: cur.version });
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'request_changed');
      throw err;
    }
  };

  svc.withdrawRequest = async (user, id, body) => {
    const given = svc.body(body, ['version']);
    const version = svc.versionOf(given);
    const rid = svc.requestId(id);
    const cur = rid ? await db.getPrivacyRequest(rid) : null;
    if (!cur || cur.userId !== user.id) throw svc.fail(404, 'not_found');
    if (cur.version !== version || !OPEN.has(cur.status)) throw svc.fail(409, 'request_changed');
    const now = svc.nowIso();
    return { request: ownItem(await save(cur, { status: 'withdrawn', closedAt: now })) };
  };

  const officeItem = (r, people, today) => {
    const who = (id) => (id && people.has(id) ? svc.person(people.get(id)) : null);
    return {
      id: r.id, ref: r.ref, kind: r.kind, status: r.status, dueOn: r.dueOn, createdAt: r.createdAt, closedAt: r.closedAt, version: r.version, refusedReason: r.refusedReason,
      requester: who(r.userId), handledBy: who(r.handledBy), overdue: OPEN.has(r.status) && r.dueOn < today,
    };
  };

  svc.officeRequests = async (user, query) => {
    const { limit, offset } = svc.pageOf(query);
    const status = svc.get(query, 'status');
    const kind = svc.get(query, 'kind');
    if (status && status !== 'active' && !STATUSES.includes(status)) throw svc.invalid({ status: 'invalid' });
    if (kind && !KINDS.includes(kind)) throw svc.invalid({ kind: 'invalid' });
    const filter = { ...(status === 'active' ? { open: true } : status ? { status } : {}), ...(kind ? { kind } : {}) };
    const list = await db.listPrivacyRequests({ ...filter, sort: 'due', limit, offset });
    const people = await svc.namesOf(list.flatMap((r) => [r.userId, r.handledBy]));
    const today = svc.today();
    return { items: list.map((r) => officeItem(r, people, today)), total: await db.countPrivacyRequests(filter) };
  };

  svc.requestForOffice = async (id) => {
    const rid = svc.requestId(id);
    const r = rid ? await db.getPrivacyRequest(rid) : null;
    if (!r) throw svc.fail(404, 'not_found');
    return r;
  };

  const fullItem = async (r) => {
    const people = await svc.namesOf([r.userId, r.handledBy]);
    return { ...officeItem(r, people, svc.today()), text: svc.unseal(r.sealed), answer: svc.unseal(r.answerSealed) };
  };

  svc.officeRequest = async (user, id) => {
    const r = await svc.requestForOffice(id);
    const requester = await db.findUserById(r.userId);
    await require('../access-log').log(svc.ctx, { viewer: user, what: 'privacy.request', ref: r.id, subjects: [{ id: r.userId, unitId: requester ? requester.orgUnitId || null : null }] });
    return { request: await fullItem(r), exportReady: svc.exportReady() };
  };

  const handleable = (user, r, version) => {
    if (r.userId === user.id) throw svc.fail(403, 'own_request');
    if (r.version !== version || !OPEN.has(r.status)) throw svc.fail(409, 'request_changed');
  };

  svc.readStatus = (given) => {
    const version = svc.versionOf(given);
    if (given.status !== 'in_progress') throw svc.invalid({ status: 'invalid' });
    return version;
  };

  svc.setRequestStatus = async (user, id, given) => {
    const version = svc.readStatus(given);
    const cur = await svc.requestForOffice(id);
    handleable(user, cur, version);
    if (cur.status !== 'open') throw svc.fail(409, 'request_changed');
    return { request: await fullItem(await save(cur, { status: 'in_progress', handledBy: user.id })) };
  };

  svc.readAnswer = (given) => {
    const version = svc.versionOf(given);
    const refused = given.refusedReason !== undefined && given.refusedReason !== null && given.refusedReason !== '';
    if (refused && !REASONS.includes(given.refusedReason)) throw svc.invalid({ refusedReason: 'invalid' });
    const answer = textOf(given.answer, 'answer', !refused);
    return { version, answer, refusedReason: refused ? given.refusedReason : null };
  };

  svc.answerRequest = async (user, id, v) => {
    const cur = await svc.requestForOffice(id);
    handleable(user, cur, v.version);
    const now = svc.nowIso();
    const r = await save(cur, {
      status: v.refusedReason ? 'refused' : 'answered', answerSealed: v.answer ? svc.seal(v.answer) : '', refusedReason: v.refusedReason, handledBy: user.id, closedAt: now,
    });
    svc.audit({ action: v.refusedReason ? 'privacy_request_refused' : 'privacy_request_answered', name: `${r.id} ${r.ref} kind=${r.kind}${v.refusedReason ? ` reason=${v.refusedReason}` : ''}` }, user);
    return { request: await fullItem(r) };
  };

  svc.exportReady = () => {
    if (!svc.featureOn('dataExport') || !svc.ctx || !svc.ctx.db) return false;
    try {
      return require('../data-export').forCtx(svc.ctx).on() === true;
    } catch {
      return false;
    }
  };

  svc.prepareExport = async (user, id, version) => {
    if (!svc.exportReady()) throw svc.fail(404, 'not_found');
    const cur = await svc.requestForOffice(id);
    if (cur.userId === user.id) throw svc.fail(403, 'own_request');
    if (cur.version !== version || cur.status === 'withdrawn' || cur.status === 'refused') throw svc.fail(409, 'request_changed');
    await require('../data-export').prepareFor(svc.ctx, { userId: cur.userId, by: user });
    return { request: await fullItem(cur) };
  };
};

module.exports.KINDS = KINDS;
module.exports.REASONS = REASONS;
module.exports.STATUSES = STATUSES;
