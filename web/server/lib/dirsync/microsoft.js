'use strict';

const { DirSyncError, requestJson } = require('./http');

const LOGIN = 'https://login.microsoftonline.com';
const GRAPH = 'https://graph.microsoft.com/v1.0';
const MAX_PAGES = 400;
const MAX_SCOPES = 2000;
const GROUP_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USER_FIELDS = 'id,displayName,mail,userPrincipalName,accountEnabled,employeeId';

const clean = (v, max = 254) => (typeof v === 'string' ? v.normalize('NFC').trim().slice(0, max) : '');

function createMicrosoft({ tenantId, clientId, secret, fetchImpl = fetch }) {
  let token = null;

  async function accessToken() {
    if (token && token.expires > Date.now() + 60000) return token.value;
    const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: secret, scope: 'https://graph.microsoft.com/.default' });
    const data = await requestJson(`${LOGIN}/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString(), fetchImpl,
    });
    if (typeof data.access_token !== 'string' || !data.access_token) throw new DirSyncError('bad_response', 'token');
    token = { value: data.access_token, expires: Date.now() + Math.min(3600, Number(data.expires_in) || 600) * 1000 };
    return token.value;
  }

  const get = async (url) => requestJson(url, { headers: { Authorization: `Bearer ${await accessToken()}`, ConsistencyLevel: 'eventual' }, fetchImpl });

  async function pages(first, onItem, maxPages = MAX_PAGES) {
    let url = first;
    for (let n = 0; url; n += 1) {
      if (n >= maxPages) throw new DirSyncError('too_many_pages');
      const data = await get(url);
      if (!Array.isArray(data.value)) throw new DirSyncError('bad_response', 'value');
      for (const item of data.value) onItem(item);
      const next = data['@odata.nextLink'];
      if (next === undefined || next === null) url = '';
      else if (typeof next === 'string' && next.startsWith(`${GRAPH}/`) && next !== url) url = next;
      else throw new DirSyncError('bad_response', 'nextLink');
    }
  }

  async function organisation() {
    const data = await get(`${GRAPH}/organization?$select=id,verifiedDomains`);
    const org = Array.isArray(data.value) && data.value.length === 1 ? data.value[0] : null;
    if (!org || typeof org.id !== 'string' || !GROUP_ID.test(org.id)) throw new DirSyncError('bad_response', 'organization');
    const domains = new Set((Array.isArray(org.verifiedDomains) ? org.verifiedDomains : [])
      .map((d) => clean(d && d.name).toLowerCase()).filter(Boolean));
    return { prefix: `microsoft:${org.id.toLowerCase()}`, domains };
  }

  async function listScopes() {
    const out = [];
    await pages(`${GRAPH}/groups?$select=id,displayName&$top=999`, (g) => {
      if (out.length < MAX_SCOPES && g && typeof g.id === 'string' && GROUP_ID.test(g.id)) out.push({ scope: `group:${g.id.toLowerCase()}`, name: clean(g.displayName, 200) || g.id });
    }, 3);
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  async function members(scope, org) {
    const [kind, id] = [scope.slice(0, scope.indexOf(':')), scope.slice(scope.indexOf(':') + 1)];
    if (kind !== 'group' || !GROUP_ID.test(id)) throw new DirSyncError('bad_scope');
    const people = [];
    await pages(`${GRAPH}/groups/${id}/transitiveMembers/microsoft.graph.user?$select=${USER_FIELDS}&$top=999`, (u) => {
      if (!u || typeof u.id !== 'string' || !GROUP_ID.test(u.id)) throw new DirSyncError('bad_response', 'user');
      const email = clean(u.mail || u.userPrincipalName).toLowerCase();
      const domain = email.split('@')[1] || '';
      people.push({
        key: u.id.toLowerCase(),
        email,
        name: clean(u.displayName, 120),
        enabled: u.accountEnabled !== false,
        employeeId: clean(u.employeeId, 32),
        verified: email.split('@').length === 2 && org.domains.has(domain) && !email.includes('#ext#'),
      });
    });
    return people;
  }

  async function fetchScopes(scopes) {
    const org = await organisation();
    const out = [];
    for (const scope of scopes) out.push(await members(scope, org));
    return { prefix: org.prefix, lists: out };
  }

  return { listScopes, fetchScopes };
}

module.exports = { createMicrosoft, GROUP_ID };
