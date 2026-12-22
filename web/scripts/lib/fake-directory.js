'use strict';

const crypto = require('node:crypto');

const TENANT = '11111111-2222-4333-8444-555555555555';
const MS_CLIENT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const MS_SECRET = 'fake-graph-secret-value-123';
const CUSTOMER = 'C0fake123';

function startFakeDirectory({ pageSize = 2 } = {}) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const serviceKey = JSON.stringify({
    type: 'service_account', client_email: 'sync@fake-project.iam.gserviceaccount.com',
    private_key: privateKey.export({ format: 'pem', type: 'pkcs8' }), private_key_id: 'k1',
  });
  const state = {
    domains: ['example.edu'],
    groups: {},
    google: { users: [], groups: {}, ous: ['/', '/Students', '/Staff'] },
    seen: [],
    tweak: {},
    jwt: null,
  };
  const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

  function page(list, start, nextUrl) {
    const slice = list.slice(start, start + pageSize);
    return start + pageSize < list.length ? { slice, next: nextUrl(start + pageSize) } : { slice, next: null };
  }

  function microsoft(u, init) {
    if (u.hostname === 'login.microsoftonline.com') {
      const body = new URLSearchParams(String(init.body || ''));
      if (init.method !== 'POST' || body.get('grant_type') !== 'client_credentials' || body.get('client_id') !== MS_CLIENT || body.get('client_secret') !== MS_SECRET
        || body.get('scope') !== 'https://graph.microsoft.com/.default' || !u.pathname.startsWith(`/${TENANT}/`)) return json(401, { error: 'invalid_client' });
      return json(200, { access_token: 'ms-token', expires_in: 3600 });
    }
    if ((init.headers || {}).Authorization !== 'Bearer ms-token') return json(401, { error: { code: 'InvalidAuthenticationToken' } });
    const p = u.pathname.replace(/^\/v1\.0/, '');
    if (p === '/organization') return json(200, { value: [{ id: TENANT, verifiedDomains: state.domains.map((name) => ({ name })) }] });
    if (p === '/groups') return json(200, { value: Object.entries(state.groups).map(([id, g]) => ({ id, displayName: g.name })) });
    const m = /^\/groups\/([^/]+)\/transitiveMembers\/microsoft\.graph\.user$/.exec(p);
    if (m) {
      const group = state.groups[m[1]];
      if (!group) return json(404, { error: { code: 'Request_ResourceNotFound' } });
      if (state.tweak.fail === m[1]) return json(503, { error: { code: 'ServiceUnavailable' } });
      const start = Number(u.searchParams.get('$skiptoken') || 0);
      const { slice, next } = page(group.members, start, (n) => (state.tweak.foreignNext ? `https://graph.evil.example/v1.0${p}?$skiptoken=${n}` : `https://graph.microsoft.com/v1.0${p}?$skiptoken=${n}`));
      return json(200, { value: slice, ...(next ? { '@odata.nextLink': next } : {}) });
    }
    return json(404, { error: { code: 'NotFound' } });
  }

  function verifyJwt(assertion) {
    const [head, claims, sig] = String(assertion || '').split('.');
    if (!sig) return null;
    const ok = crypto.verify('sha256', Buffer.from(`${head}.${claims}`), publicKey, Buffer.from(sig, 'base64url'));
    if (!ok) return null;
    return JSON.parse(Buffer.from(claims, 'base64url').toString('utf8'));
  }

  function google(u, init) {
    if (u.hostname === 'oauth2.googleapis.com') {
      const body = new URLSearchParams(String(init.body || ''));
      const claims = body.get('grant_type') === 'urn:ietf:params:oauth:grant-type:jwt-bearer' ? verifyJwt(body.get('assertion')) : null;
      state.jwt = claims;
      if (!claims || claims.aud !== 'https://oauth2.googleapis.com/token' || claims.iss !== 'sync@fake-project.iam.gserviceaccount.com'
        || claims.sub !== 'it-admin@example.edu' || !String(claims.scope).includes('admin.directory.user.readonly') || claims.exp - claims.iat > 3600) return json(400, { error: 'invalid_grant' });
      return json(200, { access_token: 'g-token', expires_in: 3600 });
    }
    if ((init.headers || {}).Authorization !== 'Bearer g-token') return json(401, { error: { code: 401 } });
    const p = u.pathname.replace(/^\/admin\/directory\/v1/, '');
    const tokenStart = Number(u.searchParams.get('pageToken') || 0);
    const paged = (list, field) => {
      const { slice, next } = page(list, tokenStart, (n) => String(n));
      return json(200, { [field]: slice, ...(next ? { nextPageToken: next } : {}) });
    };
    const user = (x) => ({ id: x.id, primaryEmail: x.email, name: { fullName: x.name }, suspended: Boolean(x.suspended), customerId: CUSTOMER, externalIds: x.employeeId ? [{ type: 'organization', value: x.employeeId }] : [] });
    if (p === '/customer/my_customer/orgunits') return json(200, { organizationUnits: state.google.ous.filter((x) => x !== '/').map((orgUnitPath) => ({ orgUnitPath, name: orgUnitPath.slice(1) })) });
    if (p === '/groups') return paged(Object.entries(state.google.groups).map(([id, g]) => ({ id, name: g.name, email: `${id}@example.edu` })), 'groups');
    if (p === '/users') {
      const q = u.searchParams.get('query') || '';
      const ou = /^orgUnitPath='(.*)'$/.exec(q);
      const list = state.google.users.filter((x) => !ou || x.ou === ou[1] || x.ou.startsWith(`${ou[1]}/`));
      return paged(list.map(user), 'users');
    }
    const gm = /^\/groups\/([^/]+)\/members$/.exec(p);
    if (gm) {
      const g = state.google.groups[decodeURIComponent(gm[1])];
      if (!g) return json(404, { error: { code: 404 } });
      return paged(g.members.map((id) => ({ id, type: 'USER', status: 'ACTIVE' })), 'members');
    }
    return json(404, { error: { code: 404 } });
  }

  async function fetchImpl(url, init = {}) {
    const u = new URL(url);
    state.seen.push(`${u.protocol}//${u.host}`);
    if (init.redirect !== 'error') throw new Error('the fake directory expects redirect: error');
    if (state.tweak.hang) {
      return new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason));
      });
    }
    if (state.tweak.redirect) return new Response('', { status: 302, headers: { Location: 'https://evil.example/' } });
    if (state.tweak.huge) return new Response(`{"value":"${'x'.repeat(9 * 1024 * 1024)}"}`, { status: 200 });
    if (u.hostname.endsWith('googleapis.com')) return google(u, init);
    return microsoft(u, init);
  }

  const msUser = (n, extra = {}) => ({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, displayName: `Directory Person ${n}`, mail: `person${n}@example.edu`,
    userPrincipalName: `person${n}@example.edu`, accountEnabled: true, employeeId: `D69${String(n).padStart(5, '0')}`, ...extra,
  });

  return { fetchImpl, state, msUser, serviceKey, TENANT, MS_CLIENT, MS_SECRET, CUSTOMER };
}

module.exports = { startFakeDirectory };
