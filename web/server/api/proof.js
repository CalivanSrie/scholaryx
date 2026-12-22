'use strict';

const { HttpError } = require('../lib/http');
const { createProof, proofPurpose } = require('../lib/proof');
const { ANY, rejectUnknown } = require('../lib/admin-guard');

function register(route, { db, auth, settings, access, features, mail = null }) {
  const proof = createProof({ db, auth, mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });

  route('POST', '/api/proof/token', async ({ req, user, body }) => {
    rejectUnknown(body, { purpose: ANY }, { code: 'invalid_fields' });
    const purpose = proofPurpose(body.purpose);
    if (!purpose) throw new HttpError(400, 'bad_purpose');
    if (purpose.feature && !features.on(purpose.feature)) throw new HttpError(404, 'not_found');
    if (purpose.permission) access.require(user, purpose.permission);
    return proof.issueToken(req, user, body);
  });
}

module.exports = { register };
