'use strict';

/**
 * DEMO ONLY: a pretend account system for the university named in the branding (accounts on example.edu, or
 * SCX_DEMO_EMAIL_DOMAIN; client SCX_DEMO_SSO_CLIENT_ID, password SCX_DEMO_SSO_PASSWORD, in .env), so the
 * "Sign in with your university account" button can be tried without a real Microsoft/Google setup.
 *
 *   npm run demo:university        start it (port 3100) and point Scholaryx at it
 *   npm run demo:university -- --replace   also when another university sign-in is set up (it is replaced)
 *
 * It speaks real OpenID Connect (signed tokens, PKCE), so Scholaryx treats it like any provider.
 * The first run writes the settings into the private folder; restart Scholaryx once after that.
 */

const http = require('node:http');
const crypto = require('node:crypto');
const { ROOT, loadConfig } = require('../server/lib/config');
const { loadSecretsEnv, createSettings } = require('../server/lib/settings');
const { isLive } = require('../server/lib/demo-accounts');

const PORT = Number(process.env.DEMO_IDP_PORT || 3100);
const ISSUER = `http://127.0.0.1:${PORT}`;
const envState = loadSecretsEnv(ROOT);
const CLIENT_ID = process.env.SCX_DEMO_SSO_CLIENT_ID || 'scholaryx-demo';
const SECRET_NAME = 'SCX_SSO_CLIENT_SECRET';
const PASSWORD = process.env.SCX_DEMO_SSO_PASSWORD || 'demo-university';
const EMAIL_DOMAIN = process.env.SCX_DEMO_EMAIL_DOMAIN || 'example.edu';
const INST = loadConfig().branding.institution || {};
const UNI_TH = INST.nameLocal || INST.name || 'มหาวิทยาลัยตัวอย่าง';
const UNI_EN = INST.name || 'Example University';

const ACCOUNTS = [
  { email: `jirayu.j@${EMAIL_DOMAIN}`, name: 'จิรายุ ใจดี', student_id: '64000001', note: 'นักศึกษา (มีบัญชีใน Scholaryx แล้ว)' },
  { email: `somsri.t@${EMAIL_DOMAIN}`, name: 'สมศรี ทะเบียนดี', student_id: 'staff-001', note: 'เจ้าหน้าที่ทะเบียน' },
  { email: `admin@${EMAIL_DOMAIN}`, name: 'วิชัย ดูแลระบบ', student_id: 'admin', note: 'ผู้ดูแลระบบ' },
  { email: `piya.m@${EMAIL_DOMAIN}`, name: 'ปิยะ มาใหม่', student_id: '65000002', note: 'นักศึกษาใหม่ (ยังไม่มีบัญชีใน Scholaryx)' },
];

// ---------- Point Scholaryx at this demo provider (first run only) ----------

function configureScholaryx() {
  const settings = createSettings({ appConfig: loadConfig().app, envState });
  const sso = (settings.get().auth || {}).sso || {};
  const already = sso.enabled && sso.issuer === ISSUER && sso.clientId === CLIENT_ID && settings.secret(SECRET_NAME)
    && JSON.stringify(sso.allowedDomains) === JSON.stringify([EMAIL_DOMAIN]);
  if (already) return { settings, changed: false };
  // Never on a site people use, and never over a real university sign-in: its settings and client secret
  // would be replaced by the demo's and lost.
  if (isLive(settings)) {
    throw new Error('This is a live site (https address or NODE_ENV=production). The demo university is for trying Scholaryx out only.');
  }
  if (sso.clientId && sso.clientId !== CLIENT_ID && !process.argv.includes('--replace')) {
    throw new Error(`University sign-in is already set up (client ${sso.clientId}). The demo would replace it and its client secret.\n`
      + 'Turn it off and clear it in the back office first, or run: npm run demo:university -- --replace');
  }

  const overrides = settings.getOverrides();
  overrides.auth = overrides.auth || {};
  overrides.auth.sso = {
    enabled: true,
    provider: 'other',
    tenantId: '',
    issuer: ISSUER,
    clientId: CLIENT_ID,
    scopes: 'openid email profile',
    matchBy: 'email',
    studentIdClaim: 'student_id',
    allowedDomains: [EMAIL_DOMAIN],
  };
  settings.setSecret(SECRET_NAME, crypto.randomBytes(24).toString('base64url'));
  settings.saveOverrides(overrides);
  settings.audit({ action: 'settings_saved', fields: ['auth.sso (demo university)'], byName: 'demo-university script' });
  return { settings, changed: true };
}

// ---------- The pretend provider ----------

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'scholaryx-demo-key', use: 'sig', alg: 'RS256' };
const codes = new Map();
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function signToken(claims) {
  const data = `${b64({ alg: 'RS256', kid: jwk.kid, typ: 'JWT' })}.${b64(claims)}`;
  return `${data}.${crypto.sign('sha256', Buffer.from(data), privateKey).toString('base64url')}`;
}

function allowedReturn(uri) {
  try {
    const u = new URL(uri);
    return ['localhost', '127.0.0.1'].includes(u.hostname) && u.pathname === '/api/auth/sso/callback';
  } catch {
    return false;
  }
}

function loginPage(params, error = '', email = '') {
  const hidden = ['client_id', 'redirect_uri', 'state', 'nonce', 'code_challenge', 'code_challenge_method', 'scope']
    .map((k) => `<input type="hidden" name="${k}" value="${esc(params.get(k))}">`).join('');
  const people = ACCOUNTS.map((a) => `<li><code>${esc(a.email)}</code> · ${esc(a.name)} <small>${esc(a.note)}</small></li>`).join('');
  return `<!doctype html><html lang="th"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>บัญชีมหาวิทยาลัย · ${esc(UNI_TH)}</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px 16px;font-family:"IBM Plex Sans Thai","Leelawadee UI",system-ui,sans-serif;background:#f4efe6;color:#2b2118}
.box{width:100%;max-width:420px;background:#fff;border-radius:16px;box-shadow:0 10px 30px rgb(0 0 0/.08);overflow:hidden}
header{background:#7a1f2b;color:#fff;padding:20px 24px}header h1{margin:0;font-size:1.15rem}header p{margin:4px 0 0;opacity:.85;font-size:.85rem}
form{display:grid;gap:12px;padding:20px 24px}label{display:grid;gap:4px;font-size:.9rem;font-weight:600}
input[type=email],input[type=password]{font:inherit;padding:12px 14px;border:1px solid #d8cfc2;border-radius:10px}
button{font:inherit;font-weight:600;padding:12px;border-radius:10px;border:0;cursor:pointer}
.go{background:#7a1f2b;color:#fff}.cancel{background:transparent;color:#7a1f2b}
.err{background:#fde8e8;color:#8e1e27;padding:10px 12px;border-radius:10px;font-size:.9rem}
details{padding:0 24px 20px;font-size:.85rem}ul{padding-left:18px;line-height:1.7}small{color:#7d6f60}code{font-size:.8rem}
</style></head><body><main class="box">
<header><h1>${esc(UNI_TH)}</h1><p>เข้าสู่ระบบด้วยบัญชีมหาวิทยาลัย</p></header>
<form method="post" action="/authorize">${hidden}
${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}
<label>อีเมลมหาวิทยาลัย<input type="email" name="email" value="${esc(email)}" autocomplete="username" required autofocus></label>
<label>รหัสผ่าน<input type="password" name="password" autocomplete="current-password" required></label>
<button class="go" type="submit" name="action" value="login">เข้าสู่ระบบ</button>
<button class="cancel" type="submit" name="action" value="cancel" formnovalidate>ยกเลิก</button>
</form>
<details><summary>บัญชีทดลอง (รหัสผ่าน: <code>${PASSWORD}</code>)</summary><ul>${people}</ul></details>
</main></body></html>`;
}

function readForm(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
      if (body.length > 20000) req.destroy();
    });
    req.on('end', () => resolve(new URLSearchParams(body)));
  });
}

function startProvider(clientSecret) {
  const send = (res, status, type, body, extra = {}) => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
    res.end(body);
  };
  const json = (res, status, obj) => send(res, status, 'application/json', JSON.stringify(obj));
  const back = (res, uri, params) => {
    const u = new URL(uri);
    u.search = new URLSearchParams(params).toString();
    send(res, 302, 'text/plain', '', { Location: u.toString() });
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, ISSUER);
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(res, 200, {
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/jwks`,
        response_types_supported: ['code'],
        id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
      });
    }
    if (url.pathname === '/jwks') return json(res, 200, { keys: [jwk] });

    if (url.pathname === '/authorize') {
      const p = req.method === 'POST' ? await readForm(req) : url.searchParams;
      if (p.get('client_id') !== CLIENT_ID || !allowedReturn(p.get('redirect_uri'))) {
        return send(res, 400, 'text/plain; charset=utf-8', 'This app is not registered with the demo university.');
      }
      if (req.method !== 'POST') return send(res, 200, 'text/html; charset=utf-8', loginPage(p));
      if (p.get('action') === 'cancel') return back(res, p.get('redirect_uri'), { error: 'access_denied', state: p.get('state') });

      const email = String(p.get('email') || '').trim().toLowerCase();
      const account = ACCOUNTS.find((a) => a.email === email);
      if (!account || p.get('password') !== PASSWORD) {
        return send(res, 200, 'text/html; charset=utf-8', loginPage(p, 'อีเมลหรือรหัสผ่านไม่ถูกต้อง', email));
      }
      const code = crypto.randomBytes(24).toString('base64url');
      codes.set(code, {
        account,
        nonce: p.get('nonce'),
        challenge: p.get('code_challenge'),
        redirectUri: p.get('redirect_uri'),
        expires: Date.now() + 60 * 1000,
      });
      return back(res, p.get('redirect_uri'), { code, state: p.get('state') });
    }

    if (url.pathname === '/token' && req.method === 'POST') {
      const f = await readForm(req);
      const entry = codes.get(f.get('code'));
      codes.delete(f.get('code'));
      if (!entry || entry.expires < Date.now()) return json(res, 400, { error: 'invalid_grant' });
      if (f.get('client_id') !== CLIENT_ID || f.get('client_secret') !== clientSecret) return json(res, 401, { error: 'invalid_client' });
      if (f.get('redirect_uri') !== entry.redirectUri) return json(res, 400, { error: 'invalid_grant' });
      const check = crypto.createHash('sha256').update(f.get('code_verifier') || '').digest('base64url');
      if (check !== entry.challenge) return json(res, 400, { error: 'invalid_grant', error_description: 'PKCE failed' });
      const now = Math.floor(Date.now() / 1000);
      return json(res, 200, {
        access_token: crypto.randomBytes(16).toString('hex'),
        token_type: 'Bearer',
        id_token: signToken({
          iss: ISSUER,
          aud: CLIENT_ID,
          sub: crypto.createHash('sha256').update(entry.account.email).digest('hex').slice(0, 24),
          email: entry.account.email,
          email_verified: true,
          name: entry.account.name,
          student_id: entry.account.student_id,
          nonce: entry.nonce,
          iat: now,
          exp: now + 300,
        }),
      });
    }
    return json(res, 404, { error: 'not_found' });
  });

  server.listen(PORT, '127.0.0.1', () => {
    console.log(`Demo university sign-in is running at ${ISSUER} (made-up: ${UNI_EN})`);
    console.log(`Demo accounts use the password "${PASSWORD}".`);
  });
}

let configured;
try {
  configured = configureScholaryx();
} catch (err) {
  console.error(`Not started: ${err.message}`);
  process.exit(1);
}
const { settings, changed } = configured;
if (changed) {
  console.log('Scholaryx is now set to use the demo university. Restart the Scholaryx server once so it picks this up.');
}
startProvider(settings.secret(SECRET_NAME));
