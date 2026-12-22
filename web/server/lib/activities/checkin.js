'use strict';

const crypto = require('node:crypto');
const R = require('./rules');

const PREFIX = 'scxa1';
const USER_ID = /^[A-Za-z0-9_:-]{1,80}$/;
const MAC = /^[0-9A-HJKMNP-TV-Z]{16}$/;
const KEY = /^[A-Za-z0-9_-]{43}$/;
const plainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function sameText(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  if (x.length !== y.length) {
    crypto.timingSafeEqual(x, x);
    return false;
  }
  return crypto.timingSafeEqual(x, y);
}

module.exports = function checkin(svc) {
  const { db } = svc;

  const keyState = () => {
    const saved = (svc.settings.get() || {}).activitiesCheckin;
    return plainObject(saved) && typeof saved.key === 'string' && KEY.test(saved.key) ? saved : null;
  };
  const makeKey = () => {
    const state = { key: crypto.randomBytes(32).toString('base64url'), since: svc.nowIso() };
    svc.settings.saveOverrides({ ...svc.settings.getOverrides(), activitiesCheckin: state });
    return state;
  };
  const keyBuffer = () => Buffer.from((keyState() || makeKey()).key, 'base64url');
  const macOf = (key, userId, w) => R.crockford(crypto.createHmac('sha256', key).update(`act|${userId}|${w}`).digest(), 16);
  const windowOf = () => Math.floor(svc.clock() / 1000 / svc.config().codeSeconds);

  svc.rotateKey = (user) => {
    const state = makeKey();
    svc.audit({ action: 'activities_key_rotated', name: state.since }, user);
    return { since: state.since };
  };

  svc.personalCode = (user) => {
    if (!svc.rights.active(user) || !USER_ID.test(String(user.id))) throw svc.fail(404, 'not_found');
    const seconds = svc.config().codeSeconds;
    const w = windowOf();
    return { token: `${PREFIX}.${user.id}.${w}.${macOf(keyBuffer(), user.id, w)}`, expiresAt: new Date((w + 1) * seconds * 1000).toISOString(), codeSeconds: seconds };
  };

  const personOfToken = (token) => {
    if (typeof token !== 'string' || token.length > 160) return null;
    const parts = token.split('.');
    if (parts.length !== 4 || parts[0] !== PREFIX) return null;
    const [, userId, w, mac] = parts;
    if (!USER_ID.test(userId) || !/^\d{1,12}$/.test(w) || !MAC.test(mac)) return null;
    const now = windowOf();
    const claimed = Number(w);
    const fresh = claimed === now || claimed === now - 1;
    const good = sameText(macOf(keyBuffer(), userId, claimed), mac);
    return fresh && good ? userId : null;
  };

  const sessionOf = (a, id) => (typeof id === 'string' && R.SESSION_ID.test(id) ? a.sessions.find((s) => s.id === id) || null : null);

  svc.checkin = async (user, id, body) => {
    const given = svc.plain(body, ['sessionId', 'token', 'userId']);
    const a = await svc.activityOf(id);
    if (!a || !svc.rights.checksIn(user, a) || (!svc.rights.manages(user, a) && ['draft', 'cancelled'].includes(a.status))) throw svc.fail(404, 'not_found');
    const session = sessionOf(a, given.sessionId);
    if (!session) throw svc.invalid({ sessionId: 'invalid' });
    if ((given.token === undefined) === (given.userId === undefined)) throw svc.invalid({ token: 'required' });
    if (a.status === 'confirmed') throw svc.fail(409, 'already_confirmed');
    if (!['open', 'closed'].includes(a.status)) throw svc.fail(409, 'outside_session');
    const win = R.sessionWindow(session, svc.timezone(), svc.config().checkinWindowMinutes);
    const now = svc.clock();
    if (now < win.from || now > win.to) throw svc.fail(409, 'outside_session');
    let userId;
    let method;
    if (given.token !== undefined) {
      userId = personOfToken(given.token);
      if (!userId) throw svc.fail(409, 'code_expired');
      method = 'scan';
    } else {
      userId = typeof given.userId === 'string' && USER_ID.test(given.userId) ? given.userId : null;
      if (!userId) throw svc.invalid({ userId: 'invalid' });
      method = 'staff';
    }
    const person = await db.findUserById(userId);
    if (!person) throw svc.fail(method === 'scan' ? 409 : 404, method === 'scan' ? 'code_expired' : 'not_found');
    if (person.id === user.id || !svc.rights.fits(person, a)) throw svc.fail(409, 'not_allowed');
    if (a.signUp === 'required') {
      const row = await db.getSignUp({ activityId: a.id, userId: person.id });
      if (!row || row.status !== 'signed_up') throw svc.fail(409, 'not_signed_up');
    }
    const added = await db.addCheckins([{ activityId: a.id, sessionId: session.id, userId: person.id, method, by: user.id, at: svc.nowIso() }]);
    if (added) await svc.hoursAfterCheckin(a.id, [person.id], user.id);
    return { person: { name: person.name || '', studentId: person.studentId || '' }, already: added === 0 };
  };

  svc.sessionOf = sessionOf;
};
