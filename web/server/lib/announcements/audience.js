'use strict';

const R = require('./rules');

module.exports = function audience(svc) {
  const { db, access } = svc;

  svc.expand = (aud) => {
    const a = R.readAudienceLoose(aud);
    if (!a.unitIds.length) return a;
    const tree = access.tree();
    const out = new Set();
    for (const id of a.unitIds) for (const d of tree.descendants(id)) out.add(d);
    return { ...a, unitIds: [...out] };
  };

  svc.readAudience = (given) => {
    try {
      return R.readAudience(given);
    } catch (err) {
      if (err.code === 'audience_invalid') throw svc.fail(400, 'audience_invalid');
      throw err;
    }
  };

  function commonAncestor(tree, ids) {
    if (!ids.length) return tree.rootId;
    let chain = [...tree.ancestors(ids[0])].reverse();
    for (const id of ids.slice(1)) {
      const up = new Set(tree.ancestors(id));
      chain = chain.filter((x) => up.has(x));
    }
    return chain.length ? chain[chain.length - 1] : tree.rootId;
  }

  async function placesOf(aud) {
    const tree = access.tree();
    const units = [];
    for (const id of aud.unitIds) {
      const u = tree.byId.get(id);
      if (!u || u.active === false) throw svc.fail(400, 'audience_invalid');
      units.push(id);
    }
    if (aud.sectionIds.length) {
      const found = typeof db.listSections === 'function' ? await db.listSections({ ids: aud.sectionIds, limit: R.CAPS.sectionIds }) : [];
      if (found.length !== aud.sectionIds.length) throw svc.fail(400, 'audience_invalid');
      const codes = [...new Set(found.map((s) => s.courseCode))];
      const courseUnits = new Map();
      for (const code of codes) {
        const c = typeof db.getCourse === 'function' ? await db.getCourse(code) : null;
        courseUnits.set(code, c && c.unitId && tree.byId.has(c.unitId) ? c.unitId : null);
      }
      for (const s of found) units.push(courseUnits.get(s.courseCode) || null);
    }
    if (aud.curriculumIds.length) {
      const all = typeof db.listCurricula === 'function' ? await db.listCurricula({}) : [];
      const byId = new Map(all.map((c) => [c.id, c]));
      for (const id of aud.curriculumIds) {
        const c = byId.get(id);
        if (!c) throw svc.fail(400, 'audience_invalid');
        units.push(c.unitId && tree.byId.has(c.unitId) ? c.unitId : null);
      }
    }
    for (const id of aud.roles) if (!access.role(id)) throw svc.fail(400, 'audience_invalid');
    return units;
  }

  svc.checkAudience = async (user, aud) => {
    const tree = access.tree();
    const cfg = svc.config();
    const root = svc.rights.root(user);
    if (!svc.rights.poster(user)) throw svc.fail(403, 'forbidden');
    if (aud.kind === 'everyone') {
      if (!root) throw svc.fail(400, 'everyone_not_allowed');
      return { audience: aud, unitId: tree.rootId };
    }
    const total = R.LISTS.reduce((n, k) => n + aud[k].length, 0);
    if (total > cfg.maxAudienceItems) throw svc.fail(400, 'audience_invalid');
    const places = R.PLACES.reduce((n, k) => n + aud[k].length, 0);
    if (!root && !places) throw svc.fail(400, 'audience_invalid');
    const units = await placesOf(aud);
    if (root) return { audience: aud, unitId: tree.rootId };
    const scope = svc.rights.postScope(user);
    const inScope = scope === null ? null : new Set(scope);
    if (inScope && units.some((u) => !u || !inScope.has(u))) throw svc.fail(400, 'audience_outside_scope');
    const lca = commonAncestor(tree, units.filter(Boolean));
    const holders = tree.ancestors(lca).filter((id) => access.can(user, 'announcements.post', { unitId: id }) && (inScope === null || inScope.has(id)));
    const narrowest = holders.find((id) => {
      const parent = (tree.byId.get(id) || {}).parentId;
      return !parent || !access.can(user, 'announcements.post', { unitId: parent }) || (inScope && !inScope.has(parent));
    });
    return { audience: aud, unitId: narrowest || lca };
  };

  svc.audienceCount = async (user, body) => {
    const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const aud = svc.readAudience(given.audience);
    const checked = await svc.checkAudience(user, aud);
    return { count: await db.countAnnouncementAudience({ audience: svc.expand(checked.audience) }) };
  };

  svc.audienceOptions = async (user, query) => {
    if (!svc.rights.poster(user)) throw svc.fail(403, 'forbidden');
    const tree = access.tree();
    const root = svc.rights.root(user);
    const scope = root ? null : svc.rights.postScope(user);
    const inScope = scope === null ? null : new Set(scope);
    const units = tree.list.filter((u) => u.active !== false && (!inScope || inScope.has(u.id)))
      .map((u) => ({ id: u.id, parentId: u.parentId || null, kind: u.kind, code: u.code, name: u.name }));
    const roles = (typeof access.roles === 'function' ? access.roles() : []).map((r) => ({ id: r.id, name: r.name }));
    const curricula = (typeof db.listCurricula === 'function' ? await db.listCurricula(inScope ? { unitIds: [...inScope] } : {}) : [])
      .filter((c) => c.active !== false).slice(0, 500).map((c) => ({ id: c.id, code: c.code, name: c.name, year: c.year, unitId: c.unitId || null }));
    const q = svc.text(svc.get(query, 'q'), 40);
    let sections = [];
    if (q && typeof db.listCourses === 'function' && typeof db.listSections === 'function' && typeof db.listTerms === 'function') {
      const today = svc.today();
      const terms = (await db.listTerms()).filter((t) => !t.endsOn || t.endsOn >= today).sort((a, b) => String(a.startsOn || '').localeCompare(String(b.startsOn || ''))).slice(0, 3);
      const courses = await db.listCourses({ q, ...(inScope ? { unitIds: [...inScope] } : {}), limit: 20 });
      const codes = courses.map((c) => c.code);
      if (codes.length) {
        for (const t of terms) {
          if (sections.length >= 20) break;
          const found = await db.listSections({ termId: t.id, courseCodes: codes, limit: 20 - sections.length });
          sections.push(...found.map((s) => ({ id: s.id, termId: s.termId, courseCode: s.courseCode, section: s.section })));
        }
      }
      sections = sections.slice(0, 20);
    }
    const year = Number(svc.today().slice(0, 4));
    const years = Array.from({ length: 8 }, (_, i) => year - i);
    return { roles, units, sections, curricula, years, everyone: root, max: svc.config().maxAudienceItems };
  };
};
