'use strict';

const fsp = require('node:fs/promises');

module.exports = function healthJson({ data, file }) {
  return {
    async ping() {
      if (!data || typeof data !== 'object') throw new Error('the json database is not loaded');
      return { pool: null };
    },

    async storageSize() {
      try {
        return (await fsp.stat(file)).size;
      } catch {
        return null;
      }
    },

    async healthLastSignIn({ method } = {}) {
      const want = String(method || '');
      const from = new Date(Date.now() - 400 * 864e5).toISOString();
      let best = '';
      for (const r of data.signIns || []) {
        if (r && r.ok === true && r.method === want && typeof r.at === 'string' && r.at >= from && r.at > best) best = r.at;
      }
      return best ? new Date(Date.parse(best)).toISOString() : null;
    },
  };
};
