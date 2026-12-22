'use strict';

const R = require('./rules');

module.exports = function follow(svc) {
  const { db } = svc;

  svc.newFollow = () => {
    const code = R.newCode();
    return { code: R.showCode(code), hash: R.hashOf(code) };
  };

  svc.follow = async (user, body) => {
    if (!svc.rights.active(user)) throw svc.fail(404, 'not_found');
    const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const code = R.normalizeCode(given.code);
    const item = code ? await db.findFeedbackByFollow(R.hashOf(code)) : null;
    if (!item || !item.anonymous) throw svc.fail(404, 'not_found');
    return {
      topic: item.topic, subject: item.subject, createdOn: item.createdOn, status: item.status,
      replies: item.replies.map((r) => ({ text: r.text, on: r.on })),
    };
  };
};
