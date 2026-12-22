'use strict';

const fsp = require('node:fs/promises');
const enrol = require('./enrol');
const gate = require('./index');

const JOB = 'admissions.retention';
const DAY = 864e5;
const PAGE = 200;
const ROUNDS_PER_RUN = 20;
const FORGOTTEN = 'forgotten:';

function createRetention(ctx, { log = console } = {}) {
  const e = enrol.forCtx(ctx);
  const x = gate.forCtx(ctx);
  const r = { JOB };

  async function removeDir(applicantId) {
    try {
      await fsp.rmdir(x.filePath(applicantId));
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTEMPTY') throw err;
    }
  }

  async function settled(adb, applicantId, roundId) {
    const apps = await adb.listApplications({ applicantId, limit: 500 });
    for (const a of apps) {
      if (a.roundId === roundId) continue;
      const kept = await adb.getAdmissionsRoundCounts(a.roundId);
      if (!kept || !kept.purgedAt) return false;
    }
    return true;
  }

  async function forget(adb, applicantId) {
    const person = await adb.getApplicant(applicantId);
    if (!person) return;
    const blank = person.emailHash === `${FORGOTTEN}${person.id}` && !person.emailSealed && !person.sealed && !person.lang && !person.lastSignInAt;
    if (!blank) {
      await adb.saveApplicant({ id: person.id, emailHash: `${FORGOTTEN}${person.id}`, emailSealed: '', sealed: '', lang: null, lastSignInAt: null }, { expectedVersion: person.version });
    }
    await adb.deleteApplySessionsOf(person.id);
    for (let i = 0; i < 20; i += 1) {
      const code = await adb.getApplyCode(person.id);
      if (!code) break;
      await adb.deleteApplyCode(code.id);
    }
  }

  async function purgeOne(app) {
    const adb = e.adb();
    const files = await adb.listApplicationFiles(app.id);
    for (const f of files) await x.removeFile(app.applicantId, f.id);
    const keep = app.status === 'enrolled';
    const out = await adb.purgeAdmissionsApplication(app.id, { keep });
    const gone = !keep && (await adb.deleteAdmissionsApplicantIfUnused(app.applicantId));
    if (!gone && (await settled(adb, app.applicantId, app.roundId))) await forget(adb, app.applicantId);
    await removeDir(app.applicantId);
    return { files: out.files, removed: out.removed };
  }

  r.purgeRound = async (round) => {
    const adb = e.adb();
    const counts = await adb.admissionsRoundCounts(round.id);
    await adb.keepAdmissionsRoundCounts(round.id, counts);
    const tally = { applications: 0, files: 0, kept: 0 };
    let offset = 0;
    for (;;) {
      const list = await adb.listApplications({ roundId: round.id, limit: PAGE, offset });
      if (!list.length) break;
      for (const app of list) {
        const done = await purgeOne(app);
        tally.files += done.files;
        if (done.removed) tally.applications += 1;
        else tally.kept += 1;
      }
      offset += list.filter((a) => a.status === 'enrolled').length;
    }
    await adb.addAdmissionsAudit({ action: 'retention.purged', roundId: round.id, by: null, detail: { applications: tally.applications, files: tally.files, enrolledKept: tally.kept } });
    await adb.markAdmissionsRoundPurged(round.id, new Date(e.clock()).toISOString());
    e.audit({ action: 'admissions_round_purged', name: `${round.code} removed=${tally.applications} files=${tally.files}` });
    return tally;
  };

  r.run = async () => {
    if (!e.on()) return { rounds: 0 };
    const days = e.settings().retentionDays;
    const before = new Date(e.clock() - days * DAY).toISOString();
    const due = await e.adb().listAdmissionsRoundsToPurge({ before, limit: ROUNDS_PER_RUN });
    let rounds = 0;
    for (const round of due) {
      try {
        await r.purgeRound(round);
        rounds += 1;
      } catch (err) {
        log.warn(`[admissions] could not clear round ${round.code}: ${err.message}`);
      }
    }
    return { rounds };
  };

  r.register = (jobs) => {
    if (!jobs || typeof jobs.every !== 'function') return;
    if (jobs.has(JOB)) return;
    jobs.every(JOB, { minutes: 1440, feature: 'admissions' }, () => r.run());
  };

  return r;
}

const byCtx = new WeakMap();
function forCtx(ctx) {
  if (!byCtx.has(ctx)) byCtx.set(ctx, createRetention(ctx));
  return byCtx.get(ctx);
}

module.exports = { createRetention, forCtx, JOB, FORGOTTEN };
