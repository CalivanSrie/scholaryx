'use strict';

const REPEAT_MS = 6 * 3600e3;
const KEY = /^[a-z][a-z0-9_]{1,39}$/;

const isProblem = (p) => p.status === 'fail' || (p.key === 'disk' && p.status === 'warn');

module.exports = function notices(svc) {
  svc.alertsFrom = (result) => {
    const now = Date.parse(result.at);
    const state = { ...svc.samples.alerts() };
    const events = [];
    for (const p of result.probes) {
      const before = state[p.key] || { bad: false, lastProblemAt: null };
      const last = Date.parse(before.lastProblemAt || '');
      if (isProblem(p)) {
        if (!before.bad || !Number.isFinite(last) || now - last >= REPEAT_MS) {
          events.push({ kind: 'health_problem', key: p.key, status: p.status, at: result.at });
          state[p.key] = { bad: true, lastProblemAt: result.at };
        }
      } else if (before.bad && p.status === 'ok') {
        events.push({ kind: 'health_recovered', key: p.key, status: 'ok', at: result.at });
        state[p.key] = { bad: false, lastProblemAt: before.lastProblemAt };
      }
    }
    svc.samples.setAlerts(state);
    svc.samples.addEvents(events);
    return events;
  };

  svc.noticesFor = async (user, since) => {
    if (!svc.on() || svc.siteMode() === 'demo' || !svc.viewer(user)) return [];
    const from = Number(since) || 0;
    const latest = new Map();
    for (const e of svc.samples.events()) {
      if (!e || !KEY.test(e.key || '') || Date.parse(e.at) < from) continue;
      const probe = svc.probes.get(e.key);
      if (probe && probe.feature && !svc.featureOn(probe.feature)) continue;
      latest.set(`${e.kind}|${e.key}`, e);
    }
    return [...latest.values()].map((e) => {
      const probe = svc.probes.get(e.key);
      const name = probe ? probe.name : { en: e.key, th: e.key };
      const problem = e.kind === 'health_problem';
      return {
        kind: e.kind, at: e.at, key: e.key, href: '/system-health',
        title: problem
          ? { en: `System health: ${name.en} needs attention`, th: `สุขภาพระบบ: ${name.th} ต้องตรวจสอบ` }
          : { en: `System health: ${name.en} is working again`, th: `สุขภาพระบบ: ${name.th} กลับมาปกติแล้ว` },
      };
    });
  };
};
