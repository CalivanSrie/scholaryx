'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function plumbingChecks({ check }) {
  await check('plumbing 1: the workflow deadline job looks at every waiting case, not only the 5,000 changed last, so the oldest overdue cases still get their reminder and escalation', async () => {
    const { createEngine } = require('../../server/lib/workflow/engine');
    const { defineType } = require('../../server/lib/workflow/types');
    const types = new Map();
    const seen = new Set();
    defineType(types, 'plumbing.sla', { defaultSteps: [{ id: 'one', name: { en: 'One' }, approvers: [{ kind: 'context', key: 'who' }] }], currentUnit: (c) => { seen.add(c.id); return null; } });
    const base = Date.parse('2026-01-01T00:00:00Z');
    const cases = Array.from({ length: 5003 }, (_, i) => ({
      id: `wf_plumbing${String(i).padStart(6, '0')}`, reference: `WF-${i}`, type: 'plumbing.sla', status: 'pending', unitId: 'root',
      steps: [], history: [], participants: [], updatedAt: new Date(base + i * 1000).toISOString(),
    }));
    const db = {
      createCase: async () => null, getCase: async (id) => cases.find((c) => c.id === id) || null, updateCase: async () => null,
      getWorkflowFlow: async () => null, saveWorkflowFlow: async () => null, listDelegations: async () => [], createDelegation: async () => null, deleteDelegation: async () => false,
      listCases: async ({ status, limit = 50, offset = 0 } = {}) => cases.filter((c) => !status || [].concat(status).includes(c.status))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(offset, offset + limit).map((c) => JSON.parse(JSON.stringify(c))),
    };
    const engine = createEngine({ db, access: { tree: () => ({ rootId: 'root', byId: new Map([['root', {}]]) }) }, types, log: { warn() {} } });
    await engine.runSla();
    assert.equal(seen.size, 5003);
    assert.ok(seen.has(cases[0].id), 'the case changed longest ago is looked at');
  });

  await check('plumbing 2: a job whose last run is saved with a time in the future (the clock was ahead, or the private folder came from another machine) still runs within its own interval', async () => {
    const { createJobs } = require('../../server/lib/jobs');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-plumbing-'));
    try {
      const now = Date.parse('2026-12-11T03:00:00Z');
      fs.writeFileSync(path.join(dir, 'jobs.json'), JSON.stringify({ 'plumbing.job': { lastRunAt: new Date(now + 10 * 24 * 3600e3).toISOString(), lastOk: true } }));
      const jobs = createJobs({ privateDir: dir, now: () => now, log: { warn() {} } });
      jobs.every('plumbing.job', { minutes: 60 }, () => ({}));
      const next = Date.parse(jobs.status()[0].nextRunAt);
      await jobs.stop();
      assert.ok(next <= now + 60 * 60e3, `next run ${new Date(next).toISOString()}`);
      assert.ok(next >= now);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('plumbing 3: a year alone in a date column of an import (2026, or 2569 in the Buddhist era) is refused instead of being read as an Excel day number from 1905', async () => {
    const imports = require('../../server/lib/imports');
    const col = { key: 'd', type: 'date', name: { en: 'D' } };
    assert.deepEqual(imports.readCell(col, '2026'), { code: 'bad_date' });
    assert.deepEqual(imports.readCell(col, '2569'), { code: 'bad_date' });
    assert.deepEqual(imports.readCell(col, '46347'), { value: '2026-11-21' });
  });
}

module.exports = { plumbingChecks };
