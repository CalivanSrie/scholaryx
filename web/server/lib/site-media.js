'use strict';

const { mediaNamesIn } = require('./site-pages');

const SWEEP_AGE_MS = 24 * 60 * 60 * 1000;

function createSiteMedia({ sitePages, facultySites, settings }) {
  const inSettings = () => {
    const s = settings.get();
    return mediaNamesIn([s.sitePages, s.landing]);
  };
  const outside = () => new Set([...inSettings(), ...mediaNamesIn(facultySites.list())]);
  const shown = (site) => site && site.published ? { ...site, pages: site.pages.filter((p) => p.published) } : null;
  const siteUsed = (file) => sitePages.mediaPublic(file) || inSettings().has(file) || mediaNamesIn(facultySites.list().map(shown)).has(file);
  const facultyUsed = (code, file) => mediaNamesIn(shown(facultySites.get(code))).has(file);

  function dropSite(candidates) {
    const elsewhere = outside();
    let removed = 0;
    for (const file of candidates) {
      if (!sitePages.mediaInUse(file) && !elsewhere.has(file) && sitePages.removeMedia(file)) removed += 1;
    }
    return removed;
  }

  function dropFaculty(code, candidates) {
    const keep = mediaNamesIn(facultySites.get(code));
    let removed = 0;
    for (const file of candidates) if (!keep.has(file) && facultySites.removeMedia(code, file)) removed += 1;
    return removed;
  }

  function sweep({ now = Date.now(), ageMs = SWEEP_AGE_MS } = {}) {
    const old = (list) => list.filter((m) => now - m.mtimeMs >= ageMs).map((m) => m.file);
    let removed = dropSite(old(sitePages.mediaFiles()));
    for (const f of facultySites.list()) removed += dropFaculty(f.code, old(facultySites.mediaFiles(f.code)));
    return removed;
  }

  return { siteUsed, facultyUsed, dropSite, dropFaculty, sweep, namesIn: mediaNamesIn };
}

module.exports = { createSiteMedia };
