'use strict';

const STATUSES = new Set(['queued', 'building', 'ready', 'failed', 'expired']);
const MAX_DOWNLOADS = 3;
const LIMIT = 200;
const lim = (n, d = 50) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n === undefined ? d : n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));

module.exports = function dataExportPostgres({ rows, one, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const toRow = (r) => r && {
    id: r.id, userId: r.user_id, preparedBy: r.prepared_by || null, status: STATUSES.has(r.status) ? r.status : 'failed',
    sections: Array.isArray(r.sections) ? r.sections.map(String) : [], fileId: r.file_id || null, size: Math.max(0, Number(r.size) || 0), sha256: r.sha256 || null,
    error: r.error || null, idemKey: r.idem_key || null, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at), readyAt: iso(r.ready_at), expiresAt: iso(r.expires_at),
    downloads: Math.max(0, Math.min(MAX_DOWNLOADS, Number(r.downloads) || 0)), version: Number(r.version) || 1,
  };
  const where = ({ userId, statuses, expiresBefore, updatedBefore } = {}) => {
    const vals = [];
    const parts = [];
    if (userId) parts.push(`user_id = $${vals.push(String(userId))}`);
    if (Array.isArray(statuses)) parts.push(`status = ANY($${vals.push(statuses.map(String))}::text[])`);
    if (expiresBefore) parts.push(`expires_at < $${vals.push(expiresBefore)}::timestamptz`);
    if (updatedBefore) parts.push(`updated_at < $${vals.push(updatedBefore)}::timestamptz`);
    return { sql: parts.length ? `WHERE ${parts.join(' AND ')}` : '', vals };
  };
  const conflict = (err) => {
    if (err && err.code === '23505') {
      if (String(err.constraint || '').includes('active')) throw new ConflictError('export_active');
      throw new ConflictError('version');
    }
    throw err;
  };

  return {
    async getDataExport(id) {
      return toRow(await one('SELECT * FROM scx_data_exports WHERE id = $1', [String(id)]));
    },

    async latestDataExport({ userId }) {
      return toRow(await one('SELECT * FROM scx_data_exports WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1', [String(userId)]));
    },

    async listDataExports(q = {}) {
      const { sql, vals } = where(q);
      return (await rows(`SELECT * FROM scx_data_exports ${sql} ORDER BY created_at, id LIMIT $${vals.length + 1} OFFSET $${vals.length + 2}`, [...vals, lim(q.limit), off(q.offset)])).map(toRow);
    },

    async countDataExports(q = {}) {
      const { sql, vals } = where(q);
      const r = await one(`SELECT count(*)::int AS n FROM scx_data_exports ${sql}`, vals);
      return r ? r.n : 0;
    },

    async saveDataExport(row, { expectedVersion = 0 } = {}) {
      if (!STATUSES.has(row.status)) throw new Error('saveDataExport: bad status');
      const vals = [String(row.id), String(row.userId), row.preparedBy || null, row.status, JSON.stringify(Array.isArray(row.sections) ? row.sections.map(String) : []),
        row.fileId || null, Math.max(0, Math.floor(Number(row.size) || 0)), row.sha256 || null, row.error || null, row.idemKey || null, row.readyAt || null, row.expiresAt || null,
        Math.max(0, Math.min(MAX_DOWNLOADS, Math.floor(Number(row.downloads) || 0)))];
      if (expectedVersion === 0) {
        try {
          return toRow(await one(`INSERT INTO scx_data_exports (id, user_id, prepared_by, status, sections, file_id, size, sha256, error, idem_key, ready_at, expires_at, downloads, created_at, updated_at, version)
            VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11::timestamptz, $12::timestamptz, $13, coalesce($14::timestamptz, now()), now(), 1) RETURNING *`, [...vals, row.createdAt || null]));
        } catch (err) {
          return conflict(err);
        }
      }
      let out;
      try {
        out = await one(`UPDATE scx_data_exports SET prepared_by = $3, status = $4, sections = $5::jsonb, file_id = $6, size = $7, sha256 = $8, error = $9, idem_key = $10,
          ready_at = $11::timestamptz, expires_at = $12::timestamptz, downloads = $13, updated_at = now(), version = version + 1
          WHERE id = $1 AND user_id = $2 AND version = $14 RETURNING *`, [...vals, Number(expectedVersion)]);
      } catch (err) {
        return conflict(err);
      }
      if (!out) throw new ConflictError('version');
      return toRow(out);
    },

    async claimDataExport() {
      return toRow(await one(`UPDATE scx_data_exports SET status = 'building', updated_at = now(), version = version + 1
        WHERE id = (SELECT id FROM scx_data_exports WHERE status = 'queued' ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED) AND status = 'queued' RETURNING *`));
    },

    async takeDataExportDownload({ id, userId, at }) {
      return toRow(await one(`UPDATE scx_data_exports SET downloads = downloads + 1, updated_at = now(), version = version + 1
        WHERE id = $1 AND user_id = $2 AND status = 'ready' AND downloads < $3 AND expires_at > $4::timestamptz RETURNING *`, [String(id), String(userId), MAX_DOWNLOADS, at]));
    },
  };
};
