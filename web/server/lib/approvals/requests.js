'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('../http');
const { latestAnswers } = require('../form-fields');
const signing = require('../signing');
const tt = require('../timetable');

const TYPE = 'requests.document';
const SIGNERS = 'signers';
const OPEN = ['submitted', 'processing', 'attention'];
const ACTIVE = ['submitted', 'processing'];
const CANCELLABLE = ['submitted', 'attention'];
const PAGE = 200;
const APPROVE = 'approve';
const REJECT = 'reject';

const STEPS = [
  {
    id: 'signers',
    name: { en: 'Teachers asked to sign', th: 'อาจารย์ที่ขอให้ลงนาม' },
    approvers: [{ kind: 'context', key: SIGNERS }],
    mode: 'all',
    parallel: false,
    slaHours: 72,
    escalateTo: null,
    requireProof: false,
    onlyIf: SIGNERS,
  },
  {
    id: 'staff',
    name: { en: 'Staff of the unit', th: 'เจ้าหน้าที่ของหน่วยงาน' },
    approvers: [{ kind: 'permission', permission: 'staff.requests' }],
    mode: 'any',
    parallel: false,
    slaHours: 72,
    escalateTo: null,
    requireProof: false,
  },
];

const caseIdOf = (requestId) => `wf_rq${crypto.createHash('sha256').update(String(requestId)).digest('base64url').slice(0, 32)}`;
const isSignerStep = (step) => Boolean(step) && (step.approvers || []).some((a) => a && a.kind === 'context' && a.key === SIGNERS);
const handledBy = (step) => Boolean(step) && (step.approvers || []).some((a) => a && a.kind === 'permission' && a.permission === 'staff.requests');
const waitingSigners = (r) => [...new Set(signing.latestPerTeacher(r.signers || []).filter((s) => s.status === 'waiting').map((s) => s.userId))].sort();
const now = () => new Date().toISOString();

function refusal(status, code) {
  const err = new HttpError(status, code);
  err.code = code;
  return err;
}

function failure(code) {
  const err = new Error(code);
  err.code = code;
  return err;
}

const titleOf = (r) => {
  const t = r.item && r.item.title && typeof r.item.title === 'object' ? r.item.title : {};
  return { en: String(t.en || ''), th: String(t.th || '') };
};

function createRequestFlow({ db, settings, access, mail = null, uploads = null, features = null, engine = () => null, log = console }) {
  const flowOf = () => {
    const e = engine();
    return e && typeof e.ready === 'function' && e.ready() ? e : null;
  };
  const on = () => Boolean(flowOf()) && e2e();
  const e2e = () => !features || typeof features.on !== 'function' || (features.on('requests') && features.on('workflow'));
  const audit = (entry, by) => settings.audit({ ...entry, ...(by ? { by: by.id, byName: by.name || '' } : {}) });

  function unitOf(r) {
    const tree = access.tree();
    const id = r.student && r.student.orgUnitId;
    return id && tree.byId.has(id) ? id : tree.rootId;
  }

  async function contentOf(r) {
    const files = await db.listFiles([r.id]);
    const form = latestAnswers(r.history);
    return { files, form, content: signing.contentVersion(files, form) };
  }

  const payloadOf = (r, content) => ({ requestId: r.id, reference: r.reference, itemId: r.itemId, content });

  async function begin(r, { migrated = false } = {}) {
    const { content } = await contentOf(r);
    try {
      return await flowOf().start({
        id: caseIdOf(r.id),
        type: TYPE,
        subjectUserId: r.userId,
        createdBy: r.userId,
        unitId: unitOf(r),
        title: titleOf(r),
        payload: payloadOf(r, content),
        context: { [SIGNERS]: waitingSigners(r) },
        returned: r.status === 'attention',
        silent: migrated,
        migrated,
      });
    } catch (err) {
      if (err && err.code === 'SCX_CONFLICT') return db.getCase(caseIdOf(r.id));
      throw err;
    }
  }

  function settledSigners(c) {
    const out = new Set();
    for (const s of c.steps.filter(isSignerStep)) for (const d of s.decisions) if (d.action === 'approve') out.add(d.onBehalfOf || d.by);
    return out;
  }

  async function sync(requestId, by = null) {
    const e = flowOf();
    if (!e || !e2e()) return null;
    const r = await db.getRequestById(requestId);
    if (!r) return null;
    let c = await db.getCase(caseIdOf(r.id));
    if (!c) return OPEN.includes(r.status) ? begin(r) : null;
    const open = c.status === 'pending' || c.status === 'returned';
    if (r.status === 'cancelled' && open) return e.cancel(c.id, r.userId);
    if (ACTIVE.includes(r.status) && open) {
      const { content } = await contentOf(r);
      const waiting = waitingSigners(r);
      const settled = settledSigners(c);
      const asked = ((c.context && c.context[SIGNERS]) || []).filter((id) => !settled.has(id)).sort();
      const same = c.status === 'pending' && c.payload && c.payload.content === content && c.unitId === unitOf(r) && JSON.stringify(asked) === JSON.stringify(waiting);
      if (!same) c = await e.revise(c.id, { payload: payloadOf(r, content), context: { [SIGNERS]: waiting }, unitId: unitOf(r) }, (by && by.id) || r.userId);
    }
    if (!open || c.status !== 'pending') {
      const state = e.effectOf(c);
      if (state && (state.state === 'pending' || state.state === 'failed')) await e.runEffect(c);
    }
    return c;
  }

  async function quietly(requestId, by = null) {
    try {
      return await sync(requestId, by);
    } catch (err) {
      log.warn(`[approvals] request ${requestId}: could not bring its approval case up to date (${err.code || err.message})`);
      return null;
    }
  }

  async function lockForApproval(r, user, seen) {
    const blocked = async (req) => {
      const { files, form, content } = await contentOf(req);
      if (!seen || seen !== content) return 'request_changed';
      return signing.approvalBlocker(req.id, req.signers, files, await db.getItem(req.itemId), form);
    };
    const first = await blocked(r);
    if (first) throw refusal(409, first);
    if (r.status !== 'submitted') return r;
    let locked;
    try {
      locked = await db.updateRequest(r.id, {
        status: 'processing',
        from: 'submitted',
        signers: r.signers || [],
        entry: { status: 'processing', at: now(), by: user.id, byName: user.name, lock: true },
      });
    } catch (err) {
      if (err.code === 'SCX_CONFLICT') throw refusal(409, err.field === 'signers' ? 'try_again' : 'not_allowed_now');
      throw err;
    }
    const again = await blocked(locked);
    if (again) throw refusal(409, again);
    return locked;
  }

  async function stillAsked(mine, r, user, decision) {
    if (!mine || mine.status !== 'waiting') throw refusal(409, 'nothing_to_sign');
    if (decision === 'signed' && (mine.relation === 'advisor' || mine.relation === 'course')) {
      const student = await db.findUserById(r.userId);
      if (!student) throw refusal(404, 'not_found');
      const rel = await tt.relationsOf(db, settings, student);
      const held = tt.relationHolds(rel, user.id, { relation: mine.relation, sectionId: mine.course && mine.course.sectionId });
      if (!held.ok) throw refusal(409, 'no_longer_related');
    }
  }

  async function signAs(r, user, { decision, note = '', version = '', again = false }) {
    if (!access.can(user, 'sign.requests')) throw refusal(403, 'staff_only');
    if (r.status === 'approved' || r.status === 'cancelled') throw refusal(409, 'request_closed');
    const list = r.signers || [];
    const mine = signing.latestPerTeacher(list).find((s) => s.userId === user.id);
    if (!mine) throw refusal(404, 'not_found');
    const { files, form, content } = await contentOf(r);
    if (again && decision === 'signed' && mine.status === 'signed') {
      const held = signing.describe(r.id, [mine], files, form)[0];
      if (held.sealOk && !held.filesChanged && !held.answersChanged && version === content) return r;
    }
    await stillAsked(mine, r, user, decision);
    if (decision === 'signed' && version !== content) throw refusal(409, 'request_changed');
    const next = list.map((s) => (s.id === mine.id ? signing.answer(r.id, s, { decision, note, files, form }) : s));
    let updated;
    try {
      updated = await db.setRequestSigners(r.id, next, list, r.status);
    } catch (err) {
      if (err.code === 'SCX_CONFLICT') throw refusal(409, 'try_again');
      throw err;
    }
    audit({ action: decision === 'signed' ? 'request_signed' : 'request_declined', name: r.reference, noteLength: note.length }, user);
    return updated || r;
  }

  async function sign(r, user, { decision, note, version, prove }) {
    const e = flowOf();
    if (!e || !e2e() || decision !== 'signed') {
      const updated = await signAs(r, user, { decision, note, version });
      await quietly(r.id, user);
      return updated;
    }
    const c = await sync(r.id, user);
    const step = c && c.status === 'pending' ? c.steps.find((s) => s.status === 'active' && isSignerStep(s) && s.assignees.includes(user.id)) : null;
    if (!step) {
      const updated = await signAs(r, user, { decision, note, version });
      await quietly(r.id, user);
      return updated;
    }
    await stillAsked(signing.latestPerTeacher(r.signers || []).find((s) => s.userId === user.id), r, user, decision);
    if (version !== c.payload.content) throw refusal(409, 'request_changed');
    await e.decide(c.id, user, { action: APPROVE, version: c.version, note }, { prove });
    await quietly(r.id, user);
    return db.getRequestById(r.id);
  }

  async function staffDecides(r, user, { status, note, seen, prove }) {
    let current = r;
    if (status === 'approved') current = await lockForApproval(current, user, seen);
    const e = flowOf();
    let c;
    try {
      c = await sync(current.id, user);
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      c = await db.getCase(caseIdOf(current.id));
    }
    if (!c) return null;
    if (c.status !== 'pending') throw refusal(409, 'not_allowed_now');
    if (status === 'attention') {
      await e.sendBack(c.id, user, { note });
    } else {
      const action = status === 'rejected' ? REJECT : APPROVE;
      const decide = (x) => e.decide(x.id, user, { action, version: x.version, note: action === REJECT ? note : '' }, { prove });
      try {
        await decide(c);
      } catch (err) {
        if (!(err instanceof HttpError) || err.code !== 'not_your_step') throw err;
        await decide(await e.refresh(c.id));
      }
    }
    return db.getRequestById(current.id);
  }

  async function guard(c, { action, step, user, onBehalfOf, note }) {
    const r = await db.getRequestById(c.payload && c.payload.requestId);
    if (!r) throw refusal(404, 'not_found');
    if (action === 'cancel') {
      if (r.status !== 'cancelled' && !CANCELLABLE.includes(r.status)) throw refusal(409, 'not_cancellable');
      return;
    }
    if (isSignerStep(step)) {
      if (action !== 'approve') throw refusal(409, 'not_allowed_now');
      if (onBehalfOf) throw refusal(403, 'sign_yourself');
      await signAs(r, user, { decision: 'signed', note, version: c.payload.content, again: true });
      return;
    }
    if (r.userId === user.id) throw refusal(403, 'own_request');
    if (handledBy(step)) {
      const holder = onBehalfOf ? await db.findUserById(onBehalfOf) : user;
      if (!holder || !access.inScope(holder, r.student) || !access.can(holder, 'staff.requests')) throw refusal(403, 'not_your_step');
    }
    if (!ACTIVE.includes(r.status)) throw refusal(409, 'not_allowed_now');
    if (action === 'approve') await lockForApproval(r, user, c.payload.content);
  }

  async function onDecided(c) {
    const r = await db.getRequestById(c.payload && c.payload.requestId);
    if (!r) return;
    const last = [...c.history].reverse().find((h) => h && h.by && (h.action === 'approve' || h.action === 'return' || h.action === REJECT)) || {};
    const actor = last.by ? await db.findUserById(last.by) : null;
    const by = actor ? { id: actor.id, byName: actor.name || '' } : { id: '', byName: '' };
    if (c.status === 'approved') {
      if (r.status === 'approved') return;
      if (!ACTIVE.includes(r.status)) throw failure('request_moved_on');
      if (!c.steps.some((s) => s.decisions.some((d) => d.action === 'approve'))) throw failure('no_approval');
      const { files, form, content } = await contentOf(r);
      if (content !== c.payload.content) throw failure('request_changed');
      const blocked = signing.approvalBlocker(r.id, r.signers, files, await db.getItem(r.itemId), form);
      if (blocked) throw failure(blocked);
      const updated = await db.updateRequest(r.id, { status: 'approved', from: r.status, signers: r.signers || [], note: '', entry: { status: 'approved', at: now(), by: by.id, byName: by.byName } });
      settings.audit({ action: 'request_status', name: `${r.reference} → approved`, by: by.id, byName: by.byName });
      if (mail) mail.statusChanged(updated, 'approved', '', actor);
      return;
    }
    if (c.status === 'returned') {
      if (r.status === 'attention' || r.status === 'cancelled') return;
      if (!ACTIVE.includes(r.status)) throw failure('request_moved_on');
      const text = last.action === 'return' ? String(last.note || '') : '';
      const updated = await db.updateRequest(r.id, { status: 'attention', from: r.status, note: text, entry: { status: 'attention', at: now(), by: by.id, byName: by.byName, ...(text ? { note: text } : {}) } });
      settings.audit({ action: 'request_status', name: `${r.reference} → attention`, by: by.id, byName: by.byName });
      if (mail) mail.statusChanged(updated, 'attention', text, actor);
      return;
    }
    if (c.status === 'rejected') {
      if (r.status === 'rejected' || r.status === 'cancelled') return;
      if (!ACTIVE.includes(r.status)) throw failure('request_moved_on');
      const text = last.action === REJECT ? String(last.note || '') : '';
      const updated = await db.updateRequest(r.id, { status: 'rejected', from: r.status, note: text, entry: { status: 'rejected', at: now(), by: by.id, byName: by.byName, ...(text ? { note: text } : {}) } });
      settings.audit({ action: 'request_status', name: `${r.reference} → rejected`, by: by.id, byName: by.byName });
      if (mail) mail.statusChanged(updated, 'rejected', '', actor);
      return;
    }
    if (c.status === 'cancelled') {
      if (r.status === 'cancelled') return;
      if (!CANCELLABLE.includes(r.status)) throw failure('not_cancellable');
      const student = r.student || {};
      await db.updateRequest(r.id, { status: 'cancelled', from: r.status, note: '', entry: { status: 'cancelled', at: now(), by: r.userId, byName: student.name || '' } });
      if (uploads) {
        for (const f of await db.listFiles([r.id])) if (f.kind === 'student') await uploads.remove(f.storeId).catch(() => {});
      }
    }
  }

  async function migrate() {
    const out = { moved: 0, failed: 0 };
    if (!on()) return out;
    for (const status of OPEN) {
      for (let offset = 0; ; offset += PAGE) {
        const list = await db.listAllRequests({ status, limit: PAGE, offset, sort: 'oldest' });
        const made = typeof db.existingCaseIds === 'function' ? new Set(await db.existingCaseIds(list.map((r) => caseIdOf(r.id)))) : null;
        for (const r of list) {
          if (made ? made.has(caseIdOf(r.id)) : await db.getCase(caseIdOf(r.id))) continue;
          try {
            await begin(r, { migrated: true });
            out.moved += 1;
          } catch (err) {
            out.failed += 1;
            log.warn(`[approvals] request ${r.reference} could not be moved to the approval steps (${err.code || err.message})`);
          }
        }
        if (list.length < PAGE) break;
      }
    }
    if (out.moved) settings.audit({ action: 'requests_moved_to_approvals', name: String(out.moved) });
    return out;
  }

  return { on, sync, quietly, sign, signAs, staffDecides, lockForApproval, guard, onDecided, migrate, caseIdOf };
}

function href(c, user) {
  const id = encodeURIComponent((c.payload && c.payload.requestId) || '');
  if (user.id === c.subjectUserId) return `/status?open=${id}`;
  if (((c.context && c.context[SIGNERS]) || []).includes(user.id)) return '/sign';
  return `/staff?open=${id}`;
}

function describe(c) {
  const p = c.payload || {};
  return [{ label: { en: 'Request reference', th: 'เลขที่คำร้อง' }, value: String(p.reference || '') }];
}

const actions = (c, step) => (isSignerStep(step) ? ['approve'] : ['approve', 'return', 'reject']);

module.exports = { TYPE, STEPS, SIGNERS, caseIdOf, isSignerStep, createRequestFlow, href, describe, actions };
