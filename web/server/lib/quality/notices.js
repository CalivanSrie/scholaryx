'use strict';

const enc = encodeURIComponent;

module.exports = function notices(svc) {
  const { access } = svc;

  svc.noticesFor = async (user, since) => {
    if (!svc.on() || !svc.rights.viewsAny(user)) return [];
    const snap = svc.snapshot();
    if (!snap || !snap.rose.length) return [];
    const from = new Date(since).toISOString();
    const tree = access.tree();
    const best = new Map();
    for (const r of snap.rose) {
      const check = svc.checks.get(r.check);
      if (!check || check.severity !== 'high' || r.at < from || !tree.byId.has(r.unitId) || !svc.visible(user, check, r.unitId)) continue;
      const depth = tree.ancestors(r.unitId).length;
      const cur = best.get(r.check);
      if (!cur || depth < cur.depth) best.set(r.check, { ...r, depth, name: check.name });
    }
    return [...best.values()].map((r) => ({
      kind: 'quality_high_found', at: r.at, count: r.count, href: `/data-quality?unitId=${enc(r.unitId)}&check=${enc(r.check)}`,
      title: { en: `Data quality: ${r.name.en} (${r.count})`, th: `ตรวจคุณภาพข้อมูล: ${r.name.th} (${r.count})` },
    }));
  };
};
