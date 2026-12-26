'use strict';

const path = require('node:path');
const { writeXlsx } = require('../imports/xlsx');
const enrol = require('./enrol');
const languages = require('../languages');
const { createDictionaries } = require('../landing-page');

const dictionaryOf = createDictionaries(path.join(__dirname, '..', '..', '..', 'public'));
const worded = (dict, group, key) => (key ? dict[`admissions.review.${group}.${key}`] || key : '');

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PAGE = 500;
const MAX_ROWS = 20000;
const KINDS = ['summary', 'applicants'];
const LISTED = ['sent', 'reviewing', 'passed', 'waitlist', 'failed', 'confirmed', 'declined', 'enrolled', 'withdrawn'];
const HEAD = {
  summary: {
    en: ['Programme', 'What', 'Value', 'Applications'],
    th: ['หลักสูตร', 'รายการ', 'ค่า', 'จำนวนใบสมัคร'],
  },
  applicants: {
    en: ['Application number', 'Name (Thai)', 'Name (English)', 'Status', 'First choice', 'Placed in', 'Outcome', 'Student ID'],
    th: ['เลขที่ใบสมัคร', 'ชื่อ (ไทย)', 'ชื่อ (อังกฤษ)', 'สถานะ', 'หลักสูตรอันดับแรก', 'หลักสูตรที่ได้รับคัดเลือก', 'ผลการคัดเลือก', 'รหัสนักศึกษา'],
  },
};
const WHAT = {
  en: { total: 'All applications', status: 'Status', choice: 'First choice and status', outcome: 'Outcome', files: 'Documents uploaded' },
  th: { total: 'ใบสมัครทั้งหมด', status: 'สถานะ', choice: 'หลักสูตรอันดับแรกและสถานะ', outcome: 'ผลการคัดเลือก', files: 'เอกสารที่อัปโหลด' },
};

function createExports(ctx) {
  const e = enrol.forCtx(ctx);
  const x = {};
  const langOf = (query) => languages.askedOr(e.get(query, 'lang'), ctx.settings);
  const fileName = (round, kind) => `admissions-${String(round.code).replace(/[^A-Za-z0-9-]/g, '') || 'round'}-${kind}.xlsx`;

  x.counts = async (round) => {
    const kept = await e.adb().getAdmissionsRoundCounts(round.id);
    if (kept && kept.purgedAt) return { counts: kept.counts, kept: true, purgedAt: kept.purgedAt };
    return { counts: await e.adb().admissionsRoundCounts(round.id), kept: false, purgedAt: null };
  };

  x.summary = async (user, roundId) => {
    if (!e.on()) throw e.fail(404, 'not_found');
    const round = await e.roundFor(user, roundId, ['admissions.manage']);
    const [{ counts, kept, purgedAt }, programmes] = await Promise.all([x.counts(round), e.programmesOf(round)]);
    return { round: e.roundView(round), programmes, counts, kept, purgedAt };
  };

  function programmeLabel(programmes, id, lang) {
    if (!id) return '';
    const p = programmes.find((r) => r.id === id);
    return p && p.name ? p.name[lang] || p.name.en || p.name.th || id : id;
  }

  x.summaryXlsx = async (user, roundId, query) => {
    const lang = langOf(query);
    const s = await x.summary(user, roundId);
    const w = WHAT[lang];
    const name = (id) => programmeLabel(s.programmes, id, lang);
    const rows = [HEAD.summary[lang], ['', w.total, '', s.counts.applications || 0]];
    const dict = dictionaryOf(lang);
    for (const [status, n] of Object.entries(s.counts.byStatus || {}).sort()) rows.push(['', w.status, worded(dict, 'status', status), n]);
    for (const r of s.counts.byChoice || []) rows.push([name(r.programmeId), w.choice, worded(dict, 'status', r.status), r.n]);
    for (const r of s.counts.byOutcome || []) rows.push([name(r.programmeId), w.outcome, worded(dict, 'outcome', r.outcome), r.n]);
    rows.push(['', w.files, '', s.counts.files || 0]);
    return { mime: XLSX_MIME, name: fileName(s.round, 'summary'), buffer: writeXlsx([{ name: s.round.code, rows }], { typed: true }) };
  };

  x.applicantsXlsx = async (user, roundId, query) => {
    if (!e.on()) throw e.fail(404, 'not_found');
    const lang = langOf(query);
    const round = await e.roundFor(user, roundId, ['admissions.view']);
    const adb = e.adb();
    const programmes = await e.programmesOf(round);
    const total = await adb.countApplications({ roundId: round.id, status: LISTED });
    if (total > MAX_ROWS) throw e.fail(413, 'too_many_rows');
    const rows = [HEAD.applicants[lang]];
    for (let offset = 0; offset < total; offset += PAGE) {
      const apps = await adb.listApplications({ roundId: round.id, status: LISTED, limit: PAGE, offset });
      if (!apps.length) break;
      const ids = apps.map((a) => a.id);
      const [people, placements, enrolments] = await Promise.all([
        adb.admissionsApplicantsByIds(apps.map((a) => a.applicantId)), adb.admissionsPlacements(ids),
        typeof ctx.db.listAdmissionEnrolments === 'function' ? ctx.db.listAdmissionEnrolments({ applicationIds: ids }) : [],
      ]);
      const done = new Map(enrolments.filter((r) => r.status === 'done').map((r) => [r.applicationId, r.studentId]));
      for (const a of apps) {
        const v = e.detailsOf(people.get(a.applicantId));
        const placed = placements.get(a.id);
        rows.push([
          a.number || '', typeof v['name.th'] === 'string' ? v['name.th'] : '', typeof v['name.en'] === 'string' ? v['name.en'] : '', worded(dictionaryOf(lang), 'status', a.status),
          programmeLabel(programmes, a.programmeIds[0], lang), placed ? programmeLabel(programmes, placed.programmeId, lang) : '', worded(dictionaryOf(lang), 'outcome', placed && placed.outcome),
          done.get(a.id) || '',
        ]);
      }
    }
    try {
      await adb.addAdmissionsAudit({ action: 'export.applicants', roundId: round.id, by: user.id, detail: { count: rows.length - 1 } });
    } catch {
      throw e.fail(503, 'audit_unavailable');
    }
    e.audit({ action: 'admissions_applicants_exported', name: `${round.code} count=${rows.length - 1}` }, user);
    return { mime: XLSX_MIME, name: fileName(round, 'applicants'), buffer: writeXlsx([{ name: round.code, rows }], { typed: true }) };
  };

  x.exportXlsx = (user, roundId, query) => {
    const kind = e.get(query, 'kind') || 'summary';
    if (!KINDS.includes(kind)) throw e.invalid({ kind: 'invalid' });
    return kind === 'summary' ? x.summaryXlsx(user, roundId, query) : x.applicantsXlsx(user, roundId, query);
  };

  return x;
}

const byCtx = new WeakMap();
function forCtx(ctx) {
  if (!byCtx.has(ctx)) byCtx.set(ctx, createExports(ctx));
  return byCtx.get(ctx);
}

module.exports = { createExports, forCtx, KINDS, MAX_ROWS };
