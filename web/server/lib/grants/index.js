'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('../http');
const P = require('../permissions');
const workflow = require('../workflow');
const { useCandidates } = require('../workflow/resolve');
const selfGrant = require('../records/self-grant');
const { assertUnitKeepsRights } = require('../admin-guard');
const { dropKnownSecrets, dropForHolders } = require('../known-secrets');

const TYPE = 'access.grant';
const LATCH = 'protectedRights';
const MAX_ITEMS = 120;
const MAX_BYTES = 24 * 1024;
const NEED_BYTES = 96;
const MAX_PAIRS = 250;
const MAX_NEEDS = 200;
const MAX_LIST = 1000000;
const KINDS = ['assign', 'role', 'unit', 'advisor'];
const contexts = new WeakMap();

const pick = (o, lang) => (o && typeof o === 'object' ? String(o[lang] || o.en || o.th || '') : String(o || ''));
const newCaseId = () => `wf_gr${crypto.randomBytes(12).toString('base64url')}`;
const scopeOf = (v) => (v === undefined || v === '' ? null : v);
const keyOf = (a) => `${a.roleId}|${scopeOf(a.scopeUnitId)}`;
const fingerprint = (v) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('base64url');
const byteSize = (v) => Buffer.byteLength(JSON.stringify(v));
const unique = (list) => [...new Set(list)];
const nameOf = (u) => (u && u.name && typeof u.name === 'object' ? { en: String(u.name.en || u.name.th || ''), th: String(u.name.th || u.name.en || '') } : { en: '', th: '' });
const byId = (by) => (!by || by === 'system' ? 'system' : String(by.id || by));
const STEPS = [{
  id: 'holder',
  name: { en: 'A holder of the right in that unit', th: 'ผู้มีสิทธิ์นั้นในหน่วยงานนั้น' },
  approvers: [{ kind: 'context', key: 'holders' }],
  mode: 'any',
  parallel: false,
  slaHours: 72,
  escalateTo: null,
  requireProof: true,
}];

function ctxOf(db) {
  const c = db ? contexts.get(db) : null;
  if (!c) {
    const err = new Error('grants_not_ready');
    err.code = 'grants_not_ready';
    throw err;
  }
  return c;
}

function needsOf(c) {
  const p = (c && c.payload) || {};
  return (Array.isArray(p.needs) ? p.needs : []).filter((n) => n && P.PROTECTED.has(n.right));
}

function recipientsOf(c) {
  const p = (c && c.payload) || {};
  if (p.kind === 'assign') return (p.items || []).map((i) => i.userId);
  if (p.kind === 'advisor') return (p.pairs || []).map((x) => x[1]);
  return [];
}

function describe(c, lang, max = 20) {
  const p = c.payload || {};
  const t = (o) => pick(o, lang);
  const rights = (list) => (list || []).map((k) => t((P.byKey.get(k) || {}).name || { en: k, th: k })).join(', ');
  const who = p.requestedBy === 'system' ? t({ en: 'The update of the system', th: 'การอัปเดตระบบ' }) : String(p.requestedByName || '');
  const rows = [{ label: { en: 'Asked by', th: 'ผู้ขอ' }, value: who }];
  if (p.kind === 'assign') {
    for (const i of (p.items || []).slice(0, max)) {
      rows.push({ label: { en: 'To', th: 'ให้แก่' }, value: `${i.name || ''}${i.studentId ? ` (${i.studentId})` : ''}` });
      rows.push({ label: { en: 'Role and unit', th: 'บทบาทและหน่วยงาน' }, value: `${t(i.roleName)} · ${i.scopeUnitId === null ? t({ en: 'no unit', th: 'ไม่มีหน่วยงาน' }) : t(i.unitName)}` });
      rows.push({ label: { en: 'Rights', th: 'สิทธิ์' }, value: rights(i.rights) });
    }
    if ((p.items || []).length > max) rows.push({ label: { en: 'More people', th: 'บุคคลอื่นอีก' }, value: String(p.items.length - max) });
  } else if (p.kind === 'role') {
    rows.push({ label: { en: 'Role', th: 'บทบาท' }, value: t(p.roleName) });
    rows.push({ label: { en: 'Rights to add', th: 'สิทธิ์ที่จะเพิ่ม' }, value: rights(p.rights) });
    rows.push({ label: { en: 'People in the role', th: 'จำนวนผู้มีบทบาทนี้' }, value: String(p.count || 0) });
    rows.push({ label: { en: 'Units', th: 'หน่วยงาน' }, value: (p.unitNames || []).map(t).join(', ') });
  } else if (p.kind === 'unit') {
    rows.push({ label: { en: 'Unit', th: 'หน่วยงาน' }, value: t(p.unitName) });
    rows.push({ label: { en: 'Change', th: 'การเปลี่ยนแปลง' }, value: Object.keys(p.patch || {}).join(', ') });
    rows.push({ label: { en: 'Rights that would reach it', th: 'สิทธิ์ที่จะครอบคลุมหน่วยงานนี้' }, value: rights([...new Set(needsOf(c).map((n) => n.right))]) });
    rows.push({ label: { en: 'People who would gain', th: 'จำนวนผู้ที่จะได้สิทธิ์เพิ่ม' }, value: String(p.count || 0) });
  } else if (p.kind === 'advisor') {
    rows.push({ label: { en: 'Advisor links', th: 'จำนวนคู่อาจารย์ที่ปรึกษา' }, value: String((p.pairs || []).length) });
    rows.push({ label: { en: 'Rights', th: 'สิทธิ์' }, value: t({ en: 'The advisor sees the education part of the record', th: 'อาจารย์ที่ปรึกษาเห็นข้อมูลการศึกษาในระเบียนประวัติ' }) });
  }
  rows.push({ label: { en: 'Who can confirm', th: 'ผู้ที่ยืนยันได้' }, value: t({ en: 'Only someone who holds the right over that unit, and is neither the person asking nor the person receiving it', th: 'เฉพาะผู้ที่มีสิทธิ์นั้นครอบคลุมหน่วยงานนั้น และไม่ใช่ผู้ขอหรือผู้ที่จะได้รับสิทธิ์' }) });
  return rows;
}

function registerType(registry = workflow) {
  registry.registerType(TYPE, {
    feature: 'accounts',
    name: { en: 'Protected right to confirm', th: 'การให้สิทธิ์คุ้มครองที่รอยืนยัน' },
    defaultSteps: STEPS,
    forceProof: true,
    describe,
    href: () => '/console#accounts',
    currentUnit: (c) => c.unitId,
    actions: ['approve', 'reject'],
    eligible: (c, user, { db }) => ctxOf(db).eligible(c, user),
    guard: (c, opts) => ctxOf(opts.db).guard(c, opts),
    cancellable: (c, user) => Boolean(user) && (c.payload || {}).requestedBy === user.id,
    onDecided: (c, { db }) => ctxOf(db).onDecided(c),
  });
  useCandidates(TYPE, (c, { db }) => ctxOf(db).candidates(c));
}

registerType();

function markOf(a, right, token, how, by, caseId = '') {
  return { roleId: a.roleId, scopeUnitId: scopeOf(a.scopeUnitId), right, token, how, by: byId(by), caseId, at: new Date().toISOString() };
}

async function writeConfirmed(db, access, userId, marks) {
  const u = await db.findUserById(userId);
  if (!u || !marks.length) return u;
  const have = access.confirmedOf(u).filter((h) => access.tokenOf(h.roleId, h.right) === h.token);
  const same = (a, b) => a.roleId === b.roleId && scopeOf(a.scopeUnitId) === scopeOf(b.scopeUnitId) && a.right === b.right && a.token === b.token;
  const fresh = marks.filter((m) => access.assignmentsOf(u).some((a) => a && keyOf(a) === keyOf(m)) && !have.some((h) => same(h, m)));
  if (!fresh.length) return u;
  return (await db.updateUser(u.id, { confirmed: [...have, ...fresh] })) || u;
}

async function confirmRole(db, access, user, roleId, rights, how, keep = () => true) {
  const marks = [];
  for (const a of access.assignmentsOf(user)) {
    if (!a || a.roleId !== roleId || !keep(a)) continue;
    for (const k of rights) {
      const token = access.tokenOf(roleId, k);
      if (token !== null && P.PROTECTED.has(k)) marks.push(markOf(a, k, token, how, 'system'));
    }
  }
  return writeConfirmed(db, access, user.id, marks);
}

function attach(ctx) {
  if (contexts.has(ctx.db)) return contexts.get(ctx.db);
  const { db, settings, access } = ctx;
  const engine = () => ctx.workflow || (workflow.ready() ? workflow.engine() : null);
  const tree = () => access.tree();
  const audit = (entry, by) => settings.audit({ ...entry, ...(by ? { by: by.id || String(by), byName: by.name || '' } : {}) });
  const unitLabel = (id) => (id === null ? { en: '', th: '' } : nameOf(tree().byId.get(id)));
  const roleLabel = (id) => nameOf(access.role(id) || { name: { en: id, th: id } });
  const protectedOf = (roleId) => [...access.rolePermissions(roleId)].filter((k) => P.PROTECTED.has(k));
  const mark = markOf;
  const secretsCtx = { db, auth: ctx.auth, settings };

  function covered(user, right, scope) {
    const scopes = access.scopesHeld(user, right);
    if (scope === null) return scopes.length > 0;
    return scopes.some((s) => s !== null && (s === tree().rootId || tree().covers(s, scope)));
  }

  const coversAll = (user, needs) => Boolean(user) && needs.every((n) => access.confirms(user, n.right, scopeOf(n.scopeUnitId)));

  function latch() {
    const o = (settings.getOverrides() || {})[LATCH];
    return o && o.everHeld && typeof o.everHeld === 'object' ? o.everHeld : {};
  }

  function markHeld(rights, why) {
    const fresh = rights.filter((k) => !latch()[k]);
    if (!fresh.length) return;
    const all = settings.getOverrides();
    const cur = all[LATCH] && typeof all[LATCH] === 'object' ? all[LATCH] : {};
    const when = new Date().toISOString();
    settings.saveOverrides({ ...all, [LATCH]: { ...cur, everHeld: { ...latch(), ...Object.fromEntries(fresh.map((k) => [k, when])) } } });
    audit({ action: 'protected_right_latched', name: `${fresh.join(', ')} (${why})` });
  }

  async function holdersOfIn(acc, right, { all = false } = {}) {
    const out = new Map();
    for (const r of acc.roles()) {
      if (!acc.rolePermissions(r.id).has(right)) continue;
      for (const u of await db.listUsers({ roleId: r.id, limit: MAX_LIST })) if (all || u.active !== false) out.set(u.id, u);
    }
    return [...out.values()];
  }

  async function holdersOf(right) {
    return (await holdersOfIn(access, right)).filter((u) => access.scopesHeld(u, right).length);
  }

  async function everHeld(right) {
    if (latch()[right]) return true;
    if ((await holdersOf(right)).length) {
      markHeld([right], 'holder_found');
      return true;
    }
    return false;
  }

  async function latchAtStart() {
    const found = [];
    for (const k of P.PROTECTED) if (!latch()[k] && (await holdersOf(k)).length) found.push(k);
    markHeld(found, 'start');
    return found;
  }

  const writeMarks = (userId, marks) => writeConfirmed(db, access, userId, marks);

  async function neverHeld(rights) {
    const out = [];
    for (const k of unique(rights)) if (!(await everHeld(k))) out.push(k);
    return out;
  }

  async function pendingAssign() {
    if (typeof db.listCases !== 'function') return [];
    const out = [];
    for (const c of await db.listCases({ type: TYPE, status: 'pending', limit: 5000 })) {
      const p = c.payload || {};
      if (p.kind !== 'assign') continue;
      for (const i of p.items || []) out.push({ ...i, caseId: c.id, reference: c.reference });
    }
    return out;
  }

  function itemOf(user, e) {
    return {
      userId: user.id, name: String(user.name || ''), studentId: String(user.studentId || ''), roleId: e.roleId, roleName: roleLabel(e.roleId),
      scopeUnitId: scopeOf(e.scopeUnitId), unitName: unitLabel(scopeOf(e.scopeUnitId)), rights: [...e.rights], tokens: { ...e.tokens },
    };
  }

  function chunks(items) {
    const out = [];
    let cur = [];
    let size = 0;
    for (const i of items) {
      const n = byteSize(i) + NEED_BYTES * i.rights.length;
      if (cur.length && (cur.length >= MAX_ITEMS || size + n > MAX_BYTES)) {
        out.push(cur);
        cur = [];
        size = 0;
      }
      cur.push(i);
      size += n;
    }
    if (cur.length) out.push(cur);
    return out;
  }

  const needsOfItems = (items) => dedupe(items.flatMap((i) => i.rights.map((right) => ({ right, scopeUnitId: scopeOf(i.scopeUnitId) }))));

  function session(actor) {
    const s = { id: newCaseId(), items: [], pending: null, never: new Map() };

    async function unheld(rights) {
      for (const k of unique(rights)) if (!s.never.has(k)) s.never.set(k, (await neverHeld([k])).length > 0);
      return unique(rights).filter((k) => s.never.get(k));
    }

    async function pending() {
      if (!s.pending) s.pending = await pendingAssign();
      return s.pending;
    }

    async function plan(target, roles) {
      const live = target ? { ...target, active: true } : null;
      const have = target ? access.confirmedOf(target) : [];
      const seen = new Set();
      const out = { records: [], first: [], ask: [], waiting: [] };
      for (const a of (roles || []).filter(Boolean)) {
        if (seen.has(keyOf(a))) continue;
        seen.add(keyOf(a));
        const scope = scopeOf(a.scopeUnitId);
        const asking = { roleId: a.roleId, scopeUnitId: scope, rights: [], tokens: {} };
        for (const k of protectedOf(a.roleId)) {
          const token = access.tokenOf(a.roleId, k);
          if (token === null) continue;
          if (have.some((c) => c.roleId === a.roleId && scopeOf(c.scopeUnitId) === scope && c.right === k && c.token === token)) continue;
          if (live && covered(live, k, scope)) {
            out.records.push(mark(a, k, token, 'covered', actor));
            continue;
          }
          const open = target && (await pending()).find((i) => i.userId === target.id && keyOf(i) === keyOf(a) && (i.rights || []).includes(k) && i.tokens && i.tokens[k] === token);
          if (open) {
            out.waiting.push({ roleId: a.roleId, scopeUnitId: scope, rights: [k], caseId: open.caseId });
            continue;
          }
          asking.rights.push(k);
          asking.tokens[k] = token;
        }
        if (asking.rights.length) {
          out.ask.push(asking);
          out.waiting.push({ roleId: a.roleId, scopeUnitId: scope, rights: [...asking.rights], caseId: s.id });
        }
      }
      out.first = await unheld(out.ask.flatMap((e) => e.rights));
      out.withheld = out.waiting;
      return out;
    }

    async function add(planned, user) {
      if (!planned || !user) return user;
      const saved = planned.records.length ? await writeMarks(user.id, planned.records) : user;
      for (const e of planned.ask) s.items.push(itemOf(user, e));
      return saved || user;
    }

    async function applyRole(roleId, planned) {
      if (!planned) return;
      const people = new Map();
      const put = (userId, m) => people.set(userId, [...(people.get(userId) || []), m]);
      const tokenOf = (k) => access.tokenOf(roleId, k);
      for (const x of planned.covered) if (tokenOf(x.right) !== null) put(x.userId, mark({ roleId, scopeUnitId: x.scopeUnitId }, x.right, tokenOf(x.right), 'covered', actor));
      for (const [userId, marks] of people) await writeMarks(userId, marks);
      const asks = new Map();
      for (const x of planned.others) {
        if (tokenOf(x.right) === null) continue;
        const key = `${x.userId}|${x.scopeUnitId}`;
        const e = asks.get(key) || { userId: x.userId, roleId, scopeUnitId: x.scopeUnitId, rights: [], tokens: {} };
        e.rights.push(x.right);
        e.tokens[x.right] = tokenOf(x.right);
        asks.set(key, e);
      }
      for (const e of asks.values()) {
        const u = await db.findUserById(e.userId);
        if (u) s.items.push(itemOf(u, e));
      }
      planned.base = fingerprint(P.cleanPermissions((access.role(roleId) || {}).permissions));
      const members = await membersPrint(roleId);
      planned.print = members.print;
      planned.count = new Set(members.list.map((x) => x.u.id)).size;
    }

    async function finish() {
      const first = await unheld(s.items.flatMap((i) => i.rights));
      const result = { first, waiting: null };
      if (!s.items.length) return result;
      const part = (server) => s.items.map((i) => {
        const rights = i.rights.filter((k) => first.includes(k) === server);
        return { ...i, rights, tokens: Object.fromEntries(rights.map((k) => [k, i.tokens[k]])) };
      }).filter((i) => i.rights.length);
      const perPerson = (items) => [...items.reduce((m, i) => m.set(i.userId, [...(m.get(i.userId) || []), i]), new Map()).values()];
      const groups = (server) => (server ? perPerson(part(true)) : [part(false)]);
      const opened = [];
      for (const server of [false, true]) {
        for (const items of groups(server).flatMap(chunks)) {
          const o = await openSafe(opened.length ? newCaseId() : s.id, actor, { kind: 'assign', items, needs: needsOfItems(items) });
          opened.push({ ...o, server });
        }
      }
      result.waiting = summary(opened);
      return result;
    }

    return { plan, add, applyRole, finish, id: s.id };
  }

  function dedupe(needs) {
    const seen = new Map();
    for (const n of needs) seen.set(`${n.right}|${scopeOf(n.scopeUnitId)}`, { right: n.right, scopeUnitId: scopeOf(n.scopeUnitId) });
    const list = [...seen.values()];
    if (list.length <= MAX_NEEDS) return list;
    return [...new Set(list.map((n) => n.right))].map((right) => ({ right, scopeUnitId: tree().rootId }));
  }

  function unitOfNeeds(needs) {
    const ids = needs.map((n) => n.scopeUnitId).filter((id) => id !== null && tree().byId.has(id));
    if (!ids.length || ids.length !== needs.length) return tree().rootId;
    let common = tree().ancestors(ids[0]);
    for (const id of ids.slice(1)) {
      const up = new Set(tree().ancestors(id));
      common = common.filter((x) => up.has(x));
    }
    return common[0] || tree().rootId;
  }

  async function open(id, requester, payload) {
    const e = engine();
    const system = requester === 'system';
    const full = { ...payload, requestedBy: system ? 'system' : requester.id, requestedByName: system ? '' : String(requester.name || '') };
    if (!e || !e.ready()) {
      audit({ action: 'grant_waiting_no_case', name: `${payload.kind} ${id}` }, system ? null : requester);
      return { id, reference: '', confirmers: 0, opened: false };
    }
    const subject = system ? payload.subjectUserId : requester.id;
    let c;
    try {
      c = await e.start({ id, type: TYPE, subjectUserId: subject, createdBy: subject, unitId: unitOfNeeds(payload.needs || []), payload: full, context: {} });
    } catch (err) {
      if (err.code !== 'SCX_CONFLICT') throw err;
      c = await db.getCase(id);
    }
    const confirmers = (c.steps || []).filter((x) => x.status === 'active').reduce((n, x) => n + x.assignees.length, 0);
    const paused = !confirmers && await pausedConfirmer(c);
    audit({ action: 'grant_waiting', name: `${c.reference} ${payload.kind}: ${describeShort(full)}${confirmers ? '' : paused ? ' (its holders are paused)' : ' (no holder can confirm)'}` }, system ? null : requester);
    return { id: c.id, reference: c.reference, version: c.version, confirmers, paused, opened: true };
  }

  async function openSafe(id, requester, payload) {
    try {
      return await open(id, requester, payload);
    } catch (err) {
      audit({ action: 'grant_case_failed', name: `${payload.kind} ${id}: ${String((err && (err.code || err.message)) || 'failed').slice(0, 80)}` }, requester === 'system' ? null : requester);
      return { id, reference: '', confirmers: 0, opened: false, failed: true };
    }
  }

  function describeShort(p) {
    if (p.kind === 'assign') return (p.items || []).map((i) => `${i.studentId} ${i.roleId}@${i.scopeUnitId || '-'} +${i.rights.join('+')}`).join('; ').slice(0, 900);
    if (p.kind === 'role') return `${p.roleId} +${(p.rights || []).join('+')}`;
    if (p.kind === 'unit') return `${p.unitId} ${Object.keys(p.patch || {}).join(',')}`;
    return `${(p.pairs || []).length} advisor link(s)`;
  }

  function summary(opened) {
    if (!opened.length) return null;
    return {
      cases: opened.filter((o) => !o.failed).map((o) => ({ id: o.id, reference: o.reference, confirmers: o.confirmers, paused: o.paused === true, server: o.server === true })),
      confirmers: Math.min(...opened.map((o) => o.confirmers)),
      noConfirmer: opened.some((o) => !o.confirmers && !o.paused),
      paused: opened.some((o) => !o.confirmers && o.paused),
      failed: opened.some((o) => o.failed === true),
    };
  }

  async function tellFirst(right, people, by) {
    const names = people.map((u) => `${u.studentId || u.id}`).join(', ');
    audit({ action: 'grant_first_holder', name: `${right}: ${names}` }, by === 'system' ? null : by);
    if (!ctx.mail || typeof ctx.mail.letter !== 'function') return;
    const admins = (await db.listUsers({ roleId: 'admin', active: true, limit: MAX_LIST })).filter((u) => access.isWorkingAdmin(u));
    const label = (P.byKey.get(right) || {}).name || { en: right, th: right };
    for (const a of admins) {
      try {
        ctx.mail.letter(a, { th: 'มีผู้ได้รับสิทธิ์คุ้มครองเป็นคนแรก', en: 'The first holder of a protected right' }, {
          pool: 'security',
          heading: { th: 'มีผู้ได้รับสิทธิ์คุ้มครองเป็นคนแรก', en: 'The first holder of a protected right' },
          body: {
            th: [`${label.th}: ยังไม่เคยมีผู้ใดมีสิทธิ์นี้มาก่อน ผู้ดูแลเครื่องแม่ข่ายจึงยืนยันผู้ได้รับคนแรกด้วยคำสั่ง npm run grant:confirm ต่อจากนี้การให้สิทธิ์นี้ต้องได้รับการยืนยันจากผู้มีสิทธิ์อยู่แล้ว`],
            en: [`${label.en}: nobody had held it before, so the server operator confirmed the first holder with npm run grant:confirm. From now on, giving it needs a confirmation by someone who holds it.`],
          },
          rows: [
            { th: 'ผู้ได้รับ', en: 'Given to', value: people.map((u) => `${u.name || ''} (${u.studentId || ''})`).join(', ').slice(0, 500) },
            { th: 'ผู้ให้', en: 'Given by', value: by === 'system' ? { th: 'ระบบ', en: 'The system' } : String(by.name || '') },
          ],
        });
      } catch {
        audit({ action: 'grant_first_holder_mail_failed', name: right });
      }
    }
  }

  async function pausedConfirmer(c) {
    if (typeof access.isHeld !== 'function') return false;
    const unpaused = access.whatIf();
    unpaused.useHolds(null);
    const seen = new Set();
    for (const right of new Set(needsOf(c).map((n) => n.right))) {
      for (const u of await holdersOfIn(access, right)) {
        if (seen.has(u.id)) continue;
        seen.add(u.id);
        if (access.isHeld(u) && await eligible(c, u, unpaused)) return true;
      }
    }
    return false;
  }

  async function eligible(c, user, acc = access) {
    const p = c.payload || {};
    if (!KINDS.includes(p.kind) || !user || user.active === false) return false;
    if (user.id === p.requestedBy || user.id === c.createdBy || user.id === c.subjectUserId) return false;
    if (recipientsOf(c).includes(user.id)) return false;
    if (p.kind === 'role' && acc.roleIdsOf(user).includes(p.roleId)) return false;
    const needs = needsOf(c);
    if (!needs.length) return false;
    return needs.every((n) => acc.confirms(user, n.right, scopeOf(n.scopeUnitId)));
  }

  async function candidates(c) {
    const out = new Set();
    for (const right of new Set(needsOf(c).map((n) => n.right))) for (const u of await holdersOfIn(access, right)) out.add(u.id);
    return [...out];
  }

  function lacking(list, rights) {
    const live = list.filter((x) => x.u.active !== false);
    return rights.flatMap((k) => live.filter((x) => !covered(x.u, k, x.scope)).map((x) => ({ right: k, scopeUnitId: x.scope })));
  }

  async function currentNeeds(c) {
    const p = c.payload || {};
    if (p.kind === 'assign') {
      const needs = [];
      for (const i of p.items || []) {
        const u = await db.findUserById(i.userId);
        if (!u || !access.assignmentsOf(u).some((a) => a && keyOf(a) === keyOf(i))) return null;
        for (const k of i.rights || []) {
          const token = access.tokenOf(i.roleId, k);
          if (!P.PROTECTED.has(k) || token === null || !i.tokens || i.tokens[k] !== token) return null;
          needs.push({ right: k, scopeUnitId: scopeOf(i.scopeUnitId) });
        }
      }
      return needs;
    }
    if (p.kind === 'role') {
      const role = access.role(p.roleId);
      if (!role || fingerprint(P.cleanPermissions(role.permissions)) !== p.base) return null;
      const { list, print } = await membersPrint(p.roleId);
      if (print !== p.members) return null;
      return lacking(list, (p.rights || []).filter((k) => P.PROTECTED.has(k)));
    }
    if (p.kind === 'unit') {
      const unit = tree().byId.get(p.unitId);
      if (!unit || fingerprint(unitShape(unit)) !== p.before) return null;
      const planned = await planUnit(null, p.unitId, p.patch);
      return planned ? planned.needs : [];
    }
    if (p.kind === 'advisor') {
      const needs = [];
      for (const [studentId, advisorId] of p.pairs || []) {
        const s = await db.findUserById(studentId);
        if (!s || s.advisorId !== advisorId) return null;
        needs.push({ right: 'records.manage', scopeUnitId: s.orgUnitId && tree().byId.has(s.orgUnitId) ? s.orgUnitId : tree().rootId });
      }
      return needs;
    }
    return null;
  }

  async function staleOf(c) {
    await access.reload(db);
    return (await currentNeeds(c)) === null;
  }

  async function unitStillAllowed(c) {
    const p = c.payload || {};
    if (p.kind !== 'unit') return true;
    const by = p.requestedBy && p.requestedBy !== 'system' ? await db.findUserById(p.requestedBy) : null;
    if (!by || !access.can(by, 'admin.org')) return false;
    try {
      await selfGrant.assertUnitChange({ db, access, user: by, id: p.unitId, patch: p.patch });
      await assertUnitKeepsRights(db, access, by, p.unitId, p.patch);
    } catch (err) {
      if (err && err.status) return false;
      throw err;
    }
    return true;
  }

  async function guard(c, { action, user }) {
    if (action !== 'approve') return;
    await selfGrant.serial(db, async () => {
      await access.reload(db);
      const now = await currentNeeds(c);
      if (now === null || !(await unitStillAllowed(c))) throw new HttpError(409, 'grant_stale');
      const by = user ? await db.findUserById(user.id) : null;
      if (!coversAll(by, [...needsOf(c), ...now])) throw new HttpError(409, 'grant_stale');
    });
  }

  async function approverOf(c) {
    const last = [...(c.history || [])].reverse().find((h) => h && h.action === 'approve' && h.by);
    return last ? db.findUserById(last.by) : null;
  }

  async function apply(c, by, recovery) {
    const p = c.payload || {};
    if (p.kind === 'assign') {
      const people = new Map();
      for (const i of p.items || []) {
        const marks = (i.rights || []).map((k) => mark(i, k, i.tokens[k], 'case', by, c.id));
        people.set(i.userId, [...(people.get(i.userId) || []), ...marks]);
      }
      for (const [userId, marks] of people) await writeMarks(userId, marks);
      for (const [userId, marks] of people) if (marks.some((m) => P.PRIVILEGED.has(m.right))) await dropKnownSecrets(secretsCtx, userId, by);
    } else if (p.kind === 'role') {
      const role = access.role(p.roleId);
      await db.updateRole(role.id, { permissions: P.cleanPermissions([...P.cleanPermissions(role.permissions), ...p.rights]) });
      await access.reload(db);
      const { list } = await membersPrint(p.roleId);
      const people = new Map();
      for (const x of list.filter((m) => m.u.active !== false)) {
        for (const k of p.rights) {
          const token = access.tokenOf(p.roleId, k);
          if (token === null) continue;
          const m = mark({ roleId: p.roleId, scopeUnitId: x.scope }, k, token, covered(x.u, k, x.scope) ? 'covered' : 'case', by, c.id);
          people.set(x.u.id, [...(people.get(x.u.id) || []), m]);
        }
      }
      for (const [userId, marks] of people) await writeMarks(userId, marks);
      if (p.rights.some((k) => P.PRIVILEGED.has(k))) await dropForHolders(secretsCtx, p.roleId, by);
    } else if (p.kind === 'unit') {
      await db.updateOrgUnit(p.unitId, p.patch);
    } else if (p.kind === 'advisor') {
      for (const [studentId, advisorId] of p.pairs || []) {
        const s = await db.findUserById(studentId);
        if (s && (recovery || (by && access.confirms(by, 'records.manage', s.orgUnitId || tree().rootId)))) await db.updateUser(s.id, { advisorRecords: advisorId });
      }
    }
  }

  async function onDecided(c, { recovery = false } = {}) {
    const p = c.payload || {};
    if (c.status !== 'approved') {
      audit({ action: 'grant_not_given', name: `${c.reference} ${p.kind}: ${c.status}` });
      return;
    }
    const done = await selfGrant.serial(db, async () => {
      await access.reload(db);
      const now = await currentNeeds(c);
      if (now === null || !(await unitStillAllowed(c))) return 'stale';
      const by = recovery ? 'system' : await approverOf(c);
      if (!recovery && !coversAll(by, [...needsOf(c), ...now])) return 'approver';
      const fresh = await neverHeld(needsOf(c).map((n) => n.right));
      await apply(c, by, recovery);
      await access.reload(db);
      const firsts = [];
      for (const k of fresh) {
        const people = await holdersOf(k);
        if (people.length) firsts.push([k, people]);
      }
      markHeld(firsts.map(([k]) => k), 'first_confirmed');
      return { by, firsts };
    });
    if (typeof done === 'string') {
      audit({ action: 'grant_stale', name: `${c.reference} ${p.kind}${done === 'approver' ? ' (the confirmer no longer holds it)' : ''}` });
      return;
    }
    audit({ action: 'grant_confirmed', name: `${c.reference} ${describeShort(p)}` });
    for (const [k, people] of done.firsts) await tellFirst(k, people, done.by);
  }

  async function membersPrint(roleId) {
    const list = [];
    for (const u of await db.listUsers({ roleId, limit: MAX_LIST })) {
      for (const a of access.assignmentsOf(u)) if (a && a.roleId === roleId) list.push({ u, scope: scopeOf(a.scopeUnitId) });
    }
    return { list, print: fingerprint(list.map((x) => `${x.u.id}|${x.scope}|${x.u.active !== false}`).sort()) };
  }

  async function planRole(actor, roleId, before, after) {
    const added = after.filter((k) => P.PROTECTED.has(k) && !before.includes(k));
    const out = { now: after, waiting: [], first: [], needs: [], covered: [], others: [] };
    if (!added.length) return out;
    const { list } = await membersPrint(roleId);
    const live = list.filter((x) => x.u.active !== false);
    const wait = [];
    const needs = [];
    for (const k of added) {
      const short = [];
      for (const x of live) {
        if (covered(x.u, k, x.scope)) out.covered.push({ userId: x.u.id, scopeUnitId: x.scope, right: k });
        else short.push(x);
      }
      if (!short.length) continue;
      if (!(await everHeld(k))) {
        out.first.push(k);
        for (const x of short) out.others.push({ userId: x.u.id, scopeUnitId: x.scope, right: k });
        continue;
      }
      wait.push(k);
      for (const x of short) needs.push({ right: k, scopeUnitId: x.scope });
    }
    out.now = after.filter((k) => !wait.includes(k));
    out.waiting = wait;
    out.needs = dedupe(needs);
    return out;
  }

  async function askRole(actor, roleId, planned) {
    const units = [...new Set(planned.needs.map((n) => n.scopeUnitId))].slice(0, 20);
    const opened = await openSafe(newCaseId(), actor, {
      kind: 'role', roleId, roleName: roleLabel(roleId), rights: planned.waiting, base: planned.base, members: planned.print,
      count: planned.count || 0, unitNames: units.map((id) => (id === null ? { en: '–', th: '–' } : unitLabel(id))), needs: planned.needs,
    });
    return summary([opened]);
  }

  const unitShape = (u) => ({ parentId: u.parentId || null, active: u.active !== false, code: u.code, kind: u.kind });

  function reachOf(acc, user, right) {
    const out = new Set();
    for (const s of acc.scopesHeld(user, right)) if (s !== null) acc.tree().descendants(s).forEach((id) => out.add(id));
    return out;
  }

  async function planUnit(actor, unitId, patch) {
    if (!patch) return null;
    const units = tree().list.map((u) => (u.id === unitId ? { ...u, ...patch } : u));
    const next = access.whatIf({ units });
    const needs = [];
    const gainers = new Set();
    for (const k of P.PROTECTED) {
      for (const u of await holdersOfIn(next, k, { all: true })) {
        const live = { ...u, active: true };
        const was = reachOf(access, live, k);
        for (const id of reachOf(next, live, k)) {
          if (was.has(id) || !tree().byId.has(id)) continue;
          needs.push({ right: k, scopeUnitId: id });
          gainers.add(u.id);
        }
      }
    }
    if (!needs.length) return null;
    const unit = tree().byId.get(unitId);
    return { needs: dedupe(needs), count: gainers.size, before: unit ? fingerprint(unitShape(unit)) : '' };
  }

  async function askUnit(actor, unitId, patch, planned) {
    const opened = await openSafe(newCaseId(), actor, {
      kind: 'unit', unitId, unitName: unitLabel(unitId), patch, before: planned.before, needs: planned.needs, count: planned.count,
    });
    return summary([opened]);
  }

  async function askAdvisors(actor, pairs) {
    const opened = [];
    for (let i = 0; i < pairs.length; i += MAX_PAIRS) {
      const chunk = pairs.slice(i, i + MAX_PAIRS);
      const units = new Set();
      for (const [studentId] of chunk) {
        const s = await db.findUserById(studentId);
        units.add(s && s.orgUnitId && tree().byId.has(s.orgUnitId) ? s.orgUnitId : tree().rootId);
      }
      const needs = dedupe([...units].map((scopeUnitId) => ({ right: 'records.manage', scopeUnitId })));
      opened.push(await openSafe(newCaseId(), actor, { kind: 'advisor', pairs: chunk, needs }));
    }
    return summary(opened);
  }

  async function askFor(user, caseId, entries) {
    const items = entries.map((e) => {
      const rights = e.rights.filter((k) => access.tokenOf(e.roleId, k) !== null);
      return itemOf(user, { ...e, rights, tokens: Object.fromEntries(rights.map((k) => [k, access.tokenOf(e.roleId, k)])) });
    }).filter((i) => i.rights.length);
    if (!items.length) return null;
    return openSafe(caseId, 'system', { kind: 'assign', items, needs: needsOfItems(items), subjectUserId: user.id });
  }

  async function waitingFor(user) {
    const list = access.withheldOf(user);
    if (!list.length) return [];
    const pend = await pendingAssign();
    return list.map((w) => {
      const open = pend.find((i) => i.userId === user.id && keyOf(i) === keyOf(w) && w.rights.some((k) => (i.rights || []).includes(k)));
      return {
        roleId: w.roleId, scopeUnitId: scopeOf(w.scopeUnitId), rights: [...w.rights],
        caseId: open ? open.caseId : null, reference: open ? open.reference : '', status: open ? 'pending' : 'none',
      };
    });
  }

  const made = {
    session, eligible, candidates, guard, onDecided, latch, latchAtStart, everHeld, markHeld, covered, planRole, askRole, planUnit, askUnit, askAdvisors, askFor,
    waitingFor, summary, staleOf, currentNeeds,
  };
  contexts.set(db, made);
  return made;
}

module.exports = { attach, ctxOf, registerType, describe, confirmRole, TYPE, LATCH, STEPS, KINDS, newCaseId };
