'use strict';

const { flushStoresIn } = require('./private-store');

async function closeSiteParts({ jobs = null, flush = () => {}, sessions = null, siteSync = null, privateDir = '', db = null, admissionsDb = null, unnotice = null, upgrade = null, unmark = () => {} } = {}) {
  const upgraded = upgrade ? upgrade.stop() : null;
  const idle = jobs && typeof jobs.stop === 'function' ? await jobs.stop() : true;
  await upgraded;
  flush();
  if (sessions) sessions.close();
  if (siteSync) {
    await siteSync.flush();
    siteSync.stop();
  }
  flushStoresIn(privateDir);
  if (unnotice) await unnotice();
  if (db && typeof db.close === 'function') await db.close();
  if (admissionsDb && typeof admissionsDb.close === 'function') await admissionsDb.close().catch((err) => console.warn(`[admissions] could not close the admissions database: ${err.message}`));
  unmark();
  if (idle !== false || typeof jobs.settled !== 'function') return {};
  return { lingering: jobs.settled().then(() => flushStoresIn(privateDir)) };
}

module.exports = { closeSiteParts };
