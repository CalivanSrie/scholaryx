'use strict';

const P = require('../health/probes');

function registerProbe() {
  if (P.get('backups')) return;
  P.useProbe({
    key: 'backups', feature: 'backups', order: 80, name: { en: 'Backups', th: 'สำรองข้อมูล' },
    run: async (health) => {
      const svc = require('./index').forDb(health.db);
      if (!svc) return { status: 'unknown', value: null, detail: ['backup_unavailable'] };
      return svc.health();
    },
  });
}

module.exports = { registerProbe };
