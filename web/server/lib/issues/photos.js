'use strict';

const R = require('./rules');
const { turnFor } = require('../upload-quota');

module.exports = function photos(svc) {
  const { db } = svc;

  svc.unusedCount = async (user) => {
    if (!svc.files) return 0;
    const mine = await svc.files.list(user.id);
    if (!mine.length) return 0;
    const used = new Set(await db.issuePhotoUse({ ids: mine.map((f) => f.id) }));
    return mine.filter((f) => !used.has(f.id)).length;
  };

  svc.upload = async (user, buffer, name) => {
    if (!svc.rights.active(user) || !svc.files) throw svc.fail(404, 'not_found');
    const room = async () => {
      if (await svc.unusedCount(user) >= R.LIMITS.unused) throw svc.fail(409, 'too_many_files');
    };
    await room();
    return { file: await svc.files.save(user.id, buffer, name, { room, turn: turnFor(svc.uploads, user, buffer) }) };
  };

  svc.ownPhotos = async (user, given, max) => {
    const ids = given === undefined ? [] : given;
    if (!Array.isArray(ids) || ids.length > max || new Set(ids).size !== ids.length || ids.some((id) => typeof id !== 'string' || !R.FILE_ID.test(id))) throw svc.invalid({ photoIds: 'invalid' });
    if (!ids.length) return [];
    if (!svc.files) throw svc.invalid({ photoIds: 'invalid' });
    for (const id of ids) if (!(await svc.files.meta(user.id, id))) throw svc.invalid({ photoIds: 'invalid' });
    if ((await db.issuePhotoUse({ ids })).length) throw svc.invalid({ photoIds: 'invalid' });
    return [...ids];
  };

  svc.photoViews = async (owner, ids) => {
    const out = [];
    if (!svc.files) return out;
    for (const id of ids || []) {
      const m = await svc.files.meta(owner, id);
      if (m) out.push({ id: m.id, name: m.name, size: m.size, type: m.type });
    }
    return out;
  };
};
