'use strict';

const R = require('./rules');
const languages = require('../languages');

module.exports = function evaluate(svc) {
  const { db, access } = svc;

  const staffOr404 = async (user, id, { manager = true } = {}) => {
    const i = await svc.internOf(id);
    if (!i || !(svc.rights.supervises(user, i) || (manager && svc.rights.manages(user, i)))) throw svc.fail(404, 'not_found');
    return i;
  };
  svc.staffOr404 = staffOr404;
  const opened = (i) => svc.today() >= R.evaluateFrom(i, svc.config());

  svc.createLink = async (user, id, body, origin) => {
    const i = await staffOr404(user, id);
    if (svc.versionOf(svc.bodyOf(body)) !== i.version || i.status !== 'approved') throw svc.fail(409, 'internship_changed');
    if (i.mentorEval || i.mentorWaived) throw svc.fail(409, 'already_evaluated');
    if (!opened(i)) throw svc.fail(409, 'too_early');
    const token = R.newToken();
    const now = svc.nowIso();
    const expiresAt = new Date(svc.clock() + svc.config().linkDays * R.DAY).toISOString();
    const saved = await svc.saveIntern({ ...i, linkHash: R.hashOf(token), linkExpiresAt: expiresAt, linkBy: user.id, linkAt: now }, i.version);
    svc.audit({ action: 'internship_link_created', name: i.id }, user);
    return { url: `${origin || ''}/intern-evaluate#${token}`, expiresAt, version: saved.version };
  };

  const byToken = async (token) => {
    if (typeof token !== 'string' || !R.TOKEN.test(token)) return null;
    const i = await db.getInternshipByLink(R.hashOf(token));
    if (!i || i.status !== 'approved' || i.mentorEval || !i.linkExpiresAt || Date.parse(i.linkExpiresAt) <= svc.clock()) return null;
    return i;
  };

  svc.openForm = async (body) => {
    const i = await byToken(svc.bodyOf(body).token);
    if (!i) throw svc.fail(404, 'not_found');
    const [student, company] = await Promise.all([db.findUserById(i.studentId), db.getInternCompany(i.companyId)]);
    const tree = access.tree();
    const faculty = student && student.orgUnitId && tree.byId.has(student.orgUnitId) ? tree.facultyOf(student.orgUnitId) : null;
    return {
      form: {
        student: { name: student ? student.name || '' : '', faculty: faculty ? { en: (faculty.name && faculty.name.en) || '', th: (faculty.name && faculty.name.th) || '' } : null },
        company: { name: company ? company.name : { en: '', th: '' } }, role: i.role, fromDate: i.fromDate, toDate: i.toDate, criteria: i.criteria || [],
        langs: languages.enabled(svc.settings),
      },
    };
  };

  svc.submitForm = async (body) => {
    const given = svc.bodyOf(body);
    const i = await byToken(given.token);
    if (!i) throw svc.fail(404, 'not_found');
    const fields = {};
    const name = svc.text(given.name, 120);
    if (!name) fields.name = 'required';
    const s = R.readScores(i.criteria || [], given.scores);
    if (s.error) fields[s.key ? `scores.${s.key}` : 'scores'] = s.error;
    if (Object.keys(fields).length) throw svc.invalid(fields);
    const at = svc.nowIso();
    try {
      await db.submitMentorEvaluation({ hash: i.linkHash, at, evaluation: { scores: s.scores, total: s.total, max: s.max, name, comment: svc.longText(given.comment, 1000), at } });
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(404, 'not_found');
      throw err;
    }
    svc.audit({ action: 'internship_mentor_evaluated', name: i.id });
    return { done: true };
  };

  svc.superviseEvaluate = async (user, id, body) => {
    const i = await staffOr404(user, id, { manager: false });
    const given = svc.bodyOf(body);
    if (svc.versionOf(given) !== i.version || i.status !== 'approved') throw svc.fail(409, 'internship_changed');
    if (!opened(i)) throw svc.fail(409, 'too_early');
    const s = R.readScores(i.criteria || [], given.scores);
    if (s.error) throw svc.invalid({ [s.key ? `scores.${s.key}` : 'scores']: s.error });
    const saved = await svc.saveIntern({ ...i, supervisorEval: { scores: s.scores, total: s.total, max: s.max, by: user.id, at: svc.nowIso() } }, i.version);
    return { internship: await svc.staffFull(saved) };
  };

  svc.superviseResult = async (user, id, body) => {
    const i = await staffOr404(user, id, { manager: false });
    const given = svc.bodyOf(body);
    if (svc.versionOf(given) !== i.version || i.status !== 'approved') throw svc.fail(409, 'internship_changed');
    if (!R.RESULTS.includes(given.result)) throw svc.invalid({ result: 'invalid' });
    if (!opened(i)) throw svc.fail(409, 'too_early');
    if (!i.supervisorEval || !(i.mentorEval || i.mentorWaived)) throw svc.fail(409, 'evaluation_missing');
    const saved = await svc.saveIntern({ ...i, status: 'done', result: given.result, resultBy: user.id, resultAt: svc.nowIso(), linkHash: null, linkExpiresAt: null }, i.version);
    return { internship: await svc.staffFull(saved) };
  };
};
