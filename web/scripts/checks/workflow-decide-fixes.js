'use strict';

const assert = require('node:assert/strict');

async function workflowDecideFixChecks({ check }) {
  await check('decide fixes 1: a decision that removes the decider\'s own read right still answers success with a minimal summary and never opens the case to them', async () => {
    const workflow = require('../../server/lib/workflow');
    const { HttpError } = require('../../server/lib/http');
    const real = workflow.createEngine;
    const saved = { id: 'wf_abc', reference: 'WF-1', type: 'access.grant', status: 'approved', version: 'v1', title: { en: 'secret' }, payload: { secret: 1 }, steps: [{ decisions: [{ note: 'private' }] }] };
    let seen = 'visible';
    workflow.createEngine = () => ({
      ready: () => true,
      runSla() {}, runEffects() {}, cleanDelegations() {},
      decide: async () => saved,
      view: async () => {
        if (seen === 'hidden') throw new HttpError(404, 'not_found');
        if (seen === 'broken') throw new HttpError(500, 'boom');
        return { id: saved.id, full: true };
      },
    });
    try {
      const routes = new Map();
      const jobs = { has: () => true, every() {} };
      require('../../server/api/workflow').register((m, p, fn) => routes.set(`${m} ${p}`, fn), { db: {}, settings: { audit() {}, privateDir: require('node:os').tmpdir() }, access: { can: () => true, tree: () => ({}) }, auth: {}, mail: null, jobs });
      const decide = routes.get('POST /api/workflow/cases/:id/decide');
      const call = () => decide({ req: {}, user: { id: 'u1' }, params: { id: 'wf_abc' }, body: {}, query: new URLSearchParams() });
      assert.equal((await call()).case.full, true, 'normal answer is the full view');
      seen = 'hidden';
      const out = await call();
      assert.deepEqual(Object.keys(out.case).sort(), ['id', 'reference', 'status', 'type', 'version']);
      assert.equal(out.case.status, 'approved');
      seen = 'broken';
      await assert.rejects(call, (e) => e.status === 500);
    } finally {
      workflow.createEngine = real;
    }
  });

  await check('decide fixes 2: grade import types answer off, not an error, when approvals are not attached, and the types list skips types the user cannot use', async () => {
    const I = require('../../server/lib/imports');
    require('../../server/lib/grades/imports');
    const keys = ['grade-scores', 'grade-letters', 'grades-history', 'grades-published'];
    const db = {};
    for (const k of keys) assert.equal(I.getType(k).enabled({ db, state: {} }), false, k);
    const routes = new Map();
    require('../../server/api/imports').register((m, p, fn) => routes.set(`${m} ${p}`, fn), { db, settings: {}, access: { can: () => false, require() {} }, auth: {}, features: null });
    const res = await routes.get('GET /api/imports/types')({ user: { id: 'x' }, req: {}, query: new URLSearchParams() });
    assert.deepEqual(res.types, []);
    const order = [];
    const ctx = { db: {}, settings: {}, access: { can: (u, p) => { order.push('can'); return p === 'never.held'; }, require() {} }, auth: {}, features: { on: () => true } };
    const type = { key: 'probe', feature: 'x', permission: 'never.held', enabled: () => { order.push('enabled'); return true; } };
    const real = I.listTypes;
    I.listTypes = () => [type];
    try {
      const r2 = new Map();
      require('../../server/api/imports').register((m, p, fn) => r2.set(`${m} ${p}`, fn), ctx);
      order.length = 0;
      await r2.get('GET /api/imports/types')({ user: { id: 'x' }, req: {}, query: new URLSearchParams() }).catch(() => {});
      assert.ok(order.indexOf('can') !== -1 && (order.indexOf('enabled') === -1 || order.indexOf('can') < order.indexOf('enabled')), order.join());
    } finally {
      I.listTypes = real;
    }
  });
}

module.exports = { workflowDecideFixChecks };
