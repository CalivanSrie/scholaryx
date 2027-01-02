'use strict';

const { HttpError, sendJson, readJsonBody } = require('./http');

const PREFIX = /^\/api\/v1(\/|$)/;
const SCOPE = /^[a-z][a-z0-9_.]{1,39}$/;
const KEY_ID = /^[A-Za-z0-9._:-]{1,80}$/;

const isMachinePath = (pathname) => typeof pathname === 'string' && PREFIX.test(pathname);

function createMachineRoutes(ctx, { take = () => {}, ipOf = () => '' } = {}) {
  const list = [];

  function add({ method, pattern, re, keys, handler, feature = null, machine = null, upload = null, isPublic = false, download = false }) {
    if (!isMachinePath(pattern) || !pattern.startsWith('/api/v1/')) throw new Error(`route ${pattern}: a machine route lives under /api/v1/`);
    if (!machine || typeof machine !== 'object' || typeof machine.scope !== 'string' || !SCOPE.test(machine.scope)) throw new Error(`route ${pattern}: every route under /api/v1/ is a machine route with a scope`);
    if (upload || isPublic || download) throw new Error(`route ${pattern}: a machine route takes no upload and is never public`);
    if (typeof handler !== 'function') throw new Error(`route ${pattern}: no handler`);
    list.push({ method, re, keys, handler, feature, scope: machine.scope });
  }

  async function dispatch(req, res, url, state) {
    const { method } = req;
    res.setHeader('Cache-Control', 'no-store');
    for (const r of list) {
      const m = r.re.exec(url.pathname);
      if (!m || r.method !== method) continue;
      if (ctx.demoGuard) ctx.demoGuard.lockedRoute(method, url.pathname);
      if (r.feature && !ctx.features.on(r.feature)) throw new HttpError(404, 'not_found');
      if (typeof ctx.machineAuth !== 'function') throw new HttpError(404, 'not_found');
      const params = {};
      try {
        r.keys.forEach((k, i) => {
          params[k] = decodeURIComponent(m[i + 1]);
        });
      } catch {
        throw new HttpError(400, 'bad_path');
      }
      take(ipOf(req));
      const found = await ctx.machineAuth(req, { scope: r.scope, method, pathname: url.pathname });
      if (!found || typeof found !== 'object' || typeof found.keyId !== 'string' || !KEY_ID.test(found.keyId) || !Array.isArray(found.scopes)) throw new HttpError(401, 'invalid_key');
      if (!found.scopes.includes(r.scope)) throw new HttpError(403, 'scope_missing');
      const machine = Object.freeze({
        keyId: found.keyId,
        scopes: Object.freeze(found.scopes.filter((s) => typeof s === 'string' && SCOPE.test(s))),
        unitId: typeof found.unitId === 'string' && found.unitId ? found.unitId : null,
      });
      let body = {};
      state.reading = true;
      if (method !== 'GET') body = await readJsonBody(req);
      const result = await r.handler({ req, res, url, params, query: url.searchParams, body, user: null, machine });
      if (result !== undefined && !res.headersSent) {
        if (typeof found.sign === 'function') res.setHeader('X-Scholaryx-Signature', found.sign(`${method} ${url.pathname}${url.search}\n${JSON.stringify(result)}`));
        sendJson(res, res.statusCode || 200, result);
      }
      return;
    }
    throw new HttpError(404, 'not_found');
  }

  return { add, dispatch, size: () => list.length };
}

module.exports = { createMachineRoutes, isMachinePath };
