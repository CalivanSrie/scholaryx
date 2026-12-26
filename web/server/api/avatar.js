'use strict';

/**
 * Profile picture. The browser crops the photo to a square and converts it to WebP before sending,
 * so the original photo never reaches the server. The server accepts only a square WebP,
 * at most 1024 × 1024 and 2 MB. Pictures live in <upload folder>/<account number>/profile/.
 * Replacing or removing the picture deletes the old file at once, and the profile folder is then
 * emptied of anything else, so it only ever holds the current picture.
 * Optional: needs db.setUserAvatar (server/db/CONTRACT.md).
 */

const { HttpError } = require('../lib/http');
const { sha256 } = require('../lib/uploads');
const { checkUpload } = require('../lib/file-checks/pool');
const { sendStored } = require('./files');
const { avatarByRecord } = require('../lib/record-photos');
const { createKeyedLock } = require('../lib/keyed-lock');

const MIN_SIDE = 64;

function register(route, { db, uploads, rateLimits, features, access }) {
  const onePerPerson = createKeyedLock();
  const supported = () => typeof db.setUserAvatar === 'function';
  const requireSupport = () => {
    if (!supported()) throw new HttpError(404, 'not_available');
  };
  const refuseStudents = (user) => {
    if (avatarByRecord(features, access, user)) throw new HttpError(403, 'avatar_by_record');
  };

  route('POST', '/api/me/avatar', async ({ user, body, purpose }) => {
    requireSupport();
    rateLimits.take('avatarChanges', user.id);
    refuseStudents(user);
    const type = await checkUpload(body, purpose);
    if (type.width !== type.height || type.width < MIN_SIDE) throw new HttpError(422, 'image_not_square');
    return onePerPerson(user.id, async () => {
      const storeId = await uploads.save(body, { owner: user.studentId, area: 'profile', ext: 'webp' });
      const avatar = { storeId, sha256: sha256(body), size: body.length, updatedAt: new Date().toISOString() };
      let previous;
      try {
        previous = await db.setUserAvatar(user.id, avatar);
      } catch (err) {
        await uploads.remove(storeId);
        throw err;
      }
      // The old picture goes at once (also one from before the per-person folders), then anything else.
      if (previous && previous.storeId && previous.storeId !== storeId) await uploads.remove(previous.storeId);
      await uploads.clearArea(user.studentId, 'profile', storeId);
      return { avatar: { v: avatar.sha256.slice(0, 16) } };
    });
  }, { feature: 'avatars', upload: 'avatar' });

  route('POST', '/api/me/avatar/delete', async ({ user }) => {
    requireSupport();
    rateLimits.take('avatarChanges', user.id);
    refuseStudents(user);
    return onePerPerson(user.id, async () => {
      const previous = await db.setUserAvatar(user.id, null);
      if (previous && previous.storeId) await uploads.remove(previous.storeId);
      await uploads.clearArea(user.studentId, 'profile');
      return { ok: true };
    });
  }, { feature: 'avatars' });

  route('GET', '/api/me/avatar', async ({ req, res, user }) => {
    if (!supported() || !user.avatar || !user.avatar.storeId) throw new HttpError(404, 'not_found');
    if (avatarByRecord(features, access, user) && typeof access.isHeld === 'function' && access.isHeld(user)) throw new HttpError(404, 'not_found');
    const a = user.avatar;
    await sendStored(req, res, uploads, { storeId: a.storeId, sha256: a.sha256, mime: 'image/webp', name: 'avatar.webp', inline: true });
    return undefined;
  }, { feature: 'avatars' });
}

module.exports = { register };
