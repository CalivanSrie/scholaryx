'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

async function workflowRetryFixChecks({ check }) {
  await check('retry fixes 1: a retry that removes the caller\'s own read right still answers success with the effect and a minimal summary, other errors still propagate, and the inbox reopens the case only when the full view came back', async () => {
    const workflow = require('../../server/lib/workflow');
    const { HttpError } = require('../../server/lib/http');
    const real = workflow.createEngine;
    const row = { id: 'wf_abc', reference: 'WF-1', type: 'access.grant', status: 'approved', version: 'v1', title: { en: 'secret' }, payload: { secret: 1 }, steps: [{ decisions: [{ note: 'private' }] }] };
    let seen = 'visible';
    workflow.createEngine = () => ({
      ready: () => true,
      runSla() {}, runEffects() {}, cleanDelegations() {},
      retryEffect: async () => ({ key: 'k', state: 'done', attempts: 1 }),
      view: async () => {
        if (seen === 'hidden') throw new HttpError(404, 'not_found');
        if (seen === 'broken') throw new HttpError(500, 'boom');
        return { id: row.id, full: true, steps: [] };
      },
    });
    try {
      const routes = new Map();
      const jobs = { has: () => true, every() {} };
      const db = { getCase: async (id) => (id === row.id ? row : null) };
      require('../../server/api/workflow').register((m, p, fn) => routes.set(`${m} ${p}`, fn), { db, settings: { audit() {}, privateDir: require('node:os').tmpdir() }, access: { can: () => true, tree: () => ({}) }, auth: {}, mail: null, jobs });
      const retry = routes.get('POST /api/workflow/cases/:id/retry');
      const call = () => retry({ req: {}, user: { id: 'u1' }, params: { id: 'wf_abc' }, body: {}, query: new URLSearchParams() });
      const first = await call();
      assert.equal(first.case.full, true);
      seen = 'hidden';
      const out = await call();
      assert.equal(out.effect.state, 'done');
      assert.deepEqual(Object.keys(out.case).sort(), ['id', 'reference', 'status', 'type', 'version']);
      assert.equal(out.case.status, 'approved');
      seen = 'broken';
      await assert.rejects(call, (e) => e.status === 500);
    } finally {
      workflow.createEngine = real;
    }
    const src = fs.readFileSync(path.join(__dirname, '../../public/js/pages/inbox.js'), 'utf8');
    assert.match(src, /Array\.isArray\(out\.case\.steps\)\)\s*openCase\(c\.id\)/);
  });
}

module.exports = { workflowRetryFixChecks };
