'use strict';

const { clientIp } = require('../lib/security');
const workflow = require('../lib/workflow');
const RP = require('../lib/record-photos');
const { sendStored } = require('./files');

const FEATURE = { feature: RP.FEATURE };

function register(route, ctx) {
  const { rateLimits, config } = ctx;
  const trustProxy = Boolean(((config && config.app) || {}).server && config.app.server.trustProxy);
  RP.registerType(workflow);
  const flow = RP.attach(ctx);
  const noStore = (res) => res.setHeader('Cache-Control', 'no-store');

  route('GET', '/api/records/me/photo', async ({ res, user }) => {
    noStore(res);
    return flow.mine(user);
  }, FEATURE);

  route('POST', '/api/records/me/photo', async ({ req, res, user, body }) => {
    noStore(res);
    rateLimits.take('avatarChanges', user.id);
    return { photo: await flow.submit(user, body, req.headers['x-photo-crop']) };
  }, { ...FEATURE, upload: 'recordPhoto' });

  route('POST', '/api/records/me/photo/removal', async ({ res, user }) => {
    noStore(res);
    rateLimits.take('avatarChanges', user.id);
    return { photo: await flow.remove(user) };
  }, FEATURE);

  route('POST', '/api/records/photos/:id/withdraw', async ({ res, user, params }) => {
    noStore(res);
    rateLimits.take('avatarChanges', user.id);
    return { photo: await flow.withdraw(user, params.id) };
  }, FEATURE);

  route('GET', '/api/records/photos/:id', async ({ req, res, user, params, query }) => {
    const { photo, own, file } = await flow.open(user, params.id, query.get('part'));
    await sendStored(req, res, ctx.uploads, file);
    if (!own) await flow.logView(user, photo, clientIp(req, trustProxy));
    return undefined;
  }, { ...FEATURE, download: true });

  route('GET', '/api/records/:userId/photo', async ({ res, user, params }) => {
    noStore(res);
    return flow.of(user, params.userId);
  }, FEATURE);
}

module.exports = { register };
