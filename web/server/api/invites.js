'use strict';

const { HttpError } = require('../lib/http');
const { createAccountRules } = require('../lib/account-rules');
const { assertCanManage } = require('../lib/admin-guard');
const { holdBefore } = require('../lib/protected-holds');
const selfGrant = require('../lib/records/self-grant');

function register(route, ctx) {
  const { db, auth, settings, mail = null, access } = ctx;
  const { roleAssign, invites } = createAccountRules({ db, auth, settings, access, mail });

  async function targetOf(by, id) {
    access.require(by, 'admin.users');
    const target = await db.findUserById(id);
    if (!target) throw new HttpError(404, 'not_found');
    assertCanManage(access, by, target);
    return target;
  }

  route('POST', '/api/admin/users/:id/invite', async ({ req, user, params, body }) => {
    access.require(user, 'admin.users');
    if (!invites.ready()) throw new HttpError(404, 'not_available');
    const found = await targetOf(user, params.id);
    if (found.id === user.id) throw new HttpError(403, 'cannot_change_self');
    invites.assertCanReceive(found);
    await roleAssign.prove(req, user, body);
    const updated = await selfGrant.serial(db, async () => {
      await access.reload(db);
      const by = await db.findUserById(user.id);
      if (!by || by.active === false) throw new HttpError(403, 'sign_in_again');
      const target = await targetOf(by, found.id);
      return invites.send(target, by, { again: true, before: () => holdBefore(ctx, target, { reason: 'invited_again', by }) });
    });
    return { ok: true, invitedAt: updated.invitedAt };
  }, { feature: 'accounts' });
}

module.exports = { register };
