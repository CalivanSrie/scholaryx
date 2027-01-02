// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('./http');
const { supportsDbLinks } = require('./reset-links');
const { changes, ssoPrint, directoryPrint, mailPrint } = require('./protected-holds/sources');
const { isAdminPermission } = require('./permissions');

const ASK = 'second-admin-ask';
const YES = 'second-admin-yes';
const HOUR = 60 * 60 * 1000;
const ASK_HOURS = 72;
const YES_HOURS = 24;
const SUBJECT = { th: 'รอผู้ดูแลระบบคนที่สองยืนยัน', en: 'A change waits for a second administrator' };
const CONFIRMED = { th: 'ผู้ดูแลระบบคนที่สองยืนยันแล้ว', en: 'A second administrator confirmed your change' };
const REFUSED = { th: 'ผู้ดูแลระบบคนที่สองไม่ยืนยัน', en: 'A second administrator refused your change' };
const WHAT = {
  admin_account: { th: 'ให้สิทธิ์ผู้ดูแลระบบแก่บัญชี', en: 'Give administrator rights to an account' },
  admin_role: { th: 'เพิ่มสิทธิ์ผู้ดูแลระบบให้บทบาท', en: 'Add administrator rights to a role' },
  sign_in_source: { th: 'เปลี่ยนการเข้าสู่ระบบ รายชื่อบัญชี หรืออีเมลของระบบ', en: 'Change the sign-in, directory or email settings' },
};

const fingerprint = (by, kind, what) => crypto.createHash('sha256').update(JSON.stringify([String(by), kind, what])).digest('base64url');
const canSignIn = (u) => u.mustChangePassword !== true && Boolean(u.passwordHash || u.ssoSubject);
const short = (v) => String(v === undefined || v === null ? '' : v).slice(0, 200);

async function otherAdmins({ db, access }, userId) {
  const list = await db.listUsers({ roleId: 'admin', active: true, limit: 100000 });
  return list.filter((u) => u.id !== userId && access.isWorkingAdmin(u) && canSignIn(u));
}

async function waitingOf(db, people) {
  const out = [];
  for (const p of people) for (const s of await db.listSignInSteps(ASK, p.id)) if (!s.taken) out.push({ id: s.key, userId: p.id, expires: s.expiresAt, ...s.data });
  return out.sort((a, b) => a.at - b.at);
}

async function settle(db, entry, by, yes, now = Date.now()) {
  if (!(await db.takeSignInStep(ASK, entry.id))) return false;
  await db.finishSignInStep(ASK, entry.id);
  if (yes) await db.saveSignInStep({ key: entry.id, kind: YES, userId: entry.userId, data: { by: by.id, byName: by.name }, expiresAt: now + YES_HOURS * HOUR });
  return true;
}

function createSecondAdmin({ db, settings, access, mail = null, enabled = true, strict = false, heldUntil = () => 0 }) {
  const ready = () => enabled && supportsDbLinks(db) && typeof db.listUsers === 'function';
  const log = (user, action, name) => settings.audit({ action, name, by: user.id, byName: user.name });
  const label = (ask) => `${ask.kind}: ${ask.subject}${ask.details.length ? ` (${ask.details.join('; ')})` : ''}`;

  function tell(admins, user, ask) {
    if (!mail || typeof mail.letter !== 'function') return;
    for (const a of admins) {
      mail.letter(a, SUBJECT, {
        heading: SUBJECT,
        body: {
          th: [`${user.name} ขอทำรายการด้านล่าง ซึ่งต้องมีผู้ดูแลระบบอีกคนยืนยันก่อน หากท่านไม่ทราบเรื่องนี้ กรุณาสอบถามก่อนยืนยัน`],
          en: [`${user.name} asked for the change below. It needs another administrator to confirm it. If you do not know about it, ask before you confirm.`],
        },
        rows: [
          { th: 'รายการ', en: 'Change', value: WHAT[ask.kind] },
          { th: 'สำหรับ', en: 'For', value: ask.subject },
          ...(ask.details.length ? [{ th: 'รายละเอียด', en: 'Details', value: ask.details.join('; ') }] : []),
        ],
        path: '/console', button: { th: 'ตรวจสอบรายการ', en: 'Review the change' }, pool: 'security', priority: true,
      });
    }
  }

  async function tellBack(entry, yes) {
    if (!mail || typeof mail.letter !== 'function') return;
    const person = await db.findUserById(entry.userId);
    if (!person || person.active === false) return;
    mail.letter(person, yes ? CONFIRMED : REFUSED, {
      heading: yes ? CONFIRMED : REFUSED,
      body: yes
        ? { th: [`กรุณาทำรายการเดิมอีกครั้งภายใน ${YES_HOURS} ชั่วโมง ระบบจึงจะเปลี่ยนให้`], en: [`Make the same change again within ${YES_HOURS} hours. It takes effect only then.`] }
        : { th: ['ระบบไม่ได้เปลี่ยนแปลงอะไร'], en: ['Nothing was changed.'] },
      rows: [{ th: 'รายการ', en: 'Change', value: WHAT[entry.kind] }, { th: 'สำหรับ', en: 'For', value: entry.subject }],
      path: '/console', button: { th: 'เปิดหน้าผู้ดูแลระบบ', en: 'Open the back office' }, pool: 'security', priority: true,
    });
  }

  async function confirm(user, { kind, subject, details = [], what }) {
    if (!ready()) return;
    const ask = { kind, subject: short(subject), details: details.slice(0, 20).map(short) };
    const others = await otherAdmins({ db, access }, user.id);
    if (!others.length) {
      log(user, 'second_admin_alone', label(ask));
      return;
    }
    const key = fingerprint(user.id, kind, what);
    const yes = await db.takeSignInStep(YES, key);
    if (yes) await db.finishSignInStep(YES, key);
    if (yes && (yes.data.by === 'system' || others.some((a) => a.id === yes.data.by))) {
      log(user, 'second_admin_used', `${label(ask)}; ${yes.data.byName || yes.data.by}`);
      return;
    }
    const at = Date.now();
    if (await db.saveSignInStep({ key, kind: ASK, userId: user.id, data: { ...ask, about: what && what.userId ? String(what.userId) : '', at, byName: user.name }, expiresAt: at + ASK_HOURS * HOUR })) {
      log(user, 'second_admin_asked', label(ask));
      tell(others, user, ask);
    }
    throw new HttpError(409, 'second_admin_needed');
  }

  const grantsAdmin = (roles) => (roles || []).filter((a) => a && access.grantsAdmin(a.roleId));

  const needed = async (user) => ready() && (await otherAdmins({ db, access }, user.id)).length > 0;

  async function forRoles(user, target, added) {
    const roles = grantsAdmin(added);
    if (!roles.length) return;
    await confirm(user, {
      kind: 'admin_account', subject: `${target.name} (${target.studentId})`, details: [[...new Set(roles.map((a) => a.roleId))].join(', ')],
      what: { userId: target.id || `new:${target.studentId}:${target.email}`, roles: roles.map((a) => [a.roleId, a.scopeUnitId === undefined ? null : a.scopeUnitId]).sort() },
    });
  }

  async function forRoleRights(user, role, added) {
    const rights = added.filter(isAdminPermission).sort();
    if (!rights.length) return;
    await confirm(user, { kind: 'admin_role', subject: `${(role.name || {}).en || (role.name || {}).th || role.id} (${role.id})`, details: rights, what: { roleId: role.id, rights } });
  }

  async function forSources(user, before, after, sources) {
    if (!strict) return;
    const found = changes(before, after, sources);
    if (!found.length) return;
    await confirm(user, {
      kind: 'sign_in_source', subject: found.map((c) => c.source).join(', '), details: found.flatMap((c) => c.fields.map((f) => `${c.source}.${f}`)),
      what: { found, after: fingerprintOfSources(after, found) },
    });
  }

  async function people() {
    const seen = new Map();
    for (const r of access.roles()) {
      if (!access.grantsAdmin(r.id)) continue;
      for (const u of await db.listUsers({ roleId: r.id, active: true, limit: 100000 })) seen.set(u.id, u);
    }
    return [...seen.values()];
  }

  const mayDecide = (user, e) => e.userId !== user.id && e.about !== user.id && !(heldUntil(user) > Date.now());

  async function list(user) {
    if (!ready() || !access.isWorkingAdmin(user)) return [];
    return (await waitingOf(db, await people())).map((e) => ({
      id: e.id, kind: e.kind, subject: e.subject, details: e.details, byName: e.byName, at: new Date(e.at).toISOString(), until: new Date(e.expires).toISOString(), canDecide: mayDecide(user, e),
    }));
  }

  async function decide(user, id, yes) {
    if (!ready() || !access.isWorkingAdmin(user)) throw new HttpError(404, 'not_found');
    const entry = (await waitingOf(db, await people())).find((e) => e.id === id);
    if (!entry) throw new HttpError(404, 'not_found');
    if (!mayDecide(user, entry)) throw new HttpError(403, 'second_admin_not_you');
    if (!(await settle(db, entry, user, yes))) throw new HttpError(404, 'not_found');
    log(user, yes ? 'second_admin_confirmed' : 'second_admin_refused', `${entry.byName}: ${label(entry)}`);
    await tellBack(entry, yes);
  }

  return { ready, needed, forRoles, forRoleRights, forSources, list, decide, label, waiting: async () => waitingOf(db, await people()) };
}

const PRINTS = { sso: ssoPrint, directory: directoryPrint, mail: mailPrint };
const fingerprintOfSources = (state, found) => found.map((c) => [c.source, PRINTS[c.source](state)]);

module.exports = { createSecondAdmin, settle, YES_HOURS };
