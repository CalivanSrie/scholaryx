'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');

const PAUSE_HOURS = 25;

function waitingCases(res) {
  const g = res && res.data && res.data.grant;
  const w = g && g.waiting;
  return w && Array.isArray(w.cases) ? w.cases : [];
}

const serverCases = (res) => waitingCases(res).filter((c) => c.server === true);

function confirmOnServer(root, env, refs) {
  const run = (...args) => spawnSync(process.execPath, [path.join(root, 'scripts', 'grant-confirm.js'), ...args], { cwd: root, env, encoding: 'utf8', timeout: 60000 });
  for (const ref of [].concat(refs)) {
    const preview = run('confirm', ref);
    const code = (/^ {4}Code: (\S+)$/m.exec(preview.stdout || '') || [])[1];
    assert.ok(preview.status === 0 && code, `npm run grant:confirm -- confirm ${ref}: ${preview.stderr || preview.stdout}`);
    const out = run('confirm', ref, `--yes=${code}`);
    assert.equal(out.status, 0, `npm run grant:confirm -- confirm ${ref} --yes=${code}: ${out.stderr || out.stdout}`);
  }
}

async function firstOnServer(server, root, res) {
  const refs = serverCases(res).map((c) => c.reference);
  assert.ok(refs.length, `a first holder waits for the server: ${JSON.stringify(res && res.data && res.data.grant)}`);
  await server.halt();
  confirmOnServer(root, server.env, refs);
  await server.restart();
  return refs;
}

async function confirmGrants(request, keeper, password, res) {
  const done = [];
  for (const c of waitingCases(res)) {
    const seen = await request(keeper, 'GET', `/api/workflow/cases/${c.id}`);
    assert.equal(seen.status, 200, `the keeper sees ${c.reference}: ${JSON.stringify(seen.data)}`);
    const out = await request(keeper, 'POST', `/api/workflow/cases/${c.id}/decide`, { action: 'approve', version: seen.data.case.version, password });
    assert.equal(out.status, 200, `the keeper confirms ${c.reference}: ${JSON.stringify(out.data)}`);
    assert.equal(out.data.case.status, 'approved');
    done.push(c.id);
  }
  return done;
}

function letPausesPass(file, hours = PAUSE_HOURS) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const back = (t) => (typeof t === 'string' && Number.isFinite(Date.parse(t)) ? new Date(Date.parse(t) - hours * 3600e3).toISOString() : t);
  data.protectedHolds = (data.protectedHolds || []).map((h) => ({ ...h, at: back(h.at), until: back(h.until) }));
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

async function confirmHolders(db, ids = null) {
  const { createAccess } = require('../../server/lib/access');
  const grants = require('../../server/lib/grants');
  const P = require('../../server/lib/permissions');
  const access = createAccess({});
  await access.reload(db);
  const list = ids ? await Promise.all([].concat(ids).map((id) => db.findUserById(id))) : await db.listUsers({ limit: 1000000 });
  for (const u of list.filter(Boolean)) {
    for (const roleId of access.roleIdsOf(u)) {
      const rights = [...access.rolePermissions(roleId)].filter((k) => P.PROTECTED.has(k));
      if (rights.length) await grants.confirmRole(db, access, await db.findUserById(u.id), roleId, rights, 'server');
    }
  }
}

async function passPause(server) {
  await server.halt();
  letPausesPass(server.dirs.db);
  await server.restart();
}

module.exports = { waitingCases, serverCases, confirmGrants, confirmOnServer, firstOnServer, letPausesPass, passPause, confirmHolders };
