'use strict';

const STATUSES = new Set(['queued', 'building', 'ready', 'failed', 'expired']);
const ACTIVE = new Set(['queued', 'building', 'ready']);
const MAX_DOWNLOADS = 3;
const LIMIT = 200;
const lim = (n, d = 50) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n === undefined ? d : n) || 0)));
const off = (n) => Math.max(0, Math.floor(Number(n) || 0));
const textOrNull = (v) => (typeof v === 'string' && v ? v : null);

function rowOf(r) {
  return {
    id: r.id, userId: r.userId, preparedBy: textOrNull(r.preparedBy), status: STATUSES.has(r.status) ? r.status : 'failed',
    sections: Array.isArray(r.sections) ? r.sections.map(String) : [], fileId: textOrNull(r.fileId), size: Math.max(0, Number(r.size) || 0), sha256: textOrNull(r.sha256),
    error: textOrNull(r.error), idemKey: textOrNull(r.idemKey), createdAt: r.createdAt, updatedAt: r.updatedAt || r.createdAt, readyAt: textOrNull(r.readyAt),
    expiresAt: textOrNull(r.expiresAt), downloads: Math.max(0, Math.min(MAX_DOWNLOADS, Number(r.downloads) || 0)), version: Number(r.version) || 1,
  };
}

const oldest = (a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

module.exports = function dataExportJson({ data, persist, copy, ConflictError }) {
  data.dataExports = data.dataExports || [];
  const matches = ({ userId, statuses, expiresBefore, updatedBefore } = {}) => {
    const wanted = Array.isArray(statuses) ? new Set(statuses.map(String)) : null;
    return (r) => (!userId || r.userId === String(userId)) && (!wanted || wanted.has(r.status))
      && (!expiresBefore || (r.expiresAt && r.expiresAt < expiresBefore)) && (!updatedBefore || (r.updatedAt || r.createdAt) < updatedBefore);
  };

  return {
    async getDataExport(id) {
      const r = data.dataExports.find((x) => x.id === String(id));
      return r ? copy(rowOf(r)) : null;
    },

    async latestDataExport({ userId }) {
      const mine = data.dataExports.filter((x) => x.userId === String(userId)).sort(oldest);
      return mine.length ? copy(rowOf(mine[mine.length - 1])) : null;
    },

    async listDataExports(q = {}) {
      return data.dataExports.filter(matches(q)).sort(oldest).slice(off(q.offset), off(q.offset) + lim(q.limit)).map((r) => copy(rowOf(r)));
    },

    async countDataExports(q = {}) {
      return data.dataExports.filter(matches(q)).length;
    },

    async saveDataExport(row, { expectedVersion = 0 } = {}) {
      if (!STATUSES.has(row.status)) throw new Error('saveDataExport: bad status');
      const i = data.dataExports.findIndex((x) => x.id === String(row.id));
      const cur = i >= 0 ? data.dataExports[i] : null;
      if (expectedVersion === 0 ? Boolean(cur) : !cur || cur.version !== expectedVersion) throw new ConflictError('version');
      if (ACTIVE.has(row.status) && data.dataExports.some((x) => x.id !== String(row.id) && x.userId === String(row.userId) && ACTIVE.has(x.status))) throw new ConflictError('export_active');
      const now = new Date().toISOString();
      const next = rowOf({ ...row, id: String(row.id), userId: String(row.userId), createdAt: cur ? cur.createdAt : row.createdAt || now, updatedAt: now, version: cur ? cur.version + 1 : 1 });
      if (cur) data.dataExports[i] = next;
      else data.dataExports.push(next);
      await persist();
      return copy(next);
    },

    async claimDataExport() {
      const next = data.dataExports.filter((x) => x.status === 'queued').sort(oldest)[0];
      if (!next) return null;
      Object.assign(next, { status: 'building', updatedAt: new Date().toISOString(), version: next.version + 1 });
      await persist();
      return copy(rowOf(next));
    },

    async takeDataExportDownload({ id, userId, at }) {
      const r = data.dataExports.find((x) => x.id === String(id) && x.userId === String(userId));
      if (!r || r.status !== 'ready' || r.downloads >= MAX_DOWNLOADS || !r.expiresAt || r.expiresAt <= at) return null;
      Object.assign(r, { downloads: r.downloads + 1, updatedAt: new Date().toISOString(), version: r.version + 1 });
      await persist();
      return copy(rowOf(r));
    },
  };
};
