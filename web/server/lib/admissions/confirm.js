'use strict';

const LIST = 200;
const hooks = [];

function onOffered(fn) {
  if (typeof fn === 'function' && !hooks.includes(fn)) hooks.push(fn);
}

module.exports = function confirm(svc) {
  const { db } = svc;
  const adb = () => svc.adb();
  const OPEN = ['passed', 'confirmed'];

  const own = async (applicant, id) => {
    const app = await svc.appOf(id);
    if (!applicant || !app || app.applicantId !== applicant.id) throw svc.fail(404, 'not_found');
    return app;
  };

  svc.resultOf = async (app) => {
    const r = await adb().getResult(app.id);
    if (!r || !r.publishedAt) {
      const status = ['draft', 'withdrawn'].includes(app.status) ? app.status : 'in_review';
      return { applicationId: app.id, number: app.number, published: false, status };
    }
    const now = svc.now();
    const open = !r.confirmBy || r.confirmBy >= now;
    const placed = r.outcome !== 'failed' && r.programmeId;
    let programme = null;
    if (placed) {
      const list = await adb().listProgrammes(app.roundId);
      const p = list.find((x) => x.id === r.programmeId) || null;
      if (p) {
        const cur = p.curriculumId && typeof db.getCurriculum === 'function' ? await Promise.resolve(db.getCurriculum(p.curriculumId)).catch(() => null) : null;
        programme = { id: p.id, curriculumId: p.curriculumId, majorId: p.majorId, level: p.level, programType: p.programType, name: cur && cur.name ? cur.name : null };
      }
    }
    return {
      applicationId: app.id, number: app.number, published: true, status: app.status, programme,
      confirmBy: app.status === 'passed' ? r.confirmBy : null,
      promoted: Boolean(r.offerKey),
      can: { confirm: app.status === 'passed' && open, decline: OPEN.includes(app.status) && open },
    };
  };

  svc.applicantResult = async (applicant, id) => ({ result: await svc.resultOf(await own(applicant, id)) });

  svc.confirmSeat = async (applicant, id, body) => {
    svc.bodyOf(body || {}, []);
    const app = await own(applicant, id);
    try {
      await adb().confirmSeat(app.id, { at: svc.now() });
    } catch (err) {
      if (!svc.conflict(err)) throw err;
      throw svc.fail(409, err.field === 'seats' ? 'seats_full' : err.field === 'deadline' ? 'confirm_closed' : 'not_offered');
    }
    svc.note('admissions.seat_confirmed', { roundId: app.roundId, applicationId: app.id });
    return { result: await svc.resultOf(await adb().getApplication(app.id)) };
  };

  svc.declineSeat = async (applicant, id, body) => {
    svc.bodyOf(body || {}, []);
    const app = await own(applicant, id);
    let saved;
    try {
      saved = await adb().declineSeat(app.id, { at: svc.now() });
    } catch (err) {
      if (!svc.conflict(err)) throw err;
      throw svc.fail(409, err.field === 'deadline' ? 'confirm_closed' : 'not_offered');
    }
    if (app.status !== saved.status) svc.note('admissions.seat_declined', { roundId: app.roundId, applicationId: app.id });
    const r = await adb().getResult(app.id);
    const round = await adb().getRound(app.roundId);
    if (r && r.programmeId && round) await svc.offer(round, r.programmeId).catch((err) => svc.log.warn(`[admissions] could not offer the freed seat: ${err.code || err.message}`));
    return { result: await svc.resultOf(saved) };
  };

  svc.offer = async (round, programmeId) => {
    const at = svc.clock();
    const confirmBy = svc.offerDeadline(round, at);
    const made = await adb().offerSeats({ programmeId, at: new Date(at).toISOString(), confirmBy });
    for (const o of made) svc.note('admissions.seat_offered', { roundId: round.id, applicationId: o.applicationId, detail: { key: o.offerKey } });
    for (const fn of made.length ? hooks : []) {
      try {
        await fn(svc.ctx, { roundId: round.id, applicationIds: made.map((o) => o.applicationId), confirmBy });
      } catch (err) {
        svc.log.warn(`[admissions] a seat offer hook failed: ${err.message}`);
      }
    }
    return made;
  };

  svc.runWaitlist = async () => {
    const out = { lapsed: 0, offered: 0 };
    const filter = { status: 'announced' };
    const total = await adb().countRounds(filter);
    for (let offset = 0; offset < total; offset += LIST) {
      for (const round of await adb().listRounds({ ...filter, limit: LIST, offset })) {
        const lapsed = await adb().lapseSeats({ roundId: round.id, at: svc.now() });
        for (const l of lapsed) svc.note('admissions.seat_lapsed', { roundId: round.id, applicationId: l.applicationId });
        out.lapsed += lapsed.length;
        for (const p of await adb().listProgrammes(round.id)) out.offered += (await svc.offer(round, p.id)).length;
      }
    }
    return out;
  };
};

module.exports.onOffered = onOffered;
