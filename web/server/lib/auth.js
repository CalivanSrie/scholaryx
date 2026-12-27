'use strict';

const crypto = require('node:crypto');
const { readAuthCookie, authCookie, appendCookie, HttpError } = require('./http');
const { deviceLabel } = require('./device');
const { facultyNames } = require('./org');
const { rememberPerson } = require('./request-person');

const COOKIE = 'scx_sid';
const userCache = new WeakMap();
const idleOut = new WeakSet(); // requests whose session just ended for not being used

/**
 * idleMinutes: { role: minutes } — sign out after that long without use (admins and staff by default).
 */
function createAuth({ db, sessions, secureCookies, idleMinutes = {}, fresh = async () => {} }) {
  const secureNow = () => Boolean(typeof secureCookies === 'function' ? secureCookies() : secureCookies);
  function tokenOf(req) {
    return readAuthCookie(req, COOKIE, secureCookies);
  }

  async function currentUser(req) {
    if (userCache.has(req)) return userCache.get(req);
    const token = tokenOf(req);
    const [session] = await Promise.all(token ? [sessions.get(token), fresh()] : [null, fresh().catch(() => {})]);
    let user = session ? await db.findUserById(session.userId) : null;
    // Read fresh on every request, so a turned-off account or a new role applies at once.
    if (user && user.active === false) {
      await sessions.destroyUser(user.id);
      user = null;
    }
    // Not used for too long (admins, staff): sign out this session.
    const minutes = user ? Number(typeof idleMinutes === 'function' ? idleMinutes(user) : idleMinutes[user.role]) : 0;
    const idle = minutes > 0 ? minutes * 60 * 1000 : 0;
    if (user && idle && Date.now() - (session.lastSeen || 0) > idle) {
      await sessions.destroy(token);
      idleOut.add(req);
      user = null;
    }
    // A refresh the page makes on its own (the notification bell, every two minutes) is not use: counting it
    // would keep an unattended admin or staff screen signed in forever.
    const background = req.headers['x-scholaryx-background'] === '1' && (req.method === 'GET' || req.method === 'HEAD');
    if (user && !background) await sessions.touch(token, session);
    if (user) rememberPerson(req, { id: user.id, role: user.role, token });
    userCache.set(req, user);
    return user;
  }

  /** Whether this request found its session ended for not being used. */
  const wasIdle = (req) => idleOut.has(req);

  /** @param {import('http').IncomingMessage} [req]  to note which device signed in (shown on the account page) */
  async function startSession(res, user, req) {
    if (user.active === false) throw new HttpError(403, 'account_disabled');
    // The session this browser had before (someone else who did not sign out on a shared computer, or
    // this person before a password change) ends: its cookie is replaced, so nobody should hold it.
    if (req) await sessions.destroy(tokenOf(req));
    const token = await sessions.create(user.id, req ? deviceLabel(req.headers['user-agent']) : '');
    appendCookie(res, authCookie(COOKIE, token, { maxAge: sessions.ttlSeconds, secure: secureNow() }));
    if (req) rememberPerson(req, { id: user.id, role: user.role, token });
    return crypto.hash('sha256', token, 'base64url').slice(0, 16);
  }

  async function endSession(req, res) {
    await sessions.destroy(tokenOf(req));
    appendCookie(res, authCookie(COOKIE, '', { maxAge: 0, secure: secureNow() }));
  }

  /** Ends every session of one person. */
  const endAllSessions = async (userId) => sessions.destroyUser(userId);

  /** This person's signed-in devices, and ending one of them. */
  const listSessions = async (req, userId) => sessions.listUser(userId, tokenOf(req));
  const endSessionById = async (userId, id) => sessions.destroyOne(userId, id);

  return { currentUser, startSession, endSession, endAllSessions, wasIdle, listSessions, endSessionById };
}

/** The only user fields that ever leave the server. */
function publicUser(u, tree = null) {
  if (!u) return null;
  return {
    id: u.id,
    studentId: u.studentId,
    email: u.email,
    name: u.name,
    faculty: u.faculty || '',
    facultyName: facultyNames(u, tree),
    role: u.role,
    // Only a version string: the picture itself is fetched from /api/me/avatar?v=…
    avatar: u.avatar && u.avatar.sha256 ? { v: u.avatar.sha256.slice(0, 16) } : null,
    mustChangePassword: u.mustChangePassword === true,
    twoFactor: { enabled: Boolean(u.twoFactor && u.twoFactor.enabled) },
    lang: typeof u.lang === 'string' && u.lang ? u.lang : null,
  };
}

module.exports = { createAuth, publicUser };
