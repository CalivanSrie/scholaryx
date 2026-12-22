'use strict';

module.exports = function healthPostgres({ one, pool, schemaUpgrade = { auto: false, ok: null } }) {
  return {
    schemaState() {
      return { auto: schemaUpgrade.auto, ok: schemaUpgrade.ok };
    },

    async ping() {
      await one('SELECT 1 AS ok');
      return { pool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount } };
    },

    async storageSize() {
      const r = await one('SELECT pg_database_size(current_database())::bigint AS n');
      return r ? Number(r.n) : null;
    },

    async healthLastSignIn({ method } = {}) {
      const r = await one(
        `SELECT at FROM scx_sign_ins WHERE ok AND method = $1 AND at >= now() - interval '400 days' ORDER BY at DESC LIMIT 1`,
        [String(method || '')],
      );
      return r && r.at ? new Date(r.at).toISOString() : null;
    },
  };
};
