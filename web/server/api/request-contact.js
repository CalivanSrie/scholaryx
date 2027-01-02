'use strict';

const { HttpError } = require('../lib/http');
const { openContact } = require('../lib/request-contact');

const shown = (r) => ({ contact: openContact(r && r.contact) });

function register(route, { db, access }) {
  route('GET', '/api/me/request-contact', async ({ user }) => {
    access.require(user, 'requests.own');
    const mine = (await db.listRequests(user.id, {}))
      .map((r) => ({ at: r.createdAt, contact: openContact(r.contact) }))
      .filter((r) => r.contact)
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    return { email: user.email || '', phone: mine.length ? mine[0].contact.phone : '' };
  }, { feature: 'requests' });

  route('GET', '/api/requests/:id/contact', async ({ user, params }) => {
    access.require(user, 'requests.own');
    const r = await db.getRequest(user.id, params.id);
    if (!r) throw new HttpError(404, 'not_found');
    return shown(r);
  }, { feature: 'requests' });

  route('GET', '/api/staff/requests/:id/contact', async ({ user, params }) => {
    const r = await db.getRequestById(params.id);
    access.requireRequest(user, r);
    return shown(r);
  }, { feature: 'requests' });

  route('GET', '/api/teacher/requests/:id/contact', async ({ user, params }) => {
    access.require(user, 'sign.requests');
    const r = await db.getRequestById(params.id);
    if (!access.isSignerOf(user, r)) throw new HttpError(404, 'not_found');
    return shown(r);
  }, { feature: 'signatures' });
}

module.exports = { register };
