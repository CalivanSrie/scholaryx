'use strict';

const crypto = require('node:crypto');

const round4 = (v) => Math.round(Number(v) * 10000) / 10000;

function order(a, b) {
  if (a.total !== b.total) return b.total - a.total;
  const sa = a.sentAt || '￿';
  const sb = b.sentAt || '￿';
  if (sa !== sb) return sa < sb ? -1 : 1;
  const na = a.number || '￿';
  const nb = b.number || '￿';
  if (na !== nb) return na < nb ? -1 : 1;
  return a.applicationId < b.applicationId ? -1 : a.applicationId > b.applicationId ? 1 : 0;
}

function defer(people, capacityOf) {
  const held = new Map();
  const next = new Map(people.map((a) => [a.applicationId, 0]));
  const queue = [...people];
  const left = [];
  while (queue.length) {
    const a = queue.shift();
    const i = next.get(a.applicationId);
    if (i >= a.choices.length) {
      left.push(a);
      continue;
    }
    next.set(a.applicationId, i + 1);
    const p = a.choices[i];
    const cap = capacityOf(p);
    if (cap <= 0) {
      queue.push(a);
      continue;
    }
    const list = held.get(p) || [];
    list.push(a);
    list.sort(order);
    if (list.length > cap) queue.push(list.pop());
    held.set(p, list);
  }
  left.sort(order);
  return { held, left };
}

function rank({ apps, programmes, passScore = null }) {
  const known = new Map(programmes.map((p) => [p.id, p]));
  const people = apps.map((a) => ({
    applicationId: a.applicationId, number: a.number || null, sentAt: a.sentAt || null, total: round4(a.total),
    choices: [...new Set((a.programmeIds || []).filter((id) => known.has(id)))],
  })).sort(order);
  const pass = typeof passScore === 'number' && Number.isFinite(passScore) ? passScore : null;
  const rows = [];
  const able = [];
  for (const a of people) {
    if ((pass !== null && a.total < pass) || !a.choices.length) rows.push({ applicationId: a.applicationId, programmeId: null, rank: null, outcome: 'failed', total: a.total });
    else able.push(a);
  }
  const first = defer(able, (id) => Math.max(0, Number(known.get(id).seats) || 0));
  const second = defer(first.left, (id) => Math.max(0, Number(known.get(id).waitlist) || 0));
  for (const p of programmes) {
    (first.held.get(p.id) || []).forEach((a, i) => rows.push({ applicationId: a.applicationId, programmeId: p.id, rank: i + 1, outcome: 'passed', total: a.total }));
    (second.held.get(p.id) || []).forEach((a, i) => rows.push({ applicationId: a.applicationId, programmeId: p.id, rank: i + 1, outcome: 'waitlist', total: a.total }));
  }
  for (const a of second.left) rows.push({ applicationId: a.applicationId, programmeId: null, rank: null, outcome: 'failed', total: a.total });
  const counts = { passed: 0, waitlist: 0, failed: 0 };
  for (const r of rows) counts[r.outcome] += 1;
  return { rows, counts };
}

function digestOf(rows) {
  const list = [...rows].sort((a, b) => (a.applicationId < b.applicationId ? -1 : a.applicationId > b.applicationId ? 1 : 0))
    .map((r) => [r.applicationId, r.programmeId, r.rank, r.outcome, r.total]);
  return crypto.createHash('sha256').update(JSON.stringify(list)).digest('hex');
}

module.exports = { rank, digestOf, order, round4 };
