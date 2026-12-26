'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const R = require('./rows');
const { newestWrittenFirst } = require('../ordering');
const AR = require('./apply-rows');
const backupsJson = require('../adapters/backups-json');

const TABLES = ['rounds', 'programmes', 'documents', 'applicants', 'codes', 'applications', 'files', 'scores', 'results', 'audit', 'sessions'];
const copy = (x) => (x === undefined || x === null ? null : JSON.parse(JSON.stringify(x)));
const low = (v) => String(v || '').toLowerCase();
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const nullsLast = (a, b, dir = 1) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : dir * cmp(a, b));
const nowIso = () => new Date().toISOString();

module.exports = async function createAdmissionsJson(options, { ConflictError }) {
  const file = path.resolve(String(options.file || ''));
  if (!options.file) throw new Error('admissions json: no file');
  let data = { version: 1 };
  if (fs.existsSync(file)) {
    if (fs.statSync(file).mode & 0o077) await fsp.chmod(file, 0o600).catch(() => {});
    data = JSON.parse(await fsp.readFile(file, 'utf8'));
  }
  for (const t of TABLES) if (!Array.isArray(data[t])) data[t] = [];
  if (!data.counters || typeof data.counters !== 'object' || Array.isArray(data.counters)) data.counters = {};

  let writing = Promise.resolve();
  let closed = false;
  function persist() {
    if (closed) return Promise.reject(new Error('the admissions json database is closed'));
    writing = writing.then(async () => {
      await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
      await fsp.writeFile(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
      await fsp.chmod(tmp, 0o600);
      await fsp.rename(tmp, file);
    });
    return writing;
  }

  const byId = (table, id) => data[table].find((x) => x.id === String(id)) || null;
  const versionOk = (cur, expected) => (cur ? cur.version : 0) === (Number(expected) || 0);
  const put = (table, cur, row) => {
    if (cur) data[table][data[table].indexOf(cur)] = row;
    else data[table].push(row);
    return row;
  };
  const stamp = (row, cur) => ({ ...row, updatedAt: nowIso(), version: (cur ? cur.version : 0) + 1 });

  function replay(table, row) {
    if (!row.idemKey) return null;
    const seen = data[table].find((x) => x.idemKey === row.idemKey);
    if (!seen) return null;
    if (seen.idemHash !== row.idemHash) throw new ConflictError('idempotency_mismatch');
    return copy(seen);
  }

  function allocate(roundId) {
    const r = byId('rounds', roundId);
    if (!r) throw new ConflictError('round');
    const seq = (Number(data.counters[r.id]) || 0) + 1;
    data.counters[r.id] = seq;
    return R.numberOf(r.code, seq);
  }

  const roundMatches = ({ ids, unitIds, status, kind, code, openAt } = {}) => {
    const idList = R.listOf(ids);
    const units = R.listOf(unitIds);
    const statuses = R.listOf(status);
    const kinds = R.listOf(kind);
    const at = openAt ? R.iso(openAt) : null;
    return (r) => (!idList || idList.includes(r.id)) && (!units || units.includes(r.unitId)) && (!statuses || statuses.includes(r.status))
      && (!kinds || kinds.includes(r.kind)) && (!code || low(r.code) === low(code))
      && (!at || (r.opensAt !== null && r.closesAt !== null && r.opensAt <= at && r.closesAt > at));
  };
  const roundOrder = (a, b) => nullsLast(a.opensAt, b.opensAt, -1) || cmp(a.code, b.code) || cmp(a.id, b.id);

  const appMatches = ({ ids, roundId, roundIds, applicantId, status, programmeId, numbered } = {}) => {
    const idList = R.listOf(ids);
    const rounds = R.listOf(roundIds === undefined ? roundId : roundIds);
    const statuses = R.listOf(status);
    return (a) => (!idList || idList.includes(a.id)) && (!rounds || rounds.includes(a.roundId)) && (!applicantId || a.applicantId === String(applicantId))
      && (!statuses || statuses.includes(a.status)) && (!programmeId || a.programmeIds.includes(String(programmeId)))
      && (numbered === undefined || numbered === null || (numbered ? a.number !== null : a.number === null));
  };
  const appOrder = (a, b) => nullsLast(a.number, b.number) || cmp(a.createdAt, b.createdAt) || cmp(a.id, b.id);
  const paged = (list, { limit, offset }) => {
    const p = R.pageOf(limit, offset);
    return list.slice(p.offset, p.offset + p.limit).map(copy);
  };

  return {
    name: 'json',
    kind: 'admissions',
    file,
    close: async () => {
      await writing.catch(() => {});
      closed = true;
    },
    snapshotTo: backupsJson({ data }).snapshotTo,

    async getRound(id) {
      return copy(byId('rounds', id));
    },
    async getRoundByCode(code) {
      return copy(data.rounds.find((r) => low(r.code) === low(code)) || null);
    },
    async listRounds({ limit, offset, ...filter } = {}) {
      return paged(data.rounds.filter(roundMatches(filter)).sort(roundOrder), { limit, offset });
    },
    async countRounds(filter = {}) {
      return data.rounds.filter(roundMatches(filter)).length;
    },
    async saveRound(r, { expectedVersion = 0 } = {}) {
      const cur = r.id && Number(expectedVersion) ? byId('rounds', r.id) : null;
      if (!(Number(expectedVersion) || 0)) {
        const again = replay('rounds', R.round(r));
        if (again) return again;
        if (r.id && byId('rounds', r.id)) throw new ConflictError('version');
      } else if (!versionOk(cur, expectedVersion)) throw new ConflictError('version');
      const row = stamp(R.round(r, cur), cur);
      if (!row.code) throw new TypeError('admissions: round code missing');
      if (data.rounds.some((x) => x.id !== row.id && low(x.code) === low(row.code))) throw new ConflictError('code');
      put('rounds', cur, row);
      await persist();
      return copy(row);
    },

    async deleteRound(id, { expectedVersion = 0 } = {}) {
      const cur = byId('rounds', id);
      if (!cur || !versionOk(cur, expectedVersion)) throw new ConflictError('version');
      if (cur.status !== 'draft') throw new ConflictError('status');
      if (data.applications.some((a) => a.roundId === cur.id)) throw new ConflictError('applications');
      data.rounds.splice(data.rounds.indexOf(cur), 1);
      data.programmes = data.programmes.filter((p) => p.roundId !== cur.id);
      data.documents = data.documents.filter((d) => d.roundId !== cur.id);
      delete data.counters[cur.id];
      await persist();
      return true;
    },

    async listProgrammes(roundId) {
      return data.programmes.filter((p) => p.roundId === String(roundId)).sort((a, b) => a.sort - b.sort || cmp(a.createdAt, b.createdAt) || cmp(a.id, b.id)).map(copy);
    },
    async saveProgramme(p, { expectedVersion = 0 } = {}) {
      const cur = p.id && Number(expectedVersion) ? byId('programmes', p.id) : null;
      if (!(Number(expectedVersion) || 0)) {
        if (p.id && byId('programmes', p.id)) throw new ConflictError('version');
      } else if (!versionOk(cur, expectedVersion)) throw new ConflictError('version');
      const row = stamp(R.programme(p, cur), cur);
      if (!byId('rounds', row.roundId)) throw new ConflictError('round');
      put('programmes', cur, row);
      await persist();
      return copy(row);
    },

    async listRoundDocuments(roundId) {
      return data.documents.filter((d) => d.roundId === String(roundId)).sort((a, b) => a.sort - b.sort).map(copy);
    },
    async saveRoundDocuments(roundId, docs) {
      const rows = (Array.isArray(docs) ? docs : []).map((d, i) => R.roundDocument(roundId, d, i));
      if (new Set(rows.map((d) => d.key)).size !== rows.length) throw new ConflictError('key');
      if (!byId('rounds', roundId)) throw new ConflictError('round');
      data.documents = [...data.documents.filter((d) => d.roundId !== String(roundId)), ...rows];
      await persist();
      return rows.map(copy);
    },

    async getApplicant(id) {
      return copy(byId('applicants', id));
    },
    async getApplicantByEmailHash(hash) {
      return copy(data.applicants.find((a) => a.emailHash === String(hash)) || null);
    },
    async saveApplicant(a, { expectedVersion = 0 } = {}) {
      const cur = a.id && Number(expectedVersion) ? byId('applicants', a.id) : null;
      if (!(Number(expectedVersion) || 0)) {
        if (a.id && byId('applicants', a.id)) throw new ConflictError('version');
      } else if (!versionOk(cur, expectedVersion)) throw new ConflictError('version');
      const row = stamp(R.applicant(a, cur), cur);
      if (data.applicants.some((x) => x.id !== row.id && x.emailHash === row.emailHash)) throw new ConflictError('email');
      put('applicants', cur, row);
      await persist();
      return copy(row);
    },

    async getApplication(id) {
      return copy(byId('applications', id));
    },
    async getApplicationByNumber(number) {
      return copy(data.applications.find((a) => a.number !== null && a.number === String(number)) || null);
    },
    async listApplications({ limit, offset, ...filter } = {}) {
      return paged(data.applications.filter(appMatches(filter)).sort(appOrder), { limit, offset });
    },
    async countApplications(filter = {}) {
      return data.applications.filter(appMatches(filter)).length;
    },
    async saveApplication(a, { expectedVersion = 0, assignNumber = false } = {}) {
      const cur = a.id && Number(expectedVersion) ? byId('applications', a.id) : null;
      if (!(Number(expectedVersion) || 0)) {
        const again = replay('applications', R.application(a));
        if (again) return again;
        if (a.id && byId('applications', a.id)) throw new ConflictError('version');
      } else if (!versionOk(cur, expectedVersion)) throw new ConflictError('version');
      const row = stamp(R.application(a, cur), cur);
      if (!byId('rounds', row.roundId)) throw new ConflictError('round');
      if (!byId('applicants', row.applicantId)) throw new ConflictError('applicant');
      if (data.applications.some((x) => x.id !== row.id && x.applicantId === row.applicantId && x.roundId === row.roundId)) throw new ConflictError('applied');
      if (assignNumber && row.number === null) row.number = allocate(row.roundId);
      put('applications', cur, row);
      await persist();
      return copy(row);
    },
    async nextApplicationNumber(roundId) {
      const number = allocate(roundId);
      await persist();
      return number;
    },

    async addApplicationFile(f) {
      const row = R.file(f);
      if (!byId('applications', row.applicationId)) throw new ConflictError('application');
      if (byId('files', row.id)) throw new ConflictError('id');
      data.files.push(row);
      await persist();
      return copy(row);
    },
    async listApplicationFiles(applicationId) {
      return data.files.filter((f) => f.applicationId === String(applicationId)).sort((a, b) => cmp(a.at, b.at) || cmp(a.id, b.id)).map(copy);
    },
    async deleteApplicationFile(id) {
      const cur = byId('files', id);
      if (!cur) return null;
      data.files.splice(data.files.indexOf(cur), 1);
      await persist();
      return copy(cur);
    },

    async addAdmissionsAudit(entry) {
      const row = R.auditEntry(entry);
      data.audit.push(row);
      await persist();
      return copy(row);
    },
    async listAdmissionsAudit({ roundId, applicationId, limit, offset } = {}) {
      const list = newestWrittenFirst(data.audit.filter((e) => (!roundId || e.roundId === String(roundId)) && (!applicationId || e.applicationId === String(applicationId))), (a, b) => cmp(b.at, a.at));
      return paged(list, { limit, offset });
    },

    async replaceProgrammes(roundId, list) {
      const given = (Array.isArray(list) ? list : []).map((p, i) => ({ ...p, sort: i }));
      if (!byId('rounds', roundId)) throw new ConflictError('round');
      const current = data.programmes.filter((p) => p.roundId === String(roundId));
      const mine = new Map(current.map((p) => [p.id, p]));
      for (const p of given) if (p.id && !mine.has(String(p.id))) throw new ConflictError('programme');
      const keep = new Set(given.filter((p) => p.id).map((p) => String(p.id)));
      if (keep.size !== given.filter((p) => p.id).length) throw new ConflictError('programme');
      const gone = new Set(current.filter((p) => !keep.has(p.id)).map((p) => p.id));
      if (gone.size && data.applications.some((a) => a.roundId === String(roundId) && a.programmeIds.some((id) => gone.has(id)))) throw new ConflictError('programme_used');
      const rows = given.map((p) => {
        const cur = p.id ? mine.get(String(p.id)) : null;
        return stamp(R.programme({ ...p, roundId: String(roundId) }, cur), cur);
      });
      data.programmes = [...data.programmes.filter((p) => p.roundId !== String(roundId)), ...rows];
      await persist();
      return rows.map(copy);
    },
    async saveApplyCode(c) {
      const row = AR.code(c);
      if (!byId('applicants', row.applicantId)) throw new ConflictError('applicant');
      data.codes = data.codes.filter((x) => x.applicantId !== row.applicantId);
      data.codes.push(row);
      await persist();
      return copy(row);
    },
    async getApplyCode(applicantId) {
      const mine = data.codes.filter((x) => x.applicantId === String(applicantId)).sort((a, b) => cmp(b.createdAt, a.createdAt) || cmp(b.id, a.id));
      return copy(mine[0] || null);
    },
    async spendApplyCodeTry(id, { maxTries = 5, now } = {}) {
      const c = byId('codes', id);
      const at = R.iso(now) || nowIso();
      if (!c || c.tries >= Number(maxTries) || c.expiresAt <= at) return null;
      c.tries += 1;
      await persist();
      return copy(c);
    },
    async deleteApplyCode(id) {
      const c = byId('codes', id);
      if (!c) return null;
      data.codes.splice(data.codes.indexOf(c), 1);
      await persist();
      return copy(c);
    },
    async createApplySession(s) {
      const row = AR.session(s);
      if (!byId('applicants', row.applicantId)) throw new ConflictError('applicant');
      if (byId('sessions', row.id)) throw new ConflictError('id');
      data.sessions.push(row);
      await persist();
      return copy(row);
    },
    async getApplySession(id) {
      return copy(byId('sessions', id));
    },
    async touchApplySession(id, at) {
      const s = byId('sessions', id);
      if (!s) return null;
      s.lastSeenAt = R.iso(at) || nowIso();
      await persist();
      return copy(s);
    },
    async deleteApplySession(id) {
      const s = byId('sessions', id);
      if (!s) return null;
      data.sessions.splice(data.sessions.indexOf(s), 1);
      await persist();
      return copy(s);
    },
    async deleteApplySessionsOf(applicantId) {
      const before = data.sessions.length;
      data.sessions = data.sessions.filter((s) => s.applicantId !== String(applicantId));
      if (before !== data.sessions.length) await persist();
      return before - data.sessions.length;
    },
    async purgeApplyAccess({ now, idleBefore } = {}) {
      const at = R.iso(now) || nowIso();
      const idle = R.iso(idleBefore) || at;
      const sessions = data.sessions.length;
      const codes = data.codes.length;
      data.sessions = data.sessions.filter((s) => s.expiresAt > at && s.lastSeenAt > idle);
      data.codes = data.codes.filter((c) => c.expiresAt > at);
      const out = { sessions: sessions - data.sessions.length, codes: codes - data.codes.length };
      if (out.sessions || out.codes) await persist();
      return out;
    },
    async listApplicantFiles(applicantId) {
      const apps = new Map(data.applications.filter((a) => a.applicantId === String(applicantId)).map((a) => [a.id, a]));
      const docKeys = new Map();
      for (const a of apps.values()) {
        if (!docKeys.has(a.roundId)) docKeys.set(a.roundId, new Set(data.documents.filter((d) => d.roundId === a.roundId).map((d) => d.key)));
      }
      const files = data.files.filter((f) => apps.has(f.applicationId));
      const newest = new Map();
      for (const f of files) {
        const k = `${f.applicationId}|${f.docKey}`;
        const cur = newest.get(k);
        if (!cur || cmp(cur.at, f.at) < 0 || (cur.at === f.at && cmp(cur.id, f.id) < 0)) newest.set(k, f);
      }
      return files.sort((a, b) => cmp(a.at, b.at) || cmp(a.id, b.id)).map((f) => {
        const a = apps.get(f.applicationId);
        const used = newest.get(`${f.applicationId}|${f.docKey}`) === f && docKeys.get(a.roundId).has(f.docKey);
        return { ...copy(f), roundId: a.roundId, applicantId: a.applicantId, used };
      });
    },
    async listUnusedApplicationFiles({ before, limit } = {}) {
      const at = R.iso(before) || nowIso();
      const apps = new Map(data.applications.map((a) => [a.id, a]));
      const docKeys = new Map();
      const keysOf = (roundId) => {
        if (!docKeys.has(roundId)) docKeys.set(roundId, new Set(data.documents.filter((d) => d.roundId === roundId).map((d) => d.key)));
        return docKeys.get(roundId);
      };
      const newest = new Map();
      for (const f of data.files) {
        const k = `${f.applicationId}|${f.docKey}`;
        const cur = newest.get(k);
        if (!cur || cmp(cur.at, f.at) < 0 || (cur.at === f.at && cmp(cur.id, f.id) < 0)) newest.set(k, f);
      }
      return data.files.filter((f) => {
        const a = apps.get(f.applicationId);
        return a && f.at < at && (newest.get(`${f.applicationId}|${f.docKey}`) !== f || !keysOf(a.roundId).has(f.docKey));
      }).sort((a, b) => cmp(a.at, b.at) || cmp(a.id, b.id)).slice(0, AR.limitOf(limit)).map((f) => ({ ...copy(f), applicantId: apps.get(f.applicationId).applicantId }));
    },
    async purgeIdleApplicants({ before, limit } = {}) {
      const at = R.iso(before) || nowIso();
      const now = nowIso();
      const busy = new Set([
        ...data.applications.map((a) => a.applicantId),
        ...data.codes.filter((c) => c.expiresAt > now).map((c) => c.applicantId),
        ...data.sessions.filter((s) => s.expiresAt > now).map((s) => s.applicantId),
      ]);
      const gone = new Set(data.applicants.filter((a) => (a.lastSignInAt || a.createdAt) < at && !busy.has(a.id))
        .sort((a, b) => cmp(a.lastSignInAt || a.createdAt, b.lastSignInAt || b.createdAt) || cmp(a.id, b.id))
        .slice(0, AR.limitOf(limit)).map((a) => a.id));
      if (!gone.size) return 0;
      data.applicants = data.applicants.filter((a) => !gone.has(a.id));
      data.codes = data.codes.filter((c) => !gone.has(c.applicantId));
      data.sessions = data.sessions.filter((s) => !gone.has(s.applicantId));
      await persist();
      return gone.size;
    },
    ...require('./admissions-json-review')({ data, persist, ConflictError }),
    ...require('./enrol-json')({ data, persist, copy }),
  };
};

module.exports.TABLES = TABLES;
