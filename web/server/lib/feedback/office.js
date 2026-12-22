'use strict';

const crypto = require('node:crypto');
const R = require('./rules');

module.exports = function office(svc) {
  const { db, access } = svc;
  const UNITS_MAX = 300;
  const NEXT = { new: ['in_review', 'closed'], in_review: ['closed'], answered: ['in_review', 'closed'], closed: ['in_review'] };

  const editing = async (user, id) => {
    const item = await svc.itemOf(id);
    if (!item || !svc.rights.office(user, item)) throw svc.fail(404, 'not_found');
    return item;
  };
  const plain = (body) => (body && typeof body === 'object' && !Array.isArray(body) ? body : {});
  const versionOf = (body) => {
    if (!Number.isInteger(plain(body).version) || body.version < 1) throw svc.invalid({ version: 'invalid' });
    return body.version;
  };
  const save = async (item, version, change) => {
    try {
      return await db.saveFeedback({ ...item, ...change }, { expectedVersion: version });
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'feedback_changed');
      throw err;
    }
  };
  const scopeOf = (user, unitId = '') => {
    if (!svc.rights.managesAny(user)) throw svc.fail(403, 'forbidden');
    return svc.unitScope(user, ['feedback.manage'], unitId);
  };
  const dateOf = (v, name) => {
    if (!v) return '';
    if (!R.isDate(v)) throw svc.invalid({ [name]: 'invalid' });
    return v;
  };

  const rowOf = (f, people) => {
    const p = f.senderId ? people.get(f.senderId) : null;
    return {
      id: f.id, unitId: f.unitId, topic: f.topic, subject: f.subject, createdOn: f.createdOn, anonymous: f.anonymous,
      sender: f.anonymous ? null : { name: (p && p.name) || '', studentId: (p && p.studentId) || '' }, status: f.status, replies: f.replies.map((r) => ({ on: r.on })),
    };
  };

  svc.officeUnits = (user) => {
    const tree = access.tree();
    const scope = svc.unitScope(user, ['feedback.manage']);
    const list = scope === null ? tree.list : scope.map((id) => tree.byId.get(id)).filter(Boolean);
    return list.filter((u) => u.active !== false)
      .sort((a, b) => (a.id === tree.rootId ? -1 : b.id === tree.rootId ? 1 : 0) || String((a.name && a.name.en) || '').localeCompare(String((b.name && b.name.en) || '')) || a.id.localeCompare(b.id))
      .slice(0, UNITS_MAX).map((u) => ({ id: u.id, name: u.name, kind: u.kind }));
  };

  svc.officeList = async (user, query) => {
    const unitIds = scopeOf(user, svc.get(query, 'unitId'));
    const status = svc.get(query, 'status');
    if (status && !R.STATUSES.includes(status)) throw svc.invalid({ status: 'invalid' });
    const topic = svc.get(query, 'topic');
    const anonymous = svc.get(query, 'anonymous');
    if (anonymous && !['true', 'false'].includes(anonymous)) throw svc.invalid({ anonymous: 'invalid' });
    const from = dateOf(svc.get(query, 'from'), 'from');
    const to = dateOf(svc.get(query, 'to'), 'to');
    const q = R.clean(svc.get(query, 'q')).slice(0, 100);
    const { limit, offset } = svc.pageOf(query);
    const base = { ...(unitIds ? { unitIds } : {}), ...(topic ? { topic } : {}), ...(anonymous ? { anonymous: anonymous === 'true' } : {}), ...(q ? { q } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}) };
    const filter = { ...base, ...(status ? { status } : {}) };
    const list = await db.listFeedback({ ...filter, limit, offset });
    const people = await svc.namesOf(list.map((f) => f.senderId));
    const counts = { new: 0, in_review: 0, answered: 0, closed: 0 };
    for (const r of await db.feedbackCounts({ ...(unitIds ? { unitIds } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}) })) counts[r.status] = (counts[r.status] || 0) + r.count;
    return { items: list.map((f) => rowOf(f, people)), total: await db.countFeedback(filter), counts, units: svc.officeUnits(user), topics: svc.allTopics() };
  };

  svc.officeItem = async (user, id) => {
    const item = await editing(user, id);
    const people = await svc.namesOf([item.senderId, ...item.replies.map((r) => r.byId)]);
    return {
      item: {
        ...rowOf(item, people), text: item.text, closedReason: item.closedReason, closedOn: item.closedOn, version: item.version, topicName: svc.topicName(item.topic), unitName: svc.unitName(item.unitId),
        replies: item.replies.map((r) => ({ id: r.id, text: r.text, on: r.on, at: r.at, by: { name: (people.get(r.byId) || {}).name || '' } })),
      },
    };
  };

  svc.reply = async (user, id, body) => {
    const item = await editing(user, id);
    const version = versionOf(body);
    const text = R.clean(body.text, { multiline: true });
    if (!text) throw svc.invalid({ text: 'required' });
    if (R.length(text) > R.TEXT_MAX) throw svc.invalid({ text: 'too_long' });
    if (item.status === 'closed') throw svc.fail(409, 'closed');
    if (item.replies.length >= R.REPLIES_MAX) throw svc.invalid({ text: 'too_many_replies' });
    const reply = { id: `fbr_${crypto.randomUUID()}`, text, byId: user.id, on: svc.today(), at: svc.nowIso() };
    const saved = await save(item, version, { replies: [...item.replies, reply], status: 'answered', updatedAt: reply.at });
    svc.audit({ action: 'feedback_answered', name: `${saved.id} ${saved.unitId}` }, user);
    return svc.officeItem(user, saved.id);
  };

  svc.setStatus = async (user, id, body) => {
    const item = await editing(user, id);
    const version = versionOf(body);
    const status = typeof body.status === 'string' ? body.status : '';
    const reason = body.closedReason === undefined || body.closedReason === null ? null : body.closedReason;
    if (!['in_review', 'closed'].includes(status)) throw svc.invalid({ status: 'invalid' });
    if (status === 'closed' && !R.CLOSE_REASONS.includes(reason)) throw svc.invalid({ closedReason: 'invalid' });
    if (status !== 'closed' && reason !== null) throw svc.invalid({ closedReason: 'invalid' });
    if (item.status === 'closed' && status === 'closed') throw svc.fail(409, 'closed');
    if (!NEXT[item.status].includes(status)) throw svc.fail(409, 'feedback_changed');
    const today = svc.today();
    if (item.status === 'closed' && R.daysBetween(item.closedOn || today, today) > R.REOPEN_DAYS) throw svc.fail(409, 'reopen_closed');
    const at = svc.nowIso();
    const saved = await save(item, version, status === 'closed' ? { status, closedReason: reason, closedOn: today, updatedAt: at } : { status, closedReason: null, closedOn: null, updatedAt: at });
    if (status === 'closed') svc.audit({ action: 'feedback_closed', name: `${saved.id} ${saved.unitId} ${reason}` }, user);
    else if (item.status === 'closed') svc.audit({ action: 'feedback_reopened', name: `${saved.id} ${saved.unitId}` }, user);
    return svc.officeItem(user, saved.id);
  };

  svc.move = async (user, id, body) => {
    const item = await editing(user, id);
    const version = versionOf(body);
    const target = typeof body.unitId === 'string' ? body.unitId : '';
    if (!target) throw svc.invalid({ unitId: 'invalid' });
    const unit = access.tree().byId.get(target);
    if (!unit || !svc.rights.manages(user, target)) throw svc.fail(404, 'not_found');
    if (unit.active === false) throw svc.invalid({ unitId: 'invalid' });
    if (item.status === 'closed') throw svc.fail(409, 'closed');
    if (target === item.unitId) throw svc.invalid({ unitId: 'same_unit' });
    const saved = await save(item, version, { unitId: target, updatedAt: svc.nowIso() });
    svc.audit({ action: 'feedback_moved', name: `${saved.id} ${item.unitId} ${saved.unitId}` }, user);
    return svc.officeItem(user, saved.id);
  };

  svc.report = async (user, query) => {
    const unitIds = scopeOf(user, svc.get(query, 'unitId'));
    const from = dateOf(svc.get(query, 'from'), 'from');
    const to = dateOf(svc.get(query, 'to'), 'to');
    return { rows: await db.feedbackCounts({ ...(unitIds ? { unitIds } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}) }) };
  };
};
