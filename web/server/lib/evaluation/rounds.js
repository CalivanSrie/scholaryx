'use strict';

const crypto = require('node:crypto');
const AR = require('../academics/rules');
const { sha } = require('../exams/common');
const R = require('./rules');

const DRAFT_KEYS = ['termId', 'unitId', 'formKey', 'opensOn', 'closesOn', 'exemptSectionIds'];
const PAGE = 200;

module.exports = function rounds(svc) {
  const { db, access } = svc;
  const TYPE = 'evaluation.round';

  svc.pubRound = (r) => ({
    id: r.id, termId: r.termId, unitId: r.unitId, form: r.form ? { key: r.form.key, version: r.form.version, name: r.form.name, questions: r.form.questions } : null,
    opensOn: r.opensOn, closesOn: r.closesOn, opensAt: r.opensAt, closesAt: r.closesAt, minResponses: r.minResponses, exemptSectionIds: r.exemptSectionIds || [], sectionCount: r.sectionCount || 0,
    status: r.status, state: ['published', 'closed'].includes(r.status) ? svc.stateOf(r) : null, caseId: r.caseId || null, note: r.note || '', createdBy: r.createdBy, version: r.version,
    createdAt: r.createdAt, approvedAt: r.approvedAt || null, closedAt: r.closedAt || null,
  });

  async function targetsOf(round) {
    const tree = access.tree();
    if (!tree.byId.has(round.unitId)) return { unitIds: [], sectionIds: [] };
    const unitIds = [...tree.descendants(round.unitId)].sort();
    const exempt = new Set(round.exemptSectionIds || []);
    const sectionIds = [];
    for (let offset = 0; ; offset += PAGE) {
      const part = await db.listSections({ termId: round.termId, unitIds, limit: PAGE, offset });
      for (const s of part) if ((s.teacherIds || []).length && !exempt.has(s.id)) sectionIds.push(s.id);
      if (part.length < PAGE) break;
    }
    return { unitIds, sectionIds: sectionIds.sort() };
  }
  svc.targetsOf = targetsOf;

  const digestOf = (round, { unitIds, sectionIds }, minResponses) => sha({
    termId: round.termId, unitIds, form: round.form, opensOn: round.opensOn, closesOn: round.closesOn, minResponses, exemptSectionIds: [...(round.exemptSectionIds || [])].sort(), sectionIds,
  });

  const manageable = async (user, id) => {
    const round = await svc.roundOf(id);
    if (!round || !svc.rights.manages(user, round.unitId)) throw svc.fail(404, 'not_found');
    return round;
  };

  async function readDraft(user, body, current = null) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw svc.invalid({ body: 'invalid' });
    const fields = {};
    for (const k of Object.keys(body)) if (!DRAFT_KEYS.includes(k) && !(current && k === 'version')) fields[k] = 'unknown_setting';
    const pick = (k) => (body[k] === undefined && current ? current[k === 'formKey' ? 'form' : k] : body[k]);
    const termId = pick('termId');
    if (typeof termId !== 'string' || !AR.TERM_ID.test(termId) || !(await svc.termById(termId))) fields.termId = 'invalid';
    const unitId = pick('unitId');
    const tree = access.tree();
    if (typeof unitId !== 'string' || !tree.byId.has(unitId)) fields.unitId = 'invalid';
    else if (!svc.rights.manages(user, unitId)) throw svc.fail(404, 'not_found');
    let form = current ? current.form : null;
    if (body.formKey !== undefined || !current) {
      const f = typeof body.formKey === 'string' && R.FORM_KEY.test(body.formKey) ? await db.getEvaluationForm(body.formKey) : null;
      if (!f || !f.active) fields.formKey = 'invalid';
      else form = { key: f.key, version: f.version, name: f.name, questions: f.questions };
    }
    const opensOn = pick('opensOn');
    const closesOn = pick('closesOn');
    const today = svc.today();
    if (!AR.validDate(opensOn) || opensOn < R.addDays(today, 1)) fields.opensOn = 'invalid';
    if (!AR.validDate(closesOn) || (AR.validDate(opensOn) && (closesOn <= opensOn || R.daysBetween(opensOn, closesOn) > R.MAX_DAYS))) fields.closesOn = 'invalid';
    const exempt = pick('exemptSectionIds') === undefined || pick('exemptSectionIds') === null ? [] : pick('exemptSectionIds');
    if (!Array.isArray(exempt) || exempt.length > R.MAX_EXEMPT || exempt.some((x) => typeof x !== 'string' || !R.SECTION_ID.test(x))) fields.exemptSectionIds = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    const tz = svc.timezone();
    return {
      termId, unitId, form, opensOn, closesOn, opensAt: R.midnightIn(opensOn, tz), closesAt: R.midnightIn(R.addDays(closesOn, 1), tz), exemptSectionIds: [...new Set(exempt)].sort(),
    };
  }

  svc.createRound = async (user, body) => {
    if (!svc.rights.managesAny(user)) throw svc.fail(404, 'not_found');
    await svc.seed();
    const draft = await readDraft(user, body);
    const round = await db.saveEvaluationRound({
      ...draft, unitIds: [], minResponses: svc.config().minResponses, sectionIds: [], sectionCount: 0, status: 'draft', caseId: null, digest: '', note: '', editors: [user.id], createdBy: user.id,
    }, { expectedVersion: 0 });
    return { round: svc.pubRound(round) };
  };

  svc.updateRound = async (user, id, body) => {
    const round = await manageable(user, id);
    if (!R.EDITABLE.includes(round.status)) throw svc.fail(409, 'not_editable');
    if (!body || typeof body !== 'object' || body.version !== round.version) throw svc.fail(409, 'round_changed');
    const draft = await readDraft(user, body, round);
    try {
      const saved = await db.saveEvaluationRound({ ...round, ...draft, status: round.status === 'withdrawn' ? 'draft' : round.status, editors: [...new Set([...(round.editors || []), user.id])] },
        { expectedVersion: round.version });
      return { round: svc.pubRound(saved) };
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'round_changed');
      throw err;
    }
  };

  svc.listRounds = async (user, query) => {
    if (!svc.rights.managesAny(user)) throw svc.fail(svc.rights.viewsAny(user) ? 403 : 404, svc.rights.viewsAny(user) ? 'forbidden' : 'not_found');
    const scope = svc.scopeOf(user, ['evaluation.manage']);
    const termId = svc.termOf(query);
    const status = svc.get(query, 'status');
    if (status && !R.STATUSES.includes(status)) throw svc.invalid({ status: 'invalid' });
    const filter = { ...(termId ? { termId } : {}), ...(status ? { status } : {}), ...(scope === null ? {} : { unitIds: scope }) };
    const { limit, offset } = svc.page(query);
    const [items, total] = await Promise.all([db.listEvaluationRounds({ ...filter, limit, offset }), db.countEvaluationRounds(filter)]);
    const tree = access.tree();
    const units = (scope === null ? [...tree.byId.keys()] : scope).map((id) => tree.byId.get(id)).filter((u) => u && u.active !== false).slice(0, 500)
      .map((u) => ({ id: u.id, code: u.code || '', name: u.name || { en: '', th: '' } }));
    const terms = (await db.listTerms()).filter((x) => x.status !== 'planning').map((x) => ({ id: x.id, name: x.name, startsOn: x.startsOn, endsOn: x.endsOn }));
    const out = [];
    for (const r of items) {
      const c = r.status === 'pending' && r.caseId ? await db.getCase(r.caseId) : null;
      out.push({ ...svc.pubRound(r), canWithdraw: Boolean(c && c.status === 'pending' && (r.createdBy === user.id || c.createdBy === user.id)) });
    }
    return { items: out, total, limit, offset, units, terms };
  };

  svc.roundView = async (user, id) => {
    const round = await manageable(user, id);
    const out = { round: svc.pubRound(round) };
    if (R.EDITABLE.includes(round.status)) {
      const targets = await targetsOf(round);
      out.digest = digestOf(round, targets, svc.config().minResponses);
      out.targetCount = targets.sectionIds.length;
    } else out.digest = round.digest || '';
    return out;
  };

  async function overlapping(round, sectionIds) {
    const wanted = new Set(sectionIds);
    const others = await db.listEvaluationRounds({ termId: round.termId, status: R.LIVE, limit: 5000 });
    for (const o of others) {
      if (o.id === round.id) continue;
      if (o.status === 'pending' && (o.sectionIds || []).some((x) => wanted.has(x))) return true;
    }
    const live = others.filter((o) => o.id !== round.id && o.status !== 'pending').map((o) => o.id);
    if (!live.length || !sectionIds.length) return false;
    return (await db.countEvaluationTallies({ roundIds: live, sectionIds })) > 0;
  }

  svc.submitRound = async (user, id, body, { prove }) => {
    const round = await manageable(user, id);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw svc.invalid({ body: 'invalid' });
    for (const k of Object.keys(body)) if (!['version', 'digest', 'password', 'code'].includes(k)) throw svc.invalid({ [k]: 'unknown_setting' });
    const e = svc.requireEngine();
    return svc.serial(`term:${round.termId}`, async () => {
      const now = await db.getEvaluationRound(round.id);
      if (!now || !R.EDITABLE.includes(now.status) || body.version !== now.version) throw svc.fail(409, 'round_changed');
      const minResponses = svc.config().minResponses;
      const targets = await targetsOf(now);
      const digest = digestOf(now, targets, minResponses);
      if (body.digest !== digest) throw svc.fail(409, 'round_changed');
      if (now.opensOn < R.addDays(svc.today(), 1)) throw svc.fail(409, 'opens_too_soon');
      if (!targets.sectionIds.length) throw svc.fail(409, 'no_sections');
      if (await overlapping(now, targets.sectionIds)) throw svc.fail(409, 'round_overlap');
      await prove();
      const caseId = `wf_${crypto.randomBytes(12).toString('base64url')}`;
      let saved;
      try {
        saved = await db.saveEvaluationRound({
          ...now, status: 'pending', caseId, digest, minResponses, unitIds: targets.unitIds, sectionIds: targets.sectionIds, sectionCount: targets.sectionIds.length, note: '',
        }, { expectedVersion: now.version });
      } catch (err) {
        if (svc.conflict(err)) throw svc.fail(409, 'round_changed');
        throw err;
      }
      try {
        await e.start({
          id: caseId, type: TYPE, subjectUserId: user.id, createdBy: user.id, unitId: now.unitId,
          title: { en: `Teaching evaluation ${now.termId} (${targets.sectionIds.length})`, th: `ประเมินการสอน ${now.termId} (${targets.sectionIds.length})` },
          payload: { roundId: now.id, termId: now.termId, count: targets.sectionIds.length, digest },
        });
      } catch (err) {
        await db.saveEvaluationRound({ ...saved, status: now.status, caseId: now.caseId || null, digest: now.digest || '' }, { expectedVersion: saved.version }).catch(() => {});
        throw err;
      }
      svc.audit({ action: 'evaluation_round_submitted', name: `${now.id} ${now.termId}: ${targets.sectionIds.length}` }, user);
      return { round: svc.pubRound(await db.getEvaluationRound(now.id)), caseId };
    });
  };

  async function settle(round, status, note = '') {
    const now = await db.getEvaluationRound(round.id);
    if (!now || now.status !== 'pending') return false;
    try {
      await db.saveEvaluationRound({ ...now, status, note }, { expectedVersion: now.version });
      return true;
    } catch (err) {
      if (!svc.conflict(err)) throw err;
      return false;
    }
  }

  svc.withdrawRound = async (user, id) => {
    const round = await manageable(user, id);
    const e = svc.requireEngine();
    return svc.serial(`term:${round.termId}`, async () => {
      const now = await db.getEvaluationRound(round.id);
      const c = now && now.caseId ? await db.getCase(now.caseId) : null;
      if (now && c && now.createdBy !== user.id && c.createdBy !== user.id) throw svc.fail(403, 'forbidden');
      if (!now || now.status !== 'pending' || !c || c.status !== 'pending') throw svc.fail(409, 'case_closed');
      await e.cancel(c.id, user.id, { authorised: true });
      await settle(now, 'withdrawn');
      return { round: svc.pubRound(await db.getEvaluationRound(round.id)) };
    });
  };

  svc.extendRound = async (user, id, body, { prove }) => {
    const round = await manageable(user, id);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw svc.invalid({ body: 'invalid' });
    for (const k of Object.keys(body)) if (!['closesOn', 'password', 'code'].includes(k)) throw svc.invalid({ [k]: 'unknown_setting' });
    if (round.status !== 'published' || svc.clock() >= Date.parse(round.closesAt)) throw svc.fail(409, 'not_open');
    const closesOn = body.closesOn;
    if (!AR.validDate(closesOn) || closesOn <= round.closesOn || R.daysBetween(round.opensOn, closesOn) > R.MAX_DAYS) throw svc.invalid({ closesOn: 'invalid' });
    await prove();
    try {
      const saved = await db.saveEvaluationRound({ ...round, closesOn, closesAt: R.midnightIn(R.addDays(closesOn, 1), svc.timezone()) }, { expectedVersion: round.version });
      svc.audit({ action: 'evaluation_round_extended', name: `${round.id} ${round.termId}: ${round.closesOn} > ${closesOn}` }, user);
      return { round: svc.pubRound(saved) };
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'round_changed');
      throw err;
    }
  };

  svc.cancelRound = async (user, id, body, { prove }) => {
    const round = await manageable(user, id);
    if (body && typeof body === 'object') for (const k of Object.keys(body)) if (!['password', 'code'].includes(k)) throw svc.invalid({ [k]: 'unknown_setting' });
    if (round.status === 'pending') throw svc.fail(409, 'case_open');
    if (['rejected', 'closed', 'cancelled'].includes(round.status)) throw svc.fail(409, 'not_editable');
    if (round.status === 'published' && svc.clock() >= Date.parse(round.opensAt)) throw svc.fail(409, 'already_open');
    await prove();
    return svc.serial(`term:${round.termId}`, async () => {
      try {
        const saved = round.status === 'published'
          ? await db.cancelEvaluationRound({ roundId: round.id, expectedVersion: round.version, at: svc.nowIso() })
          : await db.saveEvaluationRound({ ...round, status: 'cancelled', closedAt: svc.nowIso() }, { expectedVersion: round.version });
        svc.audit({ action: 'evaluation_round_cancelled', name: `${round.id} ${round.termId}: ${round.sectionCount || 0}` }, user);
        return { round: svc.pubRound(saved) };
      } catch (err) {
        if (svc.conflict(err)) throw svc.fail(409, err.field === 'already_open' ? 'already_open' : 'round_changed');
        throw err;
      }
    });
  };

  svc.progress = async (user, id, query) => {
    const round = await manageable(user, id);
    if (!['published', 'closed'].includes(round.status)) throw svc.fail(409, 'not_open');
    const unitId = svc.get(query, 'unitId');
    const unitIds = unitId ? svc.unitScope(user, ['evaluation.manage'], unitId) : null;
    const by = round.status === 'closed' ? 'section' : 'unit';
    const { limit, offset } = svc.page(query);
    const filter = { roundId: round.id, ...(unitIds ? { unitIds } : {}) };
    if (by === 'section') {
      const [items, total] = await Promise.all([db.evaluationProgress({ ...filter, by, limit, offset }), db.countEvaluationTallies(filter)]);
      return { by, items, total, limit, offset };
    }
    const tree = access.tree();
    const all = await db.evaluationProgress({ ...filter, by });
    const items = all.slice(offset, offset + limit).map((i) => {
      const u = tree.byId.get(i.unitId);
      return { ...i, unitCode: u ? u.code || '' : '', unitName: u ? u.name : { en: '', th: '' } };
    });
    return { by, items, total: all.length, limit, offset };
  };

  svc.closeDue = async () => {
    const now = svc.clock();
    let closed = 0;
    const due = (await db.listEvaluationRounds({ status: 'published', limit: 5000 })).filter((r) => Date.parse(r.closesAt) <= now);
    for (const r of due) {
      const done = await db.closeEvaluationRound({ roundId: r.id, at: svc.nowIso() });
      if (done) closed += 1;
    }
    return { closed };
  };

  async function roundOfCase(c) {
    const p = c.payload || {};
    const round = await svc.roundOf(p.roundId);
    return round && round.caseId === c.id ? round : null;
  }

  svc.guard = async (c, { action, user }) => {
    const round = await roundOfCase(c);
    if (action === 'cancel') {
      if (!round) throw svc.fail(409, 'evaluation_round_changed');
      if (!svc.rights.manages(user, round.unitId)) throw svc.fail(403, 'forbidden');
      return;
    }
    if (!round || round.status !== 'pending') throw svc.fail(409, 'evaluation_round_changed');
    if (action !== 'approve') return;
    const digest = digestOf(round, await targetsOf(round), round.minResponses);
    if (digest !== round.digest || digest !== (c.payload || {}).digest) throw svc.fail(409, 'evaluation_round_changed');
  };

  svc.eligible = async (c, user, step) => {
    const round = await roundOfCase(c);
    if (!round || !user || !svc.rights.manages(user, round.unitId) || round.createdBy === user.id || (round.editors || []).includes(user.id)) return false;
    return svc.live.eligible(c, user, step);
  };
  svc.hiddenFrom = (c, user) => svc.live.hiddenFrom(c, user);

  async function publish(round) {
    if (Date.parse(round.opensAt) <= svc.clock()) {
      await settle(round, 'returned', 'opens_too_soon');
      return;
    }
    try {
      const saved = await db.publishEvaluationRound({ roundId: round.id, expectedVersion: round.version, unitIds: round.unitIds, sectionIds: round.sectionIds, at: svc.nowIso() });
      svc.audit({ action: 'evaluation_round_published', name: `${round.id} ${round.termId}: ${saved.sectionCount}` });
    } catch (err) {
      if (svc.conflict(err) && err.field === 'round_overlap') await settle(round, 'returned', 'round_overlap');
      else throw err;
    }
  }

  svc.onDecided = async (c) => {
    const round = await roundOfCase(c);
    if (!round || round.status !== 'pending') return;
    if (c.status === 'approved') {
      await svc.serial(`term:${round.termId}`, async () => publish(await db.getEvaluationRound(round.id)));
      return;
    }
    if (c.status === 'returned' || c.status === 'rejected') await settle(round, c.status, '');
    else if (c.status === 'cancelled') await settle(round, 'withdrawn', '');
  };
};
