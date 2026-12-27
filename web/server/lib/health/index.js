'use strict';

const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const tls = require('node:tls');
const path = require('node:path');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const { HttpError } = require('../http');
const { isAllowedUrl } = require('../urls');
const { createVirusScan } = require('../file-checks/virus-scan');
const P = require('./probes');
const { registerBuiltIn } = require('./builtin');
const { createSampleStore, sampleOf } = require('./samples');

const CACHE_MS = 60 * 1000;
const LIVE_MS = 3000;
const FEATURE = 'systemHealth';
const LABELS = ['data', 'uploads', 'forms', 'private', 'backups'];
const DISCOVERY_MAX = 256 * 1024;

if (!P.get('disk')) registerBuiltIn();

let loop = null;
function loopHistogram() {
  if (!loop) {
    try {
      loop = monitorEventLoopDelay({ resolution: 20 });
      loop.enable();
    } catch {
      loop = false;
    }
  }
  return loop || null;
}

function smtpTargetOf(env) {
  const raw = env && env.SCX_SMTP_URL;
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'smtp:' && u.protocol !== 'smtps:') return null;
    if (!u.hostname) return null;
    return { host: u.hostname, port: Number(u.port) || (u.protocol === 'smtps:' ? 465 : 587), secure: u.protocol === 'smtps:', insecure: env.SCX_SMTP_INSECURE === '1' };
  } catch {
    return null;
  }
}

function connectSmtp(target, ms) {
  return new Promise((resolve) => {
    let stage = 'connect';
    let socket = null;
    let done = false;
    let buffer = '';
    const finish = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        if (socket) socket.destroy();
      } catch {
        socket = null;
      }
      resolve(code);
    };
    const timer = setTimeout(() => finish('smtp_timeout'), ms);
    const tlsOpts = { servername: target.host, rejectUnauthorized: !target.insecure };
    const onError = () => finish(stage === 'tls' ? 'smtp_tls_failed' : 'smtp_unreachable');
    if (target.secure) {
      stage = 'tls';
      socket = tls.connect({ host: target.host, port: target.port, ...tlsOpts }, () => finish('smtp_ok'));
      socket.on('error', onError);
      return;
    }
    socket = net.connect({ host: target.host, port: target.port });
    socket.on('error', onError);
    const replies = [];
    const wait = () => new Promise((ok) => replies.push(ok));
    socket.on('data', (chunk) => {
      buffer += chunk.toString('latin1');
      if (buffer.length > 8192) return finish('smtp_bad_answer');
      const m = buffer.match(/(?:^|\r\n)(\d{3}) [^\r\n]*\r\n$/);
      if (!m) return undefined;
      buffer = '';
      const next = replies.shift();
      if (next) next(Number(m[1]));
      return undefined;
    });
    socket.once('connect', async () => {
      stage = 'smtp';
      if ((await wait()) !== 220) return finish('smtp_bad_answer');
      socket.write('EHLO scholaryx-health\r\n');
      if ((await wait()) !== 250) return finish('smtp_bad_answer');
      socket.write('STARTTLS\r\n');
      if ((await wait()) !== 220) return finish('smtp_no_starttls');
      stage = 'tls';
      socket.removeAllListeners('data');
      const up = tls.connect({ socket, ...tlsOpts }, () => finish('smtp_ok'));
      up.on('error', onError);
      return undefined;
    });
  });
}

async function readCapped(res, max) {
  const told = Number(res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : NaN);
  if (Number.isFinite(told) && told > max) {
    if (res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => {});
    return null;
  }
  if (!res.body || typeof res.body.getReader !== 'function') {
    const text = String(await res.text());
    return Buffer.byteLength(text) > max ? null : text;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function discoveryFetcher(fetchImpl) {
  return async (issuer, ms) => {
    const base = String(issuer || '').replace(/\/+$/, '');
    if (!isAllowedUrl(base)) return 'sso_bad_address';
    try {
      const res = await fetchImpl(`${base}/.well-known/openid-configuration`, { redirect: 'error', signal: AbortSignal.timeout(ms), headers: { accept: 'application/json' } });
      if (!res || !res.ok) return 'sso_bad_answer';
      let doc = null;
      if (!res.body && typeof res.text !== 'function' && typeof res.json === 'function') {
        doc = await res.json();
      } else {
        const text = await readCapped(res, DISCOVERY_MAX);
        if (text === null) return 'sso_too_large';
        try {
          doc = JSON.parse(text);
        } catch {
          return 'sso_bad_answer';
        }
      }
      return doc && typeof doc.issuer === 'string' && typeof doc.authorization_endpoint === 'string' ? 'sso_ok' : 'sso_bad_answer';
    } catch (err) {
      return err && (err.name === 'TimeoutError' || err.name === 'AbortError') ? 'sso_timeout' : 'sso_unreachable';
    }
  };
}

function appVersion() {
  try {
    const v = require('../../../package.json').version;
    return typeof v === 'string' ? v : null;
  } catch {
    return null;
  }
}

function createHealth({
  db, settings, access, features = null, mail = null, jobs = () => null, config = null, siteMode = 'real', dirs = null, statfs = null, look = null, env = process.env,
  hasKey = null, sso = null, fetchImpl = (...a) => fetch(...a), connectImpl = connectSmtp, clock = Date.now, log = console, privateDir = null, admissionsDb = null,
  host = () => null,
} = {}) {
  const svc = {};
  svc.host = () => (typeof host === 'function' ? host() : host) || {};
  svc.db = db;
  svc.admissionsDb = admissionsDb;
  svc.settings = settings;
  svc.mail = mail;
  svc.log = log;
  svc.clock = clock;
  svc.startedAt = clock();
  svc.probes = P;
  svc.on = () => !features || typeof features.on !== 'function' || features.on(FEATURE);
  svc.featureOn = (key) => !key || !features || typeof features.on !== 'function' || features.on(key);
  svc.warn = (text) => {
    if (svc.log && typeof svc.log.warn === 'function') svc.log.warn(`[health] ${text}`);
  };
  svc.jobs = () => {
    const j = typeof jobs === 'function' ? jobs() : jobs;
    return j && typeof j.status === 'function' ? j : null;
  };
  svc.dirs = () => {
    const given = typeof dirs === 'function' ? dirs() : dirs || {};
    return LABELS.filter((label) => typeof given[label] === 'string' && given[label]).map((label) => ({ label, dir: given[label] }));
  };
  svc.statfs = statfs || ((dir) => fs.promises.statfs(dir));
  svc.smtpTarget = () => smtpTargetOf(env);
  svc.connectSmtp = (target, ms) => connectImpl(target, ms);
  svc.fetchDiscovery = discoveryFetcher(fetchImpl);
  svc.virusScan = createVirusScan({ env, log }).state;
  svc.sso = () => {
    const s = typeof sso === 'function' ? sso() : null;
    return s && s.ready ? { ready: true, issuer: typeof s.issuer === 'string' ? s.issuer : '' } : { ready: false, issuer: '' };
  };
  svc.translatorKey = () => {
    try {
      return Boolean(settings && typeof settings.secret === 'function' && settings.secret(require('../translate/claude').KEY_NAME));
    } catch {
      return false;
    }
  };
  svc.hasKey = (kind) => Boolean((hasKey || require('../vault').hasKey)(kind));
  svc.siteHttps = () => String((((settings && settings.get && settings.get()) || {}).site || {}).publicUrl || '').startsWith('https://');
  svc.trustProxy = () => Boolean(((config && config.app && config.app.server) || {}).trustProxy);
  svc.siteMode = () => (siteMode === 'demo' ? 'demo' : 'real');
  svc.appVersion = appVersion;
  svc.loadavg = () => os.loadavg();
  svc.loopP99 = () => {
    const h = loopHistogram();
    if (!h || !h.count) return null;
    return Math.round((h.percentile(99) / 1e6) * 10) / 10;
  };
  svc.resetLoop = () => {
    const h = loopHistogram();
    if (h) h.reset();
  };
  svc.samples = createSampleStore(privateDir === null ? ((settings && settings.privateDir) || '') : privateDir);

  svc.rootId = () => access.tree().rootId;
  svc.viewer = (user) => Boolean(user) && user.active !== false && !(typeof access.isHeld === 'function' && access.isHeld(user))
    && access.can(user, 'admin.health', { unitId: svc.rootId() });
  svc.requireViewer = (user) => {
    if (!svc.viewer(user)) throw new HttpError(403, 'forbidden');
  };
  svc.session = (user) => ({ view: svc.siteMode() !== 'demo' && svc.viewer(user) });

  let audit = null;
  svc.audit = () => audit;
  svc.refreshAudit = () => {
    let chain = null;
    try {
      const got = settings && typeof settings.verifyAudit === 'function' ? settings.verifyAudit() : null;
      chain = got && typeof got === 'object' ? { ok: Boolean(got.ok), lines: Number(got.lines) || 0 } : null;
    } catch {
      chain = null;
    }
    audit = { at: new Date(svc.clock()).toISOString(), chain };
    return audit;
  };

  svc.active = () => P.list().filter((p) => svc.featureOn(p.feature));

  let cached = null;
  let running = null;
  svc.run = async ({ deep = false } = {}) => {
    const at = new Date(svc.clock()).toISOString();
    const results = await Promise.all(svc.active().map((p) => P.runOne(p, svc, { deep })));
    return { at, deep, overall: P.overallOf(results), probes: results };
  };
  svc.check = async ({ fresh = false, deep = false } = {}) => {
    if (!fresh && !deep && cached && svc.clock() - cached.made < CACHE_MS) return cached.result;
    if (!deep && running) return running;
    const job = svc.run({ deep }).then((result) => {
      cached = { made: svc.clock(), result };
      return result;
    });
    if (!deep) {
      running = job;
      job.finally(() => {
        if (running === job) running = null;
      }).catch(() => {});
    }
    return job;
  };
  svc.forget = () => {
    cached = null;
  };

  svc.view = (result) => ({
    at: result.at, overall: result.overall, deep: Boolean(result.deep),
    probes: result.probes.map((p) => ({ key: p.key, name: p.name, status: p.status, value: p.value, detail: p.detail, ms: p.ms })),
  });

  svc.live = async () => {
    if (typeof db.ping !== 'function') return true;
    let timer = null;
    const late = new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), LIVE_MS);
    });
    try {
      return await Promise.race([Promise.resolve().then(() => db.ping()).then(() => true, () => false), late]);
    } finally {
      clearTimeout(timer);
    }
  };

  svc.history = () => ({ samples: svc.samples.samples() });

  svc.sample = async () => {
    svc.refreshAudit();
    const result = await svc.check({ fresh: true });
    const row = svc.samples.add(sampleOf(result));
    svc.resetLoop();
    const events = svc.alertsFrom(result);
    return { at: row.at, overall: result.overall, events: events.length };
  };

  require('./notices')(svc);
  require('./readiness')(svc, { config: config || {}, env, look });
  return svc;
}

function dirsOf(ctx) {
  const out = {};
  const root = ctx.config && ctx.config.root;
  try {
    const sm = require('../site-mode');
    const p = sm.paths(ctx.siteMode === 'demo' ? 'demo' : 'real', ctx.config || {});
    if (p.json) out.data = path.dirname(p.json);
  } catch {
    if (root) out.data = path.join(root, 'data');
  }
  if (ctx.uploads && ctx.uploads.dir) out.uploads = ctx.uploads.dir;
  if (ctx.formsDir) out.forms = ctx.formsDir;
  if (ctx.settings && ctx.settings.privateDir) out.private = ctx.settings.privateDir;
  if (process.env.SCX_BACKUP_DIR) out.backups = path.resolve(process.env.SCX_BACKUP_DIR);
  return out;
}

function ssoOf(settings) {
  const { isSsoReady } = require('../../api/sso');
  const ready = isSsoReady(settings);
  return { ready, issuer: ready ? require('../oidc').issuerFor((settings.get().auth || {}).sso || {}) : '' };
}

const byCtx = new WeakMap();

function forCtx(ctx) {
  if (!byCtx.has(ctx)) {
    byCtx.set(ctx, createHealth({
      db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, mail: ctx.mail, jobs: () => ctx.jobs, config: ctx.config,
      host: () => ctx.siteHost, siteMode: ctx.siteMode, dirs: () => dirsOf(ctx), sso: () => ssoOf(ctx.settings), admissionsDb: ctx.admissionsDb || null, ...(ctx.healthOptions || {}),
    }));
  }
  return byCtx.get(ctx);
}

module.exports = { createHealth, forCtx, useProbe: P.useProbe, smtpTargetOf, connectSmtp, CACHE_MS };
